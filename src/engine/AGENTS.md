# src/engine: the fingerprint-chromium download and external engines

Downloads and installs the patched engine (fingerprint-chromium) into the data folder so a fresh install gets
per-profile fingerprints, and keeps the records of external engines: browsers the user installed and registered by
path, which Outis launches but never installs (design: `docs/multi-engine.md`). The repo rules are in the root `AGENTS.md`; this file only adds what is true for this folder.

## Where to start

- `engines.mjs`: the pinned builds per OS, the download (hashed while it streams), unpacking with the system's
  tar/hdiutil, and `installedBin`/`FP_ENGINE` that the launcher uses.
- `external.mjs`: the external engine store (`<data>/engines.json`): validation (absolute existing `bin`, flags with
  placeholders, owned flags refused), `engineArgs` (placeholders filled from a profile's settings), `fieldsOf` (which
  `fp*` settings an engine can take), and the in-use guards (`usersOf`, `needs`) passed in by `src/profile/config.mjs`.
- `routes.mjs`: Local API `GET/POST /engines`, `PATCH/DELETE /engines/:id` and
  `POST /engines/fingerprint-chromium/install`; progress and changes are pushed on the `engines` event. `ensureEngine`
  installs on first launch unless `OUTIS_FP_AUTO_INSTALL=0`.

## Must stay true

- Every build is **pinned**: exact URL, size and sha256. A file whose hash does not match is never unpacked.
- No external dependencies: Node's `fetch` and the system's unpackers only.
- Outis never downloads, updates or runs anything to check an external engine; it only checks the path exists. A
  record has no environment or secret field, and flags Outis owns (user-data-dir, proxy, remote debugging, WebRTC
  policy, headless) are refused, so an engine cannot escape the profile's folder or proxy. Flags that make Chromium
  start another program (`LAUNCHER_FLAGS`) are refused too: the API token is in the UI page, so an engine record must
  not become a way to run any command line.
- An engine in use cannot be removed, and an edit cannot drop a placeholder or platform its profiles use.

## When you change this folder

- A new pinned build or a changed install flow: `CHANGELOG.md`, `docs/technical-guide.md` (Requirements), and
  `.agents/skills/outis/references/troubleshooting.md` if the error messages change.
- A route: the route table in the header of `src/api/api.mjs`, `docs/technical-guide.md`, `.agents/skills/outis/references/local-api.md`.
- External engine rules (placeholders, owned flags, record fields): the External engines section of `docs/technical-guide.md`,
  `.agents/skills/outis/references/local-api.md`, `docs/multi-engine.md`, and the Engines view in `ui/lib/app/engines.mjs`.
- Tests: `engines.test.mjs` (with a fake `fetch`), `external.test.mjs`.
