# Credentials and TOTP: design

Status: **all five steps were done on 2026-12-05** (see "Order of work" and "Known limits" at the end). Places marked
"needs measuring" are assumptions not yet verified; measure them before relying on them.

## The problem

Workflows that keep accounts alive need to log in on their own: username, password, 2FA code (TOTP). When a session
expires, the workflow has to log back in without anyone watching. Four requirements pull in different directions:

1. A site (Facebook, say) has **many accounts**, running on **many profiles**.
2. One credential can be **shared by several profiles**. For example profile 1 uses `facebook-1` +
   `google-1`, profile 2 uses `facebook-2` + `google-1`.
3. On a machine infected with malware, credentials should be hard to steal.
4. The AI can still use credentials conveniently, including logging back in by itself when a session expires.

The app has to run on macOS, Windows and Linux.

## Data model

```
Credential  { id, service, label, origins[], username, password, totp?, fields[], note, createdAt, updatedAt }
            totp   = { secret, digits: 6, period: 30, algorithm: "SHA1" }
            fields = [{ name: "api_key", value, secret: true }, { name: "org_id", value, secret: false }]

Profile.credentials = { "<service>": "<credentialId>" }     // in profiles.json
    p1: { facebook: "facebook-1", google: "google-1" }
    p2: { facebook: "facebook-2", google: "google-1" }      // google-1 is shared

Assignment (profile × credential) = { session, status, lastLoginAt, attemptsToday, lastError }
```

- **Many-to-many.** One credential can be assigned to many profiles. The UI shows a "used on N profiles" label so the
  user knows those profiles have something in common, but it does **not block** it.
- **Each profile has at most one credential per service.** The `service → credentialId` map enforces this rule by
  itself. That way `{{cred.facebook.password}}` always points at exactly one account; the AI does not have to
  choose, so it cannot choose wrong.
- `origins` is the list of domains the secret is allowed to be typed into, for example `["facebook.com"]`. It matches
  by domain suffix with a dot boundary: `www.facebook.com` and `m.facebook.com` match, `facebook.com.evil.com` does
  not.
- Change a password once and every profile gets it immediately.
- **Custom fields** (`fields`, added 2026-12-07): arbitrary name/value pairs, for example an API key. A name starts
  with a letter, contains only letters/digits/`_`/`-`, must not collide with `username`/`password`/`totp`, and there
  are at most 50 fields. A field with `secret: true` (the default) is treated like a password: it is never returned in
  a list and is masked in workflow results. A field with `secret: false` (client_id, org_id…) is shown in the UI like
  the username. A credential only needs at least one value (username, password, TOTP or a field), so a record that
  holds only `api_key` is valid. A PATCH of `fields` replaces the whole list; a secret field sent back with an empty
  value keeps its old value.

## State lives at the assignment level

Facebook's and Google's checkpoints are decided by the risk of the **login context** (fingerprint, IP, device trust),
not by the account. With the same `facebook-1`, if profile 1 hits a checkpoint, profile 2 (already more trusted)
still gets in normally. So the login state lives on the **assignment**, not on the credential.

| State | Lives on | Effect on other profiles |
|---|---|---|
| `logged_in` / `logged_out` (session valid / expired) | Assignment | None |
| `checkpoint`, `captcha`, `needs_verification` | Assignment | None, other profiles still log in on their own |
| `wrong_password` | Assignment, plus a warning flag on the credential | **Pauses auto-login** on every profile until the user fixes the password or confirms "it is still correct" |
| `disabled` (an explicit disabled-account page) | Assignment, plus a flag on the credential | Same as above |

`wrong_password` has to block across profiles because the site counts failed attempts **per account**: five profiles
typing the same old password locks the account for real, taking the trusted profile down with it.

The credential screen only shows an aggregate, for example `facebook-1 · 2 profiles · 1 on checkpoint`. Clicking it
shows the state of each profile.

On a checkpoint or captcha the workflow **stops and tells a person**; it does not try to get past it.

## Storage: envelope encryption

```
credentials.json ──AES-256-GCM (one nonce per record, AAD = id)──▶ random 32-byte DEK
                                                                    │ wrapped by
                                                                    ▼
                                                     Key provider (chosen in order)
```

