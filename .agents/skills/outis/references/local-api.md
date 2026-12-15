# Local API: what the MCP tools do not cover

The MCP server can list, start and stop profiles, and open temporary ones. Creating or deleting saved profiles, proxies and credentials go through
the app's UI or the Local API (HTTP on `127.0.0.1`). Prefer the UI when the user is present; use the API for
scripted or throwaway work. The authoritative route list is the header comment of `src/api/api.mjs`.

## Connecting

- Base URL: `http://127.0.0.1:7777` (`PORT` or `OUTIS_API_URL` to change). The running API writes its port to `.api-port` in the data directory (the desktop app picks a random port); the MCP server reads it when neither variable is set.
- Token: file `.api-token` in the data directory, sent as `Authorization: Bearer <token>`. Data directory is the repo root by default, `OUTIS_DATA_DIR` if set, and for the desktop app the OS's app-data folder: `~/Library/Application Support/io.github.zack-the-worker.outis` (macOS), `%APPDATA%\io.github.zack-the-worker.outis` (Windows), `~/.local/share/io.github.zack-the-worker.outis` (Linux). Only one Local API server runs per data directory; a second one refuses to start and names the pid of the first.
- Requests with a body must be `Content-Type: application/json`. The `Host` must be `127.0.0.1`/`localhost`. There are no CORS headers by design.
- `GET /version` returns `{version}`, the running Outis version (say it when reporting a bug).
- Start it with `npm run ui` (or `node src/api/api.mjs`). If it is not running, the MCP server opens an embedded copy; profiles it opened then close when the MCP session ends.
- The token and any `.env`/key files are secrets: do not print them in answers, do not put them in commit messages or workflows.

```bash
TOKEN=$(cat .api-token)
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7777/profiles
```

## Profiles

| Route | Purpose |
|---|---|
| `POST /profiles` `{name, engine?, proxy?, proxyId?, timezone?, locale?, compress?, reopenLast?, headless?, template?, fpPlatform?, fpSeed?, fpPlatformVersion?, fpCpuCores?, fpBrand?, fpKeepReal?}` | Create. `name`: what people see, free text on one line, 1-64 characters, unique regardless of case (400 `invalid_name`, 409 `exists`). The id comes back as `id`: the name itself when it is only letters, digits, `_ . -`, otherwise derived from it (`Shop US 01` -> `shop-us-01`). Every other call takes the id. `template`: an existing *stopped* profile to clone (copy-on-write; device ids and the remembered last page are reset so the two do not share them). `reopenLast` (boolean, default `true`, always `false` for temporary profiles): start on the last http(s) page the profile had open instead of `about:blank`; setting it to `false` also forgets the remembered URL. `headless` (boolean, default `false`): open with no window; the real screen size is passed so the page cannot tell |
| `PATCH /profiles/:id` | Edit config; set a field to `null` to remove it. Takes effect on next start, except `name`: it renames the profile at once, also while it runs, and changes nothing else (the id, logins and fingerprint stay); `null` goes back to the id. The engine cannot change (400 `engine_fixed`). `credentials: {"<service>":"<credentialId>"}` assigns credentials |
| `POST /profiles/:id/start` / `stop` | Same as the MCP tools; `start` returns `session.wsUrl` (CDP endpoint). `start` takes an optional body `{headless?, reopen?}`: `headless` overrides the setting for this launch only; `session.headless` is the mode it runs in. 409 `running_other_mode` when it is already open in the other mode: stop it first, or add `reopen: true` to close it and reopen it in that mode on the same page (the tab that navigated last; saved profiles only, 409 `temporary` otherwise, 409 `frozen` while frozen; cookies kept, other tabs and unsent form text lost) |
| `DELETE /profiles/:id` | Delete config, folder, archive and download folder. **Irreversible**; the profile must be stopped (else 409). Cookies and logins in it are lost - confirm with the user unless you created it yourself in this task |
| `POST /profiles/:id/reset-fingerprint` `{clearData?}` | A brand-new device for a *stopped* saved profile (else 409; a temporary profile gets 409 `temporary`, open a new one instead): a new `fpSeed`, the other `fp*` settings removed; `fpPlatform`, proxy, timezone and locale stay. `clearData: true` also deletes cookies, logins and history (**irreversible**; downloads stay) - confirm with the user first |
| `POST /profiles/:id/netcheck` | On a *running* profile: exit IP, timezone, language, WebRTC candidates (~10 s) |
| `POST /profiles/:id/freeze` / `unfreeze` | SIGSTOP/SIGCONT the whole browser: keeps the login, uses no CPU. macOS/Linux only: on Windows it answers 501 `not_supported`, and `session.freezable` is `false` |
| `GET /profiles/:id/downloads` | The profile's download folder and its files, newest first: `{dir, files:[{name, path, size, modifiedAt, complete}]}` (`complete:false` = still downloading). Saved profiles download into `<data>/downloads/<id>`, temporary ones into their own folder (deleted with it). Works while stopped |

