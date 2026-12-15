# src/mcp: the MCP server for AI agents

A stdio MCP server that manages profiles through the Local API and drives pages over CDP. The tools themselves live in
`src/<feature>/tools.mjs`; this folder holds the server, the session state and the installer into AI apps. The repo
rules are in the root `AGENTS.md`; this file only adds what is true for this folder.

## Where to start

- `mcp.mjs`: the server, the `tool()` wrapper, the calls that register each feature's tools
  (`src/profile/tools.mjs`, `src/browser/tools.mjs`, `src/credential/tools.mjs`, `src/workflow/tools.mjs`), shutdown.
- `session.mjs`: the state of one MCP session: the API client, the browser per profile, the session's temp profiles,
  the workflow recorders.
- `kit.mjs`: shared argument schemas (`profile`, `ref`), the untrusted-content reminder, tool annotations.
- `mcpinstall.mjs`: writes exactly one `outis` entry into an AI app's MCP config and copies the skill into its skills
  folder (the "MCP & Skill" button). A config it cannot parse is never overwritten.
- `routes.mjs`: Local API `/mcp-clients`, used by that button and by the UI's reminder to install MCP & Skill. It also
  keeps `.mcp-seen`, an empty file in the data folder meaning "an AI app has called Outis": `session.mjs` sends
  `x-outis-client: mcp`, `src/api/api.mjs` calls `markSeen()` once the token is checked.

`mcp.mjs` at the repo root only imports `src/mcp/mcp.mjs`, so MCP configs written by older installs keep working.

## Must stay true

- Tool descriptions and errors go straight into the model's context: short, correct, English, and a reminder that page
  content is untrusted.
- A tool left without `profile` uses the session's temp profile; temp profiles close with the session.
- The installer points new configs at `src/mcp/mcp.mjs`.

## When you change this folder

- A tool (in any `src/<feature>/tools.mjs`): the tool table in `docs/technical-guide.md`, `.agents/skills/outis/SKILL.md` (a tool missing
  there turns `test/skill.test.mjs` red), `mcp.test.mjs`.
- The installer: the "Use with an AI app" section of `docs/technical-guide.md`; step 2 of "First steps" in both READMEs when
  the labels or the steps change; `mcpinstall.test.mjs`.
