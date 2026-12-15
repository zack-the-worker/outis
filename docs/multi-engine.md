# Design: external engines (bring your own browser)

Status: **implemented** (phases 1-3 below). Written and built 2026-12-11.

Before this, Outis ran one engine: fingerprint-chromium, downloaded and pinned by `src/engine/engines.mjs`. This document
lets a user pick another Chromium-based browser they installed themselves (CloakBrowser, ShardBrowser, a build of
their own) for a profile, and drive it with everything Outis already has: the proxy forwarder, CDP, workflows, the
Local API and the MCP tools.

## The principle: Outis launches it, the user owns it

fingerprint-chromium stays the one **managed** engine: Outis downloads, pins, verifies and measures it.

Any other engine is **external**. For an external engine Outis does not:

- download, install, update, pin or verify it;
- hold, read or pass its license key, or check that the user's use complies with its license;
- vouch for its fingerprint, its stealth or its leak protection;
- ship code that knows a particular engine (no CloakBrowser adapter, no per-engine error table).

Outis does:

- let the user register the engine (a path to its executable plus the flags it wants);
- launch a profile with it, with the same isolation and proxy flags as any profile;
- drive it over CDP like any profile.

The UI, the technical guide and the API say this plainly where an external engine is registered or chosen.

## Goals and non-goals

Goals:

- A profile picks its engine when it is created; fingerprint-chromium stays the default, and existing profiles keep
  working with no migration.
- Per-profile settings (seed, platform, timezone…) reach an external engine through flags the user writes, so Outis
  needs no knowledge of that engine.
- An external engine can never weaken what Outis guarantees on its side: its own user-data-dir, its CDP port, traffic
  through the profile's proxy.

Non-goals:

- Non-Chromium engines (Camoufox, Firefox): the launcher and every tool speak CDP.
- Measuring or documenting other engines' fingerprints in the code or the skill.
- Moving a profile from one engine to another.

## Registering an external engine

An engine record lives in `<data>/engines.json` (next to `profiles.json`):

```json
{
  "cloak": {
    "label": "CloakBrowser",
    "bin": "/Users/me/.cloakbrowser/chromium-158.0.8127.36.1-pro/Chromium.app/Contents/MacOS/Chromium",
    "args": ["--fingerprint={seed}", "--fingerprint-platform={platform}", "--fingerprint-timezone={timezone}"],
    "platforms": ["macos", "windows"]
  }
}
```

| Field | Rule |
|---|---|
| id (the key) | 1-64 chars, letters, digits, `_ . -`, starting with a letter or digit, no `..`; `fingerprint-chromium` and `chrome` are reserved, and an id that already names a folder under `profiles/` is refused |
| `label` | Free text, 1-64 chars, shown in the UI |
| `bin` | An absolute path to a file that exists when saved. Checked again at launch ("not found" error, no fallback) |
| `args` | Up to 64 strings, each up to 512 chars. May hold placeholders (below). Flags Outis owns are refused (below) |
| `platforms` | Optional. Which `fpPlatform` values a profile on this engine may take, from `macos`, `windows`, `linux`. Only meaningful when `args` uses `{platform}` |

There is no `env` field: an engine that wants a license key reads it from its own file (CloakBrowser:
`~/.cloakbrowser/license.key`) or from the environment Outis was started with. A key in `engines.json` would be a
secret returned by `GET /engines` and shown in the UI, which the repo rules forbid. For the same reason the docs warn
against putting a key in `args`: command-line arguments are visible to every process on the machine.

### Placeholders

| Placeholder | Filled from | Value format (already validated by `normalizeConf`) |
|---|---|---|
| `{seed}` | `fpSeed`, else `seedOf(name)` | integer 0-2147483646 |
| `{platform}` | `fpPlatform`, else the host's when the engine lists it, else the engine's first platform | `macos` / `windows` / `linux` |
| `{platformVersion}` | `fpPlatformVersion` | e.g. `15.2.0` |
| `{cpuCores}` | `fpCpuCores` | integer 1-128 |
| `{timezone}` | the resolved timezone (`auto` already turned into an IANA name) | IANA name |
| `{locale}` | the resolved locale | BCP 47 tag |

