# Workflows: writing, fixing, chaining

A workflow is a JSON list of steps stored in `workflows/<name>.json`. It replays without a model. The full op
list with fields is `outis_workflow_ops` (the source of truth; read it before writing by hand). This file is the
judgement that the table does not give you.

## Concepts that decide whether a workflow works

- **Target** = `{role, name, nth?}` copied from a snapshot line (`button "Post"` -> `{"role":"button","name":"Post"}`), or `{role, text}` for elements with no accessible name (a paragraph, a price). Never a ref: refs change on every page load.
- **Matching order**: exact name -> case-insensitive -> "contains" (name of 3+ chars only). If "contains" matches several *different* names the step **stops with an ambiguity error** instead of guessing. Fix by using the full exact name.
- **Two kinds of placeholders**:
  - `{{name}}` - a parameter the *caller* passes to `outis_workflow_run`. Allowed anywhere, including inside a target.
  - `{{out.name}}` - produced by an earlier step with `"as":"name"`. Never passed in. Dotted paths walk objects and lists: `{{out.row.email}}`, `{{out.rows.0.email}}`.
  `outis_workflow_list` shows only caller parameters.
- **Validation at save**: using `{{out.x}}` before any step produced `x`, a missing field, or a bad op is rejected when you save, not halfway through a run on a real account.
- **Timeouts**: waits and element lookups default to 10 s; set `timeoutMs` on the step for slower things. Every step also has a hard cap (its timeout + 60 s), so a stuck page (for example a blocking dialog) fails instead of hanging forever.
- **Failure is a stop**, not a skip. Nothing after the failing step runs. The result carries the step number, error, data extracted so far and a snapshot.
- A missing parameter stops the run before anything is sent to the page.

## Debug loop for a broken workflow

1. Read the failure: step number, error, `Page now:` snapshot.
2. `outis_workflow_show` to see the exact step JSON.
3. Compare with the snapshot: renamed button? new overlay or cookie banner? an iframe now? a slow load?
4. Edit with `outis_workflow_save` (it overwrites the whole workflow, so send all steps). Prefer `waitFor`/`waitForText`/`waitGone` over `sleep`.
5. Re-run. To test just the failing part, make a short throwaway workflow and run that.

## Recipes

**Log in only when needed** (credentials live in the app; the workflow holds only references):
```json
{"op":"ensureLogin","service":"facebook","workflow":"facebook-login",
 "check":{"cookie":{"name":"c_user","domain":"facebook.com"}},
 "detect":{"checkpoint":{"exists":{"role":"heading","name":"Confirm your identity"}}}}
```
`check` is true when already logged in; if false it runs the saved login workflow (which uses
`{{cred.facebook.username}}`, `{{cred.facebook.password}}`, `{{cred.facebook.totp}}`) and waits for `check`. Logins are capped per day per assignment and paused on `wrong_password` for all profiles; a detected checkpoint stops the run for a human.

**Secrets**: use `{{cred.<service>.<field>}}` as the *entire* `text` of a `type` step, or inside `http` headers/body (not the URL). Do not pass passwords or tokens as plain caller parameters: they would sit in run requests and logs.

**Scrape a list**: `extractAll` with `{role:"link"}`-style target and `what`, store under `as`, or `forEach` over rows from `loadData` (`.csv/.tsv/.xlsx/.json/.jsonl`, up to 100 MB) and act per row. Add `{"op":"sleep","ms":3000,"maxMs":9000}` between rows: fixed rhythms are a bot signature.

**Wait for a human** (captcha, 2FA you cannot do): put a `waitFor`/`waitForText` with a large `timeoutMs` (e.g. 300000) on the element that only appears after they finish. Do not try to automate the captcha.

**Call an API with the browser's identity**: `http` goes out through the same proxy as the tab (same exit IP). `direct:true` sends from this machine instead. Private-network addresses are refused. `path` picks a field from the JSON response (`data.items.0.id`).

**Read a value that is not in the accessibility tree** - `script` op: `{"op":"script","code":"document.querySelector('[data-id]').dataset.id","as":"id"}`. Code is yours, run in the page, serialized result back. With `target`, `el` is that element.

