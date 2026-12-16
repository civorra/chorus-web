# Chorus — Quickstart

> **Start here.** This file gets you to the webapp in 5 minutes.
> Full installation guide: [`INTEGRATION.md`](INTEGRATION.md).
> Perl engine only (no webapp): [Chorus Engine on GitHub](https://github.com/civorra/Chorus).

---

## Prerequisites

| Tool | Version | Check |
|---|---|---|
| Docker | 24+ | `docker --version` |
| Docker Compose | v2.20+ | `docker compose version` |
| Git | 2+ | `git --version` |

---

## Installation (5 steps)

```bash
# 1. Create your Chorus directory
mkdir -p /your/path/chorus

# 2. Clone the webapp
git clone --branch devel https://github.com/civorra/chorus-web /your/path/chorus/web

# 3. Bootstrap: clones engine/ next to web/ + creates .env + guides API key setup
cd /your/path/chorus/web
./setup.sh
#    engine/ is cloned into /your/path/chorus/engine by default (next to web/).
#    Override: CHORUS_ENGINE_HOME=/other/path/engine ./setup.sh

# 4. Build and start
docker compose up --build -d

# 5. Open
open http://localhost:3000
```

`setup.sh` automatically clones `engine/`, creates `.env` with resolved paths,
and detects the Anthropic API key if present on the host.

---

## LLM authentication — choose a profile

Edit `.env` then `docker compose restart eca-server` (no rebuild needed).

### Profile A — Anthropic Max / Pro *(recommended)*
No API key required. ECA uses OAuth via your Anthropic subscription.
Default `.env` — nothing to change.
Authenticate from the webapp: **Config › Authentication › Anthropic**.

### Profile B — GitHub Copilot Enterprise
Uncomment in `.env`:
```bash
ECA_DEFAULT_MODEL=github-copilot/claude-sonnet-5
ANTHROPIC_PROVIDER_TYPE=oauth
ECA_MODEL_ARCHITECT=github-copilot/claude-sonnet-5
ECA_MODEL_CODE=github-copilot/claude-sonnet-4-6
ECA_MODEL_FAST=github-copilot/claude-haiku-4-5
```
Authenticate from the webapp: **Config › Authentication › Copilot**.

### Profile C — Anthropic API key (pay-per-token)
`setup.sh` configures this profile automatically if `~/.config/anthropic/api_key` exists.
Otherwise, add to `.env`:
```bash
ANTHROPIC_API_KEY_FILE=~/.config/anthropic/api_key
```

---

## Common operations

```bash
docker compose up -d                # start
docker compose down                 # stop
docker compose logs -f chorus       # webapp logs
docker compose logs -f eca-server   # ECA agent logs
docker compose logs -f chorus-mcp   # MCP server logs
docker compose up --build -d        # rebuild after Dockerfile changes
```

---

## Project layout

```
<directory of your choice>/
  engine/      ← Chorus Engine — Perl module (CPAN), skills, KB
  web/         ← chorus-web — this repo (Node.js interface)
  sandboxes/   ← your data (sandboxes, KB, reports)
```

`engine/` and `web/` can be at separate locations — `.env`
defines `CHORUS_ENGINE_HOME` and `CHORUS_WEB_HOME` to link them.
Both repos are mounted as Docker volumes: local changes are
immediately visible without rebuilding.

Three containers are started by `docker compose up`:

| Container | Port | Role |
|---|---|---|
| `chorus` | 3000 | Node.js webapp (browser UI) |
| `eca-server` | internal | ECA headless AI agent |
| `chorus-mcp` | 3002 | MCP server (sandbox/KB tools) |

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| No sandbox displayed | Check `SANDBOXES=` in `.env` |
| Port 3000 already in use | Set `PORT=3001` in `.env` |
| DNS errors with VPN active | Do not add `dns:` to `docker-compose.yml` — already fixed |
| `make install` fails at startup | `docker compose logs chorus \| grep entrypoint` |
| Full rebuild | `docker compose down -v --rmi local && docker compose up --build -d` |

→ Detailed troubleshooting: [`INTEGRATION.md § Troubleshooting`](INTEGRATION.md#troubleshooting)
