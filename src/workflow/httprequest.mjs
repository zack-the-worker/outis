// Calling external APIs from a workflow. Every URL is treated as hostile (it may come from someone else's workflow):
// internal addresses are blocked after DNS resolution and after every redirect, and size and time are capped.
import { isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import zlib from 'node:zlib';
import { DataError } from './data-error.mjs';

// ===========================================================================
// B. Calling external APIs
// ===========================================================================
//
// Safety when calling external APIs (SSRF)
// ----------------------------------------
// The concrete threat: workflows are shared between users, and a URL can come from
// `{{param}}`. Anyone who can get a URL in here can make the Node process running ON THE VICTIM'S MACHINE call
// somewhere only that machine can reach - the Local API at 127.0.0.1
// (which controls every profile), the open Chrome CDP port, a router on the LAN, and worst of all
// 169.254.169.254: on a cloud VM, that address hands out credentials to anyone who asks.
//
// Four decisions, each closing one detour:
//
// 1. Check by ADDRESS, not by domain name. A domain blocklist is useless: an attacker
//    points `my-api.com` at 127.0.0.1 and is done.
//
// 2. Check right before CONNECTING, using node:http's `lookup` hook. This is why this module
//    uses node:http rather than `fetch`: `fetch` does not let you swap the DNS resolver,
//    so resolving first and then calling `fetch` leaves DNS rebinding open - the first lookup returns a
//    public IP, the real lookup (fetch's own) returns 127.0.0.1. With the hook, the address that gets blocked
//    is the very address the socket is about to connect to.
//
// 3. Check AGAIN after every redirect. Checking only the first URL is meaningless: a public server
//    returning `302 Location: http://169.254.169.254/...` walks straight in.
//
// 4. Block loopback by default. The `allowLocal` flag opens EXACTLY loopback (127.0.0.0/8, ::1)
//    and not the other internal ranges: the flag's purpose is to call an API running on this very
//    machine, whereas 10.x or 192.168.x are SOMEONE ELSE's machines on the network - exactly what SSRF targets.
//    169.254.169.254 is never opened, even when the flag is on.

export const v4Bytes = (ip) => ip.split('.').map(Number);

/** IPv6 -> 16 bytes. Returns null if it cannot be parsed (rare, since it already passed isIP). */
export function v6Bytes(ip) {
  let s = ip.split('%')[0].toLowerCase(); // drop the zone id like fe80::1%en0
  // An IPv4-style tail (::ffff:127.0.0.1) is converted to two hex groups for uniformity.
  const m = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const o = m[1].split('.').map(Number);
    if (o.some((x) => !(x >= 0 && x <= 255))) return null;
    s = s.slice(0, -m[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  let groups;
  if (s.includes('::')) {
    const [a, b] = s.split('::');
    const head = a ? a.split(':') : [];
    const tail = b ? b.split(':') : [];
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    groups = [...head, ...Array(fill).fill('0'), ...tail];
  } else {
    groups = s.split(':');
  }
  if (groups.length !== 8) return null;
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    const n = parseInt(groups[i], 16);
    if (!Number.isFinite(n) || n < 0 || n > 0xffff) return null;
    out.writeUInt16BE(n, i * 2);
  }
  return out;
}

/**
 * The reason an IP address is forbidden, or null if it may be used.
 *
 * Returns the REASON rather than a boolean so the error message can say what is going on -
 * "blocked 169.254.169.254: cloud VM metadata address" is something a log reader understands
 * at once, while "blocked" is not.
 */
export function addressIssue(ip, { allowLocal = false } = {}) {
  const kind = isIP(ip);
  if (!kind) return 'not an IP address';

  if (kind === 4) {
    const [a, b] = v4Bytes(ip);
    if (a === 127) return allowLocal ? null : 'loopback (turn on allowLocal if you really want to call an API on this machine)';
    if (a === 0) return '"this host" address';
    if (a === 10) return 'private network 10.0.0.0/8';
    if (a === 172 && b >= 16 && b <= 31) return 'private network 172.16.0.0/12';
    if (a === 192 && b === 168) return 'private network 192.168.0.0/16';
    // Link-local is, above all, 169.254.169.254 - where cloud VMs hand out credentials.
    if (a === 169 && b === 254) return 'link-local 169.254.0.0/16 (includes the cloud metadata address 169.254.169.254)';
    if (a === 100 && b >= 64 && b <= 127) return 'CGNAT 100.64.0.0/10';
    if (a === 192 && b === 0) return 'reserved range 192.0.0.0/24';
    if (a === 198 && (b === 18 || b === 19)) return 'benchmarking range 198.18.0.0/15';
    if (a >= 224) return 'multicast or reserved range (224.0.0.0/4, 240.0.0.0/4)';
    return null;
  }

  const b = v6Bytes(ip);
  if (!b) return 'unreadable IPv6 address';
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::/96) slip past every IPv6 rule
  // unless the embedded IPv4 part is extracted and checked again.
  const mapped = b.subarray(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff;
  const nat64 = b.readUInt32BE(0) === 0x0064ff9b && b.readUInt32BE(4) === 0 && b.readUInt32BE(8) === 0;
  if (mapped || nat64) return addressIssue(`${b[12]}.${b[13]}.${b[14]}.${b[15]}`, { allowLocal });
  if (b.every((x, i) => (i < 15 ? x === 0 : x === 1))) {
    return allowLocal ? null : 'loopback ::1 (turn on allowLocal if you really want to call an API on this machine)';
  }
  if (b.every((x) => x === 0)) return '"unspecified" address ::';
  if ((b[0] & 0xfe) === 0xfc) return 'private address fc00::/7';
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'link-local fe80::/10';
  if (b[0] === 0xff) return 'multicast ff00::/8';
  return null;
}

/** `lookup` hook for node:http: resolves, then returns ONLY the addresses that are allowed. */
export function guardedLookup(allowLocal) {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [addresses];
      const ok = [];
      const bad = [];
      for (const a of list) {
        const why = addressIssue(a.address, { allowLocal });
        if (why) bad.push(`${a.address} (${why})`);
        else ok.push(a);
      }
      if (!ok.length) {
        return callback(new DataError(`Blocked "${hostname}": it points at an internal address - ${bad.join(', ')}`));
      }
      // Node calls with all:true when autoSelectFamily is on; the two kinds of answer differ.
      if (options?.all) return callback(null, ok);
      return callback(null, ok[0].address, ok[0].family);
    });
  };
}