**Text inside an iframe document, or an exact label to feed a fuzzy target** (this pattern read a verification email in a webmail client, whose message body and list rows resist plain targets):
```json
{"op":"script","as":"mail_label","code":"(() => { const o=[...document.querySelectorAll('[role=option]')].find(e=>/Verify your email/i.test(e.getAttribute('aria-label')||'')); return o ? o.getAttribute('aria-label') : ''; })()"},
{"op":"click","target":{"role":"option","name":"{{out.mail_label}}"}},
{"op":"script","as":"link","code":"(() => { const docs=[document,...[...document.querySelectorAll('iframe')].map(f=>{try{return f.contentDocument}catch(e){return null}}).filter(Boolean)]; const l=docs.flatMap(d=>[...d.querySelectorAll('a[href]')].map(a=>a.href)).filter(h=>/verify-email/.test(h)); return l.length ? l[l.length-1] : null; })()"}
```
The first step turns "several similar rows" into one exact label, so the click cannot be ambiguous. Same-origin iframes only; cross-origin frames need `outis_snapshot` refs (`f1-…`).

**Take the data from the page's own API** instead of scraping: put `waitResponse` right after the step that triggers the request. It only takes responses newer than the previous `waitResponse` (or the run start), so a stale earlier response cannot satisfy it.
```json
{"op":"type","target":{"role":"searchbox","name":"Search"},"text":"{{q}}","submit":true},
{"op":"waitResponse","url":"/api/search","path":"data.items","as":"items"}
```

**Save results to a file**: `{"op":"writeData","file":"results.csv","rows":"{{out.items}}"}` appends to `exports/results.csv` (header from the first write; a later row with an unknown column is refused). `overwrite:true` starts over. `file` is a bare name - folders are refused, so a shared workflow cannot write elsewhere. Also `.xlsx`, `.json` (rewritten as one array), `.jsonl`, `.txt`.

**Download a file and use it**: click the download link, then `{"op":"waitDownload","as":"file"}` - `{{out.file}}` is the full path in the profile's download folder, ready for `upload` or `loadData`. For a direct link, `http` with `"saveTo":"report.pdf"` does it without the page (through the same proxy); it never overwrites, so a taken name becomes `report (1).pdf` - use the path in `as`.

**Popups and redirects**: after a click that opens a window, `{"op":"waitTab","url":"accounts.google.com"}` waits for it and switches to it (a tab opened since that click wins over an older one with the same URL); `{"op":"switchTab","url":"shop.test"}` goes back. After login or submit, `{"op":"waitUrl","notContains":"/login"}` waits for the redirect. `{"op":"waitForText","text":"Saving","gone":true}` waits for a label to disappear.

**No target to aim at** (canvas, map, custom slider): `click` with `x`/`y` (viewport CSS px), or `mouse` `down` / `move` / `up` for a drag. Coordinates break when the layout or window size changes, so prefer a target whenever one exists. Shortcuts: `{"op":"key","name":"a","modifiers":["Control"]}`.

**Retry until something appears** (mail not arrived yet): `loop` N times with an `if` on the condition, `break` when found, otherwise `sleep` + `reload`.

## One workflow = one profile

A run drives a single running profile. A job that spans profiles (create an account in profile A, read the
confirmation mail in profile B, finish in A) is a **chain of workflows**: run one per profile and pass the
earlier result into the next as a parameter (`Extracted` in the run result -> `params` of the next). Name
the steps in the descriptions (`Step 1/3 ...`) so a later session knows the order. Typical split:
`<site>-signup` (profile A) -> `<mail>-get-link` (mailbox profile) -> `<site>-finish` (profile A).

Things a workflow cannot do: write files outside its own folders (`screenshot`, `writeData` -> `exports/`,
downloads), switch profiles, solve captchas, or decide anything. When the job needs those, do the step yourself between runs.

## Style

- Name by what it does, kebab-case: `post-tweet`, `get-verify-link`. Description says purpose, params and what it returns.
- One screen's worth of intent per few steps; wait for the *result* of an action (`waitFor` the next screen) before the next step.
- Keep sites' own language: a button named "Đăng" must be `"Đăng"` in the target. <!-- lang-exempt: site language example -->
- Do not hardcode credentials, tokens or personal data in steps. Use `{{params}}` or `{{cred.…}}`.
