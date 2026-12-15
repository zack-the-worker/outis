# Outis: engineering notes

> Internal document: design decisions, measurements and lessons learned while building Outis, kept so contributors
> understand *why* the code is written the way it is. The user guide is in [README.md](../README.md) /
> [README.vi.md](../README.vi.md). Dates and figures are as of the time they were measured; they do not update
> themselves when the code changes.

## Goals

- Each profile is its own browser identity, not linkable to another profile on the same machine.
- Profiles on disk should be as small as possible.
- Run many profiles at the same time with high performance.
- Controllable by automation and AI agents without being detected as a bot.

## Decisions made

| Question | Decision | Reason |
|---|---|---|
| Fork Chromium ourselves? | No. Use an already-patched open-source engine and write our own launcher around it | Forking Chromium takes a whole team: builds of hundreds of GB, a rebase every 4 weeks |
| Chromium or Camoufox? | Chromium as the main engine | It has CDP, so most automation/agent tools work; a Chrome fingerprint blends into the crowd; Camoufox was abandoned for about a year, and the 2026 release is still "highly experimental" |
| Which patched Chromium? | Try fingerprint-chromium first | Source is available to build ourselves, and the fingerprint is configured by flags from a seed. CloakBrowser is newer but a closed binary with its own license |
| Engine used right now | fingerprint-chromium, downloaded by Outis on first launch into `<data>/engines/`; Chrome.app stays as the fallback and for profiles that ask for it | The engine was shelved while the development machine could not install outside software. Downloading it into the data folder needs no installer and no admin rights; see "Downloading the patched engine" |
| How the engine gets onto the machine | Pin one build per OS (exact URL, size, sha256) in `src/engine/engines.mjs`, hash while downloading, unpack with the OS's own tar/hdiutil | A binary from an individual holds every cookie and account, so it must never be "latest": a replaced release asset is refused instead of run. No new dependency |
| Engine architecture | The launcher keeps an engine adapter layer (`ENGINE` in `src/profile/config.mjs`) | So we can switch to CloakBrowser or add Camoufox without a rewrite. Per-profile choice of a user-installed external engine (CloakBrowser, ShardBrowser...) is built on it: see [multi-engine.md](multi-engine.md). Outis launches such an engine but does not manage it |
| Process model | One engine process per profile | Fingerprint and proxy are configured per process; merging them with BrowserContexts would make profiles share a fingerprint |
| Automation library | Call CDP ourselves, minimally; no need for patchright yet | Measured: not enabling `Runtime.enable` is enough to avoid being detected as a bot |
| Proxy forwarder | Rust, std only, one process for all profiles, controlled over stdin | Chrome does not support auth for SOCKS5; it opens no admin port; closing stdin makes the forwarder exit by itself. This machine has no Go |
| Local API | HTTP on 127.0.0.1, Bearer token, plain Node with no libraries | Whoever can call the API controls every profile, so a token is mandatory, the Host is checked, only JSON is accepted, and no CORS is returned |
| CDP port or `--remote-debugging-pipe` | Keep the TCP port on 127.0.0.1 | Measured on Chrome 158: pipe mode makes `navigator.webdriver` `true` |
| MCP server | The official SDK `@modelcontextprotocol/server` v2 and `zod`, stdio transport, plain JavaScript with no build step | Do not rewrite the protocol ourselves; the launcher, forwarder and Local API still have no external dependencies |
| What the agent reads pages with | A text accessibility snapshot, with actionable elements carrying `[ref=N]` | Cheaper in tokens than screenshots and the model does not need to look at images |
| What the agent acts with | CDP mouse and key events (`Input.*`), no script injected into the page | The page receives `isTrusted = true` events; `Runtime.enable` is not enabled |
| Profile cleanup | A denylist of rebuildable caches; a whitelist is only at the survey stage | Safer while we do not know all the files of Chrome 158. `shouldKeep()` keeps everything it cannot classify |
| Where a compressed profile's archive goes | A `profiles/<name>.tar.zst` file next to the directory, not inside its own directory | `listProfileNames()` only accepts directories, so this file is not counted as a profile; the directory is deleted only after compression finishes, so if it dies midway the directory is intact and the next open still uses it |

Decided: Outis is released under MIT. An engine with its own license (the CloakBrowser binary) therefore may not be bundled with the repo; users install it themselves if needed.

## Which layers "stealth" consists of

| Layer | What gets inspected | Who handles it | Status |
|---|---|---|---|
| Device fingerprint | Canvas, WebGL, audio, fonts, UA-CH | C++ patches in the engine | Partly. Measured on macOS: the seed gives about three Fingerprint.com visitor IDs per machine (through `deviceMemory`); canvas spoofing is off because it broke `measureText()` |
| Automation traces | `navigator.webdriver`, CDP leaks | Launcher | Passes on stock Chrome |
| Network | IP, timezone mismatching the IP, WebRTC/DNS leaks | Launcher and proxy forwarder | Tried with a real HTTP proxy: WebRTC and DNS leaks gone |
| Behavior | Mouse, typing rhythm, action speed | The humanize layer in `src/browser/humanize.mjs` | A basic layer exists; the event sequences have the right shape but are not proven to pass any behavior classifier |
| Profile age | A blank profile, no cookies | A persistent profile | Built in thanks to `user-data-dir` |

## What has been built

- `src/profile/launcher.mjs`: opens one profile with a selectable engine and returns the CDP endpoint; cleans caches on close. Its siblings in `src/profile/` hold the configuration (`config.mjs`), profiles on disk (`storage.mjs`), temp profiles, the forwarder, launch limits, crash adoption and the minimal CDP client (`cdp.mjs`); `launcher.mjs` re-exports them all. No external dependencies, needs Node 22 or later (26 in use).
- `scripts/check.mjs`: opens a profile, walks through the check sites, and saves text and screenshots into `out/<engine>/<profile>/`.

- `forwarder/` (Rust): one auth-less SOCKS5 port per profile on 127.0.0.1, chained to an upstream SOCKS5 or HTTP CONNECT proxy with auth. Always fails closed, forwards the domain name unchanged for the upstream to resolve, rejects UDP ASSOCIATE. It has a cap on simultaneous connections (`OUTIS_MAX_CONNS`, default 256): at the cap it refuses immediately and records it in the route's stats, instead of slowly eating all the machine's file descriptors. Binary is 415 KB.
- The launcher accepts `proxy`, `timezone`, `locale` per profile, set via parameters or the `profiles.json` file. `timezone` and `locale` accept `auto`: ask ipinfo.io through that same proxy and set from the exit IP.
- `src/proxy/netcheck.mjs`: opens a profile, prints the exit IP, timezone, language and WebRTC candidates to audit the network layer.
- `scripts/gcheck.mjs`: opens several tabs in a row, one Google search per tab, and counts how many tabs land on a `/sorry/` page or hit reCAPTCHA. Use `node scripts/gcheck.mjs px 10`. It only means something when run exactly while being blocked; see the measurements below.

- `src/api/api.mjs`: the Local API to create, edit, list, open and close profiles; `start` returns the CDP endpoint. When the server stops (Ctrl+C) it closes every open profile. Tested with a fake launcher in `src/api/api.test.mjs`.
- **Credentials and TOTP** (`src/credential/vault.mjs`, `src/credential/credstate.mjs`, `src/credential/totp.mjs`, `src/shared/filecrypt.mjs`): an encrypted store of login accounts, assigned many-to-many to profiles; a workflow types with `{{cred.facebook.password}}`, an agent types with `outis_type secret="facebook.password"` without ever seeing the value, and the `ensureLogin` op logs back in by itself when a session expires. See the "Credentials" section below and [docs/credentials.md](credentials.md).

- `src/profile/shrink.mjs`: compress and unpack profiles (zstd, falling back to gzip), clone a profile with APFS copy-on-write clones, survey which files to keep and which to drop. The `DISPOSABLE` list now lives here, and `src/profile/launcher.mjs` reuses it.
- Compress/unpack is wired into the profile lifecycle: with the `compress` setting on, `stopProfile` compresses the directory into `profiles/<name>.tar.zst` (after cleaning caches) and then deletes the directory; `startProfile` sees an empty directory with an archive and unpacks it, deleting the archive only after unpacking finishes. The archive sits *next to* the directory so `listProfileNames()` (which only accepts directories) does not mistake it for a profile; the names of compressed profiles still appear in the list because the `.tar.*` suffix is read separately. Tested in `src/profile/launcher.test.mjs`.
- `createProfile(name, conf, { template })` creates a new profile by copy-on-write clone from an existing one, keeping `cloneProfile`'s defaults of `prune` and `resetIdentity`.
- `src/browser/browser.mjs`: controls an open browser through CDP for the agent: accessibility snapshot, click, type, keys, tabs, back, screenshot. The `Browser` class is split by concern (`page`, `tabs`, `pointer`, `keyboard`, `dom`, `network` in `src/browser/`), attached to its prototype. It only allows opening http/https URLs.
- **It reads iframes too.** `Accessibility.getFullAXTree` does not descend into any iframe by itself; measured on Chrome 158, including same-origin iframes. The two kinds have to be fetched by two routes: a same-process iframe means calling `getFullAXTree` again by `frameId`; a cross-site iframe (OOPIF) runs in its own process, is not in the parent page's `Page.getFrameTree` at all, and only shows up through `Target.attachedToTarget`, so auto-attach has to be enabled and the two lists merged. Each frame's content becomes its own block in the snapshot, with the URL in the heading and refs carrying an `f1-…` prefix because `backendDOMNodeId` only means something in the process that produced it. Clicking and typing into a frame still send events into the TAB's session, but the coordinates must add the position of the `<iframe>` element at each parent level, because coordinates measured inside a frame count from that frame's own corner. Tried on a real Chrome with both kinds, nested in one page: it clicks the right frame, types into the right field, and clicking one frame does not touch the other.
- **Screenshots when text is not enough.** `outis_screenshot` captures the viewport, the whole page, or just one element (any ref, including inside an iframe). JPEG, scaled down to at most 900px rather than full-size PNG: the image goes straight into the model's context. Measured: a 900×572 viewport costs 22 KB, a long 900×1283 full page costs 41 KB, a single 207×61 button costs 5 KB. Typing: a string that can be typed on a US keyboard sends real keys one by one with a lognormal rhythm; a string with characters outside the US keyboard (accented Vietnamese, CJK) is inserted in one go with `Input.insertText`, which still goes through Blink's editing path so `beforeinput`/`input` still fire and React and contenteditable both work. Tried on a real Chrome with both `<input>` and `contenteditable`.
- `e2e/shop.mjs`: a fake 6-screen shop for trying long workflows. Each failure mode is a flag on the URL (`slow`, `rename`, `gone`, `shuffle`, `twin`) so running it again any number of times gives exactly that result. `npm run shop` starts it, `npm run e2e:workflow` runs the 10 locator cases and `npm run e2e:ops` runs the 11 cases for the new op group, all with a real Chrome (kept apart from `npm test` because it needs Chrome and takes a few minutes). `OUTIS_PROFILE=px npm run e2e:proxy` proves the `http` op goes through the same IP as the tab; this needs a real, working proxy.
- `src/workflow/workflow.mjs`: records a sequence of actions and replays it without calling the model. The key point is **how elements are referred to**: the recording does not keep `[ref=N]` (that number changes on every page load) but keeps `{ role, name, nth }` read from the accessibility tree, and on replay looks it up again: an exact name match first, then case-insensitive, then containment (only when the name is at least 3 characters long, so it never clicks at random). A step with `{{param}}` is substituted at run time, and a missing parameter stops before anything is sent to the page. It stops where it fails and returns the step number, the error message, the data already extracted and the page snapshot, enough for the model to fix the recording instead of starting over. Stored in `workflows/<name>.json`.
- `src/mcp/mcp.mjs`: the MCP server (stdio) wrapping the Local API and `src/browser/browser.mjs`; each feature registers its own tools in `src/<feature>/tools.mjs` and they share the session state in `src/mcp/session.mjs`. If the Local API is not running, it starts an embedded one and closes the profiles when the client disconnects. Tested in `src/mcp/mcp.test.mjs`.
- `ui/`: the launcher UI, spatial style, derived from a single-file ChatGPT mockup. `src/theme.css` holds the dark/light tokens and maps them to Tailwind v4 with `@theme inline` (so `bg-card`, `text-ink-2` change with the theme by themselves, no `dark:` needed); `src/components.css` holds the class recipes for surfaces, the 5-level button, pills, fields; `lib/` has components as functions returning HTML, no framework. The rules are written in [ui/README.md](../ui/README.md).
- The UI runs on real data: creating, opening, closing, cloning and editing a profile's config all call the Local API. State comes back over the `GET /events` stream (Server-Sent Events): every change is pushed immediately, plus a 2-second tick for RAM/CPU because those two numbers change constantly so there is no "change" to catch. The browser's `EventSource` cannot send arbitrary headers so the client uses `fetch` and splits the SSE frames itself; the token still travels in the `Authorization` header and never lands in the URL (and from there in access logs via `Referer`). When the stream breaks, the UI falls back to the old re-polling loop and reconnects with backoff; tried for real by killing the server midway and bringing it back.
- `src/api/api.mjs --ui` also serves the page in `ui/`. The page sits on the **same origin** as the API so CORS does not have to be opened on an API that controls every browser, and the server injects the token into `index.html` as it sends it, so no token sits in the static file. A foreign web page cannot read it, because a cross-origin fetch cannot read the body without CORS headers. One reader was missed at first: an agent driving a profile could open the page in a tab (or be redirected there by a hostile page) and read the token from it. So the `Browser` knows the API's address and refuses such a tab (`src/browser/apiguard.mjs`): `navigate` refuses any loopback host on the API port, `page()` refuses a tab already there before attaching to it, reads check the tab again after reading (a page can redirect mid-read), `evaluate` checks `location` inside the page before the caller's code runs (its side effects need no result) and, in Node, first refuses a script that does not parse as an async function body by itself, because one that closes the wrapper's braces would run after the guard (a throw in an async function only rejects its promise), and responses from the API origin are not captured.
- The UI has a **Workflows** section: view a recording (description, step count, parameters), expand each step into human-readable text, run it by hand on an open profile (pick the profile, fill in the parameters), and delete. After a run it shows each step passed/failed with its timing, the extracted data, and the page snapshot on failure.
- A cap on how many profiles run at once: `canLaunch()` in `src/profile/limits.mjs` blocks before spawning Chrome, by the hard ceiling `OUTIS_MAX_PROFILES` (default 8) and the free RAM versus `OUTIS_PROFILE_RAM_MB` (default 1024). It leaves 4 GB for the operating system. `os.freemem()` on macOS is unreliable: measured on this machine it reported 0.26 GB while 43% of the 16 GB was actually free, because it ignores compressed memory and cache. So it is trusted in one direction only and compared with the estimate `total − reserve − running profiles × RAM per profile`. With no profile running it always allows opening one.
- `desktop/`: a Tauri shell packaging the whole app as one macOS application. It picks a free port, starts `node src/api/api.mjs --ui`, waits for the port to come up, then opens a webview onto itself. The server is not rewritten in Rust because the logic for opening profiles, proxy, workflows and MCP already lives in Node and is already tested. Node (~140 MB) and the forwarder ship as sidecars so the user's machine needs to install nothing; data (`profiles/`, `profiles.json`, `.api-token`) goes into `~/Library/Application Support/` rather than inside the `.app`, because the directory inside a bundle is read-only and every app update would wipe the profiles. Cleaning up the Node process takes two routes because each one misses a different case: closing the window makes `Drop` send SIGTERM (not SIGKILL, so src/api/api.mjs has time to close every profile) and then wait 3 seconds before SIGKILL; but when the app is killed outright by a signal, `Drop` does **not** run, so the shell holds one end of Node's stdin pipe and src/api/api.mjs runs with `OUTIS_EXIT_ON_STDIN_EOF=1`: the app dies, the pipe closes, Node sees EOF and exits by itself. Tried: without the second route, `kill` on the app leaves `sb-node` alive along with its whole flock of Chrome. The shell opens the UI with `?app=1`: inside the app there is already a real macOS window frame so the UI drops its own fake frame (border, rounded corners, shadow, the three traffic-light dots) and fills the whole window; two overlapping frames look terrible. The flag is set right in `<head>` before painting so there is no flash of the fake frame before it disappears; the title bar is `TitleBarStyle::Overlay` so the traffic lights float over the UI, and the sidebar leaves 34px free for them. How to build, and what is not done (unsigned, not notarized, only tried on Apple Silicon), are in [desktop/README.md](../desktop/README.md).
- `session` in the API now carries `rssBytes`, `cpuPct`, `processes`: it sums Chrome's whole child process tree with a single `ps` call, remembered for 1.5 seconds. If `ps` cannot be called it returns null rather than failing the request.