Notes:
- Each profile is a separate browser process. Caps: `OUTIS_MAX_PROFILES` (default 8) and free RAM (`OUTIS_PROFILE_RAM_MB` per profile, default 1024). New launches are queued with a small gap.
- With a proxy set, use `"timezone":"auto","locale":"auto"` so timezone and language follow the exit IP (a mismatch is a detection signal).
- A profile runs `fingerprint-chromium`, the patched engine Outis downloads on first launch, unless `engine` names an external engine the user registered (see Engines). `engine` is set at creation and fixed after; a `template` clone runs on its template's engine (400 `template_engine` otherwise). The view always has `engine`. A profile made back when stock Chrome was offered opens with no cookies or logins: its old data in `profiles/<id>` is not read.
- On an external engine only the `fp*` fields its `fields` list holds are accepted, and `fpPlatform` only from its `platforms`; `fpBrand` and `fpKeepReal` are fingerprint-chromium only (400 `invalid_config`). The device checks below are fingerprint-chromium's; Outis does not know what an external engine does with the values. Do not register, edit or pick an external engine unless the user asked for it.
- Device settings, all optional: `fpPlatform` (`macos`/`windows`/`linux`, unset = host OS), `fpSeed` (integer; unset = derived from the id), `fpPlatformVersion` (`"15.2.0"`), `fpCpuCores` (1-128), `fpBrand` (`Chrome` default, or `Edge`), `fpKeepReal` (`["audio","gpu"]`: leave those at the machine's real value). Unset fields are picked by the seed. Memory and the GPU model have no setting: the seed picks them. A combination that describes an impossible device (`fpKeepReal` "gpu" with an `fpPlatform` other than the host's, or an `fpPlatformVersion` that OS never reports) is refused with 400 `invalid_config` and `error.details.reason`; the profile view lists easy-to-spot settings in `fpWarnings` (`[{code, message}]`). Changing `fp*` on a profile that already holds logins makes the accounts appear on a new device: ask the user first, and prefer `reset-fingerprint` with `clearData: true` for a new identity. Measured on macOS 148: Fingerprint.com's visitor ID followed the seed's memory value (seed mod 3), and `fpBrand: "Edge"`, but not CPU cores, OS version, GPU or IP.

- Names starting with `tmp-` are reserved for temporary profiles; `POST /profiles` refuses them.

## Engines

| Route | Purpose |
|---|---|
| `GET /engines` | `{engines:[{id:"fingerprint-chromium",state,version,received?,total?,error?,source?}]}`. `state`: `installed`, `missing`, `downloading`, `extracting`, `error` or `unsupported` (no build for this OS/CPU) |
| `POST /engines/fingerprint-chromium/install` | Start or retry the download in the background (202 with the status). Progress comes as `engines` events on `/events`. 409 `unsupported` where no build exists |

