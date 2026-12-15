// Proxy forwarder: a single process, one no-auth SOCKS5 port per profile on 127.0.0.1,
// chaining to that profile's upstream proxy (SOCKS5 or HTTP CONNECT, optionally with auth).
// Why it exists: Chrome does not support auth for SOCKS5 and does not accept credentials through --proxy-server.
//
// Controlled over stdin, one command per line, with one reply line on stdout:
//   add <id> <url>   ->  ok <id> <port>   |  err <id> <reason>
//   del <id>         ->  ok <id>
//   stat <id>        ->  ok <id> {"opened":..,"failed":..,"recent":..,"last":..,"lastAt":..,"live":..,"cap":..}
//                        recent = number of failures in the last 60 seconds
//                        live/cap = number of open connections and the cap for this profile (OUTIS_MAX_CONNS)
// When stdin closes the forwarder exits, so it never outlives its parent process.
//
// Always fail closed: when the upstream fails, return a SOCKS error and never connect directly to the outside.
// Domain names are passed unchanged to the upstream to resolve; the forwarder never does DNS for the destination itself.
// Only the CONNECT command is accepted; UDP ASSOCIATE is refused so no UDP path can slip through.

use std::collections::{HashMap, VecDeque};
use std::io::{self, BufRead, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const TIMEOUT: Duration = Duration::from_secs(15);

// Cap on open connections for EACH profile. Every connection costs two threads (one for each direction
// of the relay), so without a cap a page gone haywire, or a profile made to scrape data
// too aggressively, could spawn thousands of threads and bring down the whole process, breaking
// the other profiles that share this forwarder.
//
// 256 because Chrome opens at most 6 connections per host; a heavy page reaches about 100 sockets,
// so 256 is still roomy for real use but stops the runaway case. Override with OUTIS_MAX_CONNS.
fn max_conns() -> usize {
    std::env::var("OUTIS_MAX_CONNS").ok().and_then(|v| v.parse().ok()).filter(|n| *n > 0).unwrap_or(256)
}

/// Holds one connection slot and returns it when the handler thread ends, even if it exits early because of an error.
struct Permit(Arc<AtomicUsize>);

impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Socks5,
    Http,
}

#[derive(Clone)]
struct Upstream {
    kind: Kind,
    host: String,
    port: u16,
    auth: Option<(String, String)>,
}

enum Target {
    V4([u8; 4]),
    V6([u8; 16]),
    Domain(Vec<u8>),
}

struct Route {
    port: u16,
    upstream: Arc<Mutex<Upstream>>,
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
    stats: Arc<Mutex<Stats>>,
    /// Number of open connections, so `stat` can report it and so we can refuse when the cap is hit.
    live: Arc<AtomicUsize>,
}

// Why it exists: when the upstream refuses, Chrome only shows an error page while the UI
// still reports the profile as running fine. Counting here lets the layer above tell the truth.
#[derive(Default)]
struct Stats {
    opened: u64,
    failed: u64,
    /// The last 60 seconds: the failures (with their destination) and the successful opens. Both are needed
    /// for the layer above to tell "a flaky proxy" from "a dead proxy".
    recent: VecDeque<(u64, String)>,
    recent_ok: VecDeque<u64>,
    last: Option<String>,
    last_at: u64,
}

const RECENT_MS: u64 = 60_000;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl Stats {
    fn ok(&mut self) {
        let t = now_ms();
        self.opened += 1;
        self.recent_ok.push_back(t);
        self.trim(t);
    }
    fn fail(&mut self, msg: &str, dest: &str) {
        let t = now_ms();
        self.failed += 1;
        self.recent.push_back((t, dest.to_string()));
        self.last = Some(msg.to_string());
        self.last_at = t;
        self.trim(t);
    }
    fn trim(&mut self, t: u64) {
        let old = |x: u64| t.saturating_sub(x) > RECENT_MS;
        while self.recent.front().is_some_and(|&(x, _)| old(x)) {
            self.recent.pop_front();
        }
        while self.recent_ok.front().is_some_and(|&x| old(x)) {
            self.recent_ok.pop_front();
        }
    }
    /// At most three distinct failing destinations: enough to know "what is failing" without
    /// turning one log line into a whole list.
    fn hosts(&self) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for (_, h) in self.recent.iter().rev() {
            if !out.contains(&h.as_str()) {
                out.push(h);
            }
            if out.len() == 3 {
                break;
            }
        }
        out
    }
    fn json(&mut self, live: usize, cap: usize) -> String {
        self.trim(now_ms());
        let last = match &self.last {
            Some(s) => format!("\"{}\"", json_escape(s)),
            None => "null".to_string(),
        };
        let hosts =
            self.hosts().iter().map(|h| format!("\"{}\"", json_escape(h))).collect::<Vec<_>>().join(",");
        format!(
            "{{\"opened\":{},\"failed\":{},\"recent\":{},\"recentOk\":{},\"hosts\":[{}],\"last\":{},\"lastAt\":{},\"live\":{},\"cap\":{}}}",
            self.opened,
            self.failed,
            self.recent.len(),
            self.recent_ok.len(),
            hosts,
            last,
            self.last_at,
            live,
            cap
        )
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

fn err(msg: impl Into<String>) -> io::Error {
    io::Error::other(msg.into())
}

fn pct_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3).ok_or("invalid % escape")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "invalid % escape")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "credential is not UTF-8".to_string())
}