Build the CSS, then run the UI:

```bash
npm run ui:build
```

```bash
npm run ui
```

While editing code, run `npm run dev` instead of `npm run ui`: the server restarts itself when a `*.mjs` file at the repo
root is saved, and the CSS rebuilds itself; UI files only need a page reload. If profiles are open it **waits** for them all
to close before restarting, because restarting the server closes every profile (killing it hard to keep Chrome alive does not
work either: the proxy forwarder dies with it).

```bash
npm run dev
```

Install the libraries once (the MCP SDK and zod):

```bash
npm install
```

Build the forwarder once:

```bash
cd forwarder && cargo build --release
```

Profile configuration in `profiles.json` (optional; it holds credentials in plain text so do not commit it):

```json
{ "p5": { "proxy": "socks5://user:pass@host:1080", "timezone": "auto", "locale": "auto" } }
```

Audit the network layer and run the forwarder tests:

```bash
node src/proxy/netcheck.mjs p5
```

```bash
node --test forwarder/test.mjs
```

Without a real proxy, use a fake proxy with auth: `node forwarder/fake-upstream.mjs` prints a URL to pass to `PROXY=... node src/proxy/netcheck.mjs p5`.

Run the Local API (default port 7777, change with `PORT`). On first run the server generates a token into the `.api-token` file:

```bash
node src/api/api.mjs
```

```bash
curl -s -H "Authorization: Bearer $(cat .api-token)" http://127.0.0.1:7777/profiles
```

```bash
curl -s -X POST -H "Authorization: Bearer $(cat .api-token)" http://127.0.0.1:7777/profiles/p4/start
```

