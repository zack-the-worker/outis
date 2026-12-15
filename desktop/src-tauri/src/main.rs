// Desktop shell: starts the Node server (src/api/api.mjs --ui), then opens a webview pointing at it.
//
// Why not rewrite the server in Rust: all the logic for opening profiles, proxies, workflows and MCP
// already lives in Node and is already tested. This shell only does three things: pick a free port, start the server, open the window.
//
// Why `Child` must be kept in state: when the user closes the window the Node process must die with it.
// On shutdown api.mjs closes every open profile, so missing this would leave a swarm of orphaned Chrome processes.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    env, fs,
    io::ErrorKind,
    net::{SocketAddr, TcpListener, TcpStream},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// Stops the Node process when the app exits.
///
/// Two paths, because each one misses a different case:
/// - `Drop` covers a normal exit (window closed) and panics. It asks Node to shut down rather than killing it, so
///   api.mjs has time to close every profile: SIGTERM on macOS/Linux; on Windows, which has no SIGTERM, it closes the
///   stdin pipe, which api.mjs treats the same way. Only if Node is still alive after the wait is it killed.
/// - The stdin pipe covers the app being killed outright (SIGTERM/SIGKILL), when `Drop` does NOT run.
///   We hold one end of the pipe; when the app dies the pipe closes, Node sees EOF and exits by itself. Tested: without
///   this path, `kill` on the app leaves `sb-node` running together with its whole swarm of Chrome processes.
struct Server {
    child: Child,
    stdin: Option<ChildStdin>,
}

/// How long `Drop` waits for api.mjs to close every profile (Browser.close per Chrome) before killing it.
const SHUTDOWN_WAIT: Duration = Duration::from_secs(10);

impl Drop for Server {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            libc::kill(self.child.id() as i32, libc::SIGTERM);
        }
        // Closing stdin is the only shutdown request Windows has; on Unix it is a harmless second request.
        drop(self.stdin.take());
        let deadline = Instant::now() + SHUTDOWN_WAIT;
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A free port chosen by the operating system. We ask, release it immediately, then hand the number to Node. There is a small
/// theoretical race window, but in exchange Node does not have to print the port to stdout for us to read back.
fn free_port() -> std::io::Result<u16> {
    let l = TcpListener::bind("127.0.0.1:0")?;
    Ok(l.local_addr()?.port())
}

/// The KEK of the credential vault (32 bytes, hex), kept in the operating system's keystore:
/// macOS Keychain, Windows Credential Manager, Linux Secret Service. Generated if it does not exist yet.
///
/// On macOS, an entry created by the app itself has an ACL tied to the app; another process reading it makes macOS ask the
/// user. This layer only really helps once the app is signed (it is not signed yet). Windows and Linux
/// have no per-app ACL: any process of the same user can read it. See docs/credentials.md.
///
/// An existing entry in the wrong format is reported as an error and NOT overwritten: overwriting would permanently lose the way to open
/// the vault that is wrapped with the old key.
fn vault_kek(service: &str) -> Result<String, String> {
    let entry = keyring::Entry::new(service, "vault-kek").map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(hex) if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) => Ok(hex),
        Ok(_) => Err("the \"vault-kek\" entry in the keystore has the wrong format; not overwriting".into()),
        Err(keyring::Error::NoEntry) => {
            let mut buf = [0u8; 32];
            getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
            let hex: String = buf.iter().map(|b| format!("{b:02x}")).collect();
            entry.set_password(&hex).map_err(|e| e.to_string())?;
            // Read it back to be sure it was really stored; using a key that failed to save would lose the vault on the next launch.
            match entry.get_password() {
                Ok(back) if back == hex => Ok(hex),
                _ => Err("reading back after writing to the keystore did not match".into()),
            }
        }
        Err(e) => Err(e.to_string()),
    }
}

/// Waits until the port accepts connections, or times out.
fn wait_port(port: u16, timeout: Duration) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok() {
            return true;
        }
        thread::sleep(Duration::from_millis(80));
    }
    false
}

/// Where the source and binaries live. A packaged build takes them from Resources, with the sidecar next to the executable;
/// under `tauri dev` neither exists yet, so it falls back to the repo and the `node` on PATH.
struct Layout {
    node: PathBuf,
    cwd: PathBuf,
    forwarder: Option<PathBuf>,
}

/// The Local API entry, relative to the payload (or the repo root in dev). Forward slashes work on Windows too.
const API_ENTRY: &str = "src/api/api.mjs";