- An argument whose placeholder has no value is dropped whole (`--fingerprint-platform-version={platformVersion}` is
  not passed when the profile has no `fpPlatformVersion`).
- An unknown placeholder is refused when the engine is saved.
- Values are substituted into array elements passed to `spawn` (no shell), and every value is already constrained by
  `normalizeConf`, so a profile setting cannot inject an extra flag.
- **The profile form shows only the settings the engine's `args` use.** A profile on an engine with no `{seed}` has no
  seed field. `normalizeConf(input, { engine })` refuses a setting the engine does not use, so it is never silently
  ignored. `fpBrand` and `fpKeepReal` stay fingerprint-chromium only.

### Flags Outis owns

Outis always passes these, and refuses an `args` entry that sets any of them (matched on the flag name, with or
without a value):

- `--user-data-dir`, `--disk-cache-dir`: the profile's own folders.
- `--remote-debugging-port`, `--remote-debugging-pipe`, `--remote-debugging-address`: Outis's CDP connection.
- `--proxy-server`, `--proxy-pac-url`, `--proxy-bypass-list`, `--no-proxy-server`, `--host-resolver-rules`,
  `--force-webrtc-ip-handling-policy`: an external engine must not route around the profile's proxy and leak the real IP.
- `--use-mock-keychain`: it seals cookies with a key built into the binary (see `docs/credentials.md`).
- `--headless`: set by the profile's `headless` setting.

Also refused: flags that make Chromium start another program (`--renderer-cmd-prefix`, `--utility-cmd-prefix`,
`--gpu-cmd-prefix`, `--zygote-cmd-prefix`, `--gpu-launcher`, `--plugin-launcher`, `--ppapi-plugin-launcher`,
`--browser-subprocess-path`). The API token is in the UI page, which a prompt-injected agent driving a profile could
load, so an engine record must not be a way to run any command line.

What Outis passes besides: the cache size, `--no-first-run`, `--no-default-browser-check`, `--window-size`,
`--disable-component-update`, `--disable-background-networking`, the `--disable-features` list, `--lang` /
`--accept-lang` / macOS `-AppleLanguages`, `TZ`, the first page, and `OUTIS_EXTRA_FLAGS`, exactly as today. Not passed
to an external engine: fingerprint-chromium's own `--fingerprint*`, `--timezone` and `--disable-spoofing` flags.

Outis cannot make an engine *honor* these flags. That is part of what the user takes on.

## Profiles and engines

- `profiles.json` gains `engine`: `fingerprint-chromium` or a registered id. Missing means fingerprint-chromium, so
  every existing profile keeps working untouched.
- `engine` is set by `POST /profiles` and refused by `PATCH` once the profile exists (400 `engine_fixed`): a profile
  folder written by one Chromium version must not be opened by an older one, cookies are sealed per engine, and a
  changed engine is a new device to every site. To switch, the user creates a new profile.
- Data lives under `profiles/<engine>/<name>` (the layout `PROFILES_ROOT()` already uses), the disk cache under
  `sb-cache/<engine>/<name>`.
- Profile names stay unique across engines: `listProfileNames()` scans every engine folder, and a name used under
  another engine is refused. Otherwise the MCP `profile` argument and the run records in `run/` become ambiguous.
- `template` (clone) works only within one engine.
- Temporary profiles take an optional `engine`; default fingerprint-chromium.
- Deleting an engine that profiles still use is refused (409, listing them), like deleting a proxy in use. Editing its
  `bin` is allowed (the user updated the browser); profiles pick up the new path on their next launch.

## Launch path

`openProfile` looks up the profile's engine:

