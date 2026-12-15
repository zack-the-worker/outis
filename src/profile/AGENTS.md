# src/profile: profile lifecycle

A profile is one user-data-dir plus one engine process of its own: fingerprint-chromium by default, or an external
engine the user installed (`engine`, fixed at creation). This folder creates, opens,
closes, archives and recovers profiles. The repo rules are in the root `AGENTS.md`; this file only adds what is true
for this folder.

## Where to start

- `launcher.mjs`: opens a profile (`startProfile`, `startTempProfile`) and closes it (`stopProfile`); the Chrome flags,
  cookie-key migration and cache cleanup on close. It **re-exports every sibling module**, so the rest of the code
  imports from here (`src/api/api.mjs` passes it around as `lib`).
- `config.mjs`: `ROOT`, `DATA_ROOT`, `profiles.json` (`confOf`, `saveConf`), `normalizeConf` (what a profile's
  configuration may contain), the shared proxy store, the engine flags (seed, platform and the other `fp*` device settings) and `freshFingerprint`
  (the new device behind "New fingerprint"). Also the engine binding: `engineIdOf`, `engineFor` (the managed engine or
  an external one from `engineStore`), `profileDir(id, engine)` = `profiles/<engine>/<id>`.
- `storage.mjs`: profiles on disk: list, create (optionally cloned from a template), delete, clear the browser data, size, and the compressed or
  encrypted archive a closed profile is packed into.
- `temp.mjs`: temporary profiles (`tmp-xxxxxxxx`), their folders and their random configuration.
- `forwarder.mjs`: the Rust SOCKS5 forwarder process and each profile's route through it, proxy tests, and the exit
  IP's country turned into a timezone and locale.
- `limits.mjs`: how many profiles may run at once (count and free RAM), the ledger of live profiles, the staggered
  launch queue.
- `adopt.mjs`: surviving a crash of the server: run records in `run/`, re-adopting or closing orphaned Chromes, the
  one-server-per-data-folder lock.
- `cdp.mjs`: the minimal CDP client (`connect(wsUrl)`); it never sends `Runtime.enable`, which pages can detect.
- `shrink.mjs`: compress, unpack and clone profiles, and the list of disposable caches (`DISPOSABLE`).
- `lasturl.mjs`: remembers the last page so the next launch reopens it (`reopenLast`), and reads the page a running
  profile shows (`pageUrl`) for reopening it in the other mode.
- `headless.mjs`: the flags that run a profile with no window without the page noticing.
- `tools.mjs`: MCP tools `outis_list_profiles`, `outis_start_profile`, `outis_stop_profile`.

The Local API routes for `/profiles` and `/temp-profiles` live in `src/api/api.mjs`.

## Must stay true

- Everything on disk goes under `DATA_ROOT`. Tests set `OUTIS_DATA_DIR` to a temporary folder; never let a test reach
  the real `profiles/`.
- `ROOT` is the repo root (two levels up from this folder): `forwarder/` and `ui/` are found from it.
- The folder is named `profile`, not `profiles`: `.gitignore` ignores every `profiles/` folder.
- A profile's **id** never changes: it is the folder, a command-line argument, the forwarder id, the credential binding
  key and the source of the default fingerprint seed. The **name** people see is `name` in `profiles.json` (`cleanName`,
  `sameName`, `idFromName` in `config.mjs`); renaming touches nothing else. Temporary profiles have no name.
- A proxy password is never returned or logged; profiles point at a stored proxy by `proxyId`.
- A profile's engine never changes, and a clone stays on its template's engine. An external engine gets the same
  data folder, proxy, WebRTC policy and CDP port as fingerprint-chromium; the device checks (`fpCheck` errors) and the
  cookie-key migration apply to fingerprint-chromium only.
- Siblings never import `launcher.mjs` (that would be an import cycle); they import each other directly.

## When you change this folder

- Profile configuration (`normalizeConf`): the route table in the header of `src/api/api.mjs`, `docs/technical-guide.md`,
  `.agents/skills/outis/references/local-api.md`, and the profile form in `ui/`.
- An MCP tool in `tools.mjs`: the tool table and tool count in `docs/technical-guide.md`, `.agents/skills/outis/SKILL.md`, `src/mcp/mcp.test.mjs`.
- Environment variables (`OUTIS_*`): the Configuration table in `docs/technical-guide.md`.
- Tests: `launcher.test.mjs`, `config.test.mjs` (engine binding, with a fake engine script), `shrink.test.mjs`, `lasturl.test.mjs`, `headless.test.mjs`. Code that needs a real Chrome
  is covered by the e2e suites (`npm run e2e:*`), not by `npm test`.
