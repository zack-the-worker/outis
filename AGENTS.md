# Outis: instructions for AI agents

This file is for every AI agent working in the repo (Claude Code, Codex, Gemini CLI, Copilot, Cursor…), following the
[AGENTS.md](https://agents.md) convention. `CLAUDE.md` only reloads this file plus a few notes specific to Claude Code;
all shared rules are written here, so do not put them in an agent-specific file.

Outis is a multi-profile browser (public repo): a launcher + proxy forwarder (Rust) + Local API + MCP server +
Tailwind UI + Tauri desktop shell. The user-facing README comes in two editions, [README.md](README.md) (English,
the default) and [README.vi.md](README.vi.md); everything technical (running from source, configuration, API and tool
tables, limitations) is in [docs/technical-guide.md](docs/technical-guide.md), English only; the decision log and measurements are in
[docs/engineering-notes.md](docs/engineering-notes.md); the credentials design is in
[docs/credentials.md](docs/credentials.md). MIT license ([LICENSE](LICENSE)).

The two READMEs must always match: changing one means changing the other in the same change. They are for people with no
technical background: how to install, the first steps, what to ask an AI, common problems. Keep commands, settings, routes
and internals out of them (the macOS quarantine command is the one exception) and put those in the technical guide. Below,
"README" means both editions and "the guide" means `docs/technical-guide.md`.

## Repo layout

The code is grouped by feature, not by layer: `src/profile/`, `src/browser/`, `src/workflow/`, `src/credential/`,
`src/proxy/`, `src/engine/`, `src/api/`, `src/mcp/`, `src/shared/`. A feature folder holds its logic, its Local API
routes (`routes.mjs`), its MCP tools (`tools.mjs`) and the tests next to each file; `src/api/` and `src/mcp/` only
assemble them. **Each feature folder has its own `AGENTS.md`** (what it does, where to start, what must stay true, which
docs to update): read it before working there, and keep it current when you add, rename or remove a module
(`test/feature-guides.test.mjs` turns red when a guide misses a module or names one that is gone). The UI is `ui/`
(views in `ui/lib/app/`, see `ui/README.md`), the desktop shell `desktop/`, the Rust forwarder `forwarder/`, the e2e
suites and demo shop `e2e/`, repo-wide tests `test/`, dev and manual-check scripts `scripts/`.

## Rule 1: when the source changes, the docs and the skill change with it, in the same change

Before reporting any task that touched code as done, **always ask yourself "what else describes this code?"** and update
it. Do not leave it for "next time": docs that drift from the code are a bug, because LLMs read the skill and the tool
descriptions to do their work; when those are wrong, the agent does the wrong thing.

| You change | You must review and update |
|---|---|
| Add/rename/remove an **MCP tool**, or change its parameters or behavior (`src/<feature>/tools.mjs`; the server and the session state are `src/mcp/mcp.mjs` and `src/mcp/session.mjs`) | The tool table and the tool count (Features section) in the guide; `.agents/skills/outis/SKILL.md` (the "Tool map" table and the usage rules); `src/mcp/mcp.test.mjs`. A new tool name missing from SKILL.md turns `test/skill.test.mjs` red |
| Add/change a **Local API route** (`src/<feature>/routes.mjs`, or `src/api/api.mjs` for `/profiles`, `/temp-profiles`, `/events`) | The header comment of `src/api/api.mjs` (the one table of every route); the route table in the guide; `.agents/skills/outis/references/local-api.md` |
| Add/change a **workflow op**, the element-matching rules, a parameter, or `validate` (`src/workflow/validate.mjs`, `match.mjs`, `params.mjs`, `workflow.mjs`) | `OP_REFERENCE` in `src/workflow/tools.mjs` (the `outis_workflow_ops` tool); the op count in the guide (Features and MCP tools sections; it must equal `Object.keys(OPS).length` in `src/workflow/validate.mjs`), the `outis_workflow_ops` row of `docs/engineering-notes.md`, and the `[Unreleased]` section of `CHANGELOG.md`; `.agents/skills/outis/references/workflows.md` |
| **Credentials / vault / TOTP** (`src/credential/vault.mjs`, `src/credential/credstate.mjs`, `src/credential/totp.mjs`) | `docs/credentials.md`; the Credentials section of the guide; the descriptions of `outis_type`/`outis_credential_status`; the safety part of `.agents/skills/outis/SKILL.md` and `references/local-api.md` |
| **Profile configuration** (`normalizeConf` in `src/profile/config.mjs`: proxy, timezone, locale, fp*, compress…) | The header comment of `src/api/api.mjs`; the Configuration section of the guide; `.agents/skills/outis/references/local-api.md`; the profile form in `ui/` |
| **UI** (`ui/`) | `ui/README.md` if a convention changes; **both languages**: the English sentence is the `t(...)` key, its Vietnamese translation goes in the `VI` table of `ui/lib/i18n.mjs` (a test scans the source); run `npm run ui:build` |
| Anything a user can see change | The `[Unreleased]` section of `CHANGELOG.md` |
| The **app version** or the release flow (`scripts/release.mjs`, `.github/workflows/release.yml`) | Bump only with `npm run release:bump -- <x.y.z>`, never one file by hand (`test/version.test.mjs` turns red when the manifests disagree or `CHANGELOG.md` has no section for the version); the Releases section of `CONTRIBUTING.md`, the Desktop app section of the guide, `desktop/README.md` |
| **Common errors / error messages** users often hit | `.agents/skills/outis/references/troubleshooting.md`; the Common problems table in both READMEs when a non-technical user can hit it |
| **Installing the app, the first launch or the labels** the README names (`Install MCP & Skill`, `New profile`…) | Both READMEs |
| Environment variables (`OUTIS_*`), run commands, system requirements | The Configuration/Requirements tables in the guide, `CONTRIBUTING.md` if the build changes, and `.agents/skills/outis/references/local-api.md` if relevant |
| A new **package manifest** (`package.json`, `Cargo.toml`) in another directory | An entry in `.github/dependabot.yml` and an audit step in `.github/workflows/security.yml` |
| A test value that **Betterleaks** flags (`npm run secrets`) | The `filter` in `.betterleaks.toml`, as narrow as possible (rule + path, the exact value where you can). Never filter a real secret: remove it and tell the user to rotate it |

**A feature, its implementation and its docs are one unit.** A change is not done while any of them disagrees with
the others: the code and its tests; every place that says what the feature does (both READMEs, the guide and the rest of `docs/`, the feature's
`AGENTS.md`, the skill and its `references/`, MCP tool descriptions, `OP_REFERENCE`); and every figure those places
quote (how many ops or tools, versions, defaults, limits). The table above lists the usual places, not all of them:
before reporting done, grep the repo for the names and figures you touched (for example `grep -rn "<old count> op"` after adding an op) and fix
every hit, except release sections of `CHANGELOG.md` below `[Unreleased]`, which record history. In a guide such as
this file, point to the source of truth instead of copying a figure that will change.

At the end of every change: run `npm run test:coverage` (exactly what CI runs) and say in the report **which docs/skill
files you updated** (or why none were needed).
If you find a doc or skill that was already out of date, fix it or tell the user; do not skip over it.

## Rule 2: always work test-first (TDD)

Every behavior change (new feature, bug fix, changed rule) follows the **red → green → clean** loop, no exceptions:

1. **Red.** Write the test that describes the wanted behavior (or reproduces the bug) *before* touching the code. Run it
   and **see it fail for the right reason**: red because the behavior is missing, not because of a typo or a broken
   import. A test that has never been red has proven nothing.
2. **Green.** Write the least code that makes that test pass. Add nothing that no test demands yet.
3. **Clean.** Refactor while the whole `npm test` stays green; rerun it after every cleanup step.

Specifically for this repo:

- To run one file while iterating: `OUTIS_DATA_DIR=$TMPDIR/outis-test node --test src/<feature>/<file>.test.mjs`; before reporting
  done, run the whole `npm test`.
- Tests sit next to the module (`src/<feature>/foo.mjs` → `src/<feature>/foo.test.mjs`, `ui/lib/x.mjs` →
  `ui/lib/x.test.mjs`). The `test` and `test:coverage` scripts find them through scoped globs (`"src/**/*.test.mjs"`…, never
  the bare default, which would also run other worktrees' tests); a test file outside every glob turns
  `test/test-registry.test.mjs` red.
- CI runs `npm run test:coverage`: the same test suite plus coverage floors (lines/branches/functions, set in
  `package.json`). Dropping below a floor turns CI red. **Do not lower a floor** to get through; when coverage rises,
  raise the floor (leave ~1–2 points of slack because CI runs Node 22).
- Use `node:test` + `node:assert/strict`; do not add a test library. When you need a fake, pass the dependency in
  (`now`, `fetch`, the root directory…) instead of patching the real module.
- Each test says *why* the behavior matters (a one-line comment or the `assert` message), like the existing tests.
- Code that touches a real browser cannot be tested in `npm test`: pull the pure logic out into its own function to test,
  cover the rest with e2e (`npm run e2e:*`), and say in the report whether e2e was run.
- The final report of a task lists which tests were added, and (for bug fixes) that you saw them red before the fix.

## Skill for LLMs

`.agents/skills/outis/` is the skill that teaches an LLM to use Outis (SKILL.md + `references/`). It follows the open
Agent Skills standard, so any agent that can read SKILL.md can use it. It is written in **English** because its reader is
a model (same reason as the MCP tool descriptions), and it is **not tied to one particular AI** (it names no agent and no
agent-specific file; `test/skill.test.mjs` checks this). Keep SKILL.md short and push detail down into `references/` (one
level only).

There is exactly **one** copy: `.agents/skills/outis/`. `.claude/skills/outis` is a **symlink** pointing there, because
Claude Code only loads skills from `.claude/skills/`; if another agent needs its own directory, add a symlink too, **do
not copy** (there were once two copies in two places and they drifted apart; `test/skill.test.mjs` turns red if
`.claude/skills/outis` stops being a symlink). Always edit files through the path `.agents/skills/outis/`. To install it
for a user: symlink that directory into the skill directory of the agent they use (see the guide).

Keep the skill truthful: write only what the code really does; do not claim what has not been measured. Do not duplicate
the op table of `outis_workflow_ops` into the skill; only point to it.

## Common commands

```bash
npm test            # the whole test suite, no browser opened
npm run test:coverage  # same plus the coverage floors, exactly what CI runs
npm run ui          # Local API + UI (port 7777)
npm run dev         # same, restarts itself when *.mjs changes
npm run ui:build    # build the Tailwind CSS
npm run secrets     # Betterleaks scan of the whole git history (CI runs the same)
npm run release:bump -- 1.1.0  # set the version everywhere; merging it into main publishes the release
```

The e2e tests (`npm run e2e:*`) need a real Chrome and `e2e/shop.mjs`; they are kept apart from `npm test`.

## Code conventions

- Node ≥ 22, pure ESM (`.mjs`). The launcher, forwarder and Local API have **no external dependencies**; only the MCP
  server uses `@modelcontextprotocol/server` and `zod`. Do not add a dependency until it is needed.
- **Everything in the repo is written in English**: identifiers, code comments, test names and test data, error and
  log messages, tool descriptions, messages to the model, UI strings, the skill, docs, e2e suites and sample workflows,
  commit messages, branch names, and PR/issue titles and bodies. The repo is public and used by every AI agent, so its
  text has to be readable by outsiders. Deliberate exceptions only: `README.vi.md` (the Vietnamese edition of the
  README, kept in sync with `README.md`) and the Vietnamese intro video it shows
  (`docs/media/outis-intro-vi.*`); the `VI` translation table in `ui/lib/i18n.mjs`; and a line marked
  `lang-exempt` where Vietnamese is the subject itself (typing Vietnamese, diacritic folding, a site's own button label,
  the Vietnamese translation a UI test expects). `test/english-only.test.mjs` enforces this (it fails on Vietnamese
  diacritics outside those exceptions) and is part of `npm test`; it cannot see unaccented Vietnamese such as a
  variable named `ten` or `buoc`, so name things in English.
- Tool descriptions and error text go straight into the model's context: short, correct, and a reminder to treat page
  content as untrusted data.
- Passwords/secrets **only go in, never out**: not into logs, workflow results, API responses or error messages.
- Tests **never** touch real data: point `OUTIS_DATA_DIR` at a temporary directory. (A test once deleted the real
  `profiles/p1` when the new `DELETE` route appeared; see `docs/engineering-notes.md`, section "Open items and risks".)
- New behavior and bug fixes both follow TDD (see "Rule 2"): test red first, code after.

## Do not commit

`.api-token`, `.mcp-seen`, `profiles.json`, `proxies.json`, `credentials.json`, `.vault-key`, `credential-state.json`,
`credential-audit.log`, `profiles/`, `.mcp.json`, `out/`, `run/` are already in `.gitignore`; do not remove them from it
and do not `git add -f` unless asked. Do not put real credentials, tokens or proxy URLs with passwords into code, tests,
docs or commits. Destructive operations (deleting a profile, deleting a credential, pushing) are done only when the user
explicitly asks.

## When working with MCP/the browser in this session

When you need to drive a profile, use the `outis` skill (`.agents/skills/outis/SKILL.md`). An agent that runs commands
in a sandbox (like Claude Code's shell) may be blocked from opening Chrome, because the sandbox does not allow GUI
applications.