| Command | What it does |
|---|---|
| `GET /profiles` | List profiles: config (proxy password masked), state, size, last opened |
| `POST /profiles` | Create a profile: `{ "name", "engine"?, "proxy"?, "timezone"?, "locale"?, "compress"?, "reopenLast"?, "template"? }`. `compress`: when it closes, the directory is compressed into one file, and reopening unpacks it by itself. `reopenLast` (on by default): opening the profile returns to the last web page, see the section "Reopening the last web page". `template`: the name of an existing profile, whose contents are cloned copy-on-write into the new profile (cache dropped, `MediaDeviceSalts` deleted so the two profiles do not share a deviceId); the template must be closed and not compressed |
| `GET /profiles/:id` | One profile |
| `PATCH /profiles/:id` | Edit config; set a field to `null` to delete it. Takes effect from the next open |
| `POST /profiles/:id/start` | Open the profile; the CDP endpoint is in `session.wsUrl`. Calling it again while running returns the old session |
| `POST /profiles/:id/stop` | Close the profile and clean caches |
| `DELETE /profiles/:id` | Delete the profile entirely: config, directory and archive. A running profile returns 409 (for a temporary profile, DELETE = stop) |
| `POST /temp-profiles` | Open a **temporary profile** right away `{ "engine"?, "proxy"?, "proxyId"?, "timezone"?, "locale"?, "fpPlatform"?, "fpSeed"?, "windowSize"? }`; the name `tmp-xxxxxxxx` is generated by the server. See [Temporary profiles](#temporary-profiles-a-throwaway-identity) |
| `POST /profiles/:id/netcheck` | Measure the network layer inside the open profile: opens a side tab, reads the exit IP, timezone, language, WebRTC candidates, then closes that tab. Takes about 10 seconds |
| `POST /profiles/:id/freeze`, `.../unfreeze` | SIGSTOP / SIGCONT the whole Chrome process tree: keeps the login session without costing CPU |
| `GET /events` | An SSE stream pushing the state of every profile: right on connect, on every change, and every 2 seconds while a profile is running (so RAM/CPU stay correct). 15-second heartbeat |
| `GET /workflows` | List workflows: name, description, step count, parameters |
| `GET /workflows/:name`, `PUT /workflows/:name`, `DELETE /workflows/:name` | Read, overwrite, delete a workflow |
| `GET /vault`, `POST /vault/{setup,unlock,lock,password,remove-password,mode,autolock,export,import}` | The credential vault: status, create, unlock/lock, master password, convenient/high-security mode, auto-lock, moving machines |
| `GET /credentials`, `POST /credentials`, `GET\|PATCH\|DELETE /credentials/:id` | Credentials: never return the password or TOTP secret; include the login state per assigned profile |
| `GET /credentials/:id/totp`, `POST /totp/preview` | The live TOTP code of a credential; generate a code from a pasted secret without saving it |
| `POST /credentials/:id/reveal` | `{ field, password }`: returns the real value of `password`, `username` or a custom field; needs the vault master password (a vault with no password cannot be viewed by anyone), 5 wrong tries in 5 minutes lock it temporarily |
| `POST /credentials/:id/clear-flag`, `POST /credentials/:id/bindings/:profile/clear` | Mark the wrong-password flag (every profile) or a checkpoint (one profile) as "handled" |
| `POST /credentials/:id/bindings/:profile/report` `{status, note?}` | The user or an agent (the `outis_credential_status` tool) reports a visible login state, when logging in by hand or when a workflow does not go through `ensureLogin` |
| `POST /profiles/:id/type-secret` | Type an assigned credential into an element described by MCP; checks the origin of the tab and frame. Only returns the pointer coordinates |
| `POST /profiles/:id/workflows/:name/run` | Replay a workflow on an **open** profile (`{ "params": {...} }`). It does not open the profile for you: opening a profile is heavy work and the caller should do it deliberately. Returns `{ ok, extracted, log }`, and on failure adds `failedAt`, `error`, `snapshot` |

Register the MCP server with Claude Code (replace the absolute path to the repo):

```bash
claude mcp add outis -- node /path/to/outis/mcp.mjs
```

Other MCP clients declare `command: "node"`, `args: ["/path/to/outis/mcp.mjs"]`. Optional environment variables: `PORT` or `OUTIS_API_URL` (the Local API address), `OUTIS_API_TOKEN` (reads `.api-token` by default).

Every tool that takes `profile` lets it be left empty: the tool then uses the MCP session's temporary profile. `outis_navigate`, `outis_start_profile`,
`outis_workflow_run`, `outis_record_start` open one by themselves if none exists; other tools return an error that points the way. This is the implicit
reading of a request that does not name a profile.

| Tool | What it does |
|---|---|
| `outis_list_profiles` | List profiles and their state |
| `outis_start_profile`, `outis_stop_profile` | Open, close a profile's browser. Leaving `profile` empty opens (or reuses) the MCP session's **temporary profile**; stopping a temporary profile deletes it |
| `outis_navigate` | Open an http/https URL, return a snapshot |
| `outis_snapshot` | Read the current tab as an accessibility tree with `[ref=N]`. Use when you need to **act** |
| `outis_read_page` | Read the tab as clean Markdown, dropping menu/header/footer/sidebar. Use when you need to **read and understand**: several times smaller than a snapshot and does not silently lose the end of a long page ([details](#reading-pages-for-llms-outis_read_page)) |
| `outis_click`, `outis_type`, `outis_press_key` | Click, type (with `clear`, `submit`, and `param` to record as `{{param}}` while the page still receives the real text; `secret: "facebook.password"` to type an assigned credential without the model seeing the value), press one key; return a fresh snapshot |
| `outis_screenshot` | Capture the viewport, the whole page, or a single element. Use only when the text snapshot is not enough: charts, canvas, broken layout, image captchas |
| `outis_scroll` | Scroll the page a distance, or scroll until an element enters the viewport. Uses the real mouse wheel, split into several small notches |
| `outis_select`, `outis_check`, `outis_upload` | Choose in a dropdown, tick/untick, attach a file: fields that cannot be typed into with the keyboard |
| `outis_drag`, `outis_hover` | Drag and drop with real mouse events; hover the mouse to open a hover menu |
| `outis_run_script` | Run a JS expression in the page to read what the accessibility tree does not expose (computed style, data attributes, canvas) |
| `outis_go_back`, `outis_tabs`, `outis_wait` | Go back, manage tabs, wait for slow content to load |
| `outis_workflow_list`, `outis_workflow_show` | See which recordings exist and which steps one contains. **Call first** when the job looks repetitive |
| `outis_workflow_run` | Replay a recording with parameters, without spending a single thinking turn on any step |
| `outis_record_start`, `outis_record_save`, `outis_record_cancel` | Start recording, do the work once as normal with **real values** (`outis_navigate`, `outis_click`, `outis_type`… are recorded automatically), then save it as a parameterized workflow |
| `outis_workflow_save`, `outis_workflow_delete` | Write or edit a workflow directly as JSON; delete a recording that is no longer used |
| `outis_workflow_ops` | A reference table of 42 ops with each op's fields, including conditions, loops, CSV/Excel reading and API calls. Kept separate so a session that does not write workflows by hand does not pay for it |

### Reopening the last web page

The `reopenLast` setting (on by default, always off for temporary profiles). The code is in `src/profile/lasturl.mjs`, wired into `openProfile`/`stopProfile`/`adoptInto`.

- **Chrome's "Continue where you left off" is not used.** The `session.restore_on_startup` key belongs to Secure
  Preferences (Chrome signs it with a MAC); writing it by hand into `Preferences` gets it reset at startup, unlike the keys
  that turn off the password bubble. Reading `Default/Sessions/` would mean decoding the binary SNSS format. Not re-measured on
  Chrome 158; this is why we chose to track it ourselves.
- **How it works:** after opening, the launcher keeps a browser-level CDP connection with `Target.setDiscoverTargets`: it
  only listens to the tab list, does not attach to pages and does not call `Runtime.enable`, so pages see nothing. A tab that has
  just navigated to an http(s) URL is the "last page"; it is written to `<profile directory>/.outis-last-url` (JSON, mode 600).
  On the next open that URL replaces `about:blank` in argv. Only `http(s)://` URLs with no whitespace are accepted, so it cannot
  turn into a command-line flag.
- **At shutdown:** Chrome destroys the tabs one by one in no guaranteed order. So a change caused by closing a tab is only
  written after 1.5 seconds and is cancelled if the connection drops first; when no tabs are left (closing the window while Chrome
  keeps running on macOS) the old URL is kept. `stopProfile` stops tracking before sending `Browser.close`.
- **It travels with the profile:** the file sits in the profile directory so it is compressed into the same archive and deleted
  with the profile; when cloning from a template, `createProfile` deletes it (the template's browsing history does not belong
  to the new profile). Turning `reopenLast` off makes the next open delete the file.
- **A profile adopted back** after the API restarts: tracking resumes if the session record has `reopenLast` (a session opened
  before this version has none, so it is not tracked until the next open).
- **Limits:** a single URL only; other tabs, forms and scroll position are not restored. The page was opened before the agent
  attached, so `blockPasskeyPrompt` has not had time to run: if the last page is a login page with a passkey, the passkey
  dialog may show once. Not measured end-to-end on a real Chrome.

### Temporary profiles: a throwaway identity

An agent's small errands ("look this page up", "fill in a public form", "scrape a list") should not run on a saved profile: the cookies
and accounts in it belong to a real identity. A temporary profile is a profile opened for one job and then thrown away:

- **Not saved**: no entry in `profiles.json`; the directory sits at `<DATA_ROOT>/temp/<id>` (outside `profiles/`, so it does not
  leak into the list once closed). It appears in `GET /profiles` with `temporary: true` only while running.
- **A fresh identity each time**: `fpSeed` and the window size are picked at random; `timezone`/`locale` default to `auto` (matching the exit IP);
  `fpPlatform` defaults to the machine's own operating system and is not randomized: declaring Windows on a Mac makes fonts, GPU and keys
  disagree with the declared system, the kind of mismatch that check pages catch first.
- **Closing deletes**: `stop`, `DELETE`, the window closing itself, the server stopping, or the MCP session ending all delete the directory. If the server
  dies abruptly, the next run closes the orphaned Chrome (verified by wsUrl like the profile-adoption logic) and deletes the directory, unless the process that opened
  it (`ownerPid`) is still alive. A directory with no record is only deleted when it is older than 2 minutes and has no live `SingletonLock`.
- **No credentials**: it accepts no `credentials` or `compress`; `type-secret` returns 409 `no_binding`; `PATCH` returns 409 `temporary`.
  The `tmp-…` name is forbidden for `POST /profiles` so the two kinds cannot collide.
- Same queue and `OUTIS_MAX_PROFILES` cap as ordinary profiles.

A limit to state plainly: on stock Chrome the fingerprint seed has **no effect**; what truly differs between two
temporary profiles is clean data, the window size, and (with a proxy) the IP, timezone and language. Canvas/WebGL/audio only change on
fingerprint-chromium, which temporary profiles use by themselves once it is installed (downloaded on first launch, or `FP_CHROMIUM_BIN`). The visitor ID of a temporary profile has not been measured.

The UI has a **Temporary profile** button next to **New profile**; a temporary profile card carries the label "Temporary", cannot open its configuration, and its menu has only
"Stop and delete".

### Skill for LLMs

`.agents/skills/outis/` is the skill that teaches an LLM to use Outis correctly: the open–read–act workflow, when to use `outis_read_page` instead of `outis_snapshot`,
recording and editing workflows, credentials, and the things to stop and hand to a person (CAPTCHA, checkpoint, passwords). `SKILL.md` is kept
short; detail goes in `references/` (`workflows.md`, `local-api.md`, `troubleshooting.md`). Written in English because its reader is a model.

The skill follows the open Agent Skills standard so it is not tied to any AI. The master copy is in `.agents/skills/outis/` (a neutral directory);
`.claude/skills/outis` is a symlink to it because Claude Code only loads skills from `.claude/skills/`; still just one copy, so it cannot
drift. Users of the desktop app get it from the launcher's **MCP & Skill** button: `desktop/prepare.mjs` bundles the skill
at `payload/skills/outis` (a non-hidden path, so the bundler cannot drop it as a dotfile folder) and `src/mcp/mcpinstall.mjs` copies
it into each app's user skills folder next to writing the MCP entry. It copies rather than symlinks because the app bundle
can move or be replaced by an update; a copy that differs from the bundled one shows as outdated. Claude Desktop has no
skills folder on disk, so it gets a zip (written by a small dependency-free ZIP writer in `src/mcp/mcpinstall.mjs`) to upload.
From a clone, symlink the directory to where the agent reads skills instead, for example with Claude Code:

```bash
ln -s "$(pwd)/.agents/skills/outis" ~/.claude/skills/outis
```

The MCP tools only list/open/close profiles; creating and deleting profiles, proxies and credentials goes through the UI or the Local API, and the skill says
so plainly. `test/skill.test.mjs` catches the two easiest kinds of drift (adding a tool and forgetting to write it into the skill; the skill mentioning a deleted tool). The rule for keeping
docs and skill in step with the source is in [AGENTS.md](../AGENTS.md) (`CLAUDE.md` only reloads that file).

Run the whole test suite (Local API, launcher, MCP, browser, shrink, workflow, data, forwarder, UI client, translation layer, page reader, TOTP, vault, skill: 449 tests, no browser opened):

```bash
npm test
```

How to run the check-site suite:

```bash
node scripts/check.mjs p1 chrome
```

```bash
node scripts/check.mjs p4 browserscan-bot
```

Parameters: the profile name, and optionally the name of one site to run alone.
Profiles live in `profiles/fingerprint-chromium/<name>`. (Folders directly under `profiles/` were written by stock Chrome
while Outis still offered it; they are no longer read, see "Stock Chrome removed" below.)
When running from Claude Code, the command that opens Chrome has to run outside Bash's sandbox because the sandbox blocks GUI applications.

## Results measured with stock Chrome 158

| Site | Result |
|---|---|
| deviceandbrowserinfo.com/are_you_a_bot | "You are human!", no signal raised |
| browserscan.net/bot-detection | Normal in every section |
| browserscan.net | Authenticity 80%: −10% for the timezone mismatching the IP, −10% for "IP addresses are different" |
| fingerprint.com/demo | Every profile gets the same visitor ID |
| 2captcha.com/demo/cloudflare-turnstile | No result yet; has to be tried by hand |

The network layer, measured with `src/proxy/netcheck.mjs` on stock Chrome 158:

| Case | Result |
|---|---|
| No proxy | WebRTC leaks an extra IPv6 (srflx) different from the IPv4 the site sees over HTTP; most likely this is the "IP addresses are different" item at BrowserScan |
| Through the forwarder and a fake SOCKS5 proxy with auth, `auto` | The page loads; the browser timezone matches the exit IP; `navigator.languages` and `Intl`'s locale follow the country; WebRTC is left with only mDNS candidates, no srflx; the upstream receives only domain names, not IPs resolved by Chrome itself |
| Dead proxy, timezone set by hand | The page says "This site can't be reached", no request goes out directly |
| Dead proxy, `auto` | The launcher reports an error and does not open Chrome |

The fake proxy runs on this very machine so the exit IP is still the real IP; this measurement confirms the path and the flags, but has not confirmed the BrowserScan score with a real proxy.

The Local API, measured with a real Chrome 158: opening two profiles at once takes about 1.2 seconds (one through the fake proxy with `auto`), each profile keeps its own timezone and language, `navigator.webdriver` is `false`; closing one profile takes about 90 ms and does not affect the other; stopping the server closes the remaining profile too.

MCP, measured with a real Chrome 158 on a local test page, through the official MCP client: opening a profile, reading a snapshot, typing Vietnamese, clearing and retyping, clicking a button, clicking a link to another page, typing then Enter to submit a form, going back, opening and closing tabs all work correctly. The page recorded `mousedown`, `click`, `beforeinput`, `input`, `keydown` all with `isTrusted = true` and `navigator.webdriver = false`. `file://` is blocked, a stale ref reports an error with how to fix it, and when the client disconnects the browser closes with it.
Run for real through Claude Code (declared via `.mcp.json`): open `p4` then go to example.com, with no need to start the Local API first.

The network layer with a real HTTP proxy (Vietnam, Chrome 158, profile `px`):

| Measurement | Before (no proxy) | After (through the proxy) |
|---|---|---|
| IP the site sees | The machine's real IP | The proxy's IP |
| WebRTC | leaks an extra IPv6 over STUN | only mDNS candidates left, STUN off |
| DNS | asked through the ISP's resolver | resolved by the proxy, BrowserScan does not see the ISP's resolver |
| BrowserScan | 80% (−10% timezone, −10% "IP addresses are different") | 90% (only −10% timezone left) |
| browserscan.net/bot-detection | Normal in every section | Normal in every section |
| deviceandbrowserinfo | "You are human!" | "You are human!" |
| Fingerprint.com visitor ID | p1–p4 identical | `px` and `px2` (different profiles, same proxy) are still identical |

The remaining −10% for timezone cannot be fixed by configuration: BrowserScan resolves the IP to `Asia/Ho_Chi_Minh`, while Chrome 158 always reports `Asia/Saigon`.

The humanize layer, measured on a local probe page that records every event (Chrome 158, the 30-character string `Thảo mèo con. Xin chào, World!`): <!-- lang-exempt: Vietnamese sample string used in the measurement -->

| Measurement | Before | After |
|---|---|---|
| Mouse events to an element | 1 `mousemove` straight to the target | 26–53 `mousemove`, a curved path deviating at most 40 px, steps 1 → 30 → 1 px |
| Pointer position between two actions | jumps instantly | remembered, 2 px from the old point |
| Keyboard events for 30 characters | 0 `keydown`/`keyup` (used `Input.insertText`) | 34 `keydown`, 30 `keypress`, 34 `keyup`, 30 `input`, all `isTrusted = true` |
| Typing rhythm | even, 25–90 ms | 22–547 ms, coefficient of variation 0.59; longer pauses after punctuation |
| Final value in the input | correct | correct verbatim, including accented letters |

Driving with `src/browser/browser.mjs` itself (the humanize layer, plus the CDP commands `Accessibility.getFullAXTree`, `DOM.*`, `Runtime.evaluate`) through real bot-detection sites: deviceandbrowserinfo still says "You are human!" with `isBot: false`, `hasWebdriverTrue: false`; browserscan.net/bot-detection gives 19 Normal sections, none Detected. That is, the CDP commands MCP uses do not expose automation.

The numbers above prove the event sequences have the right shape and are not caught by these two sites; they do not prove passing a behavior classifier that scores per session.

Profile size after running through 4 sites:

| Configuration | Size |
|---|---|
| No flags yet | 107–158 MB |
| Block components and models | 16 MB |
| Plus cache cleanup on close | about 3.2 MB |
| Also clean `Default/Web Applications` and the service worker cache | 2.1 MB |
| Clean every droppable group and then compress with zstd | 0.33 MB |

Compression and cloning (measured on copies of p3 and p4, comparing the sha256 of the whole tree after unpacking so no data is lost):

| Measurement | Figures |
|---|---|
| zstd level 10, p4 2.5 MB | down to 0.76 MB, 188 ms; unpack 180 ms |
| zstd level 19, p3 61 MB | 14 times slower just to gain another 0.05%, so the default is level 10 |
| Prune and then compress | p4 is 13% of the original size, p3 is 0.3% |
| Copy-on-write clone (`cp -Rc`) | 264/264 files share physical blocks with the template, checked with `fcntl(F_LOG2PHYS_EXT)`; `cp -Rp` only 1/264 |
| Clone time for p3 (58 MB) | 78 ms, against 190 ms for a plain copy |

The real flow, Chrome 158, a fresh profile that opens exactly one page on `http://127.0.0.1` (setting 5 cookies, calling `enumerateDevices()`), scratch data outside the repo:

| Measurement | Figures |
|---|---|
| Profile directory while Chrome is still running | 8.34 MB |
| After `cleanProfile` on close | 1.08 MB |
| zstd level 10 compression on close | 0.067 MB, 107 ms (16.1x) |
| Unpacked again on open | 1.08 MB, 169 files, 83 ms |
| Cookies before/after one compress–unpack cycle | 5 / 5, `sqlite3 Default/Cookies 'select count(*) from cookies'` |
| `MediaDeviceSalts` before/after the compress–unpack cycle | sha256 unchanged (`7319f8a6ab10b2b5`) |
| The clone's `MediaDeviceSalts` compared with the template | entirely different: template `fcce14590f9016e8`, the clone generates a new salt on open |
| Cookies carried over to the clone | 5 / 5 |

Going through the real Local API (`POST /profiles` with `template`) gives the same result, and returns a clear error for the three failure cases: `template_not_found` (including names disguised as paths like `../p1`), `template_running`, `template_archived`.

## Google returns the "unusual traffic" page

**Not the fingerprint, not the forwarder. As for "a flood of 503s caused
`/sorry/`", after measuring more carefully it cannot be proven: see the last section.**

On 2026-12-04, opening a tab and searching from the address bar made Google return `/sorry/` with a
reCAPTCHA, reporting the IP 203.0.113.7 (the proxy's IP). The screenshot is stamped `03:48:01Z`.

At the same moment, the forwarder log (`npm run ui`, profile `px`) was full of:

```text
[forwarder px] upstream returned HTTP 503     (a few dozen lines)
[forwarder px] Invalid argument (os error 22)
[forwarder px] Resource temporarily unavailable (os error 35)
```

503 means the **upstream proxy** refused, i.e. the request had not yet reached Google. The timestamps
match to the minute: files in `profiles/px` have mtime 10:47 and 10:49 local time =
03:47 and 03:49Z. Reopening `npm run ui` showed exactly the same flood again.

At the time the conclusion was "the upstream is broken". The mistake was looking only at the error count without looking at the
number of successful connections next to it; see "Counting errors without counting successes counts wrong" below.

### Ruled out: the forwarder

A reasonable suspicion was that the forwarder's CONNECT differs from curl's CONNECT somewhere in a way the
upstream rejects. Measured directly, without Chrome, same upstream, same time:

| Test | Result |
| --- | --- |
| Through the forwarder, 1 / 2 / 4 / 8 / 16 simultaneous CONNECTs | 31/31 connected, 0 503 errors |
| curl through the same upstream, same time, same destinations | 31/31 connected |
| Through the forwarder, **open and hold** live connections (Chrome holds keep-alive) | held 120, 0 503 errors |
| Real Chrome 158 through the forwarder, 10 tabs searching Google | 10/10 passed, the forwarder printed not a single error line |

So the forwarder's CONNECT is correct, and the number of simultaneous connections is not the cause:
120 live connections were still smooth. When the upstream is healthy both routes pass; when it returns
503 it returns it on its own, not because we sent something wrong.

After the proxy recovered (03:51–04:05Z the same day), it **could not be reproduced even once**:

| Test | Result |
| --- | --- |
| `curl` through the proxy, `/search?q=...` | 200, a normal results page |
| `curl` firing 18 `/complete/search` requests (faking omnibox keystrokes) and then searching | 200, not blocked |
| Real Chrome 158, fresh profile, going straight to the search URL, 4 times | 4/4 passed |
| Real Chrome 158, fresh profile, a new tab each time, 10 times | 10/10 passed |
| Real Chrome 158, **a clone of `px`** (cookies and history kept), 5 tabs | 5/5 passed |
| 16 parallel connections through the proxy to `/generate_204` | 16/16 returned 204 |

So the fingerprint is almost certainly innocent: same engine, same proxy, same profile
contents, 19 searches, not one blocked. It matches the earlier measurement:
deviceandbrowserinfo `isBot: false`, browserscan.net/bot-detection 19 Normal /
0 Detected.

### Fixed: the UI no longer shows green when the proxy is broken

Previously the profile card showed a green "Running" while every request got a 503: the
forwarder knew but had no route to send the news up. Now there is one:

| Layer | What was added |
| --- | --- |
| `forwarder/src/main.rs` | per-route counts: `opened`, `failed`, `recent` (the last 60 s), `last`, `lastAt`; a new `stat <id>` command returns one line of JSON |
| `src/profile/forwarder.mjs` | `proxyStats(name)`, giving up after 2 s so a hung forwarder does not drag down all of `GET /profiles` |
| `src/api/api.mjs` | `session.proxyOpened / proxyFailed / proxyFailedRecent / proxyOkRecent / proxyHosts / proxyLastError / proxyLastErrorAt` |
| `ui/lib/api.mjs` | `proxyIssue`: classifies the level and cuts the error code out of the raw message |
| `ui/lib/app.mjs` | the card becomes `error` when the proxy is fully broken; the button stays Stop |

The API's `status` still tells the truth about the process (`running`); only the UI merges
"process alive + proxy dead" into red. The card turns green again by itself after 60 seconds pass
with no new error.

Verified with a fake upstream that always returns `503 Service Unavailable` with
`X-Proxy-Error: no exit available`, a real Chrome profile going through it: the card is red, the
"Proxy error" pill shows, the API returns `opened: 0, failed: 35`, and `last` records exactly
`www.google.com:443 -> upstream refused: ...`.

### Counting errors without counting successes counts wrong

The first version of the above went red whenever there was an error within 60 seconds. Running with a real proxy,
`px` went red immediately, while the browser was still opening the web normally and Cloudflare
Turnstile still passed. Measured again to cover both sides:

| Run | Opened | Failed | Failing destinations |
| --- | --- | --- | --- |
| 5 pages (including whatismyipaddress.com) | 849 | 40 (4.5%) | `ads.yieldmo.com`, `visitor.omnitagjs.com`, `cm-supply-web.gammaplatform.com` |
| `px` browsing vnexpress + whatismyipaddress | 558 | 31 (5.3%) | `match.sharethrough.com`, `sync.admanmedia.com`, `visitor.omnitagjs.com` |

**Every failure was an advertising or tracker domain.** The upstream does not open connections to
those domains, while every page the user really views loaded in full. A few
percent of failures is the background level of this proxy route, not an incident.

So the forwarder also counts the number of **successful opens** in the same 60-second window, and the UI
sorts it into three levels:

| Level | Condition | UI |
| --- | --- | --- |
| `noise` | failed < 50% | says nothing; the figures are in the drawer |
| `flaky` | failed ≥ 50% but still opens | yellow, "proxy flaky" |
| `down` | failing and never opens | red, "proxy returned 503" |

The drawer always shows "Connections / minute: N opened · M failed" with up to three failing destinations,
so it can still be inspected without a red card crying wolf.

This also **substantially weakens** the original conclusion about `/sorry/`: the "few dozen 503 lines"
that day were quite possibly that same advertising background, not a proxy crash. There are
no successful-connection counts from that time so nothing more can be claimed. Next time it is seen,
`proxyOkRecent` will answer immediately.

### Fixed: the forwarder's log threw away exactly what we needed

Previously the log line was just `upstream returned HTTP 503`. No destination name, no actual reply from the
upstream, yet the reason ("no exit available", "limit reached"…) is usually right in the status line or in a separate
header. Now the log writes
`<host>:<port> -> upstream refused: <the whole header block, joined into one line>`.

The two remaining messages in the flood:

- `Resource temporarily unavailable (os error 35)` is EAGAIN, i.e. the 15-second timeout ran out. There are two
  sources, and without the destination name they cannot be told apart: Chrome pre-opens a connection and then leaves it
  without sending anything (harmless, now filtered in the same group as "opened then closed
  immediately"), or the **upstream stays silent and never answers CONNECT**, which
  is the real one, and it is exactly the failure form of those advertising domains:
  `ads.yieldmo.com:443 -> Resource temporarily unavailable (os error 35)`.
- `Invalid argument (os error 22)` is **still unexplained**. It comes with no
  context so it cannot be traced. Next time it is seen, the log already has the destination name.

When it comes back, run `node scripts/gcheck.mjs <profile> 10` **right then** and watch the forwarder
log alongside. Running at a normal time and seeing everything pass proves nothing.

## Workflows: do it once, run it forever

This tool was born for AI assistants to work with web apps, manage many accounts, and collect data. Those jobs repeat
over and over: the same click–type–wait sequence, with only the content differing. If every time the model had to look at a snapshot and think about
the next step, then each post would cost tens of thousands of tokens and ten-odd seconds of waiting, not to mention the model might click the wrong thing.

So the loop is split in two:

1. **Record once.** `outis_record_start`, then work as normal. Every `outis_navigate`, `outis_click`, `outis_type`,
   `outis_press_key`, `outis_scroll`, `outis_select`, `outis_check`, `outis_upload`, `outis_drag`, `outis_hover`, `outis_run_script`,
   `outis_go_back`, `outis_tabs`, `outis_wait` is recorded. `outis_record_save` stores it as a workflow. Wherever something changes
   between runs, type the **real text** and add `param="name"`: the step is recorded as `{{name}}` while the page still receives the real value.
2. **Replay forever.** `outis_workflow_run` runs every step without asking the model even once. The model is left only
   with choosing the workflow and filling in the parameters.

The hard part is not recording, but **pointing at the right element again next time**. The accessibility snapshot numbers `[ref=N]` on
each read; reload the page and every number changes. So the recording does not keep that number but keeps `{ role, name, nth }`: the role, the displayed
name, and which one if the names repeat. On replay it looks again in the new tree: an exact name match first, failing that
case-insensitive, failing that containment, and only when the name is at least 3 characters long, because `"in"` sits inside
both `"Login"` and `"Sign in"`. It never matches by role alone: better to stop than to click the wrong button in a profile that is
logged in.

Run for real on Chrome: recorded when the input was `ref=3`, the page reloaded to `ref=34`, and replay still typed into the right field and clicked
the right button; on a page with two buttons of the same name, "Post", `nth` kept the second one correct.

### Parameters: two branches, and a lie of a promise

The first version only substituted `{{...}}` in a step's `url`, `text`, `name`, `as`, and did **not** go into `target`.
Yet `paramsOf` scans deeply, so it still reported `post_title` in `target: { role: 'link', name: '{{post_title}}' }`
as a required parameter: the caller passed everything, and then the workflow went looking for the literal string `"{{post_title}}"` on the page and
missed. That is, only *what text to type* could be parameterized, not *which one to click*, yet real jobs
("open the post named X and comment") almost always need the latter. Now it substitutes deeply into every string in a step, on a
**copy** so the original recording stays intact for the next run.

The second bug: a value that `extract` obtained had no way of being used in a later step, because `substitute` only read `params`.
Now there is a separate branch, **`{{out.<name>}}`**, taken from an earlier `extract` step with `as: "<name>"`.

The two branches are kept entirely separate rather than mixed, for three reasons: mixed, an `extract as: "code"` step silently overwrites the
`code` parameter the caller just passed; `paramsOf` would have no way to tell what the workflow generates itself from what
it must demand of the caller (the old version demanded both, so any workflow that extracted and then reused got complaints about missing parameters);
and reading the workflow file tells you at once where a value comes from. `validate` also catches at save time any use of `{{out.x}}`
before some step has extracted into `x`, rather than letting the workflow run, operate halfway on a real
account, and only then stop.

Run for real on Chrome, a 14-step recording across 5 screens, with two different sets of parameters:

```
the caller must pass: brand, full_name, item_index, keyword
HHKB (2nd item):      Mechanical keyboard (HHKB) — HHKB — 2,490,000 VND — Total: 2,490,000 VND
Keychron (1st item):  Mechanical keyboard (Keychron) — Keychron — 1,290,000 VND — Total: 1,290,000 VND
```

`{{brand}}` and `{{item_index}}` sit in `target` (which paragraph to choose, which link to click), while `{{out.product_name}}`,
`{{out.unit_price}}`, `{{out.total}}` collect values from the first three screens and then fill them into the note field on the fifth screen.

On failure it stops right at that step and does not run the later steps, because one missed step makes every later step act on
the wrong page. It returns the failing step number, the error message, the data extracted up to then, and the page snapshot at the time of failure. The model reads
that much and it is enough to fix the recording without starting over. A missing parameter also stops before anything is sent to the
page, so a post that literally says `{{post_body}}` never gets published to a social network.

### Trying a long workflow: 6 screens, 10 cases

Before 2026-12-04 a workflow had only been tried for real with a 4-step recording on ONE screen (searching on DuckDuckGo). Many
steps across many screens had never run. So `e2e/shop.mjs` was built: a fake 6-screen shop
(home → results → detail → cart → checkout → done) where each failure mode is a flag on the URL, giving exactly the same result however many times
it is run. Trying real sites cannot make them fail in exactly the way we want.

A 16-step workflow with 2 parameters, run with a real Chrome (`npm run e2e:workflow`):

| Case | Result | Meaning |
|---|---|---|
| Happy path | PASS | 16 steps, 6 screens, ~15 seconds |
| Changed parameter (`headphones` / another name) | PASS | the recording really is reusable |
| Search finds 0 results | FAIL at step 5 | stops in the right place, does not click at random |
| The site renames the button, leaving only one button | PASS | loose "containment" matching saved it |
| The button disappears | FAIL at step 8 | |
| The button appears after 4 seconds, wait 10 seconds | PASS | can wait for an element built by JS |
| Same situation, wait 1.5 seconds | FAIL at step 8 | timed out, says clearly how long it waited |
| The list order is reversed | PASS (wrong item) | `nth` is the position; reverse the list and it points at another item, a real limit |
| Missing parameter | FAIL at step 12 | stops before sending `{{...}}` to the page |
| Two buttons both containing the old name | FAIL at step 8 | see right below |

Four real bugs surfaced, all visible only when really running many screens:

**1. Clicked the wrong dangerous button and still reported done.** The recording captured an "Add to cart" button; the site changed it to "Cancel add to
cart" + "Confirm add to cart". The "containment" rung matched both and then silently took the first in DOM order, i.e. the
Cancel button, and reported success. On a real account that is exactly how a Delete button gets clicked by mistake, and this file opens with
the very line "do not guess". Now a loose rung that matches two or more results **stops**, with the list of matched names so the
model can fix the recording. The two exact-match rungs are not tightened, because there every result has the same name so taking any one is equivalent.

**2. Non-interactive text could not be extracted.** The snapshot only attaches `[ref=N]` to things that can be clicked or focused, so
prices, order totals, post content (exactly what scraping needs) were visible in the snapshot yet `extract` had
no way to reach them, because their accessible name is empty (the text sits in a child `StaticText`). Now `target` also accepts
`text`, matching by the text inside: `{ role: 'paragraph', text: 'Total' }`. Measured for real: got `"Total:
2,490,000 VND"`, `"Order code: ORD-1396"`, and a whole description paragraph broken into several `StaticText` fragments.

**3. A JS dialog hangs it forever.** When a page calls `alert()`, Chrome's rendering process stops
dead; `Input.dispatchMouseEvent` and `Accessibility.getFullAXTree` never answer, and the CDP client's `send`
has no timeout at all. Result: the workflow hangs forever, with no error, no log, holding the profile and its whole flock of Chrome. For
an unattended tool this is the worst kind of failure. Now each step has a **hard cap** equal to its own wait
time plus `stepCapMs` (default 60 seconds), and *the error path has a cap too*: the first fix still hung, because the
`catch` block went to take a snapshot and the snapshot was blocked in just the same way. Measured again: fails at step 2 after 9 seconds, returns the result
after 14 seconds, closes the profile cleanly. This is only the fence; the real cure is to close the dialog by ourselves when it opens
(`Page.javascriptDialogOpening`), which is not done yet.

**4. The workflow-recording instruction defeated its own flow.** `outis_record_start` told the model to "type `{{placeholder}}` wherever
something changes". The page received the literal string `{{keyword}}`, found 0 results, so every later screen did not exist and the recording was cut off
at step 2: measured for real, the recording came out with exactly 2 steps although 9 steps had been performed. Only a one-screen workflow could survive
that, and a one-screen workflow is all that had ever been tried. Now `outis_type` also takes `param`:
type the real text into the page, and only the recording carries `{{name}}`. Recording the same flow gives all 9 steps, 2 parameters, and replaying with a different set of
parameters runs to the end.

### The humanize layer: measurements, not gut feeling

Four surfaces, each leaving a different trace the server can read:

| Surface | What it does | Measured on real Chrome 158 |
|---|---|---|
| Typing | ASCII text typed key by key, lognormal rhythm; accented text and CJK inserted in one go with `Input.insertText` | `beforeinput`/`input` still fire, React and contenteditable both work |
| Scrolling | Real `mouseWheel`, split into several uneven notches | — |
| Mouse | Cubic Bezier, ease-in-out velocity, timing by **Fitts's law** (including the target's width) | One click: 10–26 mousemove, path 159–409 ms |
| Drifting while waiting | `outis_wait` and the `sleep` op drift 1–3 legs, more vertical than horizontal, starting each leg with a "reading" pause | In one 3-second `sleep` step: the page counts **13 mousemove, 0 mousedown** |

Two figures that decided the design:

**The round trip of `Input.dispatchMouseEvent` is 8.3–9.3 ms** (measured over 300 consecutive commands). That is close to the 16 ms pause
between two points itself, so without subtracting it a path designed for 300 ms takes ~550 ms in reality and the timing model
becomes meaningless. So `sendMoves` measures the send time and subtracts it from the next pause.

**A cap of 26 points for one path.** The 420 ms time cap divided by one 16 ms frame: the browser already coalesces
mousemove per frame, sending denser only costs round trips and the page receives nothing more. 26 × 9 ms = 242 ms of round trip,
still within budget.

The reason for choosing Fitts rather than a fixed pause per point: a fixed pause makes the time proportional **linearly** to the
distance, which is exactly the most visible trace if anyone draws a chart. Fitts also brings in the target's width, so a small button makes the pointer
slower, like a human hand.

**Typing wrong and correcting: yes, but OFF by default.** The wrong key is a neighbor on QWERTY (the adjacency table is built from the keyboard geometry),
letters only, then it hesitates 260–780 ms before Backspace and retyping. But `TYPO_RATE_DEFAULT = 0`, because this typing path
is also the one `outis_type` and workflow replay use to fill search boxes, login boxes, code boxes. Many pages handle
each key, and not a few forms submit themselves once enough characters are in (OTP, coupon codes, PIN). One wrong character, even shown for only 300 ms, is enough
for a page to fire a wrong request or submit the form: Backspace can erase the text on screen, but **cannot erase what has already
happened**. The gain is a little behavioral signal, the loss is wrong data in a real, logged-in profile. Turn it on
with `OUTIS_TYPO_RATE=0.02` (a skilled typist errs on about 1–3% of keys; higher becomes a different trace).

### JS dialogs: not answering is fatal

`alert`/`confirm`/`prompt`/`beforeunload` block Chrome's rendering process, so every CDP command after that never
gets a reply. Now we listen for `Page.javascriptDialogOpening` and answer by ourselves. How to answer is a decision, not
a technical default:

- `alert` only has an OK button, so press OK.
- `beforeunload` must be **accepted**, otherwise the page cannot be left and the next navigate command hangs too.
- `confirm`/`prompt` are **declined**. Accepting means answering "yes" to a question we have not read, and the most common one
  is exactly "Delete permanently?" on a logged-in account. Declining at worst means the job is not done.

The next snapshot says it once and then forgets: `Note: the page opened a JavaScript confirm ("…"); it was auto-answered
with Cancel.` Without it, a declined `confirm` looks exactly like a click that did nothing. Measured for real for all three
kinds: the click finishes in 0.6–1.1 seconds instead of hanging forever.

### The op set: from 9 ops to 33, and why exactly that set

The first version had 9 ops: `navigate, click, type, key, waitFor, waitForText, extract, sleep, scroll`. Enough to replay a
straight line, not enough for real jobs. Without `<select>`, meeting a dropdown means going back to calling the model; without loops,
"post 20 articles from an Excel file" means recording 20 recordings or calling the model 20 times, losing exactly the benefit workflows
were born to give.

The new op list was not invented from scratch but follows the standardized set of AdsPower RPA (16 page operations, 7 flow ops,
4 data ops); GPM Login and GenLogin do not publish op documentation at that level of detail. Not because they are right, but because
users are already used to this set and will write workflows out of that habit.

| Group | Ops |
|---|---|
| Navigation | `navigate` `back` `forward` `reload` `newTab` `switchTab` `closeTab` |
| Interaction | `click` `type` `key` `hover` `focus` `select` `check` `upload` `dragAndDrop` `scroll` |
| Waiting | `waitFor` `waitGone` `waitForText` `sleep` |
| Extraction | `extract` `extractAll` `screenshot` `script` |
| Data | `set` `loadData` `http` |
| Flow | `if` `switch` `loop` `forEach` `while` `break` `continue` |

A few places deliberately differ from the technical default:

- **A condition is data, not an expression.** `{"left":"{{out.status}}","is":"equals","right":"done"}`
  rather than a JS string fed to `eval`. A workflow is a file shareable between users; a workflow that can run arbitrary code
  in the Node process is a backdoor, not a feature. Add `{"exists":TARGET}` to ask the page directly:
  it probes **once**, with no waiting, because a condition that waits 10 seconds per iteration makes a 100-iteration loop take 17 minutes just to ask
  "is it there yet".
- **Every loop has a cap.** `while` defaults to 1000 iterations, and a whole run has a cap of 10,000 steps. A `while` loop relies
  on page state that the page may never change; without a cap it spins forever, holding the profile and its
  Chrome.
- **`screenshot` writes a file and keeps the path**, not the image. A base64 image is tens of thousands of characters; leaving it
  in the result sends it straight into the model's context, which is exactly what workflows were born to avoid. `path` only accepts a bare
  file name, because letting a workflow choose its own path opens the way to overwriting any file on the machine.
- **`http` can never switch on permission to call localhost by itself.** The `allowLocal` flag lives in the server configuration
  (`OUTIS_HTTP_LOCAL=1`), not in the workflow file. A workflow someone else sends that could call 127.0.0.1 would
  read every internal service of the machine running it.
- **The op reference table lives in its own tool `outis_workflow_ops`**, not in the description of `outis_workflow_save`. Stuffing the whole
  table into the description makes every session pay for it, even sessions that never write a workflow by hand, which is most of them.

Variables were extended too: `{{out.x}}` can now go inside (`{{out.row.email}}`, `{{out.rows.0.email}}`), and a
string consisting of exactly one placeholder returns the **real value** instead of coercing it to a string: `forEach` needs
`list: "{{out.rows}}"` to produce a real array, coerced to a string it becomes `"[object Object]"` and the error shows up somewhere else entirely.
Loop bodies and conditions have `{{...}}` substituted **late**, on each iteration, because a loop variable only has a value when that iteration
begins.

### Trying the new op group: 11 cases on real Chrome

`e2e/shop.mjs` added four screens (`/signup` with a select + checkbox + file, `/drag` drag and drop by mouse events,
`/stock` a paginated list, `/api/customer` returning JSON), and `npm run e2e:ops` runs 11 cases. Result on 2026-12-04:
**11/11 as expected**:

```
PASS   select / check / upload            → city=dn plan=pro terms=1 mail=0
PASS   dragAndDrop + hover + script       → "Dropped Write report into Done", image 47,290 bytes
PASS   while + extractAll across pages    → walked all 3 pages, stopped when the "Next page" button disappeared
PASS   forEach over CSV + if/continue     → 3 CSV rows, skipped 1 marked row, bought the other 2
PASS   switch with three branches         → keyboard / headphones / other gave three different results
PASS   loop + break                       → stopped at the 3rd iteration, did not run all 10
PASS   http fetches data then fills form  → name + address from the API straight into the form, order code ORD-1532
FAIL   http localhost without the flag    → blocked in the right place (SSRF fence, failing is CORRECT)
PASS   back / forward / reload
```

(The fixture's on-screen text is Vietnamese; the two quoted strings above are translated.)

The old 10-case suite (`npm run e2e:workflow`) was rerun after all the changes: still exactly 5 PASS / 5 FAIL as recorded.

A few measurements worth remembering from building this op group:

- **A `<select>` cannot be clicked into.** A `mousePressed` makes the combobox `[expanded]` and the popup appears in the AX tree
  with a full ref for each option, but `DOM.getContentQuads` for an option returns empty, because the popup is an operating-system
  window while `Input.dispatchMouseEvent` injects straight into the renderer. Worse: while the popup is open, a click on another checkbox
  of the page **still arrives and still ticks it**. That is, clicking the coordinates of an item in the popup is clicking whatever lies under it. So
  `select` sets `selectedIndex` and then fires `input` + `change` itself, still moving the mouse there and focusing first to keep part of the trace.
- **HTML5 drag-and-drop: the familiar assumption is wrong.** You often hear "mouse events cannot trigger HTML5 drag,
  you have to use `Input.setInterceptDrags`". Measured on headful Chrome 158 it is the opposite: the sequence mousePressed →
  mousemove(buttons=1) → mouseReleased is enough for the browser to open a drag session and build the `DataTransfer` itself: the page counts
  the full dragstart/dragover/drop/dragend, 5 out of 5 times. The branch that rejected `draggable="true"`, written on that assumption, was removed.
- **`check` is not `click`.** It reads the state first; if it is already right it does not click. This difference only shows
  when running the same workflow twice: `click` would flip back what was ticked.

### Reading CSV/Excel without adding a library

`src/workflow/table-read.mjs` reads `.csv`, `.tsv`, `.json`, `.jsonl` and `.xlsx` by itself: ZIP + XML written by hand with `node:zlib`, because the project's
"no new dependencies" principle still holds. A few things worth recording:

- ZIP is read **from the end-of-central-directory backwards**, not by scanning for local header signatures from the start of the file: a signature can
  appear by chance in the middle of compressed data, and an entry using a data descriptor has size 0 in its local header.
- **An empty cell is dropped entirely from Excel's XML**, so the real position has to be read from the `r` attribute (`"C3"`) and an empty cell inserted
  in the gap. Skipping this step shifts every column after an empty cell by one.
- Dates **are converted**, including Excel's 1900 leap-year bug and the 1904 system of old Macs. Left as is, a "post
  date" arriving in the workflow is `45678`, which nobody can use. The output is `"YYYY-MM-DD"` with no `Z`: an Excel cell carries no time
  zone, and attaching `Z` would be making it up.
- A row missing cells yields `''` rather than `undefined`: `{{param}}` becoming the text `"undefined"` is a wrong post to a social network.

Verification beyond the self-generated tests: ran `parseXlsx` on 9 real `.xlsx` files (Excel and Google Sheets exports, including a file
in Japanese): all read, 5–32 sheets per file, 28k text cells + 4.9k number cells + 45 date cells came out as correct ISO in the range 2024–2026.

**The SSRF fence of `http`** checks by **address**, not by domain name (pointing `my-api.com` at 127.0.0.1 would
defeat it), and checks **right before connecting** with the `lookup` hook of `node:http`. That is the reason for using `node:http` rather than
`fetch`: `fetch` does not let you replace the DNS resolver function, so "resolve first and then call fetch" leaves DNS rebinding open,
the first lookup returning a public IP and the real lookup returning 127.0.0.1. It checks again after **every** redirect; `169.254.0.0/16` is never
opened, even when the flag is on.

## Proxies: declare in one place, used by many profiles

The first version stored the proxy URL **with its password** directly in each profile in `profiles.json`. Buy one proxy plan and build 20
profiles and that password sits in 20 places. When the provider changes the password (they really do, on a schedule) all 20 places have to be edited,
and missing one means a profile silently cannot get online.

Now there is a shared proxy store (`src/proxy/proxies.mjs` → `<DATA_ROOT>/proxies.json`, mode 600): give a proxy route a name, and
profiles point at that name with `proxyId`. The old `proxy: "socks5://…"` route still works unchanged, so profiles that existed before do not
need any edit.

The principle throughout: **a password only goes in, never out.** `GET /proxies`, `GET /profiles`, the UI and the logs only
ever see `scheme`, `host`, `port`, `user`, `hasPassword`. No endpoint can read back a stored password; to
change it you type it again. The only place that gets the real URL is the launcher, when it opens the route. A test scans **the whole response body** of
four endpoints looking for the password string, not just checking each field: add a new field and forget to mask it and it leaks, and a leak
like that is seen by no one.

| Route | What it does |
|---|---|
| `GET /proxies` | The list, with `usedBy`: which profiles are using it |
| `POST /proxies` | Add `{ id, url, label?, note? }` |
| `PATCH /proxies/:id` | Edit the label, note, or URL |
| `DELETE /proxies/:id` | Delete; **409** if a profile still uses it, the error names each profile |
| `POST /proxies/:id/test` | Build a temporary route through the forwarder, ask for the exit IP, close it again |

A few small but deliberate decisions:

- **`POST /proxies/:id/test` takes the URL from the store, not from the body.** Taking it from the body turns this endpoint into a port
  scanner: anyone with the token could order it to open connections to any address. Taking it from the store means it can only test the routes
  the user has declared themselves.
- **A dead proxy still returns 200.** The user clicks Test in order to *know*, so "dead" is an answer, not a 500 error.
- **Changing the URL clears the old test result.** Keeping it would be lying: the screen would still boast "exit IP Japan" while the proxy
  now points at another provider.
- **The forwarder's error message has `//…@` cut out before it travels on.** It can echo the whole URL, and the URL has the password.
- **A profile pointing at a deleted proxy does NOT silently open with the real IP**: it throws right when Start is clicked. Opening a profile
  configured to use a proxy with the real IP is exactly what this tool was born to avoid.
- The port is **required** in a proxy URL. `new URL()` accepts `http://host` with no port; accepting it too would only break once the route
  is opened, by which time the user has already left the form.

The UI has a separate **Proxies** screen: add/edit/delete, and a **Test** button that measures on the spot (exit IP, country, timezone,
response time). A few points of this screen are worth recording because they are all easy to do sloppily:

- **The URL field validates as you type**, with the same rule as the server: a missing port reports at once `Missing port. Correct form:
  socks5://[user:pass@]host:port`, without waiting to be sent up to find out.
- **A password never comes back to the screen.** The edit form leaves the password field empty with a note "leave empty to keep it";
  the proxy card prints the masked URL (`socks5://user:***@…`). There is no way to read it back, even in the DOM.
- **Deleting a proxy that profiles use is blocked with the profile names** and a sentence saying what to do next, instead of a blank
  "cannot delete".
- **An old test result says "Measured 2 hours ago"**, because a number with no timestamp says nothing: the proxy
  may have been dead since yesterday.

The proxy list travels over its own SSE stream (the `proxies` event), so an edit in one tab shows up in another at once, with no reload.

### The `http` op shares the proxy with the tab

The hole noted in the "open items" section of the previous version: the `http` op called directly with the machine's IP while the browser went through the proxy.
Two IP sources in one work session is a linking trace that is certain to happen, not a theoretical risk.

Now `httpRequest` takes `tunnel(host, port) -> Promise<Socket>`, and `src/api/api.mjs` builds it from the internal SOCKS5 port the
forwarder already opened for that very profile. It takes a **function** rather than a port number so that `src/workflow/httprequest.mjs` need not know anything about the
launcher or forwarder, and it can still be tested without building a proxy. And it looks the port up again on **each request**, because if the profile
is stopped and started again in the middle of a long workflow the forwarder hands out a different port.

Measured for real on 2026-12-04 on a real proxy (`npm run e2e:proxy`):

```
  IP of the Chrome tab    : 203.0.113.7
  IP of the http op (via proxy): 203.0.113.7     ← same as the tab
  IP of the http op (direct)   : (the machine's real IP)  ← entirely different
```

Two traps we fell into and that must be recorded:

- **`agent: false` silently turns off the whole tunnel.** Node only calls `createConnection` when the request has **no agent
  at all**; yet `agent: false` means "build a new default Agent", and an Agent opens its socket by itself with
  `net.createConnection`. Result: the request goes out directly with the machine's IP, with no error. Caught because the test called a `.invalid`
  domain and saw `getaddrinfo` run; had the test called `127.0.0.1` it would have "worked" and nobody would have known.
  Dropping `agent` entirely leaves `agent === undefined` and Node uses `createConnection`.
- **Supplying `createConnection` makes Node stop wrapping TLS.** You have to `tls.connect` yourself for `https:`. Skipping this step sends the request
  out as plain text on a route believed to be HTTPS, and a few easygoing servers still answer: silent and fully exposed.
- Node sets `Host: domain:80` by itself when going through the tunnel. Browsers and curl drop the default port, so the form with `:80`
  is a small but real oddity on the server side. Now `Host` is set from `url.host`.

**The SSRF fence is weaker when there is a `tunnel`, and that is conscious:** the domain name is resolved by the proxy, this machine does not ask
DNS at all, so the `lookup` hook (what blocks DNS rebinding) has nowhere to attach. Exactly one layer remains: a URL that writes an internal
IP directly is still blocked, once per redirect hop (with tests including `169.254.169.254` after a 302). Meaning that through
the proxy a domain pointing at the loopback *of the proxy's machine* can still be reached. In exchange: that scenario needs a proxy that has already been
taken over, while going out directly with the real IP happens on every call. `direct: true` on an `http` step is the declared escape hatch,
for internal APIs the proxy cannot reach.

### UI: fixes made from feedback during real use

One session of real clicking exposed many things tests cannot catch, because they break nothing,
they only make the user stop and pause.

**`auto` no longer needs a proxy.** `timezone: 'auto'` means "match the IP the website sees".
With no proxy that IP is the machine's own, so the right answer is the machine's setting. Previously this place
threw the error *"timezone/locale 'auto' needs a proxy"*, and yet the **New profile** template pre-fills `auto`
in both fields, so the app's most default path (create a profile with no proxy and press Start) was
a dead end. Now it takes the machine's `Intl.DateTimeFormat().resolvedOptions()`, cuts off the `-u-` tail and
fills in the missing region.

**A configuration that cannot run is blocked at SAVE time, not at Start.** Reporting at Start is
the wrong time and the wrong place: the user has closed the form and gone on to other things, and the error shows on the profile card
rather than next to the field they filled in wrongly. Now `POST /profiles` and `PATCH /profiles/:id` reject
a `proxyId` that is not in the store. Combined with `DELETE /proxies/:id` already refusing while
profiles use it, with both directions blocked there is no way through the API to create a dangling reference.

The throw in the launcher at open time stays: the proxy store can be edited directly on disk after a profile has been
saved, and then opening a profile configured for a proxy with the real IP is the real harm.

**An error message must name the broken spot.** Paste the template string `http://user:pass@host:port` into the URL field
and the old error was *"Correct form: socks5://[user:pass@]host:port"*, which looks exactly like what was just typed. Now it
says *"The port must be a number, got \"port\""*. `new URL()` only throws one generic error for every kind of wrongness, so
this place has to guess again: missing scheme, port not a number, port out of range.

**Pick a proxy from a list, add a proxy right inside the form.** The profile creation form has a picker for saved proxies
and an **Add proxy** button. There is only one `modalRoot`, so clicking that button puts the proxy form over the profile form:
what was half typed is put away and rebuilt exactly as it was on return, with the proxy just added already selected. Abandoning
midway also returns, losing nothing.

**A pre-filled profile name.** `profile-01`, `profile-02`… taking the smallest free number. Most creations
are quick experiments and the name means nothing; forcing a typed name forces people to stop and invent
something they do not need.

**The "Advanced" section.** The main form is left with exactly two things to decide: the name and the proxy. Timezone, language, a hand-typed
proxy URL and the two fingerprint knobs sit in a collapsed `<details>`, using HTML's own element rather than building one, so keyboard and screen reader support
come for free, and the open state lives in the DOM rather than in JS.

The two fingerprint knobs are **the operating system the site sees** (`fpPlatform`) and the **seed** (`fpSeed`). Exactly two,
because `fingerprint-chromium` only publishes `--fingerprint`, `--fingerprint-platform` and
`--fingerprint-brand`. No extra fields for user agent or resolution: a field wired to nothing
is an empty promise, far worse than having no field. The default seed derives from the profile name; changing it yields
a different device without renaming the directory.

**Timezone and language become searchable fields.** With over 400 timezones a `<select>` is 400 rows to
scroll by hand. `<datalist>` is not used because the browser draws it itself and cannot follow the rest of the UI. A hand-written combobox:
type to filter, arrow keys up and down, Enter to choose, Escape closes the list without also closing the modal
behind it. All the data sits in the DOM, filtering toggles `hidden` on each row, so however many times the modal is rebuilt there is nothing
to synchronize.

Each row carries **which GMT** and the current time there: `Asia/Ho_Chi_Minh · GMT+7 · 11:10`. Offsets that are not whole
hours are still right (`Asia/Kolkata · GMT+5:30`).

**Old timezone names are not a matter of aesthetics.** ICU in Chrome returns `Asia/Saigon`, not
`Asia/Ho_Chi_Minh`; `Asia/Calcutta`, not `Asia/Kolkata`. A real user's real Chrome in
Vietnam reports `Asia/Ho_Chi_Minh`; setting a profile to `Asia/Saigon` builds a rare value by hand,
i.e. adds one more point of identification. The list shows the new name, and the old name can still be found (typing "saigon"
still brings up the right row).

**Toasts drop from the top edge, centered.** The right corner is the easiest place to slip out of view, while
buttons are scattered all over the page.

### Two languages: English and Vietnamese

By default it follows the machine (`navigator.languages`), changeable with two VI/EN buttons in the sidebar, remembering the choice
in `localStorage`.

The dictionary's keys **are the English sentence itself**, not a code like `profile.create.title`. Two reasons:
reading the source still shows the real sentence (`t('No proxy saved yet')` says right away what it prints), and a
missing translation falls back to English, a sentence that makes sense and is only in the wrong language, instead of
the screen showing `proxy.empty.title`. The Vietnamese text lives in one place, the `VI` table of `ui/lib/i18n.mjs`.

Until the repository was opened up, the keys were the Vietnamese sentence and the table held English. They were
switched so the source reads in English for outside contributors; the switch was done by a script that swapped the
table and rewrote every `t('...')` call from the same table, so no sentence could drift. It turned up three strings
the old setup never translated (a hint containing both kinds of quote, which the scan regex skipped, and two strings
written without `t()` at all).

A missing translation breaks nothing at all, so no ordinary test catches it: it only makes the Vietnamese version
show an English sentence. That is why there is a test that **scans the source**, gathers every string passed to `t()`
and checks it against the dictionary. Add a new string and forget to translate it and it is red at once.

The **Design system** page is not translated: it is an internal sample sheet, not a screen users touch.

> **A scar:** the bulk string replacement was done with a script, and the script twice ate into the code. Once
> it treated a `<select>` inside a *comment* as markup and swallowed the code above it; once it changed
> a standalone letter `t` into a new variable name, turning the Vietnamese word "biết" into "biếket" and "WebSocket" into "WebSoct". <!-- lang-exempt: the Vietnamese word being mangled is the subject -->
> Both were because the regex does not know Vietnamese and does not know what is code and what is text. The test that scans the
> source above caught the second one, because the broken string no longer matched a dictionary key.

## Credentials: logging in by itself without the model seeing the password

The problem: workflows that keep accounts alive need to log in with a username, a password and a 2FA code; one site has many accounts running
on many profiles; one account can be used on many profiles (`p1` uses `facebook-1` + `google-1`, `p2` uses
`facebook-2` + `google-1`). The full design, threat model and measurements are in [docs/credentials.md](credentials.md).
What follows is how to use it.

1. Open the **Credentials** section of the UI and add an account (paste the 2FA secret as base32 or a whole `otpauth://` line),
   or choose the **API key / custom** type to store name/value pairs such as `api_key`, `client_secret`.
   The vault master password is **optional**: in the desktop app the vault opens itself with the operating system's key; running
   `npm run ui` without setting a password leaves the key in the `.vault-key` file next to the vault (convenient, but anyone who can copy the whole
   data directory can read the vault), or set `OUTIS_VAULT_KEY` (32 bytes of hex). A password that has been set can be turned off in
   **Vault settings**.
2. Open the profile configuration, the **Auto login** section, and choose a credential for each service.
3. The login workflow holds only reference names:

   ```json
   [{ "op": "navigate", "url": "https://www.facebook.com/login" },
    { "op": "type", "target": { "role": "textbox", "name": "Email or phone number" }, "text": "{{cred.facebook.username}}" },
    { "op": "type", "target": { "role": "textbox", "name": "Password" }, "text": "{{cred.facebook.password}}", "submit": true },
    { "op": "if", "cond": { "exists": { "role": "textbox", "name": "Code" }, "timeoutMs": 8000 },
      "steps": [{ "op": "type", "target": { "role": "textbox", "name": "Code" }, "text": "{{cred.facebook.totp}}", "submit": true }] }]
   ```

   The main workflow puts `ensureLogin` first: if the session is alive (`check`, usually a cookie) it moves on, and if not it runs the login
   workflow above and only then does the work.
4. Custom fields are used just like built-in ones: `{{cred.openai.api_key}}` as the `text` of a `type` step, or concatenated in the
   `headers`/`body` of an `http` step (it cannot sit in `url`). The request is only sent when the URL belongs to the credential's `origins`,
   it does not follow a redirect to another origin, and the secret value is masked in the result:

   ```json
   { "op": "http", "method": "POST", "url": "https://api.openai.com/v1/responses",
     "headers": { "Authorization": "Bearer {{cred.openai.api_key}}" }, "body": { "input": "{{question}}" }, "as": "answer" }
   ```

What blocks misuse:

- A secret can only be typed in a profile that **has** that credential assigned, and only when the origin of the tab **and** of the frame holding the input
  belongs to the credential's `origins`. A prompt injection that tricks the agent into typing the Facebook password into another page is refused
  (measured for real: `localhost:7788` is blocked when the credential declares `127.0.0.1:7788`).
- The workflow result replaces every typed value with `«masked»`, even when a `script` step reads back the password field.
- State lives on the **assignment**: a checkpoint on `p1` does not block `p2` (the site assesses risk by context). Only a **wrong password**
  and a **disabled account** pause auto-login on every profile, because the site counts failed attempts per account.
- When two profiles lose the same account's session they log in one after the other (a TOTP code is usually accepted only once); each assignment gets at most
  2 auto-logins per day (`OUTIS_LOGIN_MAX_PER_DAY`).
- Every typing, refusal, reveal and export writes one line into `credential-audit.log` (never containing a value).
- Profile cookies are now locked with the real Keychain instead of `--use-mock-keychain` (a fixed key sitting in the Chrome binary),
  and the at-rest profile archive is encrypted (`.tar.sbenc`).

Try it on real Chrome with a fake login page (password → TOTP → account page, with a checkpoint):

```bash
node e2e/shop.mjs &
```

```bash
npm run e2e:login
```

Result on 2026-12-05: 11/11 passed: a full three-step auto-login, a live session is not counted again, a different origin is not
typed into, a script reading back the password field is masked, a wrong password blocks other profiles too, a checkpoint blocks only that assignment, and the audit
log holds no password.

The desktop shell gained the `keyring` crate to get the vault key from the operating system's keystore: the app has to be rebuilt
(`npm run desktop:build`) before convenient mode is available.

## Reading pages for LLMs: `outis_read_page`

The original request was to add [microsoft/markitdown](https://github.com/microsoft/markitdown) to condense
HTML before handing it to the LLM. Checking again, both halves of that assumption were wrong for this project, so it
was built in Node, but the problem the request aimed at is real and worse than expected.

**markitdown does not condense web pages.** Reading `_html_converter.py`, its HTML path does exactly two
things: `soup(["script","style"]).extract()` and then takes `<body>`. It does not drop nav, header, footer, sidebar;
it does not extract the main content. It is also a Python library (`requires-python >=3.10,<3.15`, pulling in
`beautifulsoup4`, `markdownify`, `magika`, `requests`), while this project is pure Node with only two
dependencies. Installing it adds a whole runtime and still does not solve the problem that needs solving.

**The project also never sent raw HTML to the LLM.** `outis_snapshot` returns a compressed accessibility tree.
But measured on real pages, it is exactly the part that fails:

| Page | Raw HTML | `outis_snapshot` | `outis_read_page` |
|---|---:|---:|---:|
| Wikipedia, Transformer | 1,119,884 | 40,127 ✂️ **lost 5,027 lines** | 75,604 (the whole article, 4 passes) |
| nodejs.org/api/fs | 1,182,670 | 40,127 ✂️ | 267,145 (the whole page) |
| MDN, Using Fetch | 90,699 | 40,150 ✂️ | **13,052** (the whole page, 1 pass) |
| github.com/microsoft/markitdown | 449,418 | 40,166 ✂️ | **19,530** |
| Hacker News | 32,642 | 21,502 | **4,873** |
| VnExpress (home page) | 1,360,198 | 39,012 | **11,503** |

The three content pages all hit the `MAX_SNAPSHOT_CHARS = 40000` cap and are cut, while the snapshot only says "N more
lines not shown": the model **has no way to read on**. It reads all the menus, the search box and the login
button and then runs out of room before reaching the end of the article. Real text density in the output: snapshot 21–52%,
Markdown 60–85%.

So it was split into two tools rather than fixing the snapshot, because these are two different jobs: **`outis_snapshot` to
act** (every clickable element has `[ref=…]`, so the page frame cannot be dropped), **`outis_read_page` to
read**. A page that needs both calls both.

`src/browser/reader.mjs` divides the roles so every judgment can be tested with a hand-written tree, with no browser opened:
`PAGE_EXTRACT` runs in the page and does one dumb thing: walk the displayed DOM into a small
JSON tree; `stripChrome` drops the page frame; `pickMain` scores to find the article body; `mdFromTree` builds
the Markdown. 20 tests for this part alone.

### Four mistakes that only showed up when measured on real pages

None of these can be seen by reading the code.

**`checkVisibility()` wipes out the whole MDN page.** It returns `false` for `display: contents` because that element
generates no box, but its children are still displayed normally, and MDN puts `display: contents` on
`<main>` itself. Result: the Using the Fetch API page came out with exactly 0 characters of content. We had to go back to
`getComputedStyle`, more expensive but correct; the heaviest page measured (~24k elements) is still under 1 second.

**Wikipedia's references section beats the article.** `<ol class="references">` has 95 citation `<li>`s,
long and dense with commas, scoring 317 while the block wrapping the whole article only scored 198: the model
received the entire citation list. The fix was to remove `li` from the scoring sources (readability.js also only
scores `p`/`td`/`pre`): lists are far more often a table of contents, an article list or a footer than the
article body. A page whose real content sits in a list (Hacker News) lets no one score, and
the safety net returns the whole page, exactly what that kind of page needs.

**A class name used for layout describes what it CONTAINS, not what it IS.** MDN wraps the article in
`<div class="layout__2-sidebars-inline">`. The name matched "sidebar" so the whole article vanished: 18,836 characters
dropped to 122. So two kinds of signal were separated: tag names (`<nav>`, `<footer>`, `<aside>`) are HTML semantics
stated by the page's author, dropped outright; class/id are only guesses, so they are only strong enough to drop a block when it is smaller
than 30% of the whole page. A real sidebar does not take up a third of the article.

**Plural forms.** `id="comments"` slipped through the net while `id="comment"` did not, because the regex demanded a boundary
right after the keyword. One `s?` fixed it, but no one would guess it from reading the keyword list.

### Two decisions worth arguing about

**Link and image URLs are dropped by default.** URLs take 28% of the output on Wikipedia, 32% on the Node
docs, and 51–59% on the VnExpress home page and Hacker News. For reading and understanding they are almost useless,
and wherever you want to click there is already `outis_snapshot` with `[ref=…]`. When the URLs themselves are needed (collecting a list of articles
to walk on) turn on `links: true`.

Images I forgot at first, and only saw when trying it for real on VnExpress: a news CDN's `src` is ~120
characters long because it is full of crop parameters, the home page has a hundred thumbnails, and their `alt` is identical to the headline
right below. Letting `src` follow the same `links` flag took 14,234 characters down to 11,204, 21% less just by
dropping what nobody reads.

**`offset` is a real parameter, not a promise.** The worst failure of the snapshot is not that it is large, but that it cuts and then does not let you
read on. The header of each pass states exactly the offset to call next, and a test checks that
stitching the passes together gives back the exact original: nothing missing, nothing overlapping.

### Remaining limits

- Only the main frame is read. The article is in the main frame; iframes are ads, comment frames, widgets, and
  `outis_snapshot` still shows them when needed.
- `PAGE_EXTRACT` calls the page's own `getComputedStyle`, so a page that deliberately overrides that function can count
  the calls. There is no cheap way around it, and it is the price of knowing which elements are really
  displayed: reading the DOM directly without asking the CSS also picks up hidden menus and the content of unopened tabs.
- `pickMain` is a heuristic. The safety net (if the chosen part has under 25% of the page's text, return the whole page) blocks
  the catastrophic failure measured on the VnExpress home page, where it latched onto a 371-character news box out of a total of
  30,075, but it does not block moderate failures.

## Lessons learned

- `--remote-debugging-port=0` makes `navigator.webdriver` `true`. A specific port must be used; then Chrome does not write the `DevToolsActivePort` file, so the endpoint is obtained through `http://127.0.0.1:<port>/json/version`.
- Turning off `OptimizationGuideModelDownloading` is not enough: Chrome 158 still downloads a 46 MB model. `OptimizationHints` has to be turned off entirely.
- About 90% of a profile's size is components and models Chrome downloads itself, not user data.
- With components blocked, CRLSet and Safe Browsing no longer update with the profile. It was decided to drop the `CertificateRevocation` directory (9.3 MB) too when shrinking a profile: this trade-off is accepted once, not half-accepted.
- Deleting the shader cache makes the next open draw its first frame slightly slower.

- The `TZ` environment variable changes Chrome's timezone on macOS, no CDP needed.
- `--accept-lang` changes `navigator.languages`, but macOS ignores `--lang` so `Intl`'s locale still follows the operating system. `-AppleLanguages` has to be passed as well. Chrome then treats its value as a URL and opens a junk tab; adding a `"^"` element to the array makes the URL invalid and ignored.
- ipinfo.io returns the timezone `Asia/Bangkok` for an IP in Vietnam while the machine is set to `Asia/Ho_Chi_Minh`. The same hour offset but a different name; this may be the timezone deduction at BrowserScan when no proxy is used.
- Chrome often pre-opens a connection to the proxy and then closes it without sending anything; the forwarder does not count that as an error.

- fingerprint-chromium in Docker cannot run on this machine: the Linux build only exists for x86_64, colima emulates it with QEMU and QEMU aborts by itself when Chromium starts (`Assertion failed: p_rcu_reader->depth != 0`), even with `--disable-gpu --no-zygote --disable-crash-reporter`. The Docker part has been removed from the repo. To try again you need Rosetta for colima (this machine does not have Rosetta 2 installed) or a real x86_64 Linux machine.
- The macOS build of fingerprint-chromium stops at 148; version 150 only exists for Linux x86_64 and Windows.

- Chrome 158 maps `Asia/Ho_Chi_Minh` to `Asia/Saigon`, both when set by `TZ` and by CDP `Emulation.setTimezoneOverride`. Every real Chrome in Vietnam also reports `Asia/Saigon` and also loses 10% at BrowserScan, so this is the site's scoring rather than a trace of ours; blending into the crowd matters more than the number.
- ipinfo names the timezone after a large nearby city: a Vietnamese IP comes out as `Asia/Bangkok` (Thailand). Now the launcher only uses that name for countries with many timezones; for a one-timezone country it takes the standard name from the CLDR data already in Node (`Intl.Locale.getTimeZones`).
- Two different profiles sharing one proxy still get the same visitor ID at Fingerprint.com. Changing the IP, timezone and language is enough to change the visitor ID compared with no proxy, but not enough to separate two profiles from each other. A patched engine is needed to reach the POC's first goal.
- `Default/Web Applications` only holds 98 PNG icon files for 7 preinstalled Google web apps; the sha256 of the whole tree is identical across p1–p4 even though the four profiles browsed differently, and a profile freshly created by Chrome 158 itself does not have this directory. Delete it and Chrome still runs and does not rebuild it. It weighs 952 KB, about 30% of a cleaned profile.
- `Default/MediaDeviceSalts` is a SQLite file holding the salt that derives the `deviceId` of `enumerateDevices()` per origin. Cloning a profile and copying this file makes the two profiles return the same `deviceId` for the same site, exactly the kind of linking the POC wants to avoid. `cloneProfile` deletes it by default and Chrome recreates it.
- Two cloning spots remain unhandled: `Local State.user_experience_metrics` (`provisional_client_id`, the entropy sources) and `Default/Preferences.enterprise_profile_guid` differ between profiles and will be copied as they are. These ids go to Google and web pages cannot read them, so they are not fixed yet.
- `--use-mock-keychain` encrypts cookies with a fixed key sitting in the Chrome binary: copy the profile directory elsewhere and open it with mock and the cookies are still readable, i.e. whoever gets the directory gets into the account without a password or 2FA. Switching the flag back and forth on the same profile loses all cookies in both directions. The flag was dropped, with a cookie migration pass for old profiles; the measurements are in [docs/credentials.md](credentials.md).
- `--remote-debugging-pipe` makes `navigator.webdriver` `true` on Chrome 158, just like `--remote-debugging-port=0`. It cannot be used to hide the debug port.

## Downloading the patched engine

The patched engine was shelved because the development machine could not install outside software and the Docker route failed (see Lessons). What changed: the user asked for the app to fetch it by itself on first launch. A download into the data folder needs no installer, no admin rights and no Docker.

- `src/engine/engines.mjs` pins one build per OS: macOS `148.0.7778.215` (`.dmg`, 140 MB), Linux and Windows x86_64 `150.0.7871.186` (`.tar.xz`, `.zip`). Size and sha256 come from the GitHub release API. Other platforms report `unsupported` and stay on Chrome.
- The file is hashed while it streams and is never unpacked unless the size and hash match. Unpacking uses the OS's own tools: `hdiutil attach -readonly` + `ditto` for the `.dmg`, `tar` for the others. The result goes to `<data>/engines/fingerprint-chromium/<version>/`, and `installed.json` records the binary path; the launcher's `ENGINES['fingerprint-chromium'].bin` is a getter that reads it, so profiles opened after the download use it without a restart. A record pointing outside the engine folder is ignored rather than executed.
- On macOS the Mach-O header is checked: an x86_64-only build on Apple Silicon without Rosetta is refused with a clear message instead of failing later at launch. The pinned 148 build turned out to be thin arm64 and ad-hoc signed, so it runs on Apple Silicon without Rosetta (`Chromium 148.0.7778.215` from `--version`). Node's `fetch` sets no quarantine attribute, so Gatekeeper does not block the first launch.
- The Local API starts the download in the background when it runs as the main process and the engine is missing (`OUTIS_FP_AUTO_INSTALL=0` turns this off; tests and the MCP's embedded server never start it). Progress goes to the UI as an `engines` SSE event about once per percent, without rebuilding the profile snapshot. The UI shows a banner with a progress bar, and Retry on error.
- A download that sends no data for 60 seconds is aborted, so a dead connection ends in `error` (with Retry) instead of `downloading` forever. The `.part` file and the unpack folder carry the pid and a random suffix, so two servers on one data folder cannot overwrite or delete each other's files; whichever finishes second keeps the first copy if it is already recorded, since a running profile may use it. A `.part` untouched for an hour is treated as left by a crash and deleted.
- New profiles get `engine: "fingerprint-chromium"` once it is installed, except clones, which keep the template's engine (a Chrome 158 profile cloned into the 148 folder would not open). Persistent profiles now default `--fingerprint-platform` to the host OS, like temporary ones; it used to be `macos` everywhere. Existing profiles keep their engine: switching engine moves a profile to `profiles/<engine>/<name>`, and a profile written by Chrome 158 cannot be opened by Chromium 148 anyway.
- Tried for real on macOS Apple Silicon: the first server start after the change downloaded, verified, unpacked and recorded the engine in about a minute (369 MB unpacked). Not measured yet: the fingerprints themselves (Next plan, item 1). The Linux and Windows builds are pinned but untried.

## Next plan

In order of priority:

1. **The patched engine: measuring dropped (2026-12-12).** Outis fetches fingerprint-chromium on first launch (see "Downloading the patched engine"). What was measured on macOS 148 is in "Open items and risks" (visitor IDs per seed, device switches, canvas); no further fingerprint measuring is planned, including the Linux and Windows builds, and it is no longer a gap before production.
2. **Record the Turnstile results** for the patched engine, opened by hand and through automation.
3. **Network layer: done.** Tried with a real HTTP proxy; WebRTC and DNS leaks gone, BrowserScan up to 90%. What remains is small: detecting a dead proxy while running, and rotating the proxy per profile.
4. **Local API: the missing parts are done.** There are now `DELETE /profiles/:id`, `POST /profiles/:id/netcheck`, `freeze`/`unfreeze` (SIGSTOP/SIGCONT on the whole process tree), and the set of workflow endpoints. State events are now pushed through `GET /events` (SSE, chosen over WebSocket because the stream only flows one way); the UI no longer polls on a cycle, only falling back to the old way when the stream breaks.
5. **AI agent: the MCP server exists and has been run for real through Claude Code.** Reading iframes and screenshots are done (see above). Dynamically loaded content was tried: a button that only appears after 4 seconds can be waited for by `waitFor`/`click`, and on timeout it reports clearly how long it waited. Still missing: trying on a large real site (a social network) rather than a fake page. `poc/shard-agent` could not be found on the machine so this part was written fresh.
6. **Workflows: the record–replay loop is done, long flows have been tried.** This is the part that decides the tool's real cost; see the dedicated section below. A 16-step recording across 6 screens with 10 cases was really run, finding and fixing 3 bugs that only show when crossing many screens. Still missing: `nth` is still only a position so a reordered list points at another item with no one the wiser, and context around the element needs to be recorded too (the parent heading, say); and there is no branching step or `back` yet.
7. **Profile shrinking: wired into the running flow.** A profile with `compress` on has `stopProfile` compress the directory into `profiles/<name>.tar.zst` and delete the directory, and `startProfile` unpacks it again by itself. `POST /profiles` accepts `template` to create a new profile with `cloneProfile`. The `unknown` group has been classified: about 0.018 MB per profile remains. `DIPS`, `Reporting and NEL`, `Device Bound Sessions`, `Network Action Predictor`, `VideoDecodeStats` are all **kept**: measured, they hold data generated by web browsing and pages can read them (`decodingInfo()` reads the two video stores directly). `ServerCertificate` is also kept, but for a different reason from the old note here: the real schema is `certificates(sha256hash_hex, der_cert, trust_settings)`, a trust store set by the *user*, not a certificate cache, so deleting it silently changes how TLS is validated. The component updater packages can also be dropped (`CertificateRevocation` 9.3 MB, `OnDeviceHeadSuggestModel` 7.7 MB, `ActorSafetyLists`, `ZxcvbnData`…, p2 shed 23 MB) because they are pre-signed Google data, identical on every Chrome of the same version, and 5/6 real profiles never had them in the first place, including profiles that passed bot-detection. `segmentation_platform` (holding only `ukm_db`), `shared_proto_db` (all feature-reminder counts, but a shared store so a Chrome upgrade needs re-checking) and `Affiliation Database` are dropped too. Still pending a decision: `Default/Extensions` + extension storage (the extension policy has to be settled first), `Collaboration`/`DataSharing`, `heavy_ad_intervention_opt_out.db`, `Site Characteristics Database`. Not measured with a large profile (tens of MB) and not tried when two processes open the same compressed profile.
8. **Concurrency: a RAM cap, a freeze button, staggered opening, and adopting orphaned Chrome.** If the server is `kill -9`'d Chrome stays alive but the pid/port in RAM are lost entirely. Now each open profile has a record `<DATA_ROOT>/run/<name>.json` (written to a temp file and then `rename`d to be atomic, 0600). At startup it re-checks: a dead pid means the record is dropped and orphaned `Singleton*` files are cleaned; a live pid means probing `/json/version` on the exact old port and comparing `webSocketDebuggerUrl`, a string containing a UUID generated fresh on every run so a match is that very instance, not a reused pid. The middle case (pid alive, CDP silent, possibly `freeze`d) is **not adopted but also does not open a second one**, and reports with the pid so the user can clear it. All three cases were tried for real. The Local API calls `adoptOrphans()` right after `listen`, and then writes the adopted profiles into its session list, so the UI draws "running" rather than "stopped". End-to-end test: open a profile, `kill -9` the server (10 Chrome processes survive), start a new server on another port → *"Adopted 1 profile still open: crashtest"*, `GET /profiles` returns `running`, pressing Stop closes it cleanly. A gap remains: the forwarder died with its parent process so an adopted profile loses its network route, but it fails closed and does not leak the real IP. `canLaunch()` blocks before opening, and `freeze`/`unfreeze` use SIGSTOP/SIGCONT on the whole process tree. Staggered opening exists: each `startProfile` call asks for a time slot, 1200 ms apart (`OUTIS_LAUNCH_GAP_MS`) because Chrome takes ~1.2 seconds to reach the point where the CDP port exists. It reserves a slot rather than queueing behind each other, so one hung Chrome does not block the whole row. `live` is now a `Map<name, Promise>` so a duplicate call for the same name while one is half open returns that same open (no second Chrome on the same `user-data-dir`), and `canLaunch()` also counts those queued.
9. **Launcher UI: wired to the Local API.** `ui/` holds tokens, class recipes and a component set built from ChatGPT's mockup (the mockup file is no longer in the repo), built with Tailwind CSS v4; the rules are in [ui/README.md](../ui/README.md). Run `npm run ui` and open <http://127.0.0.1:7777/>. Tried with a real Chrome 158: create a profile, open (RAM 724 MB over 10 processes), edit configuration, close and compress. The Freeze button, deleting profiles, Network check in the drawer and the Workflows section all exist. Packaging with Tauri also exists (`desktop/`). The macOS app stays unsigned and not notarized by decision (2026-12-12: no Apple Developer ID); users allow it once in Privacy & Security, as the README explains. Astryx is not used.
10. **The humanize layer: all four surfaces are in.** See the measurement table in the dedicated section below. ASCII text is typed key by key with a lognormal rhythm; accented text is inserted directly with `Input.insertText` (a deliberate decision, see the section above). Scrolling uses `Input.dispatchMouseEvent` of the `mouseWheel` kind, splitting the distance into several uneven notches rather than jumping in one go with JS. The mouse follows a Bezier with timing computed by Fitts's law, and drifts around while waiting. Typing wrong and correcting exists but is **off by default**; the reason is in the section below. A real Telex IME is only built if we meet a site that measures typing rhythm.
11. **Credentials and TOTP: done on 2026-12-05.** An envelope-encrypted vault (key in the OS keystore via Tauri, or the vault master password), assigned many-to-many to profiles, login state per assignment, secrets that can only be typed in an assigned profile and on the right origin, `ensureLogin` logging back in by itself, a management UI and TOTP codes. What remains: measuring on the real Facebook/Google (is a used TOTP code rejected, what does a checkpoint look like), Touch ID / Windows Hello for the Reveal button, trial-building `keyring` on Windows/Linux. Details in [docs/credentials.md](credentials.md).

## Open items and risks

- The Local API guard (`src/browser/apiguard.mjs`) checks a tab before input actions, not after: a page that redirects its tab to the API between that check and a coordinate click, raw mouse event or key press gets that one blind input delivered to the UI page (refs from the old page do not resolve there). Closing it fully would need request blocking (the Fetch domain) in every tab, including tabs never attached.
- The vault: malware of the same user that has `.api-token` **and** can connect to the CDP port can still get secrets (navigating a tab to the right site by itself and asking the API to type, or reading the input after typing). Anyone with the token can set the first vault master password while the vault has none. The "Chrome Safe Storage" cookie key is shared with the personal Chrome. The full list is in [docs/credentials.md](credentials.md#known-limits).
- A prebuilt engine binary from an individual is a supply-chain risk because it holds all the cookies and accounts. The pin + sha256 only proves we get the same file we pinned, not that the file is clean: whoever bumps the pin must check the release first. Building from source remains the stronger option.
- The macOS build is ad-hoc signed and stops at Chromium 148, ten versions behind stock Chrome 158. A site that compares the UA version with what is current may score that, and newer web features are missing. The project publishes no newer macOS build.
- The cookie count of `p4` dropped from 63 to 58 after one reopen; which cookie was lost has not been determined.
- Once, deviceandbrowserinfo returned no result right after a cache cleanup; two reruns were normal, the cause is unclear.
- The Fingerprint demo's smart signals cannot be read from the page yet; only the visitor ID has been obtained.
- Optimizations such as `--disable-gpu`, blocking images/media change or expose the fingerprint; they should only be per-profile options.
- Headless is a per-profile option (`headless`). Measured on 2026-12-09, macOS, Chrome 158 and fingerprint-chromium 148: `--headless=new` alone put `HeadlessChrome` in stock Chrome's User-Agent (not in client hints) and made both engines report an 800x600 screen at devicePixelRatio 1 and colorDepth 24. Headless Chrome also refuses more than one non-switch argument (exit code 13, "Multiple targets are not supported in headless mode"), and the macOS `-AppleLanguages (<locale>,"^")` value is one; without it `Intl` stays on en-US while `navigator.language` follows `--lang`. So with a locale on macOS the first page is opened over CDP instead of on the command line (`launchTargets`). `src/profile/headless.mjs` passes the host screen via `--screen-info` (physical pixels, read from NSScreen) and, at the time, stock Chrome's headed UA via `--user-agent`. webdriver, plugins, WebGL renderer, permissions, visibilityState and client hints were the same with and without a window. Not measured: GPU/canvas output differences, colorDepth on screens other than a built-in retina display (`parseMacScreen` assumes 30 when the scale is above 1, 24 otherwise), font rendering, behavior on bot-check sites, and the Linux/Windows fallback screen (1920x1080).
- Stock Chrome removed (2026-12-09). Measured headed against headless on the bot-check sites of `scripts/check.mjs`, temporary
  profiles with the same seed and window: on fingerprint-chromium 148 every reading matched, Fingerprint.com's visitor ID
  included (browserscan bot checks all "Normal", authenticity 90% both ways, 25+ probed signals identical: screen,
  media devices, voices, canvas hash, WebGL, fonts, permissions, media queries). On stock Chrome 158 the `--user-agent`
  fix emptied the high-entropy client hints (`fullVersionList`, `architecture`) and the visitor ID changed. Production only
  runs fingerprint-chromium, and stock Chrome shows the real device anyway, so it was taken out: no `engine` field,
  no `OUTIS_CHROME_BIN`, no UA rewrite. Profiles live in `profiles/fingerprint-chromium/<name>`; an old Chrome folder
  under `profiles/<name>` is neither read nor deleted (Chromium 148 must not open a Chrome 158 profile, and its cookies
  are sealed by Chrome's own key), so such a profile starts logged out. deviceandbrowserinfo returned an empty page on all
  four runs, with or without a window, so it says nothing either way.
- Seeds against Fingerprint.com (2026-12-09 and 2026-12-10, macOS, fingerprint-chromium 148, temporary profiles).
  Seeds 111111, 222222 and 333333 got the same visitor ID, with or without the `px` proxy and headless or not. The
  cause was the choice of seeds: the engine picks `deviceMemory` from the seed (8, 16 or 32; it followed seed mod 3 on
  every seed tried), and those three seeds are all multiples of 3. Seeds 1, 2 and 3 got three visitor IDs; seeds 4, 5,
  6, 99999 and 1234567 fell back into those three, matching their `deviceMemory`. What did not move the visitor ID:
  `hardwareConcurrency` (the seed picks it, from 4 to 26; `--fingerprint-hardware-concurrency` overrides it), the WebGL
  renderer (Apple M2 / M4), `platformVersion` (`--fingerprint-platform-version`), canvas and audio noise, the exit IP,
  timezone, language, `--disable-spoofing=font`, `--force-device-scale-factor=1`, and the brands Opera, Vivaldi and
  Chromium. What did: `--fingerprint-brand=Edge`, and headless with `--screen-info` (a screen with no menu bar), whatever
  the size. So one Mac gives about three Fingerprint.com identities through the seed; many profiles on one machine will
  share them. Stock Chrome 158 on the same 16 GB Mac reports `deviceMemory` 16, so 16 and 32 are not a tell.
- Canvas `measureText()` (same setup): with canvas spoofing on, `measureText('Outis mmmWWWiii').width` came back near 0
  (-0.001 to 0.001) for every seed and font, where a real browser returns about 155 px; a page measuring text sees
  something no real browser does, and canvas text layout breaks. `--disable-spoofing=canvas` gives the real width
  (154.960) and is the only switch that does: `--fingerprinting-canvas-measuretext-noise=0|false` and
  `--disable-features=FingerprintingCanvasMeasureTextNoise` change nothing. It also turns off the canvas image noise,
  which Fingerprint.com ignored anyway (same visitor ID with and without it). Outis now always passes
  `--disable-spoofing=canvas`, so all profiles on one machine share the machine's real canvas, which many Macs of the
  same model share too.
- Device switches (2026-12-10, macOS, fingerprint-chromium 148), read back from the page: `--fingerprint-hardware-concurrency`
  sets `hardwareConcurrency`; `--fingerprint-platform-version` sets the client-hint `platformVersion` (the UA keeps
  `10_15_7`); `--fingerprint-brand=Edge` gives a consistent Edge (`Edg/148` in the UA, "Microsoft Edge" in the brands);
  `--disable-spoofing=audio` gives the real audio sum and `=gpu` the real GPU ("Apple M5" on this machine instead of
  the seed's M2/M4). Not offered, because the page sees a contradiction: `--fingerprint-brand-version=147...` changes
  the client hints but the UA still says `Chrome/148.0.0.0`; Opera and Vivaldi only remove the Google Chrome brand
  (no `OPR/` in the UA); `Chromium` ends the UA with `chromium/chromium`. `--fingerprint-screen-width/-height`,
  `--fingerprint-device-scale-factor` and `--disable-spoofing=font|clientrects` changed nothing measured with a
  window. There is no switch for `deviceMemory`. These became the profile settings `fpPlatformVersion`, `fpCpuCores`,
  `fpBrand` and `fpKeepReal`, and the "New fingerprint" reset picks its new seed in another mod-3 group.
- More visitor IDs per machine were looked for, and none found (December 2026, macOS, 148). CDP has no
  `deviceMemory` override either: the protocol of this engine lists `Emulation.setHardwareConcurrencyOverride`,
  `setUserAgentOverride`, `setDeviceMetricsOverride` and the screen commands, nothing for memory (and an override from
  CDP would need `Runtime`/`Page` attached to every page, which pages can notice). Headless with a different screen
  through `--screen-info` (1512x982 with the Dock at the bottom or on the left, 1440x900, no work-area insets) kept the
  same visitor ID as the plain window. So the limit stays: about three visitor IDs per machine, six with the Edge brand;
  more separate identities need more machines or VMs.
- Using this tool to get around a platform's anti-fraud is a violation of their terms.
- The agent reads untrusted web content inside a logged-in profile: a page can inject instructions to trick the agent (prompt injection). The tool descriptions remind the model to treat page content as data, but that is not a barrier; the agent should only be given profiles that hold no important accounts.
- A string with characters outside the US keyboard (accented Vietnamese, CJK) is inserted in one go with `Input.insertText` rather than typed key by key, so the page **sees no keydown** for that segment. A page that measures typing rhythm sees text appear without keys, unlike a real person typing with a Telex IME (many ASCII keys plus composition events). In exchange there is no longer a `keyDown` with an empty `code` and `keyCode` 0, something a physical keyboard never produces. It only matters for sites doing keystroke biometrics; no site in the check suite has been met that does that.
- The machine's physical mouse pointer also generates real `mousemove` into the page. When the Chrome window sits under the pointer, the page sees two pointers jumping back and forth; CDP cannot hide this, so put the window elsewhere or run on a machine nobody touches.
- MCP uses `Page.enable`, `Emulation.setFocusEmulationEnabled`, `Accessibility.getFullAXTree`, `DOM.*` and `Runtime.evaluate` (only to read `document.readyState`). These commands have not been measured against bot-check sites. Focus emulation (December 2026) came from the Windows and Linux e2e runs: with two profiles open, a click in the window behind did not keep keyboard focus, so credentials were not typed; macOS did not show it. With it, a tab reports `document.hasFocus()` true as the window a person types in does.
- The CDP port of an open profile has no auth: any process on the machine can connect if it finds the port. Web pages cannot, because Chrome rejects a WebSocket with an Origin header.
- Automation libraries attaching to `session.wsUrl` (Playwright, Puppeteer) usually turn on `Runtime.enable` by themselves, which web pages can detect; the CDP client in `src/profile/launcher.mjs` does not turn it on.
- ~~Two Node servers running in parallel on the same DATA_ROOT will both adopt the same Chrome.~~ Fixed: `acquireServerLock` (run/server.lock, pid + boot time, created with link()) makes the second server refuse to start. Taking over a stale lock is best effort: two servers starting in the same instant after a crash could still race.
- JS dialogs now close by themselves, but `confirm`/`prompt` are declined by default: a workflow that *needs* to press OK silently fails to do its job. The snapshot reports it, but there is no way yet to declare "accept this dialog".
- The `http` op through a proxy defeats the DNS fence (see the section "The `http` op shares the proxy with the tab"): the name is resolved by the proxy so this machine has no address to inspect. Only the layer that blocks a directly written IP remains.
- `POST /proxies/:id/test` opens a temporary route on the forwarder. Temporary route names start with `#` so they do not collide with profile names; at most 4 tests run at once, the rest get 429.
- The proxy store has no route for MCP: the model cannot list or choose proxies, only the user can through the UI. Deliberate, because creating a proxy involves credentials.
- `focus` uses `DOM.focus`, **leaving no behavioral trace at all** (no mousemove, no mousedown). `type` still clicks for real; `focus` is only a detour for places that cannot be clicked.
- `select` does not support `<select multiple>`, nor custom dropdowns built from div/li (the error message tells the model to click to open and then click the item).
- Drag and drop has no measured minimum-distance threshold: the shortest path is 6 points in ~70 ms, so dragging two elements lying right next to each other is the thinnest case, and whether Chrome opens a drag session is unknown. Headless has not been measured either.
- `readTable` reads the whole file into RAM, no streaming. Files are capped at 100 MB and an `.xlsx` at 512 MB unzipped (`maxOutputLength` stops a zip bomb inside the inflater).
- `allowLocal: true` opens loopback for **every** port, including 7777 of the Local API and Chrome's CDP port. Turning this flag on opens the door to workflows on your own machine.
- `httpRequest` has never run real HTTPS (the sandbox has no network); the code path is shared with HTTP, differing only in `https.request`. ZIP64 also only has code so far, with no sample file >4 GB to try.
- Writing results back out exists: the `writeData` op (`writeTable` in `src/workflow/table-write.mjs`) appends rows to a `.csv`/`.tsv`/`.txt`/`.json`/`.jsonl`/`.xlsx` file (an `.xlsx` is read and written again).
- `validate` checks `{{out.x}}` variables **optimistically**: a name set inside an `if` branch still counts as existing for later steps. Checking strictly means simulating every branch; missing a few rare cases is better than blocking a correct workflow.
- `cloneProfile` copies with Node's `cp` and `COPYFILE_FICLONE_FORCE` (APFS clonefile, btrfs/XFS reflink) and falls back to a plain copy; on Linux CI (ext4) the fallback runs on every test.
- The whitelist in `src/profile/shrink.mjs` was built from the contents of p1–p5, all profiles with no extensions and no real account logged in. A profile with extensions will also have `Default/Extensions`, `Local Extension Settings`, which currently fall into the unclassified group and so are kept: safe but not yet correct.
- The forwarder's local port has no auth: any process on the machine can use the profile's proxy while the profile is open.
- The forwarder uses a pair of threads per connection, capped by `OUTIS_MAX_CONNS` (default 256); needs re-measuring when running many profiles.
- When no proxy is used, the launcher does not yet tighten WebRTC so IPv6 still leaks through STUN.
- The `-AppleLanguages` trick relies on how Chrome 158 filters URLs on the command line; it must be re-measured when the version changes.
- Profiles `p2`–`p3` were created before the cleanup step existed and so are still heavy; they can be deleted when no longer needed for comparison.
- Windows and Linux: CI runs the unit suite there and drives the pinned fingerprint-chromium build through the e2e suites, but nobody uses either day to day. Unmeasured: the Linux cookie key without a Secret Service (see docs/credentials.md); the `--fingerprint-platform` default for the patched engine off macOS.
- **`profiles/p1` was lost.** When `DELETE /profiles/:id` was added, an old test in `src/api/api.test.mjs` asserted that `DELETE /profiles/p1` returns 404, which was true back then because the route did not exist. Once the route existed it deleted for real, and the fake launcher in the test spread (`...launcher`) and so used the real `deleteProfile`. The measurement results in `out/chrome/p1` survived, but the profile directory cannot be recovered. Fixed by overriding `deleteProfile` in the fake launcher. Lesson: a test that runs on a fake launcher made by spreading the real module turns every function newly added to the module into a path leaking out to real data.


## References

- fingerprint-chromium: https://github.com/adryfish/fingerprint-chromium
- CloakBrowser: https://pypi.org/project/cloakbrowser/
- Camoufox: https://github.com/daijro/camoufox
