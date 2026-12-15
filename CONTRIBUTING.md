# Contributing to Outis

Thanks for your interest. Bug reports, measurements on new sites or platforms, documentation fixes and pull requests
are all welcome. Please read this page first; it is short.

You are welcome to open issues and join discussions in Vietnamese or English. Whatever lands in the repository (code,
comments, commit messages, pull request titles and descriptions) is written in English.

## Before you start

- **Bugs**: open an issue with the bug report template. Include the Outis version or commit, the OS (macOS, Windows or
  Linux) and Chrome versions, and the smallest steps that reproduce it. Never paste tokens, proxy passwords, cookies or
  vault files.
- **Security issues**: do not open a public issue. Follow [SECURITY.md](SECURITY.md).
- **Larger changes** (a new engine, a new platform, a change to the API or workflow format): open an issue first so we
  can agree on the approach before you write the code.

## Development setup

Requirements: macOS, Windows or Linux, Node.js 22+, a stable Rust toolchain. CI runs `npm test` on all
three, so keep OS-specific paths and commands in `src/shared/platform.mjs` (pure functions of the platform, tested for every OS).

```bash
npm install
npm run ui:build
(cd forwarder && cargo build --release)
npm test
```

Turn on the secret-scanning pre-commit hook once per clone (needs [Betterleaks](https://github.com/betterleaks/betterleaks),
`brew install betterleaks`; without it the hook only warns):

```bash
npm run hooks:install   # git config core.hooksPath .githooks
npm run secrets         # scan the whole git history, same as CI
```

CI runs `npm run test:coverage`: the same tests as `npm test`, failing if line, branch or function coverage drops
below the floor set in `package.json`. Both scripts find test files through the same scoped globs; `test/test-registry.test.mjs`
fails if a test file sits where no glob reaches it.

Other checks on every pull request:

| Workflow | What fails it |
|---|---|
| `ci.yml` | Tests, coverage floor, `cargo clippy -D warnings` on the forwarder |
| `security.yml` | Betterleaks finds a secret anywhere in the git history; `npm audit` reports a high/critical advisory; `cargo deny check advisories` reports a RustSec advisory in `forwarder/` or `desktop/src-tauri/`; on a public repo, dependency review flags a new high-severity dependency |
| `codeql.yml` | CodeQL (JavaScript, Rust, Actions); runs only while the repository is public |

`security.yml` also runs weekly, so a new advisory against a dependency we already ship turns it red. Dependabot
(`.github/dependabot.yml`) opens weekly update PRs for npm, both Cargo projects and GitHub Actions, waiting 5 days
after a release before proposing it. A test value that Betterleaks flags goes into the filter in `.betterleaks.toml`,
as narrowly as possible (rule, path and, where you can, the exact value); never a real secret.

`npm run dev` runs the Local API and UI and restarts on changes. End-to-end suites (`npm run e2e:*`) need a real
Chrome and the demo shop (`npm run shop`); they are not part of `npm test`.

## Ground rules

These come from [AGENTS.md](AGENTS.md), which holds the full checklist and is what AI coding agents
read when working in this repository. Each feature folder under `src/` also has its own `AGENTS.md`: what the folder
does, where to start and which docs to update; read it before changing that folder.

1. **Code and docs change together.** If you add or change an MCP tool, a Local API route, a workflow op, profile
   configuration or credential behaviour, update the matching docs in the same pull request:
   `docs/technical-guide.md`, `.agents/skills/outis/` and the relevant file in `docs/`. `README.md` and `README.vi.md`
   are the guide for non-technical users: update both when installing, the first steps or what a user sees changes. Out-of-date tool descriptions and skills
   make agents behave wrongly.
2. **Test-driven development.** Write the test first and watch it fail for the right reason, then write the code
   that makes it pass, then refactor with the whole suite green. A bug fix starts with a test that reproduces it.
   New test files sit next to their module (`src/<feature>/foo.mjs` → `src/<feature>/foo.test.mjs`); the globs in
   `package.json` pick them up.
3. **Tests never touch real data.** Use `OUTIS_DATA_DIR` pointing at a temporary directory, and never spread a real
   module into a fake (an early test once deleted a real profile that way).
4. **Secrets only go in.** Passwords, TOTP secrets and proxy credentials must never appear in logs, API responses,
   workflow results or error messages.
5. **No new dependencies without a reason.** The launcher, forwarder and Local API use only the standard library.
6. **Language.** Everything in the repository is English: code comments, test names, error and log messages, MCP
   tool descriptions, the skill, docs, identifiers and test data, e2e suites, commit messages, branch names and pull
   request titles and descriptions. The exceptions are `README.vi.md` and its intro video, the Vietnamese translation
   table in `ui/lib/i18n.mjs`, and lines marked `lang-exempt` where Vietnamese is what is being tested.
   `test/english-only.test.mjs` (part of `npm test`) fails on Vietnamese diacritics elsewhere.
7. **UI strings** use the English sentence as the i18n key (`t('Add proxy')`); add its Vietnamese translation to the
   `VI` table in `ui/lib/i18n.mjs` (a test scans the source for missing translations) and run `npm run ui:build`.

## Pull requests

- Keep each pull request focused on one change, and describe what changed, why, and how you tested it.
- Make sure `npm test` passes. If you ran an end-to-end suite or measured on a real site, include the result.
- Do not commit anything listed in `.gitignore` (`.api-token`, `profiles.json`, `proxies.json`, `credentials.json`,
  `.vault-key`, `profiles/`, …).

## Releases

The version lives in `package.json`; the npm lockfile, `desktop/src-tauri/tauri.conf.json`, both `Cargo.toml` files
and both `Cargo.lock` files carry the same number, and `npm test` fails when one of them differs. To release, raise
the version in a pull request:

```bash
npm run release:bump -- 1.1.0
```

It writes the new version (plain `MAJOR.MINOR.PATCH`, greater than the current one) into all of those files and moves
the `[Unreleased]` notes of `CHANGELOG.md` under `## [1.1.0] - <today>`; it refuses when `[Unreleased]` is empty. Once
the pull request is merged, `.github/workflows/release.yml` runs the unit tests on the merged commit, builds the
installers on macOS, Windows and Linux and publishes release `v1.1.0` with those notes. A merge that does not change the
version publishes nothing. Raise MAJOR for breaking changes, MINOR for new features and PATCH for fixes only.

## Licensing of contributions

Outis is released under the [MIT License](LICENSE). By submitting a contribution you confirm that you have the right to
submit it and agree that it is licensed under the same terms.

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). By participating you agree to uphold it.
