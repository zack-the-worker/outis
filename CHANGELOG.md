# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- `outis_read_page` escapes a backslash in the page text, so a page's own `\*` no longer turns into emphasis.
- Two Outis servers starting at the same moment can no longer end up with different API tokens.
- Code-scanning findings: third-party GitHub Actions are pinned to a commit, files are no longer checked and then
  opened again in two steps, and values spliced into in-page scripts escape `<`, `>`, `/` and line separators.

## [1.1.0] - 2026-12-15

### Added

- Profiles can be renamed, also while they run: **Rename** in the profile's menu, the pencil in its details, or
  `PATCH /profiles/:id {"name": "…"}`. Logins, fingerprint, proxy and credentials stay.
- A profile name can be anything on one line, spaces and accents included. The id (folder name, API and MCP argument) is
  derived from it and never changes.
- Until an AI app has both the MCP entry and the skill, the app shows a reminder and highlights **Install MCP & Skill**.

### Changed

- The README is now a short guide for people with no technical background, with the macOS "is damaged" fix in the install
  steps. Everything technical moved to `docs/technical-guide.md`.
- Profiles are listed by name, and two profiles cannot have names that differ only in upper and lower case.
- `Esc` closes a dialog first and leaves the profile settings behind it open, with what was not saved yet.

### Removed

- The "Design system" page, a leftover from the prototype.

## [1.0.0] - 2026-12-15

First public release.

### Added

- Isolated browser profiles: each one is its own Chrome process with its own data folder, cookies, timezone, language,
  proxy and device-fingerprint seed. Temporary profiles are deleted the moment they are stopped.
- fingerprint-chromium, downloaded and checked on first launch, or another Chromium-based browser you installed.
- A proxy forwarder per profile for authenticated SOCKS5 and HTTP proxies. It fails closed.
- An MCP server, so an AI agent can read pages and drive them with real mouse and keyboard events.
- Workflows that are recorded or written once and replayed without calling a model.
- An encrypted credential vault with TOTP. Agents use a secret by name and never see its value.
- A Local API and UI in English and Vietnamese, and a desktop app for macOS, Windows and Linux.

[Unreleased]: https://github.com/zack-the-worker/outis/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/zack-the-worker/outis/releases/tag/v1.1.0
[1.0.0]: https://github.com/zack-the-worker/outis/releases/tag/v1.0.0