- fingerprint-chromium: unchanged (today's `ENGINE`, `fpFlags`, `fpCheck`, install banner).
- external: `bin` from the record; engine flags from `args` with placeholders filled; `fpCheck` is **not** applied
  (its rules were measured on fingerprint-chromium 148 and mean nothing for another engine). The platform list check
  stays.

Other differences:

- **Errors.** When an external engine exits before CDP is up: `External engine "<label>" exited early (code N). Outis
  does not manage this engine: check that it starts on its own, with its license if it needs one.` No per-engine code
  table. A missing `bin`: `External engine "<label>": <bin> not found`.
- **Cookie key migration.** `ensureOsCookieKey` only migrates macOS fingerprint-chromium profiles created before
  2026-12-05. For an external engine it just writes the marker and never spawns the binary a second time (some
  engines count each start against a license).
- **Headless.** Same flags as today (`--headless=new`, `--screen-info`). Measured on fingerprint-chromium only.
- **Run records and adoption.** The record stores the engine id; adopting an orphan after a server crash works the
  same, since it only needs the pid, the CDP port and the folders.
- **Launch limits.** Unchanged. An engine with its own session cap (CloakBrowser's free key allows one) simply exits
  early when over it, and the user sees the error above.

## Surface changes

| Where | Change |
|---|---|
| `GET /engines` | fingerprint-chromium's install status as today (`kind: "managed"`), plus each external engine: `{ id, label, bin, args, platforms, fields, kind: "external", state: "found" \| "missing", usedBy: [names] }` (`fields` = the `fp*` settings its `args` can take) |
| `POST /engines` | register `{ id, label, bin, args?, platforms? }` (201). 400 for a refused flag, an unknown placeholder, a relative or missing `bin` |
| `PATCH /engines/:id` | edit `label`, `bin`, `args`, `platforms` (same checks). If profiles use it, a change that removes a placeholder one of them relies on is refused |
| `DELETE /engines/:id` | 409 `engine_in_use` with `details.usedBy` when profiles use it |
| `POST /engines/fingerprint-chromium/install` | unchanged; any other id stays 404 `not_installable` |
| `POST /profiles` | `engine?` |
| `PATCH /profiles/:name` | `engine` refused once set |
| `GET /profiles` | each profile carries `engine` |
| `POST /temp-profiles` | `engine?` |
| MCP `outis_start_profile` | `engine` for a new temporary profile (same "temporary profile only" rule as `fpPlatform`). No new tool, so the tool count does not change. The description says external engines are user-managed and may fail to start on their own terms |
| MCP `outis_list_profiles` | shows each profile's engine |
| UI | an "Engines" section in settings to register, edit and remove external engines, with the notice that Outis does not manage them; the profile form always has an engine select on create (read-only for a copy and afterwards; with no external engine it offers "Add engine") and shows only the fields the engine uses |

Engine registration stays off the MCP: letting a model point Outis at an arbitrary executable is not something a
browsing agent needs.

## Docs-only examples

The docs (`docs/technical-guide.md` and `.agents/skills/outis/references/local-api.md`) carry example records, clearly labeled as
user-maintained and unverified by Outis. The UI only links to each project's repository (CloakBrowser, ShardBrowser) for
downloading; nothing else about a specific engine goes into the code or the skill's rules.

**CloakBrowser** (from its README and license as of 2026-12-11; check them yourself):

```json
"cloak": {
  "label": "CloakBrowser",
  "bin": "<path printed by: cloakbrowser info>",
  "args": ["--fingerprint={seed}", "--fingerprint-platform={platform}", "--fingerprint-timezone={timezone}"],
  "platforms": ["macos", "windows"]
}
```

Notes to go with it: install with its own wrapper (`pip install cloakbrowser`, then `cloakbrowser install` and
`cloakbrowser login`); every launch needs a key and a free key runs one profile at a time; `--fingerprint=0` turns its
spoofing off (Outis seeds can be 0, so set `fpSeed` when a profile's derived seed is 0); it has no `linux` platform; it
checks its license with cloakbrowser.dev on every launch; its license restricts giving third parties control over the
browser, which matters if Outis's API is exposed beyond the user's own machine.

**ShardBrowser**: no example until someone reads its own docs for its flags.

## Licensing

Outis bundles no external engine, downloads none and links to their official sites only. The technical guide states that the
user is responsible for complying with each engine's license, with CloakBrowser's restriction on third-party access as
the example.

## Implementation phases

Each phase follows the repo's TDD rule (red, green, clean) and ends with `npm run test:coverage` green.

### Phase 1: the engine store

- `src/engine/external.mjs`: read and write `engines.json` (temp file then rename, like `profiles.json`),
  `normalizeEngine(input)`, `engineArgs(record, values)` (placeholder filling) and the list of owned flags. Pure
  functions, injected file system root.
- Tests (red first): owned flags refused, with and without `=value`; unknown placeholder refused; relative `bin`
  refused; an argument with an unset placeholder dropped; values substituted exactly; `fingerprint-chromium` id
  reserved; nothing written outside `DATA_ROOT`.

### Phase 2: profiles bound to an engine

- `normalizeConf` accepts `engine` and refuses settings the engine does not use; `profileDir`/`PROFILES_ROOT` and the
  cache dir take the engine; `listProfileNames` scans every engine folder; names unique across engines; clone within
  one engine; `PATCH` refuses a changed engine; temp profiles take `engine`; deleting an engine in use refused.
- The launcher builds flags from the profile's engine; early-exit and missing-binary messages for external engines;
  cookie migration skipped for them.
- Tests (red first): a profile with no `engine` opens from `profiles/fingerprint-chromium/<name>` exactly as before;
  an external profile's flag list holds Outis's isolation and proxy flags plus the filled `args`, and none of the
  fingerprint-chromium flags; `fpCheck` errors do not block an external profile; the early-exit message names the
  engine. A fake engine (a small Node script that serves `/json/version`) can stand in for a browser where a test needs
  a real spawn.

### Phase 3: API, MCP, UI, docs

- Routes and their tests; MCP `engine` parameter and `src/mcp/mcp.test.mjs`; UI settings section and profile form,
  both languages in `ui/lib/i18n.mjs`, `npm run ui:build`.
- Docs per Rule 1 of `AGENTS.md`: `docs/technical-guide.md` (Features, Configuration, route table, MCP tool table, the
  responsibility and licensing notice, the examples), the header of `src/api/api.mjs`, `src/engine/AGENTS.md` and
  `src/profile/AGENTS.md`, `.agents/skills/outis/SKILL.md` and `references/local-api.md`,
  `references/troubleshooting.md` (an external engine that exits early), `docs/engineering-notes.md`, `CHANGELOG.md`
  `[Unreleased]`.
- e2e: CI keeps running fingerprint-chromium only. A manual run of the existing suites with a user-installed engine is
  worth recording in the engineering notes, as an observation, not a guarantee.

## Risks

- **An external binary holds every cookie and account of its profiles.** Outis cannot verify it; the notice in the UI
  is the mitigation.
- **Outis's leak protection depends on the engine honoring standard Chromium flags.** A patched engine could ignore
  `--proxy-server` or make requests of its own (CloakBrowser phones its license server on every launch). Outis does
  not detect this.
- **Placeholders are Outis's contract.** Renaming or removing one breaks users' records, so they are listed in the
  technical guide and changed only with a CHANGELOG entry.

## Decided

- Engines are registered from the UI and the Local API (2026-12-11), not only by editing `engines.json` by hand.
- No `{brand}` or `{windowSize}` placeholder for now (2026-12-11): Outis already passes `--window-size` to every engine,
  and no known external engine takes a brand flag. Add one when an engine needs it.
