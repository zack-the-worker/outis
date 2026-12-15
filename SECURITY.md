# Security Policy

Outis controls browsers that may be logged in to real accounts and stores credentials, so security reports are taken
seriously.

## Supported versions

Only the latest commit on `main` receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through GitHub:
[Security → Report a vulnerability](https://github.com/zack-the-worker/outis/security/advisories/new).

Include what an attacker can do, the steps or a proof of concept, and the affected version or commit. Do not include
real credentials, cookies or tokens. You will get an acknowledgement within 7 days; please allow time for a fix before
disclosing publicly.

## In scope

- Reading vault secrets, proxy passwords or cookies through the Local API, the MCP server, logs, workflow results or
  the UI.
- Bypassing the API token, Host check or origin restrictions on typing secrets.
- A workflow file that can execute code in the Node process, write outside its sandboxed paths, or reach loopback
  addresses without `OUTIS_HTTP_LOCAL`.
- Traffic from a profile with a proxy leaking outside that proxy (IP, DNS, WebRTC).

## Known limitations (not vulnerabilities)

These are documented trade-offs; see `docs/credentials.md` and the end of `docs/engineering-notes.md` (Vietnamese).

- The CDP port of a running profile and the forwarder's local SOCKS5 ports have no authentication. Any process
  running as the same OS user can use them.
- Malware running as the same user that can read `.api-token` and reach the CDP port can extract secrets.
- Prompt injection: page content can try to steer an agent. Tool descriptions mark page content as untrusted, but that
  is not a security boundary.