- The server (also the one the MCP server starts by itself when none is running) starts this download on launch when the engine is missing (`OUTIS_FP_AUTO_INSTALL=0` turns that off); `FP_CHROMIUM_BIN` replaces it with the user's own build. It is about 140 MB from github.com, pinned and sha256-checked, unpacked into `<data dir>/engines/`.
- While it is not installed, no profile on it opens: starting one fails with "fingerprint-chromium is not installed yet". Do not call install repeatedly: check `GET /engines` first.

External engines are Chromium-based browsers the user downloaded and installed (CloakBrowser, for example). Outis launches them with the profile's data folder, proxy and CDP port and drives them like fingerprint-chromium, but never downloads, updates, checks or licenses them.

| Route | Purpose |
|---|---|
| `GET /engines` (external entries) | `{id, kind:"external", label, bin, args, platforms, fields, state:"found"\|"missing", usedBy:[profile ids]}`; the fingerprint-chromium entry has `kind:"managed"` |
| `POST /engines` `{id, label?, bin, args?, platforms?}` | Register one (201). `bin`: absolute path to an existing executable (in a macOS `.app`, the file under `Contents/MacOS`). `args`: flags, each starting with `-`, with placeholders `{seed}` `{platform}` `{platformVersion}` `{cpuCores}` `{timezone}` `{locale}`; a flag whose placeholder has no value is dropped. Flags Outis sets itself (user-data-dir, disk-cache-dir, remote-debugging-*, proxy-*, host-resolver-rules, WebRTC policy, use-mock-keychain, headless) are refused, and so are flags that start another program (renderer/utility/gpu/zygote-cmd-prefix, gpu-launcher, plugin-launcher, ppapi-plugin-launcher, browser-subprocess-path). `platforms` defaults to all three. 400 `invalid_engine`, 409 `exists`. Ids `fingerprint-chromium` and `chrome` are reserved |
| `PATCH /engines/:id` `{label?, bin?, args?, platforms?}` | Edit. Dropping a placeholder or platform that profiles on it use is 400 `invalid_engine` |
| `DELETE /engines/:id` | Forget it (the browser stays installed). 409 `engine_in_use` with `error.details.usedBy` while profiles run on it |

- There is no field for environment variables or secrets: never put a license key in `args` (every process on the machine can read a command line).
- Changes are pushed as `engines` events on `/events`.

## Temporary profiles

| Route | Purpose |
|---|---|
| `POST /temp-profiles` `{engine?, proxy?, proxyId?, timezone?, locale?, fpPlatform?, fpSeed?, fpPlatformVersion?, fpCpuCores?, fpBrand?, fpKeepReal?, windowSize?, headless?}` | Create **and start** a throwaway profile; returns it (201) with `id` `tmp-xxxxxxxx`, `temporary: true`, `session.wsUrl`. Unset fields: random `fpSeed` and `windowSize` (e.g. `"1366,768"`), `fpPlatform` = host OS, `timezone`/`locale` = `"auto"`. `compress` and `credentials` are refused |

- Not written to `profiles.json`. Its folder is `<data dir>/temp/<id>`. It shows in `GET /profiles` only while running.
- `POST /profiles/:id/stop` (or `DELETE`) closes it and deletes the folder; the reply has `deleted: true`. Closing the
  window does the same. Start, PATCH (409 `temporary`) and credentials (409 `no_binding`) do not apply to it.
- A server restart leaves none behind: orphans from a crashed server are closed and deleted on the next start, unless
  the process that opened them is still alive.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"proxyId":"vn-1"}' http://127.0.0.1:7777/temp-profiles
```

## Proxies (shared store)

`GET/POST /proxies`, `GET/PATCH/DELETE /proxies/:id`, `POST /proxies/:id/test`. Create with `{id, url, label?, note?}`;
`url` must be `socks5://[user:pass@]host:port` or `http://[user:pass@]host:port` (**port required**). Profiles point at a
proxy by name via `proxyId`; a profile with a deleted proxy refuses to start rather than leaking the real IP. Passwords
go in, never out: no endpoint returns them. Delete is refused with 409 while a profile uses the proxy. At most 4 tests
run at once; more get 429 `busy`.