export function checkUrl(raw, { allowLocal, what = 'URL' }) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw new DataError(`${what} is not valid: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new DataError(`${what} only accepts http/https, not "${u.protocol}" (file:, ftp:, gopher: are ways to read files and scan ports)`);
  }
  // A URL that is a bare IP is blocked right away, no need to open a socket to find out.
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    const why = addressIssue(host, { allowLocal });
    if (why) throw new DataError(`${what} is blocked - ${host}: ${why}`);
  }
  return u;
}

export const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\b|^application\/json\b/i;
export const TEXT_TYPE = /^text\/|^application\/(?:xml|javascript|x-www-form-urlencoded)\b|\+xml\b/i;

export function decodeBody(buf, headers, maxBytes, { raw = false } = {}) {
  const enc = String(headers['content-encoding'] ?? '').toLowerCase();
  let data = buf;
  try {
    // maxOutputLength: without it a 1 KB "zip bomb" inflates to several GB inside the process
    // that is holding the whole herd of Chromes.
    if (enc === 'gzip') data = zlib.gunzipSync(buf, { maxOutputLength: maxBytes });
    else if (enc === 'deflate') data = zlib.inflateSync(buf, { maxOutputLength: maxBytes });
    else if (enc === 'br') data = zlib.brotliDecompressSync(buf, { maxOutputLength: maxBytes });
  } catch (e) {
    throw new DataError(`Could not decompress the response (${enc}): ${e.message}`);
  }
  if (raw) return { body: data };
  const type = String(headers['content-type'] ?? '');
  if (JSON_TYPE.test(type)) {
    const txt = data.toString('utf8');
    try {
      return { body: JSON.parse(txt) };
    } catch (e) {
      // Do not throw: a 500 error page returning HTML with a JSON content-type is common, and the caller
      // needs to see `status` more than an exception. But do not stay silent either: report with the reason.
      return { body: txt, jsonError: e.message };
    }
  }
  if (type === '' || TEXT_TYPE.test(type)) return { body: data.toString('utf8') };
  return { body: data }; // binary (a captcha image, say): keep the Buffer as is
}

/**
 * Options so `http.request` goes through an existing tunnel instead of opening its own socket.
 *
 * `tunnel(host, port)` returns a socket ALREADY connected to the destination (here, the SOCKS5 socket of the
 * forwarder). What remains differs between the two protocols: `https` MUST wrap TLS itself, because
 * once we supply `createConnection` Node no longer calls `tls.connect` - skip this step and the
 * request goes out as plain text on what is believed to be an HTTPS channel, and it will "work" with
 * some forgiving servers. That is the worst kind of failure: silent and exposing everything.
 */
export function tunnelOptions(url, tunnel) {
  // It must be an EMPTY object, not `{ lookup: undefined }`: the latter gets spread over and
  // wipes out the `lookup: guardedLookup(...)` set right before it - silently turning off the whole
  // SSRF fence for every direct request. An existing SSRF test caught exactly this spot.
  if (!tunnel) return {};
  return {
    // Do NOT set `agent` here, not even `agent: false`. Node only calls `createConnection` when
    // the request has no agent at all; `agent: false` means "build a fresh default
    // Agent", and an Agent opens sockets itself with net.createConnection - i.e. silently skips
    // the tunnel and goes out directly on the machine's IP. We fell into exactly this trap: the test saw getaddrinfo run
    // for a .invalid domain, meaning the request never went through the proxy. Drop `agent` and
    // Node leaves `agent === undefined` and uses createConnection - which also keeps the tunnel's
    // sockets out of the pool shared with direct requests.
    createConnection(opts, cb) {
      const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
      tunnel(url.hostname, port).then((sock) => {
        if (url.protocol !== 'https:') return cb(null, sock);
        const tls = tlsConnect({ socket: sock, servername: url.hostname, ALPNProtocols: ['http/1.1'] });
        tls.once('error', (e) => cb(e));
        cb(null, tls);
      }, cb);
      return undefined; // tells Node the socket will arrive through the callback
    },
  };
}

export function sendOnce({ url, method, headers, body, deadline, maxBytes, allowLocal, tunnel }) {
  return new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) return reject(new DataError('Timed out before the request could be sent'));
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      {
        method,
        headers,
        // Through a tunnel there is NO `lookup` hook: the proxy resolves the domain, this machine
        // never asks DNS so there is no address to inspect. See the note on
        // `httpRequest` about where the fence gets weaker.
        ...(tunnel
          ? {
              // Through a tunnel, Node sets `Host: domain:80` by itself. Browsers and curl drop the default
              // port, so the form with `:80` is a small but real oddity on the server side.
              // `url.host` already drops the default port.
              headers: { host: url.host, ...headers },
            }
          : { lookup: guardedLookup(allowLocal) }),
        ...tunnelOptions(url, tunnel),
      },
      (res) => {
        const len = Number(res.headers['content-length']);
        if (Number.isFinite(len) && len > maxBytes) {
          res.destroy();
          req.destroy();
          return reject(new DataError(`Response is ${len} bytes, over the limit of ${maxBytes} bytes`));
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            // Cut it off mid-stream rather than reading everything and complaining afterwards: reading everything is exactly what
            // this limit exists to avoid.
            res.destroy();
            req.destroy();
            return reject(new DataError(`Response exceeds ${maxBytes} bytes`));
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode, statusText: res.statusMessage ?? '', headers: res.headers, raw: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    const timer = setTimeout(() => {
      req.destroy(new DataError(`Timed out: not finished within the allowed time (${url.host})`));
    }, left);
    timer.unref?.();
    req.on('close', () => clearTimeout(timer));
    req.on('error', (e) => reject(e instanceof DataError ? e : new DataError(`Calling ${url.host} failed: ${e.message}`)));
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Calls an external API. Returns `{ status, statusText, headers, body, url, redirects }`.
 *
 * `body` is parsed automatically when the content-type is JSON. `url` is the FINAL URL after redirects -
 * needed to know who we actually talked to.
 *
 * Does not throw when the status is 4xx/5xx: that is a valid answer from the server (especially OTP APIs,
 * which often return 404 when there is no code yet), and the caller decides. It only throws when the call could NOT be made.
 *
 * `tunnel(host, port) -> Promise<Socket>` makes the request go through the profile's proxy instead of
 * going out directly on the machine's IP. It takes a function rather than a SOCKS port, so this file needs to know nothing about the
 * launcher or forwarder - it can still be tested without standing up a proxy.
 *
 * THE FENCE GETS WEAKER WITH A `tunnel`, which must be understood clearly: the proxy resolves domains, this machine never
 * asks DNS, so the `lookup` hook - the thing that blocks DNS rebinding - has nothing to hold on to. Exactly
 * one layer remains: a URL that is a bare internal IP is still blocked in `checkUrl`, once per redirect
 * hop. That means through a proxy, a domain pointing at the PROXY MACHINE's loopback can still be reached.
 * This trade-off is accepted knowingly: going out directly on the real IP while the browser uses a proxy is
 * a certain linking fingerprint, whereas the other scenario needs a compromised proxy.
 */
export async function httpRequest({
  url,
  method = 'GET',
  headers = {},
  body,
  timeoutMs = 15000,
  maxBytes = 5 * 1024 * 1024,
  maxRedirects = 5,
  allowLocal = false,
  tunnel = null,
  // A request carrying a secret (credential in header/body): stop on a redirect to another origin,
  // because arbitrary headers (x-api-key…) and the body of a 307/308 would follow to the new listener.
  sameOriginRedirectsOnly = false,
  // Hand back the (decompressed) bytes as a Buffer whatever the content-type: for saving a downloaded file.
  raw = false,
} = {}) {
  if (!url) throw new DataError('Missing "url"');
  // These two caps come from a workflow so they may be strings or 0. Quietly fixing them is more dangerous
  // than reporting: `timeoutMs: 0` read as "no limit" is an infinite hang.
  if (!(Number(timeoutMs) > 0)) throw new DataError(`"timeoutMs" must be a positive number, got ${JSON.stringify(timeoutMs)}`);
  if (!(Number(maxBytes) > 0)) throw new DataError(`"maxBytes" must be a positive number, got ${JSON.stringify(maxBytes)}`);
  maxBytes = Number(maxBytes);
  let current = checkUrl(url, { allowLocal });
  let verb = String(method).toUpperCase();

  // Headers go to lowercase once, so later deleting/setting does not produce two duplicate variants.
  const head = {};
  for (const [k, v] of Object.entries(headers ?? {})) if (v !== undefined && v !== null) head[k.toLowerCase()] = String(v);

  let payload;
  if (body !== undefined && body !== null && body !== '') {
    if (Buffer.isBuffer(body)) payload = body;
    else if (body instanceof Uint8Array) payload = Buffer.from(body);
    else if (typeof body === 'string') payload = Buffer.from(body, 'utf8');
    else {
      payload = Buffer.from(JSON.stringify(body), 'utf8');
      head['content-type'] ??= 'application/json';
    }
    head['content-length'] = String(payload.length);
  }
  // A generic name, carrying neither the user's name nor the machine's: the User-Agent goes to strange servers.
  head['user-agent'] ??= 'sb-data/1.0';
  // Ask for no compression so the size limit is measured on the bytes that will actually be used; the server may still
  // compress regardless, so `decodeBody` still knows how to decompress.
  head['accept-encoding'] ??= 'identity';

  // One deadline for the WHOLE redirect chain. Restarting the clock for each hop would make
  // 5 hops x 15 seconds = 75 seconds of hanging, while the caller thinks they set a 15 second cap.
  const deadline = Date.now() + Number(timeoutMs || 0);
  const trail = [];

  for (let hop = 0; ; hop++) {
    const res = await sendOnce({ url: current, method: verb, headers: head, body: payload, deadline, maxBytes, allowLocal, tunnel });
    const loc = res.headers.location;
    const isRedirect = [301, 302, 303, 307, 308].includes(res.status) && loc;
    if (!isRedirect) {
      const { body: parsed, jsonError } = decodeBody(res.raw, res.headers, maxBytes, { raw });
      return {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
        body: parsed,
        url: current.toString(),
        redirects: trail,
        ...(jsonError ? { jsonError } : {}),
      };
    }
    if (hop >= maxRedirects) throw new DataError(`More than ${maxRedirects} redirects, stopping at ${current}`);

    const next = checkUrl(new URL(loc, current), { allowLocal, what: `Redirect (${res.status}) to` });
    if (sameOriginRedirectsOnly && next.origin !== current.origin) {
      throw new DataError(`Not following redirect (${res.status}) to ${next.origin}: this request carries credentials`);
    }
    // Changing host means changing who is listening: do not carry along anything that proves identity.
    if (next.host !== current.host) {
      delete head.authorization;
      delete head.cookie;
    }
    // 303 always switches to GET; for 301/302 every browser switches a POST, keeping it as is
    // would resend the body a second time to a different address. 307/308 keep it, exactly as the standard says.
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && verb !== 'GET' && verb !== 'HEAD')) {
      verb = 'GET';
      payload = undefined;
      delete head['content-length'];
      delete head['content-type'];
    }
    trail.push({ status: res.status, from: current.toString(), to: next.toString() });
    current = next;
  }
}