- Encryption uses `node:crypto`; no dependency is added for Node.
- The AAD is the record's id, so an encrypted record of one account cannot be swapped into another account's slot.
- Changing the provider only means re-wrapping the DEK, not re-encrypting the data.
- The state of the assignments is not secret, so it lives separately in `credential-state.json` as plain text, mode
  600. Writing state continuously then never touches the secret file.

### Key providers

| # | When | How |
|---|---|---|
| 1 | Running in the desktop app | The Rust side of Tauri uses the `keyring` crate to reach macOS Keychain / Windows Credential Manager / Linux Secret Service, then sends the DEK to Node over the **stdin pipe** the shell already holds. Not passed through env or argv, because other processes can read those two places |
| 2 | The `OUTIS_VAULT_KEY` variable is set | A headless server or CI where the key is managed by an outside system |
| 3 | No keystore (headless Linux, plain `npm run ui`) | **Master password**, key derived with scrypt. The vault has to be unlocked once each time the server starts |
| 4 | No keystore, and the user **sets no** master password | A random key in a `.vault-key` file next to the vault (mode 600, ignored by git). The vault opens by itself, but anyone who can copy the whole data directory can read it, which equals no encryption for the "grab the files and leave" scenario. The UI warns clearly when the vault is created |

The master password is **optional** (changed 2026-12-07). Creating a vault does not need one; once set, it can be
turned off in **Vault settings** (`POST /vault/remove-password`, the current password must be entered). Turning it off
while in high-security mode switches the vault to convenient mode, adding the os/env layer, or the file layer if there
is none. Without a password there is no re-authentication step, so the Reveal and Export buttons cannot be used (see
rule 3). A vault with a password that is "Locked now" can only be reopened with the password, even if an os/env/file
layer is present.

`keytar` is not used because that library was archived in 2022 and is a native module. `@napi-rs/keyring` is still
maintained but adds a native binary to Node, against the no-dependency principle. The `keyring` crate lives on the
Rust side, and Rust is already built separately for each OS.

A key in the keystore is tied to the machine, so **Export/Import with a passphrase** is needed for backup and moving to
another machine.

### Two modes

- **Convenient** (default): the vault unlocks itself with the OS keystore; workflows run without anyone watching,
  even after the machine restarts.
- **High security**: the master password has to be entered each time the server starts, and the vault locks itself
  after N idle minutes. After a machine restart, workflows only run once someone has unlocked it.

## Threat model

| Scenario | Example | Blocked? |
|---|---|---|
| Grab the files and leave | An infostealer collecting files, a backup, cloud sync | **Blocked**, as long as the key does not sit next to the file. Most common stealers work this way |
| Malware running continuously as the same user | A RAT, a trojan reading RAM, calling local APIs | **Cannot be fully blocked.** It can read `.api-token` and connect straight to the CDP port (no auth). All we can do is raise the difficulty and limit the damage |

How far the keystore protects differs by OS:

- **macOS Keychain**: the ACL is tied to a signed app, and an unknown process trying to read shows a prompt. The app is
  **not signed and will not be** (the project has no Apple Developer ID), so this layer has no effect; High security
  mode is the protection.
- **Windows Credential Manager / DPAPI**: any process of the same user can read it.
- **Linux Secret Service**: once unlocked, any process of the same user can read it.

Storing both the password and the TOTP secret in the same place means that when they are stolen, 2FA is no longer two
factors. Wanting auto-login means accepting this. The rules in the next section are what keeps things safe.

### The biggest hole: session cookies (fixed 2026-12-05)

The launcher used to pass `--use-mock-keychain` (most likely copied from Playwright's defaults, which pass this flag to
avoid the Keychain dialog). A stealer that copies the profile directory gets into the account, **no password or 2FA
needed**.

Measured on Chrome 158 with a temporary profile and a fake cookie (`probe.example`):

| Measurement | Result | Meaning |
|---|---|---|
| Switch the mock flag ↔ Keychain on the same directory | Cookies **gone entirely**, in both directions | The mock key differs from the Keychain key, i.e. mock does not read the Keychain |
| Does `Local State` have `os_crypt` | No, in both modes | The key is not in the profile directory |
| Copy a whole mock profile directory elsewhere and open it with mock | **Cookies readable** | Not in the Keychain, not in the profile, so the mock key is a constant built into the Chrome binary: copy the profile to any machine with Chrome and it reads |
| Drop the flag, open with the real Keychain | Opens in 0.6 seconds, no hang on a dialog | The signed Chrome.app itself accesses its "Chrome Safe Storage" entry, so macOS does not ask |

