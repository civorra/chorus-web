# Chorus — Installation Guide

## Prerequisites

| Tool | Minimum version | Check |
|---|---|---|
| Docker | 24+ | `docker --version` |
| Docker Compose | v2.20+ | `docker compose version` |
| Git | 2+ | `git --version` |

> **Anthropic API key (optional):** required only in pay-per-token API mode.
> In OAuth mode (Pro/Max subscription), no key is needed.

---

## Quick install

```bash
# 1. Create your Chorus directory
mkdir -p /your/path/chorus

# 2. Clone the webapp
git clone --branch devel https://github.com/civorra/chorus-web /your/path/chorus/web

# 3. Bootstrap: clone engine + create .env
cd /your/path/chorus/web
./setup.sh
#    → clones engine into /your/path/chorus/engine by default (next to web/)
#    → engine fork     : CHORUS_ENGINE_REPO=https://github.com/myfork/Chorus.git ./setup.sh
#    → different branch: CHORUS_ENGINE_BRANCH=main ./setup.sh

# 4. Review/edit .env if needed
#    setup.sh fills in paths automatically and guides API key setup
nano .env

# 5. Build and start
docker compose up --build -d

# 6. Open the webapp
open http://localhost:3000
```

`setup.sh` automatically:
- Clones `chorus-engine` into `~/Chorus/engine` (if absent)
- Creates `.env` from `.env.example` with resolved paths injected
- Detects `~/.config/anthropic/api_key` and sets `ANTHROPIC_API_KEY_FILE`

> **Switching LLM provider without rebuilding:** edit `.env` (profiles A/B/C below)
> then `docker compose restart eca-server`. `eca-config.json` is mounted as a volume
> and reloaded at each startup — no image rebuild required.

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│  Host                                               │
│    engine/    ← Chorus Engine repo (Perl)           │
│    web/       ← this repo (Node.js)                 │
│    sandboxes/ ← user data                           │
└──────────────┬──────────────────────────────────────┘
               │  volumes
    ┌──────────▼──────────────────────────────────────┐
    │  Docker Compose                                 │
    │                                                 │
    │  ┌─────────────┐   ┌─────────────────┐         │
    │  │ eca-server  │   │    chorus       │         │
    │  │ (ECA, :7777)│◄──│ (Node.js, :3000)│         │
    │  │ GraalVM     │   │ + Perl/Python/  │         │
    │  │ headless    │   │   LibreOffice   │         │
    │  └─────────────┘   └────────┬────────┘         │
    │                             │                   │
    │                   ┌─────────▼────────┐         │
    │                   │   chorus-mcp     │         │
    │                   │ (Node.js, :3002) │         │
    │                   │ MCP sandbox/KB   │         │
    │                   │ tools (read/     │         │
    │                   │ write metadata)  │         │
    │                   └──────────────────┘         │
    └─────────────────────────────────────────────────┘
```

**`eca-server`**: headless ECA agent (GraalVM binary). Loads skills from
`engine/AGENTS.md`. Reachable only from `chorus` (internal Compose network).

**`chorus`**: Node.js server (Express). Exposes the web interface on port 3000.
On startup, automatically installs `Chorus::*` Perl modules and npm dependencies
from the mounted volumes.

**`chorus-mcp`**: MCP (Model Context Protocol) server on port 3002. Exposes
structured sandbox and KB data as tools (sandbox index, coverage reports, run
reports, rule content, thesaurus stats, metadata write operations). Consumed by
`chorus` via `/api/mcp/:tool` and directly by `eca-server` for skill operations.

---

## Configuration (`.env`)

`setup.sh` creates `.env` from `.env.example` and injects paths automatically.
Only the variables below require manual attention:

```bash
# ── Paths ─────────────────────────────────────────────────────────────────────
# Filled in automatically by setup.sh — adjust if repos are elsewhere.
CHORUS_HOME=~/Chorus
# CHORUS_ENGINE_HOME=~/Chorus/engine   # default: $CHORUS_HOME/engine
# CHORUS_WEB_HOME=~/Chorus/web         # default: $CHORUS_HOME/web
# SANDBOXES=~/Chorus/sandboxes         # default: $CHORUS_HOME/sandboxes

# ── LLM Authentication ────────────────────────────────────────────────────────
# Profile A — Anthropic Max / Pro (ECA OAuth, recommended):
#   No API key needed. ECA uses OAuth via db.transit.json.
#   ANTHROPIC_PROVIDER_TYPE=max   # default — do not change unless using profile B/C

# Profile B — GitHub Copilot Enterprise:
#   Authenticate via Config > Authentication in the webapp (Copilot button).
#   ECA creates its own db.transit.json inside the container — no host mount needed.
#   Uncomment and adjust:
# ECA_DEFAULT_MODEL=github-copilot/claude-sonnet-5
# ANTHROPIC_PROVIDER_TYPE=oauth
# ECA_MODEL_ARCHITECT=github-copilot/claude-sonnet-5
# ECA_MODEL_CODE=github-copilot/claude-sonnet-5
# ECA_MODEL_FAST=github-copilot/claude-haiku-4-5