## Credentials and the vault

`GET /vault` (state: `uninitialized | locked | unlocked`), `POST /vault/{setup,unlock,lock,...}`,
`GET/POST /credentials`, `GET/PATCH/DELETE /credentials/:id`, `GET /credentials/:id/totp`.

- Credential: `{id, service, label?, origins?, username?, password?, totp?, fields?, note?}`. `origins` limits where secrets may be typed (domain-suffix match). `fields` = `[{name, value, secret?}]` for custom values such as `api_key`.
- The API never returns passwords or TOTP secrets. `reveal` needs the vault password and is rate-limited; it is for the human, not for you.
- **Do not collect passwords from the user in chat to create credentials.** Ask them to add the credential in the app (Credentials screen), then assign it to the profile.
- Assignment is per profile and service: `PATCH /profiles/:id {"credentials":{"facebook":"facebook-1"}}`. One credential may serve many profiles.
- Status reporting (`outis_credential_status`) maps to `POST /credentials/:id/bindings/:profile/report`.

## Installing the MCP server and this skill into AI apps

`GET /mcp-clients` returns `{ clients, seen }`. `seen` is true once any AI app has called Outis through its MCP server.
`clients` lists the AI apps Outis can register itself with (Claude Desktop, Claude Code, Codex, Gemini CLI,
Cursor, Windsurf, VS Code, LM Studio, plus `other`): config path, `state`
(`absent | installed | outdated | unreadable | manual`), the exact `snippet`, and
`skill: { state, path }` with `state` one of `installed | outdated | absent | upload | unsupported | unavailable`.
`other` also carries a `prompt` the user pastes into any other AI app's chat so that app's own model adds the entry
and installs the skill. `POST /mcp-clients/:id/install` copies this skill into the folder where that app reads user-level skills
(`skill.path`, ending in `/outis`), then adds or updates only the `outis` MCP entry. `POST /mcp-clients/:id/skill` copies
only the skill (409 `unsupported` for an app without a skills folder). `GET /mcp-clients/:id/skill-zip` returns
`{ name, base64 }`, the skill as a zip, for Claude Desktop (`skill.state: "upload"`), which only takes uploaded skills.
`DELETE /mcp-clients/:id` removes the entry and the skill copy (it unlinks a symlink, and leaves an `outis` folder whose
`SKILL.md` is not this skill). A config that is not plain JSON is never overwritten (409 `unparseable`). These write
files in the user's home: only call them when the user asked to install or remove Outis in that app. The written
entry has no token, just `OUTIS_DATA_DIR`.

## Workflows over HTTP

`GET /workflows`, `GET/PUT/DELETE /workflows/:name`, `POST /profiles/:id/workflows/:name/run` `{"params":{...}}`
(profile must be running; the call returns when the run ends: `{ok, extracted, log}` plus `failedAt`, `error`,
`snapshot` on failure). Same engine as `outis_workflow_run`. Files a run writes: `writeData` -> `<data>/exports/<file>`;
`waitDownload` and `http` `saveTo` -> the profile's download folder. Both take bare file names only.

## Scripting a browser directly (rare)

`src/browser/browser.mjs` exports `Browser.open(wsUrl)` with `navigate`, `snapshot`, `click(ref)`, `type(ref, text)`, `evaluate`,
`tabs/newTab/selectTab`. Use it only when MCP tools are not available in the session, and:
- end the script with `process.exit(0)` (the CDP socket otherwise keeps Node alive forever) and add a global timeout;
- use `wsUrl` from `GET /profiles/:id` (`session.wsUrl`); it changes every start;
- `evaluate` runs real JS in the page; do not use it on pages where detection matters if an MCP tool does the job.

## Running Chrome from a sandboxed agent shell

Launching Chrome is blocked by some command sandboxes (it is a GUI app). If a start fails with a permission error,
ask the user to start the Local API/app themselves (`npm run ui`) rather than disabling protections.