fn parse_upstream(url: &str) -> Result<Upstream, String> {
    let (scheme, rest) = url.split_once("://").ok_or("missing scheme")?;
    let kind = match scheme {
        "socks5" | "socks5h" => Kind::Socks5,
        "http" => Kind::Http,
        _ => return Err(format!("unsupported scheme: {scheme}")),
    };
    let rest = rest.trim_end_matches('/');
    let (auth, hostport) = match rest.rsplit_once('@') {
        Some((a, h)) => {
            let (u, p) = a.split_once(':').unwrap_or((a, ""));
            (Some((pct_decode(u)?, pct_decode(p)?)), h)
        }
        None => (None, rest),
    };
    if let Some((u, p)) = &auth {
        if u.is_empty() || u.len() > 255 || p.len() > 255 {
            return Err("user/password must be 1-255 bytes long".into());
        }
    }
    let (host, port) = hostport.rsplit_once(':').ok_or("missing port")?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() {
        return Err("missing host".into());
    }
    let port = port.parse().map_err(|_| "invalid port")?;
    Ok(Upstream { kind, host: host.to_string(), port, auth })
}

fn base64(input: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in input.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

fn socks5_connect(s: &mut TcpStream, up: &Upstream, t: &Target, port: u16) -> io::Result<()> {
    s.write_all(if up.auth.is_some() { &[5, 2, 0, 2] } else { &[5, 1, 0] })?;
    let mut r = [0u8; 2];
    s.read_exact(&mut r)?;
    match (r[0], r[1], &up.auth) {
        (5, 0, _) => {}
        (5, 2, Some((u, p))) => {
            let mut m = vec![1, u.len() as u8];
            m.extend_from_slice(u.as_bytes());
            m.push(p.len() as u8);
            m.extend_from_slice(p.as_bytes());
            s.write_all(&m)?;
            s.read_exact(&mut r)?;
            if r[1] != 0 {
                return Err(err("upstream rejected the user/password"));
            }
        }
        _ => return Err(err("upstream accepts none of the offered auth methods")),
    }
    let mut m = vec![5, 1, 0];
    match t {
        Target::V4(a) => {
            m.push(1);
            m.extend_from_slice(a);
        }
        Target::V6(a) => {
            m.push(4);
            m.extend_from_slice(a);
        }
        Target::Domain(d) => {
            m.push(3);
            m.push(d.len() as u8);
            m.extend_from_slice(d);
        }
    }
    m.extend_from_slice(&port.to_be_bytes());
    s.write_all(&m)?;
    let mut h = [0u8; 4];
    s.read_exact(&mut h)?;
    if h[1] != 0 {
        return Err(err(format!("upstream could not reach the destination, SOCKS code {}", h[1])));
    }
    // Ignore the bind address in the reply.
    let skip = match h[3] {
        1 => 4,
        4 => 16,
        3 => {
            let mut l = [0u8; 1];
            s.read_exact(&mut l)?;
            l[0] as usize
        }
        _ => return Err(err("upstream replied in a malformed format")),
    };
    let mut rest = vec![0u8; skip + 2];
    s.read_exact(&mut rest)
}

fn host_of(t: &Target) -> String {
    match t {
        Target::V4(a) => std::net::Ipv4Addr::from(*a).to_string(),
        Target::V6(a) => format!("[{}]", std::net::Ipv6Addr::from(*a)),
        Target::Domain(d) => String::from_utf8_lossy(d).into_owned(),
    }
}

fn http_connect(s: &mut TcpStream, up: &Upstream, t: &Target, port: u16) -> io::Result<()> {
    let host = host_of(t);
    let mut req = format!("CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n");
    if let Some((u, p)) = &up.auth {
        req += &format!("Proxy-Authorization: Basic {}\r\n", base64(format!("{u}:{p}").as_bytes()));
    }
    req += "\r\n";
    s.write_all(req.as_bytes())?;
    // Read byte by byte up to the end of the headers so none of the tunnel's data is swallowed.
    let mut head = Vec::new();
    let mut b = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 8192 {
            return Err(err("upstream header too long"));
        }
        s.read_exact(&mut b)?;
        head.push(b[0]);
    }
    let status = String::from_utf8_lossy(&head);
    match status.split_whitespace().nth(1) {
        Some("200") => Ok(()),
        // Keep the whole header block: the real reason ("no exit available", "limit
        // reached"...) is usually in the status line or in a separate header, and we used to
        // throw it away, so every failure had to be guessed at.
        Some(_) => Err(err(format!("upstream refused: {}", brief(&status)))),
        None => Err(err(format!("upstream replied in a malformed format: {}", brief(&status)))),
    }
}

