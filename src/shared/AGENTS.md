# src/shared: pieces several features use

The repo rules are in the root `AGENTS.md`; this file only adds what is true for this folder.

## Where to start

- `platform.mjs`: everything that differs between macOS, Windows and Linux (Chrome location, process list, signals,
  `tar`, hints in error messages), as pure functions of the platform name. Callers pass `process.platform`.
- `version.mjs`: `VERSION`, read from `package.json` (bumped with `npm run release:bump`, see `scripts/release.mjs`);
  reported by `GET /version`, the UI sidebar and the MCP handshake.
- `filecrypt.mjs`: streaming AES-256-GCM for whole files; used for profile archives at rest
  (`src/profile/storage.mjs`). Format: `SBENC1\n` header (part of the AAD), 12-byte IV, ciphertext, 16-byte tag.

## Must stay true

- `platform.mjs` stays pure: `platform`, `env` and `exists` are passed in, so one test run checks all three OSes.
- Code that does not need to be shared belongs in its feature folder, not here.

## When you change this folder

- System requirements or OS behavior: the Requirements table in `docs/technical-guide.md`, and
  `.agents/skills/outis/references/troubleshooting.md` if an error message changes.
- Tests: `platform.test.mjs`, `filecrypt.test.mjs`, `version.test.mjs`.
