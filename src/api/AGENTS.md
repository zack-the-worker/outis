# src/api: the Local API and UI server

An HTTP server on 127.0.0.1 that the UI, the MCP server and scripts talk to. It authenticates every call with a
token, serves the UI, pushes state over SSE (`GET /events`), and mounts each feature's routes. The repo rules are in
the root `AGENTS.md`; this file only adds what is true for this folder.

## Where to start

- `api.mjs`: `createApi()`; its **header comment is the one table of every route**. It handles `/profiles`,
  `/temp-profiles`, `/version` and `/events` itself and mounts the route modules of the features:
  `src/engine/routes.mjs`, `src/proxy/routes.mjs`, `src/credential/routes.mjs`, `src/workflow/routes.mjs`,
  `src/mcp/routes.mjs`.
- `http.mjs`: `HttpError` and `readJson`, shared by every route module.
- `proctree.mjs`: RAM/CPU of a profile's whole process tree (one cached `ps`), and signalling the tree (freeze).
- `ui.mjs`: serves `ui/` with a strict CSP when the server runs with `--ui`.

## How a feature adds routes

A route module exports `createXRoutes(ctx)` returning `{ handle(req, { key, top, id, action, parts }), eventFor? }`.
`handle` returns `[status, body]` for a request it owns, or `undefined`; `eventFor(reason)` returns the SSE event to
push after a change, or `null`. Add the module to the `features` list in `createApi`.

## Must stay true

- Every route except the UI's static files needs the token; compare it in constant time.
- A secret or a proxy password is never in a response body, a log or an error (see `src/credential/AGENTS.md`).
- Tests never touch real data: `OUTIS_DATA_DIR` points to a temporary folder (a test once deleted a real profile).

## When you change this folder

- A route: the header table of `api.mjs`, the route table in `docs/technical-guide.md`,
  `.agents/skills/outis/references/local-api.md`.
- Tests: `api.test.mjs`.
