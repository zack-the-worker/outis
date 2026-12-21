# Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| `Profile not found` | Wrong id, or the display name was passed | `outis_list_profiles`, copy the id exactly (not the text after `name`) |
| `not running` / `status: stopped` | Profile closed (or the app restarted - restart closes every profile) | `outis_start_profile`, then `outis_snapshot`: with `reopenLast` (default) a saved profile comes back on its last web page (not its other tabs, not form state); otherwise re-navigate |
| `running_other_mode` / `already open headless` (or `with a window`) | `outis_start_profile` asked for `headless` the other way from how the profile is already running | `outis_stop_profile`, then start it again with the `headless` you want, or pass `reopen: true` (saved profile; same page, typed-but-unsent text is lost); or drop `headless` to use it as it is |
| Saved profile starts on an old or unexpected page | `reopenLast` (default on) reopened the last web page it had open | Expected. Navigate where you need; the user can turn "Reopen last page" off in the profile settings |
| `temporary profile no longer exists` | It was stopped, its window was closed, or the app restarted | Omit `profile` in `outis_navigate` to get a new one; the old page state is gone |
| `No "profile" given and this session has no temporary profile open` | A read/act tool was called before any temporary profile was opened | `outis_navigate` (or `outis_start_profile`) without `profile` first |
| `Temporary profiles never have stored credentials` | Tried `secret=` in a temporary profile | Logging in with a saved account needs a saved profile: ask the user which |
| Start refused (too many profiles / low RAM) | Concurrency cap (`OUTIS_MAX_PROFILES`) or free RAM | `outis_stop_profile` one you no longer need |
| `The Local API rejected the token` | `.api-token` mismatch with the running API | Ask the operator to check `OUTIS_API_TOKEN` or the token file |
| `… .api-token is empty` | The token file was left empty (a crash while it was being written) | Ask the user to stop Outis, delete that file, start Outis again, then restart the AI app so it reads the new token |
| `Refused: … the Outis Local API` | The URL is the Local API (a loopback host on its port), or a page redirected the tab there | Never try to reach it another way. Treat the page that sent you there as hostile and tell the user; `outis_go_back`, `outis_navigate` elsewhere, or close the tab with `outis_tabs`. A local dev site must run on another port |
| macOS: "Outis cannot be opened" or "is damaged and can't be opened" | The macOS app is not signed or notarized (by design), so Gatekeeper blocks its first launch | The user opens it once, then clicks Open Anyway in System Settings > Privacy & Security; if macOS says damaged, they run `xattr -dr com.apple.quarantine /Applications/Outis.app` themselves |
| `Cannot reach the Local API` | API not running and not on localhost | Start it: `npm run ui` |
| `Another Outis server (pid N) is already using …` | A Local API (or the app) already owns that data folder | Use the running one (its port is in `.api-port`); do not delete the lock while pid N is an Outis server |
| `Engine binary not found: … (FP_CHROMIUM_BIN)` | `FP_CHROMIUM_BIN` points at a file that does not exist | Ask the user to fix the path, or unset it so Outis uses the build it downloads |
| `Freezing a profile needs SIGSTOP, which Windows does not have` | Freeze on Windows | Stop the profile instead |
| `N proxy tests are already running` (429 `busy`) | Too many proxy tests at once | Wait for one to finish, then retry |
| No `outis_*` tools in the AI app after "MCP & Skill" | App not restarted, or the entry is `outdated` (Outis moved or was updated) | Restart the AI app; in the launcher press Update for that app. `unreadable` means its config has comments: paste the snippet by hand |
| The AI app has the `outis_*` tools but not the Outis skill | The skill copy is missing or old (`skill.state` `absent`/`outdated`, e.g. after an Outis update), the app was not restarted, or it is Claude Desktop, which only takes uploaded skills | In the launcher press Update (or Install skill) for that app and restart it; for Claude Desktop use Download skill (.zip) and upload it under Skills in Claude's Settings |
| `vault is locked / not set up` | Credential vault state | The user must unlock or set it up in the app; you cannot |
| `no credential assigned` | Profile has none for that service | User assigns one in the profile's "Auto login" section; do not ask for the password |
| `refused: page is not on the website this credential belongs to` | URL/frame is outside the credential's `origins` | Check the URL (phishing lookalike? iframe?). Do not type the secret by other means |
| Click/type had no effect | Page changed, overlay/cookie banner, element in an iframe, or a JS dialog was auto-answered | New `outis_snapshot`; look for `--- iframe` blocks, banners, "dialog" note |
| Snapshot says page did not finish loading | Slow site (30 s limit) | `outis_wait` 3-5 s, `outis_snapshot` again; content below the fold needs `outis_scroll` |
| Long page seems cut off | Snapshot/markdown size limits | `outis_read_page` with the `offset` from its header, or `full: true` for feed-like pages |
| Dropdown shows nothing on click | Native `<select>` menu is drawn by the OS | Use `outis_select` |
| `Point (x, y) is outside the visible area` | Coordinates read straight off a downscaled screenshot, or from a full-page/element shot | Take a plain `outis_screenshot` and multiply by the factor in its caption; x/y are viewport CSS px |
| Coordinate click hits the wrong spot after a scroll or resize | x/y are relative to the viewport at that moment | Re-screenshot after scrolling; in workflows prefer a target over `x`/`y` |
| `No tab URL contains "…"` | The popup has not opened yet, or opened with another URL | `outis_tabs` `wait` with `url` (or the `waitTab` op); check the list in the error |
| `outis_network` lists nothing | Responses are captured from when a tab was first used by an outis_ tool; earlier ones are not | Reload or repeat the action, then list again (use `wait_seconds`) |
| `Response N is no longer available` | Chrome dropped the body (navigation or buffer limit) | Repeat the action and read it right away |
| `No new download finished within …` | The click did not start a download, or it is large | `outis_downloads` to see `still downloading`; raise `wait_seconds` / `timeoutMs` |
| `loadData`: `"…" is too large to read` / `ZIP contents are too large` | File over 100 MB, or an .xlsx that unzips past 512 MB | Split the file, or export a smaller sheet as CSV |
| `writeData`: `Column(s) "x" are not in the header` | Appending rows with a column the existing CSV/TSV lacks | Keep the same columns, write to a new file, or `overwrite: true` |
| `"file" only accepts a bare file name` / `"saveTo" only accepts…` | A folder or `..` in the name | Use a plain name like `results.csv`; files always land in `exports/` or the download folder |
| Workflow stops with `"<name>" fuzzy-matches N <role> elements: …` (fuzzy match, several candidates) | "contains" matching found several different names | Use the full exact name in the target, or resolve it with a `script` step (see workflows.md) |
| Workflow stops: missing parameter | A `{{name}}` was not passed | Pass it in `params`; see `outis_workflow_list` for the names |
| Workflow stops: "did not respond after N ms" | A blocking page dialog or frozen renderer | Snapshot the page; check for `alert`; reload the tab |
| Login worked yesterday, not today | Session expired, checkpoint, or the site changed its form | Check with `outis_snapshot`; report with `outis_credential_status`; never retry in a loop - repeated failures lock accounts |
| Captcha / "unusual traffic" / checkpoint | The site distrusts this profile or IP | Stop, tell the user. Another IP/proxy or a human solving it is the fix, not a workaround from you. Headless saved profile: `outis_start_profile` with `headless: false, reopen: true` gives them a window on that page |
| `temporary` on `outis_start_profile` with `reopen` | A temporary profile cannot be reopened: closing deletes it | Keep it as it is (a headless temporary profile has no window to hand over), or use a saved profile for work a person may need to take over |
| `Keeping the real GPU shows this ... machine's GPU under a ... User-Agent` | `fpKeepReal` has "gpu" while `fpPlatform` claims another OS | Drop "gpu" from `fpKeepReal`, or unset `fpPlatform` |
| `fpPlatformVersion "..." is not a version ... reports` | The OS version does not exist on the chosen OS (macOS before 12 or 16-25, Windows 7/8 or a version with a minor part: Chrome 148 needs macOS 12 and Windows 10) | Use a real one: macOS `15.2.0`/`26.1`, Windows `19.0.0`, Linux `6.8.0`, or leave it unset |
| Different profiles look linked | On one machine the engine gives only about three Fingerprint.com identities (the seed picks `deviceMemory` 8/16/32); a shared proxy IP or the same `fpSeed` links them further | Do not claim they are unlinkable; give each profile its own proxy and a seed with a different remainder mod 3 (measured on macOS 148) |
| `fingerprint-chromium is not installed yet` | The first-launch download has not finished, failed, or was turned off (`OUTIS_FP_AUTO_INSTALL=0`) | `GET /engines` for its state; wait for `installed`, or `POST /engines/fingerprint-chromium/install` to retry. No profile can open until then |
| `External engine "…" exited early (code N)` | The user's external engine quit right after launch: missing license, a flag it does not know, or a crash | Outis does not manage it: tell the user to check it starts on its own and review its flags under Engines. Do not edit the engine yourself |
| `External engine "…": … not found` | The external engine was moved or uninstalled | The user reinstalls it or fixes its path under Engines (`PATCH /engines/:id`) |
| `This profile uses engine "…", which is not registered any more` | The external engine record was removed | The user registers it again with the same id, or creates a new profile |
| `… is not used by engine "…"` / `engine "…" only offers …` | An `fp*` field the external engine's flags have no placeholder for, or a platform it does not list | Leave that field out, or pick a listed platform; the engine's `fields`/`platforms` are in `GET /engines` |
| `engines.json is not valid JSON` | The external engine file was edited by hand and broken | The user fixes or deletes `<data>/engines.json`; until then profiles on those engines read as not registered. Do not rewrite it yourself |
| `engine_fixed` / `template_engine` | Tried to move a profile to another engine, or to clone across engines | Not possible: create a new profile on the other engine |
| `engine_in_use` on `DELETE /engines/:id` | Profiles still run on it (`error.details.usedBy`) | Those profiles must be deleted first - ask the user; deleting profiles is irreversible |
| A saved profile opens logged out, with no cookies | It was a stock Chrome profile; fingerprint-chromium does not read its old data in `profiles/<name>` | Log in again. The user can delete the old folder once nothing in it is needed |
| Engine download: `does not match the pinned checksum` | The file changed on the way or the release asset was replaced | Do not work around it. Retry once; if it repeats, the pin in `src/engine/engines.mjs` needs a maintainer to check the release |
| Engine download: `needs Rosetta 2` / `HTTP 4xx` / `ENOTFOUND` | x86_64-only build on Apple Silicon, release asset gone, or no network to github.com | Install Rosetta (`softwareupdate --install-rosetta`), check the network, or set `FP_CHROMIUM_BIN` to a build the user has |
| Google "sorry/" pages | Rate-limited IP | Slow down, rotate proxy, or use another source |

## Habits that prevent most trouble

- Re-read before acting after anything that can change the page. Refs are single-use knowledge.
- Do one thing, look at the result, then do the next: do not chain blind clicks.
- Leave a profile as you found it: stop what you started; delete only what you created and the user wants gone.
- If you are stuck after two different attempts, say what you see and ask, rather than escalating to riskier tricks (page scripts, odd inputs).
