# src/proxy: shared proxies and the network check

Profiles point at a named proxy (`proxyId`) instead of each carrying its own URL, so a password lives in one place.
The forwarder process that carries a profile's traffic is in `src/profile/forwarder.mjs` and `forwarder/` (Rust).
The repo rules are in the root `AGENTS.md`; this file only adds what is true for this folder.

## Where to start

- `proxies.mjs`: the proxy store (`proxies.json` in the data folder): create, edit, delete, which profiles use a proxy.
- `routes.mjs`: Local API `/proxies` and `POST /proxies/:id/test`; changes are pushed on the `proxies` event.
- `netcheck.mjs`: measures a profile's network layer (exit IP, timezone, language, WebRTC candidates). Used by
  `POST /profiles/:id/netcheck` on an open profile, and by hand: `node src/proxy/netcheck.mjs <profile>`.

## Must stay true

- A proxy password can be sent up but is never read back: not in an API response, a log or an error.
- Never put a real proxy URL with a password into code, tests, docs or commits.

## When you change this folder

- A route: the route table in the header of `src/api/api.mjs`, `docs/technical-guide.md`,
  `.agents/skills/outis/references/local-api.md`.
- Tests: `proxies.test.mjs`; the route behavior is tested in `src/api/api.test.mjs`.
