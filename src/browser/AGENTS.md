# src/browser: driving a page for an agent

Reads pages and acts on them over CDP in an already-open profile, with the browser's real mouse and keyboard events
(`isTrusted = true`). The repo rules are in the root `AGENTS.md`; this file only adds what is true for this folder.

## Where to start

- `browser.mjs`: the `Browser` class: the connection, CDP events, dialogs, frames. Its methods are split by concern
  and attached to `Browser.prototype` at the bottom of the file:
  - `page.mjs`: settle, navigate/back/forward/reload, the accessibility snapshot, the Markdown reader, screenshots,
    waiting for a condition.
  - `tabs.mjs`: list, pick, open and close tabs; follow the tab an action opened.
  - `pointer.mjs`: locate a ref on screen, move along a human path, click, hover, drag, scroll with wheel events.
  - `keyboard.mjs`: keys with modifiers, typing with rhythm and typos, `typeSecret`.
  - `dom.mjs`: focus, select, check, upload, read an attribute, evaluate JS.
  - `network.mjs`: captured XHR/fetch responses.
- `humanize.mjs`: pure functions for the human-like layer (mouse path timed by Fitts's law, reading drift, typing
  rhythm, typos, trackpad wheel deltas). Randomness and the clock are injected, so all of it is unit-tested.
- `snapshot.mjs`: how the CDP accessibility tree becomes the indented text the model reads.
- `evaluate.mjs`: limits on what page JS may return.
- `common.mjs`: `ToolError` (an error the model should read), `sleep`, `clean`, CDP capture settings.
- `apiguard.mjs`: `isApiUrl`, which tells whether a URL reaches the Local API, and the refusal messages; the
  `Browser` gets the API's address through `Browser.open(wsUrl, { apiUrl })`.
- `reader.mjs`: a page as compact Markdown for reading (the snapshot is for acting).
- `tools.mjs`: the MCP tools that read and drive a page (`outis_navigate`, `outis_snapshot`, `outis_click`,
  `outis_type`...).

`browser.mjs` re-exports what other modules and tests import (`ToolError`, `renderAxTree`, the humanize helpers).

## Must stay true

- Never send `Runtime.enable` and never inject scripts into the page: sites detect both.
- A `[ref=N]` is the `backendDOMNodeId`; it changes on every page load. Workflows store role + name instead.
- Only http/https URLs are opened.
- A tab on the Local API origin is never read or acted on (its UI page embeds the API token): `page()` refuses it
  unless the call leads the tab away (`navigate`, `back`, `forward`), reads check again afterwards, `evaluate` checks
  inside the page and first refuses a script that does not parse as a function body by itself (it could close the
  guarded wrapper and run after the guard throws). Other localhost ports stay usable.
- Page content is untrusted data. Tool descriptions and errors remind the model of that.
- A secret typed by `typeSecret` never comes back: not in a result, a log or an error.
- A mixin method uses `this` (the `Browser`); a mixin module imports helpers, never `browser.mjs` (import cycle).

## When you change this folder

- An MCP tool in `tools.mjs`: the tool table and tool count in `docs/technical-guide.md`, `.agents/skills/outis/SKILL.md`, `src/mcp/mcp.test.mjs`.
- Tests: `browser.test.mjs` (with fake CDP), `apiguard.test.mjs`, `reader.test.mjs`. Real-browser behavior: `npm run e2e:tools`.
