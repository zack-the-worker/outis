# src/credential: login accounts, vault, TOTP

Stores login accounts encrypted, tracks login state per profile × account, and types secrets into pages without ever
handing them back. The full design is in `docs/credentials.md`. The repo rules are in the root `AGENTS.md`; this file
only adds what is true for this folder.

## Where to start

- `vault.mjs`: the encrypted vault: envelope encryption (records under a DEK, the DEK wrapped by one KEK per source:
  OS keystore, environment, password), lock/unlock, import/export, the reveal limit.
- `credstate.mjs`: login state per assignment (profile × credential) and the cross-profile block flags per credential.
- `totp.mjs`: TOTP/HOTP with `node:crypto` only, checked against the RFC test vectors.
- `routes.mjs`: Local API `/vault`, `/credentials`, `/totp/preview`, `POST /profiles/:id/type-secret`, and the hooks a
  workflow run or an MCP call uses to type a secret (`secretResolver`, `loginsFor`).
- `tools.mjs`: MCP tool `outis_credential_status`. Typing a secret is the `secret` argument of `outis_type`
  (`src/browser/tools.mjs`).

## Must stay true

- Secrets only go **in**: into a page's input field. Never into a response, a log, a workflow result, an error or an
  audit line.
- The DEK is never written to disk in the clear.
- Tests never use real credentials or the real data folder (`OUTIS_DATA_DIR` points to a temporary folder).
- A test value Betterleaks flags gets the narrowest filter in `.betterleaks.toml`; never filter a real secret.

## When you change this folder

- Vault, credential state or TOTP: `docs/credentials.md`; the Credentials section of `docs/technical-guide.md`; the descriptions of
  `outis_type` and `outis_credential_status`; the safety part of `.agents/skills/outis/SKILL.md` and
  `.agents/skills/outis/references/local-api.md`.
- A route in `routes.mjs`: the route table in the header of `src/api/api.mjs`.
- Tests: `vault.test.mjs`, `credstate.test.mjs`, `totp.test.mjs`; with a real browser: `npm run e2e:login`.