# Profile C — Anthropic API key (pay-per-token):
#   Configured automatically by setup.sh if ~/.config/anthropic/api_key exists.
#   Otherwise, uncomment:
# ANTHROPIC_API_KEY_FILE=~/.config/anthropic/api_key

# ── LLM Models (optional) ─────────────────────────────────────────────────────
# These variables control eca-config.json (mounted in eca-server).
# Changing model = edit .env + restart eca-server (no rebuild).
# ECA_DEFAULT_MODEL=anthropic/claude-sonnet-4-6
# ECA_MODEL_ARCHITECT=anthropic/claude-sonnet-5    # architect agent (extended thinking)
# ECA_MODEL_CODE=anthropic/claude-sonnet-4-6       # code agent (default)
# ECA_MODEL_FAST=anthropic/claude-haiku-4-5-20251001  # fast agent (consultation)

# ── Network ───────────────────────────────────────────────────────────────────
PORT=3000
ECA_REMOTE_PASSWORD=changeme-local-dev   # change in production

# ── Host OAuth credentials (optional) ────────────────────────────────────────
# Mounts an already-active OAuth session from the host (e.g. an Emacs ECA session)
# into the eca-server container, avoiding manual re-authentication.
# Not required: the webapp supports native authentication (Config > Auth).
# OAUTH_CREDENTIALS=$HOME/.cache/eca/db.transit.json

# ── Webapp ────────────────────────────────────────────────────────────────────
# Name of the eca-server container (for /api/auth/reload-eca — restart after login).
# Default: automatic Compose naming (<project>-eca-server-1).
# Check with: docker ps --format '{{.Names}}' | grep eca
# ECA_CONTAINER_NAME=web-eca-server-1

# ── OAuth client IDs (advanced) ───────────────────────────────────────────────
# Default values (official ECA) work for most use cases.
# Override only if you register your own OAuth Apps.
# ANTHROPIC_OAUTH_CLIENT_ID=...
# ANTHROPIC_OAUTH_SCOPE=...
# COPILOT_OAUTH_CLIENT_ID=...
```

---

## Common operations

```bash
# Start
docker compose up -d

# Stop
docker compose down

# View logs
docker compose logs -f chorus
docker compose logs -f eca-server
docker compose logs -f chorus-mcp

# Rebuild after Dockerfile changes
docker compose up --build -d

# Reset node_modules (if dependencies are stuck)
docker compose down -v && docker compose up -d

# Remove orphaned containers (after service rename)
docker compose down --remove-orphans
```

---

## Troubleshooting

### Webapp opens but shows no sandbox

`SANDBOXES` points to an empty or non-existent directory.
Check that the path in `.env` exists on the host:
```bash
# Example: a sandbox named "my-project"
SANDBOXES=~/Chorus/sandboxes/my-project
# or to expose all sandboxes:
SANDBOXES=~/Chorus/sandboxes
```

### Port 3000 already in use

```bash
# Identify the process
ss -tlnp | grep 3000
# Change the port in .env
PORT=3001
```

### `make install` fails at container startup

```bash
# Check entrypoint logs
docker compose logs chorus | grep -A5 "\[entrypoint\]"
# Verify engine/ is mounted
docker compose exec chorus ls /chorus/engine/Makefile.PL
```

### ECA cannot reach Anthropic / GitHub API from the container (VPN active)

**Symptom:** AI operations fail (`ECONNREFUSED`, TLS timeout) when a corporate VPN
is active on the host, while they work without VPN.

**Cause:** an old workaround hardcoded `dns: [1.1.1.1, 8.8.8.8]` in
`docker-compose.yml`. Split-tunnel VPNs block port 53 to public resolvers —
containers lose all DNS resolution.

**Fix (already applied):** do not set `dns:` in `docker-compose.yml`. Containers
inherit the host resolver, which switches correctly between normal and VPN DNS
depending on the active network context.

> If you forked `docker-compose.yml` and added `dns:` manually,
> remove that directive to restore VPN compatibility.

---

### `chorus-mcp` not reachable (MCP tools return errors)

```bash
# Check the container is running
docker compose ps chorus-mcp
# View logs
docker compose logs chorus-mcp
# Verify SANDBOXES is accessible from the container
docker compose exec chorus-mcp ls /chorus/engine/sandboxes
```

The MCP server runs on port 3002 (exposed to the host). `chorus` connects to it
via `MCP_HOST=chorus-mcp` / `MCP_PORT=3002` on the internal Compose network.

---

### Full rebuild (from scratch)

```bash
docker compose down --remove-orphans -v   # remove containers + named volumes
docker compose down --rmi local           # remove local images
docker compose up --build -d
```

### Test a full bootstrap (simulate a fresh host)

```bash
mv ~/Chorus/engine ~/Chorus/engine.bak
docker compose down -v --rmi local
./setup.sh                                # re-clone engine
docker compose up --build -d
# Restore original afterwards:
# rm -rf ~/Chorus/engine && mv ~/Chorus/engine.bak ~/Chorus/engine
```