// Collapse the header block into one short line for the log.
fn brief(s: &str) -> String {
    let one: String = s.split("\r\n").filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" | ");
    if one.chars().count() > 240 { one.chars().take(240).collect::<String>() + "…" } else { one }
}

fn dial(up: &Upstream, t: &Target, port: u16) -> io::Result<TcpStream> {
    let addr = (up.host.as_str(), up.port)
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| err("could not resolve the upstream host"))?;
    let mut s = TcpStream::connect_timeout(&addr, TIMEOUT)?;
    s.set_read_timeout(Some(TIMEOUT))?;
    s.set_write_timeout(Some(TIMEOUT))?;
    s.set_nodelay(true)?;
    match up.kind {
        Kind::Socks5 => socks5_connect(&mut s, up, t, port)?,
        Kind::Http => http_connect(&mut s, up, t, port)?,
    }
    s.set_read_timeout(None)?;
    s.set_write_timeout(None)?;
    Ok(s)
}

fn reply(c: &mut TcpStream, rep: u8) -> io::Result<()> {
    c.write_all(&[5, rep, 0, 1, 0, 0, 0, 0, 0, 0])
}

fn relay(a: TcpStream, b: TcpStream) -> io::Result<()> {
    let (mut ar, mut bw) = (a.try_clone()?, b.try_clone()?);
    let t = thread::spawn(move || {
        let _ = io::copy(&mut ar, &mut bw);
        let _ = bw.shutdown(Shutdown::Write);
    });
    let (mut br, mut aw) = (b, a);
    let _ = io::copy(&mut br, &mut aw);
    let _ = aw.shutdown(Shutdown::Write);
    let _ = t.join();
    Ok(())
}

fn handle(mut c: TcpStream, up: Upstream, stats: &Mutex<Stats>) -> io::Result<()> {
    c.set_read_timeout(Some(TIMEOUT))?;
    c.set_nodelay(true)?;
    let mut h = [0u8; 2];
    // Chrome opens a connection ahead of time and leaves it idle until it times out, or closes it right away without
    // sending anything. Both are normal; map them to EOF so they do not add noise to the log.
    if c.read_exact(&mut h).is_err() {
        return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
    }
    if h[0] != 5 {
        return Err(err("client does not speak SOCKS5"));
    }
    let mut methods = vec![0u8; h[1] as usize];
    c.read_exact(&mut methods)?;
    if !methods.contains(&0) {
        c.write_all(&[5, 0xff])?;
        return Err(err("client asked for auth, but the local port uses no auth"));
    }
    c.write_all(&[5, 0])?;

    let mut r = [0u8; 4];
    c.read_exact(&mut r)?;
    let target = match r[3] {
        1 => {
            let mut a = [0u8; 4];
            c.read_exact(&mut a)?;
            Target::V4(a)
        }
        4 => {
            let mut a = [0u8; 16];
            c.read_exact(&mut a)?;
            Target::V6(a)
        }
        3 => {
            let mut l = [0u8; 1];
            c.read_exact(&mut l)?;
            let mut d = vec![0u8; l[0] as usize];
            c.read_exact(&mut d)?;
            Target::Domain(d)
        }
        _ => {
            reply(&mut c, 8)?;
            return Err(err("unsupported address type"));
        }
    };
    let mut p = [0u8; 2];
    c.read_exact(&mut p)?;
    if r[1] != 1 {
        reply(&mut c, 7)?;
        return Err(err("only the CONNECT command is supported"));
    }
    let port = u16::from_be_bytes(p);
    let s = match dial(&up, &target, port) {
        Ok(s) => {
            stats.lock().unwrap().ok();
            s
        }
        Err(e) => {
            let _ = reply(&mut c, 5);
            // Without the destination name the log would only say "503" without saying 503 for what.
            let dest = format!("{}:{port}", host_of(&target));
            let msg = format!("{dest} -> {e}");
            stats.lock().unwrap().fail(&msg, &dest);
            return Err(err(msg));
        }
    };
    reply(&mut c, 0)?;
    c.set_read_timeout(None)?;
    relay(c, s)
}

