# Desktop build (Tauri)

The Tauri shell packages the whole of Outis into a desktop application for macOS (`.dmg`), Windows (`.msi`, setup
`.exe`) and Linux (`.deb`, `.rpm`, `.AppImage`): the user installs it, with no need to install Node or open a terminal.
Each installer is built on its own OS, because the sidecars are that machine's Node and forwarder.

## What it does

`src-tauri/src/main.rs` only does three things:

1. Picks a free port.
2. Starts `node src/api/api.mjs --ui` with `PORT` set to that port and `OUTIS_DATA_DIR` pointing at the OS's app-data folder:
   `~/Library/Application Support/io.github.zack-the-worker.outis`, `%APPDATA%\io.github.zack-the-worker.outis` or `~/.local/share/io.github.zack-the-worker.outis`.
   On Windows Node is started without a console window.
3. Waits for the port to come up, then opens a webview at `http://127.0.0.1:<port>/`.

The server is not rewritten in Rust: the logic for opening profiles, proxies, workflows and MCP already lives in Node and
is already tested. When the window closes, `Drop` asks Node to stop (SIGTERM on macOS/Linux, and closing its stdin
pipe, which is the only way on Windows), waits up to 10 seconds while src/api/api.mjs closes every open profile, and only then
kills it; missing this would leave a swarm of orphaned Chrome processes.

## Data lives outside the .app

`profiles/`, `profiles.json` and `.api-token` go into the app-data folder above, not inside the bundle: the install
directory is read-only (`.app`, `Program Files`, `/usr/lib`), and every app update would wipe all profiles.

## The patched engine is downloaded, not bundled

fingerprint-chromium (about 140 MB, 369 MB unpacked) is not copied into the `.app`: `src/api/api.mjs` downloads it on first
launch into `~/Library/Application Support/io.github.zack-the-worker.outis/engines/` (see `src/engine/engines.mjs`). Keeping it out of the bundle
keeps the `.dmg` small and lets an app update leave the engine alone. Until the download finishes, opening a profile fails with a
message to retry in a few minutes; a banner in the app shows the progress, with Retry on error.

## Bundled binaries

Two sidecars are copied into the bundle:

| Sidecar | Why |
|---|---|
| `sb-node` (~140 MB) | Does not assume the user's machine has Node, and pins the exact Node version the project has tested |
| `sb-forwarder` (~0.4 MB) | The prebuilt proxy forwarder; `src/profile/launcher.mjs` receives its path through `FORWARDER_BIN` |

Tauri requires sidecar names to end with the target triple (`sb-node-aarch64-apple-darwin`,
`sb-node-x86_64-pc-windows-msvc.exe`), so `prepare.mjs` reads the triple from `rustc -vV` and names the files
accordingly.

Linux needs the WebKitGTK and D-Bus development packages to build (Ubuntu/Debian):

```bash
sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libdbus-1-dev pkg-config patchelf
```

## Build

```bash
npm run ui:build
```

```bash
cd forwarder && cargo build --release
```

```bash
npm run desktop:prepare
```

```bash
npm run desktop:build
```

`desktop:prepare` copies the source, `ui/dist`, the MCP runtime libraries (production dependencies
in `node_modules`), Node and the forwarder into `desktop/payload` and `desktop/src-tauri/binaries`.
It fails if an imported `.mjs` file is missing from the `FILES` list. It deliberately does NOT copy `profiles/`, `profiles.json` or
`.api-token`, because those are the data and secrets of the development machine.

Try it without packaging (uses the `node` on PATH and the repo in place):

```bash
npm run desktop:dev
```

To change the icon, edit `make-icon.mjs` (drawn with zlib, no external library) and then run:

```bash
node desktop/make-icon.mjs && npx tauri icon desktop/icon-source.png -o desktop/src-tauri/icons
```

## Releases

`.github/workflows/release.yml` runs on every push to `main`. When `package.json` carries a version with no tag yet,
it runs the unit tests, builds all installers and publishes release `v<version>` with `SHA256SUMS`, its notes taken from that version's
section of `CHANGELOG.md`; otherwise it stops after reading the version. Run by hand (workflow_dispatch) it builds the
installers as artifacts. How to cut a release is in `CONTRIBUTING.md`, section Releases. `prepare.mjs` copies the
version into `tauri.conf.json` before a build. Signing turns on by itself when these repository secrets exist. The project has no
Apple Developer ID and does not plan to get one, so its own macOS releases are unsigned; the `APPLE_*` secrets are only
for a fork that has one:

| Secret | For |
|---|---|
| `APPLE_CERTIFICATE` (base64 `.p12`), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` | Signing the macOS app (Developer ID Application) |
| `APPLE_ID`, `APPLE_PASSWORD` (app-specific password), `APPLE_TEAM_ID` | Notarizing it |
| `WINDOWS_CERTIFICATE` (base64 `.pfx`), `WINDOWS_CERTIFICATE_PASSWORD` | Authenticode-signing the `.msi` and setup `.exe` |

## Not done yet

- **The macOS app is not signed or notarized, by decision.** Gatekeeper blocks the first launch: the user opens the app
  once, then clicks **Open Anyway** under System Settings → Privacy & Security, or runs
  `xattr -dr com.apple.quarantine /Applications/Outis.app` when macOS calls it damaged (steps in the README, section
  Desktop app). The Windows installers are unsigned until the Windows secrets are set, and SmartScreen warns.
- **Only the macOS build has been run.** The Windows and Linux builds come from the release workflow and have not been
  launched on a real machine yet. macOS builds are Apple Silicon only; an Intel build needs its own runner.
- **No auto-update.**
- `desktop/payload` and `desktop/src-tauri/binaries` are build outputs, do not commit them;
  the Node binary alone is 140 MB.