The encrypted values carry a `v11` prefix and cannot be decrypted with the old formula (`PBKDF2("mock_password",
"saltysalt")` + AES-128-CBC): Chrome 158 changed the encryption. There is no need to know the new formula to conclude:
the directory-copy test is enough.

**Fixed:** the launcher dropped `--use-mock-keychain`. Old profiles are migrated automatically on first open
(`ensureOsCookieKey` in `src/profile/launcher.mjs`): open with mock (offline: black-hole proxy, no DNS resolution) to read the
cookies through `Storage.getCookies`, close, open with the Keychain to write them back with `Storage.setCookies`, read
back to compare each cookie (name, domain, path, partition, value). If any are missing, the `Cookies` file is restored
from the backup and the profile refuses to open. When done it writes the `.sb-cookie-key` marker and deletes the
backup, because that copy is encrypted with the fixed key, i.e. equivalent to plain text.

- A host-only cookie has to be written back with `url`, not `domain`; passing `domain` makes Chrome widen the cookie to
  every subdomain.
- Real run: an old-style profile with one domain cookie and one host-only `httpOnly` cookie → opened with the new
  launcher, both kept their value and scope. Reopening that directory with the fixed key reads **0** cookies.
- A copy of the real profile `px`: 639 cookies migrated in 1.9 seconds. The file has 725 rows, 86 of them already
  expired and dropped by Chrome on load, which accounts for all of them.
- Only cookies are migrated. Passwords Chrome saves itself (`Login Data`) and cards (`Web Data`) share that key and
  will be lost; counted already, the six existing profiles have no rows at all.

What remains:

- The Keychain key is the **shared "Chrome Safe Storage" entry** used with the personal Chrome on the machine, for
  every profile. Malware that can already read the Keychain reads everything; Chrome has no flag for a key per profile.
  This is why profiles should still be encrypted at rest: when a profile is closed, the `.tar.zst` archive (already
  present) is encrypted with the vault's DEK. Done together with step 2.
- A profile copied from another machine loses its cookies, because the key lives in the old machine's Keychain. That is
  exactly the property we want, but moving machines has to go through the export path (step 2).
- Windows and Linux: the mock keychain is a macOS-only switch, so `ensureOsCookieKey` only writes the marker there and
  never migrates. On Windows Chrome wraps the cookie key with DPAPI (any process of the same user can unwrap it). On
  Linux Chrome uses the Secret Service when one is running (GNOME Keyring, KWallet); on a machine without one (a
  headless server, a minimal desktop) it falls back to `--password-store=basic`, a fixed `peanuts` key: the same hole as
  the mock keychain. The launcher never passes `basic` itself; run Outis on Linux only where a keyring is available, or
  keep the profiles encrypted at rest. Not measured yet on either OS.

## Safety rules

1. **Secrets never leave the server.** The AI, MCP, logs and workflow results only see the reference name
   (`facebook.password`), never the value. The TOTP secret is never returned outside; only the 6-digit code is
   computed at the moment of typing.
2. **Bind the place of use.** A secret is typed only when:
   - running in a **profile that has that credential assigned**, and
   - the origin of the tab **and** of the frame holding the input match the credential's `origins` (a login form can
     sit in an iframe of another origin).

   This layer blocks prompt injection: a malicious page tricking the AI into typing the Facebook password into
   `evil.com` is refused by the server.
3. **No endpoint returns a raw password to a caller who only has the token.** The Reveal button in the UI has to
   re-enter the vault master password (`POST /credentials/:id/reveal`, 5 wrong tries within 5 minutes lock it
   temporarily). Malware that gets `.api-token` still cannot read passwords. Touch ID / Windows Hello is not done yet:
   a vault without a master password cannot use the Reveal button. This rule stays as is now that the master password
   is optional: turning the password off means accepting that secret values cannot be viewed again.
4. **A log of secret use**: which credential, which profile, which origin, when, with what result.
5. **Mask values.** A workflow only holds the reference name `{{cred.facebook.password}}`. Every secret value typed in
   a run is replaced with `«masked»` across the whole returned result (`extracted`, error text, log), even when a
   `script` step reads back `input.value`. A test scans **the whole response body** of every read endpoint looking for
   passwords and TOTP secrets, like the proxy store's test.

