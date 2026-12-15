# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/zack-the-worker/outis/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/zack-the-worker/outis/releases/tag/v1.0.0