fn layout(app: &tauri::App) -> tauri::Result<Layout> {
    let exe_dir = env::current_exe()?
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let payload = app.path().resource_dir()?.join("payload");
    if payload.join(API_ENTRY).is_file() {
        // Tauri strips the target triple from sidecars but keeps `.exe` on Windows.
        let exe = env::consts::EXE_SUFFIX;
        let fwd = exe_dir.join(format!("sb-forwarder{exe}"));
        return Ok(Layout {
            node: exe_dir.join(format!("sb-node{exe}")),
            cwd: payload,
            forwarder: fwd.is_file().then_some(fwd),
        });
    }
    // Dev: desktop/src-tauri -> two levels up is the repo root.
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    Ok(Layout {
        node: PathBuf::from("node"),
        cwd: root,
        forwarder: None,
    })
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let l = layout(app)?;

            // Data (profiles/, profiles.json, .api-token) must NOT live inside the .app:
            // that directory is read-only, and every app update would wipe all profiles.
            let data = app.path().app_data_dir()?;
            fs::create_dir_all(&data)?;

            // The key that wraps the credential vault. Fetched BEFORE starting Node so we know whether to enable the stdin-reading flag.
            // If it cannot be fetched (Linux without Secret Service, the user refused) the app is not blocked:
            // Node falls back to the vault password and the UI says clearly why.
            let kek = match vault_kek(&app.config().identifier) {
                Ok(k) => Some(k),
                Err(e) => {
                    eprintln!("Could not get the credential vault key from the operating system keystore: {e}");
                    None
                }
            };

            let port = free_port()?;
            let mut cmd = Command::new(&l.node);
            cmd.arg(API_ENTRY)
                .arg("--ui")
                .current_dir(&l.cwd)
                .env("PORT", port.to_string())
                .env("OUTIS_DATA_DIR", &data)
                .env("OUTIS_EXIT_ON_STDIN_EOF", "1")
                .stdin(Stdio::piped());
            // A GUI app on Windows has no console; without this flag Node (a console program) opens one of its own.
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            if let Some(fwd) = &l.forwarder {
                cmd.env("FORWARDER_BIN", fwd);
            }
            if kek.is_some() {
                cmd.env("OUTIS_VAULT_KEK_STDIN", "1");
            }

            let child = cmd.spawn().map_err(|e| {
                let what = if e.kind() == ErrorKind::NotFound {
                    format!("Node not found at {}", l.node.display())
                } else {
                    e.to_string()
                };
                std::io::Error::other(format!("Could not start the server: {what}"))
            })?;
            let mut child = child;
            let mut stdin = child.stdin.take().ok_or_else(|| std::io::Error::other("could not get the server's stdin"))?;
            // Through the stdin pipe, not an environment variable or a command-line argument: other
            // processes of the same user can read those two (`ps -E`, /proc/<pid>/environ). The first line
            // is the key; afterwards the pipe stays open so Node sees EOF when the app dies.
            if let Some(k) = &kek {
                use std::io::Write;
                writeln!(stdin, "vault-kek {k}")?;
                stdin.flush()?;
            }
            app.manage(Server { child, stdin: Some(stdin) });

            // Wait on another thread so the event loop does not freeze; the window has to be built
            // on the main thread, so we return there once the server is up.
            let handle = app.handle().clone();
            thread::spawn(move || {
                if !wait_port(port, Duration::from_secs(20)) {
                    eprintln!("The server did not come up within 20 seconds, exiting.");
                    handle.exit(1);
                    return;
                }
                // ?app=1: the UI drops its own fake window frame (rounded corners, three traffic-light
                // dots) because the real OS frame is already here; two stacked frames look terrible.
                // titlebar=overlay: on macOS the real lights float over the page (see below), so the UI leaves room.
                let titlebar = if cfg!(target_os = "macos") { "&titlebar=overlay" } else { "" };
                let url = format!("http://127.0.0.1:{port}/?app=1{titlebar}");
                let _ = handle.clone().run_on_main_thread(move || {
                    let parsed = match url.parse() {
                        Ok(u) => u,
                        Err(e) => {
                            eprintln!("Bad URL: {e}");
                            handle.exit(1);
                            return;
                        }
                    };
                    let b = WebviewWindowBuilder::new(&handle, "main", WebviewUrl::External(parsed))
                        .title("Outis")
                        .inner_size(1380.0, 900.0)
                        .min_inner_size(900.0, 640.0);
                    // Transparent title bar with hidden text: the traffic lights float over the UI
                    // instead of sitting on a separate grey bar. The sidebar leaves room for them.
                    #[cfg(target_os = "macos")]
                    let b = b
                        .title_bar_style(tauri::TitleBarStyle::Overlay)
                        .hidden_title(true);
                    if let Err(e) = b.build() {
                        eprintln!("Could not open the window: {e}");
                        handle.exit(1);
                    }
                });
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not run the application");
}
