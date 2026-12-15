# src/workflow: record once, replay without a model

A workflow is a recorded list of steps, replayed later with no LLM call. Data ops feed it lists, files and API
responses. The repo rules are in the root `AGENTS.md`; this file only adds what is true for this folder.

## Where to start

- `workflow.mjs`: `runWorkflow`, the replay loop. It re-exports every sibling module, so others import from here.
- `validate.mjs`: the op table (`OPS`) and `validate()`, which every workflow passes before it is saved or run.
- `match.mjs`: finding a recorded target (role + name + index) again in a fresh accessibility tree.
- `params.mjs`: `{{placeholders}}`: parameters, `out.*` variables, `cred.*` secrets.
- `store.mjs`: workflow files on disk (`<data>/workflows/<name>.json`).
- `recorder.mjs`: wraps a `Browser` so each agent action becomes a step.
- `common.mjs`: `WorkflowError` (bad input, not broken code), `clean`, `sleep`.
- `data.mjs`: the data ops' entry (`getPath`, `randomInt`, `pickRandom`, `listDownloads`); re-exports the rest:
  - `table-read.mjs`: `.csv`/`.tsv`/`.json`/`.jsonl`/`.xlsx` into records (xlsx parsed by hand, no library).
  - `table-write.mjs`: records back to a file (`writeData`), spreadsheet formula injection neutralised.
  - `httprequest.mjs`: the `http` op behind the SSRF guard.
  - `data-error.mjs`: `DataError`.
- `routes.mjs`: Local API `/workflows`, `POST /profiles/:id/workflows/:name/run`, `GET /profiles/:id/downloads`.
- `tools.mjs`: MCP tools `outis_record_*`, `outis_workflow_*`, and `OP_REFERENCE`, the reference `outis_workflow_ops`
  returns.

## Must stay true

- A replay that cannot find its element **stops** at that step and reports why, with a snapshot. It never guesses.
- `{{cred.<service>.<field>}}` is only allowed as the whole value of a field; the secret is typed, never returned in a
  result, log or error.
- Every URL in `httpRequest` is hostile: internal addresses are blocked after DNS resolution and after every redirect;
  size and time are capped.
- Files a workflow reads or writes are bare names inside the data folder; no paths, no `..`.
- No external libraries (see the root `AGENTS.md`).

## When you change this folder

- An op, the matching rules, a parameter or `validate`: `OP_REFERENCE` in `tools.mjs`; the op count in
  `docs/technical-guide.md` (it must equal `Object.keys(OPS).length`), `docs/engineering-notes.md` and the `[Unreleased]` section of `CHANGELOG.md`; `.agents/skills/outis/references/workflows.md`.
- A route in `routes.mjs`: the route table in the header of `src/api/api.mjs`, `docs/technical-guide.md`,
  `.agents/skills/outis/references/local-api.md`.
- An MCP tool: the tool table and tool count in `docs/technical-guide.md`, `.agents/skills/outis/SKILL.md`, `src/mcp/mcp.test.mjs`.
- Tests: `workflow.test.mjs`, `data.test.mjs`; with a real browser: `npm run e2e:workflow`, `npm run e2e:ops`.
