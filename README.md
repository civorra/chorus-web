# chorus-web

> **New here?** → [`QUICKSTART.md`](QUICKSTART.md) — up and running in 4 steps.
> Full installation guide: [`INTEGRATION.md`](./INTEGRATION.md).

Web interface for **Chorus** — a neuro-symbolic compliance engine (rule-based
inference engine + AI-assisted knowledge base construction, see
[`Chorus::Engine`](../engine)).

`chorus-web` lets an operator drive the Chorus pipeline from a browser instead
of a terminal: import source documents (PDF/DOCX/XLSX/CSV/plain text), launch
compliance checks, follow long-running AI-driven operations in real time
(`chorus-feed`, `chorus-import-project`, `chorus-check`…), and consult
generated reports.

**License:** Artistic License 2.0 — same license as `Chorus::Engine` (see
[`LICENSE`](./LICENSE)).

## Status

Early-stage internal tool (MVP), used alongside `Chorus::Engine` for
real-world sandboxes. Not yet a packaged, distributed product — see
`WIP.org`-style tracking (not committed) for ongoing work.

## Architecture overview

- **Backend** — Node.js (Express ≥ 4, Node ≥ 20): scans sandboxes, serves
  reports, proxies long-running operations to an [ECA](https://eca.dev)
  headless agent session (`eca-client.js`) for anything requiring the AI
  construction pipeline (`chorus-feed`, `chorus-import-project`, …).
- **Frontend** — plain JavaScript (no framework, no bundler):
  `chorus-web.html` / `chorus-web.css` / `chorus-web.js`.
- **`chorus/`** — scanner & parser modules (sandbox discovery, project JSON
  parsing, report reading, thesaurus resolution).
- **`server/`** — Express routers (`routes/`) and helpers (`helpers/`,
  `state.js`) for the HTTP/SSE API.

See [`INTEGRATION.md`](./INTEGRATION.md) for installation, deployment and
configuration details.

## Installation

→ **[`QUICKSTART.md`](QUICKSTART.md)** — 4 steps, 3 auth profiles, quick troubleshooting.

Full installation (configuration, environment variables, Docker operations):
→ [`INTEGRATION.md`](INTEGRATION.md)

## Repository layout

```
chorus-web.html / .css / .js   Frontend (plain JS, no build step)
server.js, server/             Backend Express app (routers, helpers)
chorus/                        Sandbox scanning & parsing modules
eca-client.js                  ECA headless agent client (SSE, chat sessions)
auth.js, prompts.js            Authentication, LLM prompt templates
docker-compose.yml             Container deployment (3 services: chorus :3000, eca-server :7777 internal, chorus-mcp :3002)
Dockerfile                     Multi-stage image (base → chorus / eca-server targets)
                               base: Perl + Python + LibreOffice tooling (shared)
                               chorus: Node.js webapp (port 3000)
                               eca-server: ECA GraalVM headless agent (port 7777 internal)
mcp/Dockerfile                 chorus-mcp image (Node.js MCP server, port 3002)
eca-config.json                ECA provider config (mounted in eca-server, no rebuild needed)
chorus-entrypoint.sh           Container startup: make install + npm install + node
setup.sh                       Host bootstrap: clone engine, create .env
INTEGRATION.md                 Installation, configuration & troubleshooting guide
LICENSE                        Artistic License 2.0
```

## Contributing / conventions

This repository follows the conventions documented in `Chorus::Engine`'s
`AGENTS.md` for anything related to ECA skills and ECA-assisted development
workflow when this repo is used alongside the main engine checkout.