fn add(routes: &mut HashMap<String, Route>, id: &str, url: &str) -> Result<u16, String> {
    let up = parse_upstream(url)?;
    // Calling add again for an existing id: keep the port and only change the upstream for new connections.
    if let Some(r) = routes.get(id) {
        *r.upstream.lock().unwrap() = up;
        return Ok(r.port);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let upstream = Arc::new(Mutex::new(up));
    let stop = Arc::new(AtomicBool::new(false));
    let stats = Arc::new(Mutex::new(Stats::default()));
    let live = Arc::new(AtomicUsize::new(0));
    let cap = max_conns();
    let (up2, stop2, tag, st2, live2) =
        (upstream.clone(), stop.clone(), id.to_string(), stats.clone(), live.clone());
    let thread = thread::spawn(move || {
        for conn in listener.incoming() {
            if stop2.load(Ordering::Relaxed) {
                break;
            }
            let Ok(c) = conn else { continue };
            // Take the slot BEFORE spawning: at the cap, close right here and do not spawn another thread.
            if live2.fetch_add(1, Ordering::Relaxed) >= cap {
                live2.fetch_sub(1, Ordering::Relaxed);
                st2.lock().unwrap().fail(&format!("hit the cap of {cap} simultaneous connections"), "");
                eprintln!("[forwarder {tag}] hit the cap of {cap} simultaneous connections, refusing some");
                drop(c);
                continue;
            }
            let permit = Permit(live2.clone());
            let (up, tag, st) = (up2.lock().unwrap().clone(), tag.clone(), st2.clone());
            thread::spawn(move || {
                let _permit = permit; // return the slot when this thread ends
                // Chrome often opens a connection ahead of time and then closes it without sending anything; that is not an error.
                match handle(c, up, &st) {
                    Err(e) if e.kind() != io::ErrorKind::UnexpectedEof => {
                        eprintln!("[forwarder {tag}] {e}")
                    }
                    _ => {}
                }
            });
        }
    });
    routes.insert(id.to_string(), Route { port, upstream, stop, thread, stats, live });
    Ok(port)
}

fn del(routes: &mut HashMap<String, Route>, id: &str) {
    if let Some(r) = routes.remove(id) {
        r.stop.store(true, Ordering::Relaxed);
        // accept() is blocking; connect to ourselves so it wakes up and sees the stop flag.
        let _ = TcpStream::connect(("127.0.0.1", r.port));
        let _ = r.thread.join();
    }
}

fn main() {
    let mut routes = HashMap::new();
    let mut out = io::stdout();
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let mut it = line.split_whitespace();
        let answer = match (it.next(), it.next(), it.next(), it.next()) {
            (None, ..) => continue,
            (Some("add"), Some(id), Some(url), None) => match add(&mut routes, id, url) {
                Ok(port) => format!("ok {id} {port}"),
                Err(e) => format!("err {id} {e}"),
            },
            (Some("del"), Some(id), None, None) => {
                del(&mut routes, id);
                format!("ok {id}")
            }
            (Some("stat"), Some(id), None, None) => match routes.get(id) {
                Some(r) => format!(
                    "ok {id} {}",
                    r.stats.lock().unwrap().json(r.live.load(Ordering::Relaxed), max_conns())
                ),
                None => format!("err {id} no route for this id"),
            },
            _ => "err - invalid command".to_string(),
        };
        if writeln!(out, "{answer}").and_then(|_| out.flush()).is_err() {
            break;
        }
    }
}
