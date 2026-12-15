# Outis technical guide

For developers and anyone who runs Outis from source, scripts it or wants to know how it works. To install the app and
use it, the [README](../README.md) is enough.

Contents: [Features](#features) · [How it works](#how-it-works) · [Requirements](#requirements) ·
[Run from source](#run-from-source) · [Use with an AI app (MCP)](#use-with-an-ai-app-mcp) ·
[Desktop app](#desktop-app) · [Configuration](#configuration) · [External engines](#external-engines) ·
[Local API](#local-api) · [MCP tools](#mcp-tools) · [Workflows](#workflows) · [Credentials](#credentials) ·
[Limitations](#limitations) · [Development](#development)

> **Status: 1.0.** Outis runs on macOS, Windows and Linux. macOS is used day to day and checked end to end
> with a real browser; CI runs the whole unit suite on all three systems and the real-browser end-to-end suites on
> Windows and Linux. The macOS app is not signed or notarized and will stay that way (the project has no Apple Developer
> ID), so you allow it yourself the first time you open it (see [Desktop app](#desktop-app)); the Windows installers are
> unsigned until a code-signing certificate is set. Versions follow [Semantic Versioning](https://semver.org/): a
> breaking API change raises the major version.

## Features

- **Isolated profiles.** One Chrome process per profile, each with its own user-data directory, cookies, timezone,
  language and proxy. Its name is free text and can be changed at any time, even while it runs. Profiles can be cloned
  copy-on-write (APFS) and compressed to a few hundred KB when closed.
- **Patched engine, fetched for you.** On first launch Outis downloads a pinned build of
  [fingerprint-chromium](https://github.com/adryfish/fingerprint-chromium) (about 140 MB, sha256-checked) into the
  data folder. It is the default engine, so each profile gets its own device-fingerprint seed.
- **Bring your own browser.** A profile can instead run on another Chromium-based browser you installed yourself
  (CloakBrowser, for example): register its executable and flags under Engines, pick it when creating the profile, and
  Outis launches it with the profile's proxy and drives it like any other. Outis does not install, update or vouch for
  such an engine (see [External engines](#external-engines)).
- **Temporary profiles.** Throwaway identities for one-off tasks: fresh data, random window size and fingerprint seed,
  deleted the moment they are stopped.
- **Per-profile proxies.** A small Rust forwarder gives each profile a local SOCKS5 port and chains it to an
  authenticated SOCKS5 or HTTP upstream. It fails closed and lets the proxy resolve DNS; with the launcher's WebRTC
  policy, no WebRTC or DNS leaks were measured.
  Proxies live in a shared store; passwords are write-only.
- **Low automation footprint.** A minimal CDP client that never calls `Runtime.enable`, keeps
  `navigator.webdriver === false`, and sends real `Input.*` mouse and keyboard events (`isTrusted = true`) with
  human-like timing: Bezier paths timed by Fitts' law, log-normal typing rhythm, wheel scrolling.
- **MCP server for AI agents.** 33 `outis_*` tools: accessibility snapshots with `[ref=N]` handles, a clean
  Markdown reader for long pages, screenshots, clicks, typing, iframes (including cross-site), tabs, uploads,
  drag and drop.
- **Record once, replay forever.** Workflows record elements by `{ role, name, nth }` instead of brittle selectors
  and replay without calling a model. 42 operations, including conditions, loops, CSV/Excel input and HTTP calls
  routed through the profile's proxy.
- **Credential vault with TOTP.** Envelope-encrypted, key in the OS keystore or behind a vault password. Agents type
  `secret="facebook.password"` and never see the value; secrets are only typed on the origins you allow, and
  `ensureLogin` re-authenticates expired sessions.
- **Local API and UI.** A token-protected HTTP API on `127.0.0.1` with a live (SSE) launcher UI in Vietnamese and
  English, plus a Tauri desktop shell for macOS, Windows and Linux.
- **Few dependencies.** The launcher, forwarder and Local API use only the Node.js and Rust standard libraries;
  only the MCP server depends on `@modelcontextprotocol/server` and `zod`.

## How it works

```text
 AI agent / MCP client ─stdio─▶ mcp.mjs ──HTTP──▶ api.mjs (Local API, 127.0.0.1:7777) ◀── UI / desktop app
                                   │                 │
                                   │ CDP             ├─ launcher.mjs ── Chrome (one process per profile)
                                   ▼                 │                     │ SOCKS5 (127.0.0.1)
                              browser.mjs            └─ forwarder (Rust) ──┴──▶ upstream proxy
                              workflow.mjs
```

The Local API owns all state; the MCP server is a thin client that starts an embedded API if none is running.
Architecture decisions and the measurements behind them are recorded in
[engineering-notes.md](engineering-notes.md).

## Requirements

| | |
|---|---|
| OS | macOS 11+, Windows 10/11, Linux (Ubuntu 22.04+ or similar) |
| Browser | None to install: Outis downloads fingerprint-chromium itself (or set `FP_CHROMIUM_BIN` to your own build). Profiles cannot open until it is in |
| Network on first launch | About 140 MB from `github.com` to download fingerprint-chromium (skip with `OUTIS_FP_AUTO_INSTALL=0`) |
| tar | Built into macOS and Windows 10+; any `tar` on Linux. `zstd` is optional (smaller archives of idle profiles) |
| Node.js | 22 or newer |
| Rust | stable toolchain, to build the proxy forwarder (and the desktop app) |

## Run from source

```bash
git clone https://github.com/zack-the-worker/outis.git
cd outis
npm install
npm run ui:build
(cd forwarder && cargo build --release)
```

On Windows, run these in Git Bash, or replace the last line with `cd forwarder; cargo build --release; cd ..` in
PowerShell.

Start the Local API with the web UI, then open <http://127.0.0.1:7777/>:

```bash
npm run ui
```

On first run the server writes a random API token to `.api-token` (mode 600) and starts downloading
fingerprint-chromium into `engines/` in the background; a banner above the profile list shows the progress. Profiles
open once it finishes. Use the token to call the API directly:

```bash
curl -s -H "Authorization: Bearer $(cat .api-token)" http://127.0.0.1:7777/profiles
```

```bash
curl -s -X POST -H "Authorization: Bearer $(cat .api-token)" http://127.0.0.1:7777/profiles/p1/start
```

`start` returns the profile's CDP endpoint in `session.wsUrl`, so Playwright or Puppeteer can attach to it too
(note that those libraries usually enable `Runtime`, which pages can detect).

## Use with an AI app (MCP)

The quickest way is the **Install MCP & Skill** button in the launcher sidebar, above the theme switch (it reads **MCP &
Skill** once that is done). Until an AI app on the machine has both, a banner above the page says so and the button is
highlighted. The reminder goes away when one app has the MCP entry and the skill, or when an AI app connected by hand
has called Outis: the MCP server marks its requests with `x-outis-client: mcp`, and the Local API remembers the first one in
the empty file `.mcp-seen`. For each app you pick
it writes an `outis` entry into the app's MCP config file, leaving every other entry alone, and copies the
[Outis skill](../.agents/skills/outis/SKILL.md) into the folder where that app reads user-level skills. The skill ships
inside the app, so nothing has to be cloned:

| App | MCP config file it writes | Skill folder it writes |
|---|---|---|
| Claude Desktop | `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`) | none: **Download skill (.zip)**, then upload it under Skills in Claude's Settings |
| Claude Code | `~/.claude.json` (user scope) | `~/.claude/skills/outis` |
| Codex (OpenAI / ChatGPT) | `~/.codex/config.toml` (`CODEX_HOME` if set) | `~/.agents/skills/outis` |
| Gemini CLI | `~/.gemini/settings.json` | `~/.gemini/skills/outis` |
| Cursor | `~/.cursor/mcp.json` | `~/.cursor/skills/outis` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `~/.codeium/windsurf/skills/outis` |
| VS Code (Copilot) | `mcp.json` in the VS Code user folder | `~/.copilot/skills/outis` |
| LM Studio | `~/.lmstudio/mcp.json` | none (no skill support) |

The skill is copied, not linked, so it survives the app moving; after updating Outis the row shows **Needs update**
until you press Update. Remove deletes the MCP entry and the skill copy (a symlink there is unlinked, its target kept).
For any other app (Cline, Zed, Orca...) the button copies a prompt to paste into that app's chat: it gives the
command, args, env and the bundled skill folder, and asks the app's own AI to add `outis` to its MCP config, keeping
every other entry, and to install the skill if the app supports skills. The ChatGPT app itself only connects
to remote MCP servers over HTTPS, so use Outis from ChatGPT through Codex. A config file that is not plain JSON (for
example one with comments) is never overwritten: the button reports it, offers the snippet instead and still lets you
**Install skill** on its own. Restart the AI
app after installing. The written entry holds no token, only `OUTIS_DATA_DIR`; the MCP server reads `.api-token` from
there and finds the running Local API through the `.api-port` file that `src/api/api.mjs` writes on start.

By hand, for Claude Code:

```bash
claude mcp add outis -- node /absolute/path/to/outis/mcp.mjs
```

Other MCP clients: `command: "node"`, `args: ["/absolute/path/to/outis/mcp.mjs"]`. The server reads the token from
`.api-token`, or from `OUTIS_API_TOKEN`; it looks for the API at `OUTIS_API_URL`, then `PORT`, then the port in
`.api-port`, then `7777`. Tools that take `profile` accept it empty: the call then uses the MCP session's temporary
profile, opened on demand.

The [Outis skill](../.agents/skills/outis/SKILL.md) teaches the model how to use the tools well. It follows the open
Agent Skills format (a `SKILL.md` plus references), so any agent that loads skills can use it. From a clone you can
symlink `.agents/skills/outis` into the skills folder your agent reads instead of using the button (the button treats
an up-to-date symlink as installed). For Claude Code:

```bash
ln -s "$(pwd)/.agents/skills/outis" ~/.claude/skills/outis
```

## Desktop app

The Tauri shell bundles Node and the forwarder and stores data in the OS's app-data folder
(`~/Library/Application Support/io.github.zack-the-worker.outis`, `%APPDATA%\io.github.zack-the-worker.outis`, `~/.local/share/io.github.zack-the-worker.outis`).
Build it on the OS you target; steps are in [desktop/README.md](../desktop/README.md):

```bash
npm run desktop:prepare && npm run desktop:build
```

Ready-made installers are on the [Releases](https://github.com/zack-the-worker/outis/releases) page. A merge into
`main` that raises the version in `package.json` runs `.github/workflows/release.yml`, which tests it, builds `.dmg` (macOS
arm64), `.msi` and setup `.exe` (Windows x64), `.deb`, `.rpm` and `.AppImage` (Linux x64) and publishes release
`v<version>` with `SHA256SUMS`, taking the notes from `CHANGELOG.md`. The running version shows next to the name in the
sidebar and at `GET /version`.

**Opening the macOS app the first time.** The app is not signed with an Apple Developer ID or notarized, so Gatekeeper
blocks the first launch. Check the `.dmg` first: `shasum -a 256 <file>.dmg` must print the same hash as its line in
`SHA256SUMS`. Then drag Outis to Applications and open it once; then go to
**System Settings → Privacy & Security** and click **Open Anyway** next to the message about Outis. If macOS instead says
the app "is damaged and can't be opened", remove the quarantine flag the browser put on it, then open it again:

```bash
xattr -dr com.apple.quarantine /Applications/Outis.app
```

## Configuration

Profile settings (`proxy` or `proxyId`, `timezone`, `locale`, the `fp*` device settings, `compress`, `reopenLast`,
`headless`, `name`) are set through the UI or the API and stored in `profiles.json`. `timezone` and `locale` accept `auto`, which
matches the proxy's exit IP. `reopenLast` (default `true`) starts the profile on the last web page it had open instead
of a blank tab; turning it off also forgets the remembered URL.

A profile has an **id** and a **name**. The id is the data folder name, an argument on Chrome's command line, the key of
its credential bindings and the source of its default fingerprint seed, so it takes only letters, digits, `_`, `.` and
`-` and never changes. The name is what the UI shows: 1 to 64 characters on one line, spaces and accents included,
unique regardless of case. Creating a profile from a name with other characters derives the id from it (`Shop US 01`
becomes `shop-us-01`). Renaming (`PATCH /profiles/:id {"name": "…"}`, or **Rename** in the profile's menu) changes only
the name, so logins, fingerprint, proxy and credentials stay, and it works while the profile runs; `null` goes back to
the id. The API and the MCP tools address a profile by its id.

`headless` (default `false`) opens the profile with no window, to be driven through MCP or the Local API; a single
launch can override it (`POST /profiles/:id/start {"headless": true}`, or `headless` on `outis_start_profile`).
Headless Chromium normally gives itself away with an 800x600 screen. Outis passes the machine's real screen
(`--screen-info`, read from macOS; 1920x1080 elsewhere). Measured on macOS: the User-Agent, client hints, WebGL,
plugins, permissions and the Fingerprint.com visitor ID are the same headless as with a window.
A headless run that hits a checkpoint, captcha or 2FA can be handed to a person: **Open with a window** in the
profile's menu, `POST /profiles/:id/start {"headless": false, "reopen": true}`, or `reopen` on
`outis_start_profile` closes it and opens it again with a window on the page it showed last. Cookies and logins are kept;
other tabs, and anything typed but not submitted, are lost. A temporary profile cannot be reopened, because closing deletes it.

A profile runs fingerprint-chromium unless it names an external engine (`engine`, chosen when it is created and fixed
after; see [External engines](#external-engines)). Its data lives in `profiles/<engine>/<id>`. On
fingerprint-chromium the device a site sees comes from these settings (under Advanced in the profile form):

| Setting | Engine switch | Unset |
|---|---|---|
| `fpPlatform` (`macos`, `windows`, `linux`) | `--fingerprint-platform` | the host OS |
| `fpSeed` | `--fingerprint` | derived from the profile id |
| `fpPlatformVersion` (`"15.2.0"`) | `--fingerprint-platform-version` | picked by the seed |
| `fpCpuCores` (1-128) | `--fingerprint-hardware-concurrency` | picked by the seed |
| `fpBrand` (`Chrome`, `Edge`) | `--fingerprint-brand` | `Chrome` |
| `fpKeepReal` (`["audio", "gpu"]`) | `--disable-spoofing` | both spoofed |

Memory (`navigator.deviceMemory`) and the GPU model have no switch: the seed picks them. Settings that describe a
device that cannot exist are refused when saved and at launch: the real GPU under another OS, or an OS version that OS
never reports or Chrome 148 does not run on (macOS goes from 15 to 26 and starts at 12, Windows reports `<major>.0.0`
and starts at 10). Settings that work but are easy to spot (an OS
other than the machine's, a fixed timezone or language behind a proxy) come back in `fpWarnings` and show in the
profile drawer. Changing the device of a profile that already holds data asks first, because sites that know its
logged-in accounts see them move to another device; "New fingerprint" deletes the data by default for the same reason. The engine also takes Opera,
Vivaldi and Chromium as brands and a brand version, but they gave pages a User-Agent that contradicts the client hints,
so Outis does not offer them. "New fingerprint" in the profile drawer (`POST /profiles/:id/reset-fingerprint
{"clearData": true|false}`) gives a closed profile a new seed and clears the other `fp*` settings; with `clearData` it
also deletes cookies, logins and history. The new seed is always in another memory group, because that is what
Fingerprint.com's visitor ID followed. The pinned builds are 148 on macOS (the last one the project ships for
macOS) and 150 on Linux/Windows x86_64; on other platforms profiles need `FP_CHROMIUM_BIN`.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `7777` | Local API port |
| `OUTIS_DATA_DIR` | repo root | Where profiles, stores and the token live |
| `OUTIS_API_URL`, `OUTIS_API_TOKEN` | — | Where the MCP server finds the Local API (default: the port in `.api-port`, else `7777`) |
| `OUTIS_MAX_PROFILES` | `8` | Hard cap on concurrently running profiles |
| `OUTIS_PROFILE_RAM_MB` | `1024` | RAM budget per profile used by the launch guard |
| `OUTIS_LAUNCH_GAP_MS` | `1200` | Minimum gap between two Chrome launches |
| `OUTIS_MAX_CONNS` | `256` | Concurrent connection cap in the forwarder |
| `OUTIS_VAULT_KEY` | — | 32-byte hex vault key (alternative to a vault password) |
| `OUTIS_LOGIN_MAX_PER_DAY` | `2` | Automatic re-logins per credential binding per day |
| `OUTIS_HTTP_LOCAL` | off | Let the workflow `http` op reach loopback addresses |
| `OUTIS_TYPO_RATE` | `0` | Probability of a corrected typo per keystroke |
| `FP_CHROMIUM_BIN` | — | Path to your own [fingerprint-chromium](https://github.com/adryfish/fingerprint-chromium) binary; when set, nothing is downloaded |
| `OUTIS_FP_AUTO_INSTALL` | on | `0` stops the first-launch download; the banner then offers a Download button |

## External engines

Outis can launch a Chromium-based browser that **you** downloaded and installed, such as CloakBrowser. Outis takes no
responsibility for it: it does not download, update, check or license it, and it does not vouch for its fingerprint or
leak protection. You follow its license. The **Add engine** form links to the
[CloakBrowser](https://github.com/CloakHQ/CloakBrowser) and [ShardBrowser](https://github.com/ProxyShard/ShardBrowser)
repositories. Register it under **Engines** in the UI or with `POST /engines`:

```json
{
  "id": "cloak",
  "label": "CloakBrowser",
  "bin": "/Applications/CloakBrowser.app/Contents/MacOS/CloakBrowser",
  "args": ["--fingerprint={seed}", "--fingerprint-platform={platform}", "--timezone={timezone}"],
  "platforms": ["macos", "windows"]
}
```

The record is kept in `<data>/engines.json`. `bin` is the absolute path to the executable (inside a macOS `.app`, the
file under `Contents/MacOS`). `args` are flags with placeholders that take each profile's settings: `{seed}` (`fpSeed`),
`{platform}` (`fpPlatform`), `{platformVersion}`, `{cpuCores}`, `{timezone}`, `{locale}`; a flag whose placeholder has no
value is left out. The flag names above are only an example: use the ones your engine documents. A profile on the
engine can set only the `fp*` fields its flags have a placeholder for, and only the listed platforms. Outis always sets
the user-data directory, the proxy, the WebRTC policy and remote debugging itself, so those flags are refused, and so
are the flags that make Chromium start another program (`--renderer-cmd-prefix`, `--gpu-launcher`,
`--browser-subprocess-path`...). There is
no field for environment variables: keep a license key in the engine's own settings, never in `args`, which every
program on the machine can read. Read the engine's license before pointing Outis at it: CloakBrowser's, for example,
restricts giving third parties control of the browser, which matters if the Local API or MCP server is reachable by
anyone but you. An engine cannot be removed while profiles run on it, and a profile cannot move to
another engine; a clone runs on its template's engine. Headless mode, cookie-key migration and the device checks are
built for fingerprint-chromium and may not behave the same on another engine.

## Local API

All requests need `Authorization: Bearer <token>`, a `127.0.0.1`/`localhost` Host header and JSON bodies; the server
sends no CORS headers. The full route list with parameters is at the top of [`src/api/api.mjs`](../src/api/api.mjs) and in
[`.agents/skills/outis/references/local-api.md`](../.agents/skills/outis/references/local-api.md).

| Area | Routes |
|---|---|
| Profiles | `GET/POST /profiles`, `GET/PATCH/DELETE /profiles/:id`, `POST /profiles/:id/{start,stop,netcheck,freeze,unfreeze,reset-fingerprint}`, `GET /profiles/:id/downloads` |
| Temporary profiles | `POST /temp-profiles` |
| Engines | `GET/POST /engines`, `PATCH/DELETE /engines/:id`, `POST /engines/fingerprint-chromium/install` (progress and changes arrive as `engines` events on `/events`) |
| Live state | `GET /events` (Server-Sent Events) |
| Version | `GET /version` (`{ version }` of the running app) |
| Proxies | `GET/POST /proxies`, `GET/PATCH/DELETE /proxies/:id`, `POST /proxies/:id/test` |
| Workflows | `GET /workflows`, `GET/PUT/DELETE /workflows/:name`, `POST /profiles/:id/workflows/:name/run` |
| Vault | `GET /vault`, `POST /vault/{setup,unlock,lock,password,remove-password,mode,autolock,export,import}` |
| Credentials | `GET/POST /credentials`, `GET/PATCH/DELETE /credentials/:id`, `GET /credentials/:id/totp`, `POST /credentials/:id/reveal`, binding status routes, `POST /totp/preview` |
| MCP & skill install | `GET /mcp-clients` (`seen`: an AI app has called Outis), `POST /mcp-clients/:id/{install,skill}`, `GET /mcp-clients/:id/skill-zip`, `DELETE /mcp-clients/:id` |

## MCP tools

| Tool | Purpose |
|---|---|
| `outis_list_profiles`, `outis_start_profile`, `outis_stop_profile` | List, open and close profiles (no `profile` = temporary profile, optionally on an external `engine`) |
| `outis_navigate` | Open an http/https URL and return a snapshot |
| `outis_snapshot` | Accessibility tree with `[ref=N]` handles, for acting on the page |
| `outis_read_page` | Clean Markdown of the main content, paginated, for reading |
| `outis_screenshot` | Viewport, full page or a single element, as a compact JPEG |
| `outis_click`, `outis_type`, `outis_press_key` | Click a ref or x/y coordinates, type (supports `secret` for vault values and `param` when recording), press a key or a shortcut with modifiers |
| `outis_mouse` | Press, move and release the mouse at viewport coordinates (sliders, canvas drawing) |
| `outis_scroll`, `outis_hover`, `outis_drag` | Wheel scrolling, hover, drag and drop with real mouse events |
| `outis_select`, `outis_check`, `outis_upload` | Dropdowns, checkboxes, file inputs |
| `outis_run_script` | Evaluate a JS expression in the page, for values the accessibility tree does not expose |
| `outis_go_back`, `outis_tabs`, `outis_wait` | History; tabs (select or wait for a popup by URL); waiting for a time, a text to appear or vanish, or a URL change |
| `outis_network` | List the page's XHR/fetch responses and read a JSON body |
| `outis_downloads` | List the profile's downloaded files, optionally waiting for a download to finish |
| `outis_credential_status` | Report the login state the agent observed for a credential |
| `outis_record_start`, `outis_record_save`, `outis_record_cancel` | Record a task once as a parameterised workflow |
| `outis_workflow_list`, `outis_workflow_show`, `outis_workflow_run` | Find and replay saved workflows |
| `outis_workflow_save`, `outis_workflow_delete`, `outis_workflow_ops` | Write workflows by hand; reference of all 42 ops |

Page content is untrusted data. Tool descriptions remind the model of that, but it is not a security boundary: let
agents use profiles that do not hold accounts you care about.

A profile tab never shows the Outis Local API to an agent, because the UI page embeds the API token. `outis_navigate`
refuses the API's address (any loopback host on the API port), and every tool that reads or acts on a page, workflow
steps included, refuses a tab that a page redirected there; the agent can only go back, navigate away or close it.
Sites on other localhost ports work as usual.

## Workflows

A workflow is a JSON list of steps saved in `workflows/<name>.json`. Recorded elements are found again by role,
accessible name and position, with progressively looser matching that stops instead of guessing when more than one
element matches. `{{param}}` placeholders are filled at run time, `{{out.name}}` reuses extracted values, and
`{{cred.service.field}}` types vault secrets. A run stops at the first failing step and returns the step number,
the error, data extracted so far and a page snapshot. `workflows/api-fill-form.json` is an example that runs
against the local demo shop (`npm run shop`).

Files a workflow produces stay inside the data folder and are named by bare file names only: `writeData` writes
CSV/TSV/XLSX/JSON/JSONL/TXT into `exports/` (CSV cells that would start a formula are neutralised), while browser
downloads and `http` with `saveTo` land in the profile's download folder (`downloads/<id>/`, or inside the temporary
profile's folder so they are deleted with it). `waitDownload` and `waitResponse` wait for a new file or a new
XHR/fetch response and hand its path or JSON body to the next steps.

## Credentials

Accounts (username, password, TOTP secret, custom fields such as API keys) are stored encrypted and bound to
profiles many-to-many. Secrets go in and never come out through the API, logs or workflow results; they are only
typed into profiles bound to the credential and only on its allowed origins. Every use is written to an audit log
without the value. The design and threat model are in [credentials.md](credentials.md).

## Limitations

- **fingerprint-chromium is the only engine Outis manages.** An external engine runs as you configured it, untested by
  Outis. Stock Chrome was removed: it shows the real device to every site. A
  profile created while Outis still offered it kept its data in `profiles/<name>`, which fingerprint-chromium does not
  read, so it opens with no cookies or logins; the old folder is left on disk for you to delete.
- **One machine gives only a few visitor IDs.** Measured on macOS with fingerprint-chromium 148: Fingerprint.com's visitor
  ID followed the `deviceMemory` the seed picks (8, 16 or 32 GB), and nothing else the seed changes (CPU cores, WebGL
  renderer, OS version, audio), nor the IP, timezone or language. So profiles on one Mac fall into about three visitor
  IDs, whatever their proxies. Canvas spoofing is turned off, because it made canvas `measureText()` return a width of
  about 0, which no real browser does. The Linux and Windows builds run in CI, but their fingerprints have not been
  measured, and no further fingerprint measuring is planned.
- The macOS app is not signed or notarized and will not be: you allow it once yourself (see [Desktop app](#desktop-app)).
  Windows installers are unsigned until a code-signing certificate is set, so SmartScreen warns on first launch. macOS
  builds are Apple Silicon only; there is no auto-update.
- Per-OS differences: **Freeze** needs SIGSTOP, so it exists on macOS and Linux only (the button is hidden on Windows).
  On Windows the process list gives RAM but no CPU %. On Linux without a Secret Service
  (GNOME Keyring, KWallet), Chrome encrypts cookies with a fixed key; see [credentials.md](credentials.md).
- One Local API server per data folder: a second one on the same `OUTIS_DATA_DIR` refuses to start.
- The CDP port and the forwarder's local SOCKS5 ports have no authentication: any process running as your user can
  connect to them while a profile is open.
- Humanized input passes the bot checks we measured, but has not been proven against session-level behavioural
  classifiers.

The full list of known issues is at the end of [engineering-notes.md](engineering-notes.md).

## Development

```bash
npm test                # all unit tests, no browser needed (the forwarder test needs the release build)
npm run test:coverage   # same tests plus the coverage floor that CI enforces
npm run dev             # Local API + UI, restarts on *.mjs changes
npm run secrets         # Betterleaks secret scan of the whole git history, same as CI
npm run hooks:install   # once per clone: the pre-commit hook that blocks committed secrets
npm run release:bump -- 1.1.0  # set a new version everywhere; merging it into main publishes the release
```

End-to-end suites drive a real Chrome against the local demo shop: start `npm run shop`, then run
`npm run e2e:workflow`, `npm run e2e:ops`, `npm run e2e:login` or `npm run e2e:tools` (the MCP tools end to end; the
`e2e:*` scripts need a POSIX shell, Git Bash on Windows). Tests never touch real data; they run with
`OUTIS_DATA_DIR` pointing to a temporary directory. CI runs the ops, workflow, login and tools suites on Linux and
Windows, after `node scripts/install-engine.mjs` installs the pinned engine into the data folder.

Project layout: one folder per feature under `src/`. A feature folder holds its logic, its Local API routes
(`routes.mjs`), its MCP tools (`tools.mjs`) and its tests next to each file; `src/api/` and `src/mcp/` only assemble them.

| Path | |
|---|---|
| `src/profile/` | Profile lifecycle: `launcher.mjs` opens and closes profiles; `config.mjs` (profiles.json, `normalizeConf`), `storage.mjs` (create, delete, archive), `temp.mjs`, `forwarder.mjs` (proxy routes, geo), `limits.mjs`, `adopt.mjs` (crash recovery), `cdp.mjs`, `shrink.mjs`, `lasturl.mjs`, `headless.mjs` |
| `src/engine/` | Downloading and verifying fingerprint-chromium; the external engine store (`engines.json`) |
| `src/browser/` | CDP page driver for the agent: `browser.mjs` plus `page`, `tabs`, `pointer`, `keyboard`, `dom`, `network` methods; `humanize.mjs`, `snapshot.mjs`, `reader.mjs` (Markdown reader) |
| `src/workflow/` | Workflow engine: `workflow.mjs` (replay), `validate.mjs` (op table), `match.mjs`, `params.mjs`, `store.mjs`, `recorder.mjs`; data ops in `data.mjs`, `table-read.mjs`, `table-write.mjs`, `httprequest.mjs` |
| `src/credential/` | Credential vault, login state, TOTP |
| `src/proxy/` | Proxy store, network-leak check |
| `src/api/` | Local API and UI server (`api.mjs` holds the table of every route) |
| `src/mcp/` | MCP server (`mcp.mjs`, `session.mjs`), installer into AI apps (`mcpinstall.mjs`, the "MCP & Skill" button) |
| `src/shared/` | Everything that differs between macOS, Windows and Linux; archive encryption |
| `forwarder/` | Rust SOCKS5 forwarder |
| `ui/`, `desktop/` | Launcher UI (Tailwind CSS v4, views in `ui/lib/app/`); Tauri desktop shell |
| `e2e/` | Demo shop and end-to-end suites |
| `scripts/`, `test/` | Manual bot-detection and Google block checks, dev server; repo-wide tests (English only, skill, test registry) |

See [CONTRIBUTING.md](../CONTRIBUTING.md) before opening a pull request.