## How the AI and workflows use credentials

- **Workflow**: `{{cred.<service>.username}}`, `{{cred.<service>.password}}`, `{{cred.<service>.totp}}`. The value is
  taken for the profile that is running. A profile with no credential assigned for that service stops **before**
  sending anything to the page, as with a missing parameter.
- **Custom fields**: `{{cred.<service>.<field name>}}`, for example `{{cred.openai.api_key}}`. Besides the `text` of a
  `type` step, only this kind of reference can also be used in the `headers`/`body` of an `http` step (it can be
  concatenated into a string, e.g. `"Bearer {{cred.openai.api_key}}"`; it cannot sit in `url` or `as`). The value is
  substituted right before sending, after checking that the request URL matches `origins` (going through the same
  `secretResolver` and audit log as typing); a request carrying a secret does not follow a redirect to another origin;
  the secret value is masked in the result, even when the API echoes the header back.
- **MCP**: `outis_type` takes `secret: "facebook.password"` (or `"openai.api_key"`) in place of `text`. The server
  fills it in; the model never sees the value. When recording a workflow whose typing uses `secret`, the step is saved
  as `{{cred.facebook.password}}`.
- MCP has no tool that creates, edits or reads credentials. That is done only in the UI, like the proxy store.
- **Temporary profiles** (`tmp-…`, see the [technical guide](technical-guide.md)) never have credentials: they accept no `credentials` field;
  `type-secret` returns `no_binding` right away, before connecting to the browser; a workflow with `{{cred.…}}` stops
  at that step with the same error. An agent that works without naming a profile defaults to a temporary profile, so a
  task that needs to log in with a saved account has to pick a saved profile.

## Logging back in on its own: `ensureLogin`

- Each service has a **login workflow** and a **session check**, for Facebook for example the `c_user` cookie being
  present or an avatar being visible.
- The `ensureLogin` op moves on if the session is alive; if it has expired it runs the login workflow with the
  credential assigned to the profile, and only then does the main work:

  ```json
  { "op": "ensureLogin", "service": "facebook",
    "check": { "cookie": { "name": "c_user", "domain": "facebook.com" } },
    "workflow": "login-facebook",
    "detect": { "checkpoint": { "exists": { "role": "heading", "name": "Confirm your identity" } },
                "wrong_password": { "exists": { "role": "alert", "text": "password" } } },
    "verifyMs": 20000 }
  ```

  `check` is the "logged in" condition (a `cookie` condition only returns yes/no, never the cookie value). The login
  workflow is an ordinary workflow that types `{{cred.facebook.username}}`, `{{cred.facebook.password}}`,
  `{{cred.facebook.totp}}`, runs in place, and must not contain `ensureLogin`. After that it polls `check` and `detect`
  until `verifyMs` runs out (default 15 seconds).
- **Lock per credential.** When two profiles lose their `google-1` session at the same time, only one profile logs in
  at a time and the other waits. A TOTP code can usually be used only once in its 30-second window, so a second profile
  typing the same code again would be rejected and counted as a wrong login. The waiting profile uses the code of the
  next period. (Needs measuring: whether Facebook and Google really reject a code that was already used.)
- **Attempt caps:**
  - per **assignment**: a limit on logins per day on one profile, so that profile does not repeat the kind of behavior
    that triggers a checkpoint;
  - per **credential**: counts only wrong-password attempts.
- On exceeding a cap, hitting a checkpoint or a wrong password, it records the state per the table above and tells the
  user.

## Chrome's native dialogs block workflows (measured 2026-12-05)

A Facebook login stalls on the "Sign in with a passkey / Apple Passwords" dialog (waiting for Touch ID) and on Google
Password Manager's "Save password?" bubble. Both are Chrome's own UI, outside the page: CDP and the accessibility tree
cannot see them, so the agent cannot click them away.

- **Passkey**: `Browser.blockPasskeyPrompt` (called in `page()`) enables the `WebAuthn` CDP domain with `enableUI:
  false` and adds an EMPTY virtual authenticator (`hasResidentKey: false`). Chrome answers right away instead of waiting
  for Touch ID: `get()` is rejected after ~10 ms so the page falls back to the password field; `create()` is rejected
  too, so no passkey is registered into the virtual authenticator and then lost. Measured with a local probe: hangs
  forever → 11 ms.
- **Save password / autofill**: `launcher.disablePasswordSaving` writes `Default/Preferences` before Chrome is opened
  (merged, without overwriting other settings). The password is already in the vault, so Chrome does not need to hold a
  second copy.

Limit: the virtual authenticator lives with the CDP connection and the tab that connection attached to. A profile the
user opens by hand (not through the agent) still sees the real dialog. Not tried on the real Facebook yet.

## TOTP

- RFC 6238 (based on HOTP, RFC 4226) written with `node:crypto`, with a hand-written base32 decoder. It accepts both a
  raw secret and an `otpauth://` URI (pasted from a QR code).
- The **TOTP** screen: the running code of each credential, a countdown ring, a copy button. There is also a field to
  paste a secret to generate codes quickly without saving it.
- The TOTP code is shown in the UI because it is a derived code that lives only 30 seconds. The secret is never shown
  again.

## Order of work

All five steps were finished on 2026-12-05.

1. ~~Fix the cookie hole~~: drop `--use-mock-keychain`, migrate old profiles' cookies automatically (`src/profile/launcher.mjs`,
   `ensureOsCookieKey`).
2. ~~The vault~~: `src/credential/vault.mjs` (AES-256-GCM envelope, `os`/`env`/`password` keys, export/import with a passphrase),
   `src/credential/credstate.mjs` (per-assignment state, per-account flags, caps, lock), the Tauri shell gets the KEK from the
   keystore through the `keyring` crate and hands it to Node over stdin. The at-rest profile archive is `.tar.sbenc`
   (`src/shared/filecrypt.mjs`), with the key being an HKDF subkey of the DEK.
3. ~~TOTP and UI~~: `src/credential/totp.mjs`; the **Credentials** section of the UI (cards, live 2FA code, Reveal with the vault master
   password, vault settings, code generator) and the **Auto login** section in the profile drawer.
4. ~~Bind the place of use~~: `Browser.typeSecret` checks the origin of the tab and of the frame holding the input right
   before typing; `outis_type` takes `secret`; `{{cred.*}}` in workflows; value masking; the `credential-audit.log` audit
   log (JSONL, never contains a value).
5. ~~`ensureLogin`~~: run for real on Chrome with a fake login page (`npm run e2e:login`, 11/11 passed): a three-step
   login with TOTP, a live session is not counted again, a different origin is not typed into, a wrong password blocks
   every profile, a checkpoint blocks only that assignment.

## Known limits

- The "Chrome Safe Storage" cookie key in the Keychain is shared by every profile **and** the user's personal Chrome.
  Any process the Keychain lets read that entry can decrypt the cookies of every profile.
- Windows Credential Manager and Linux Secret Service have no per-app ACL; the macOS app is unsigned by decision, so the
  Keychain ACL is weak too. **High security** mode (vault master password only) is the way to stop malware that can read the
  keystore.
- Whoever has `.api-token` can set the first vault master password (while the vault is in convenient mode with no
  master password yet). Opening the UI and setting it early is how to close this gap.
- A vault using a file key (`.vault-key`) does not stop the "grab the files and leave" scenario: the key file sits next
  to the vault.
- An `http` step using a credential: the secret value passes through `extracted` in masked form, but the API side
  receives the real value, so pick `origins` as exactly the API's domain.
- Malware of the same user with the token **and** a connection to the CDP port can still get secrets: it navigates a tab
  to the right site by itself and asks the API to type, or reads the input after typing. The design only limits the
  damage, as said in "Threat model".
- The username is not masked in workflow results (only the password and the TOTP code).
- Only the origin of the tab and of the frame holding the input is checked; intermediate frames (an iframe nested in an
  iframe) are not checked.
- This machine can only build the desktop shell for macOS; the `keyring` part for Windows/Linux has not been compiled
  or tried.

## Unverified

- The `keyring` crate on Windows and Linux: the code could be written, but this machine can only build the macOS
  version.
- The Touch ID / Windows Hello dialog called from Tauri.
- Whether Facebook and Google reject a TOTP code already used in the same window.
