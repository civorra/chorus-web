# Instructions — Chorus Web

## Paths (relative to the repository root)

| Alias | Path |
|---|---|
| `$WEBAPP` | `.` — repository root |
| `$SKILLS` | `./agent/skills/` — versioned ECA skills |
| `$EAKB` | `./agent/kb/` — ECA KB on chorus-web internals (versioned in git) |

> `./agent/kb/` = ECA KB on chorus-web internals — **read before any work on JS sources**; update in the same session when relevant.

## Project

- **Domain:** Node.js / Express web frontend for the Chorus Engine pipeline
- **Stack:** Node.js · Express · Vanilla JS (SPA) · Docker
- **ECA integration:** remote eca-server via HTTPS + SSE (`eca-client.js`)
- **Commits:** conventional format (`type(scope): message`)

## `agent/` — commit rules

- `agent/skills/` — **must be committed**: versioned skills
- `agent/kb/` — **must be committed**: ECA KB on chorus-web internals
- Never run `git add agent/` as a bulk command — always stage explicitly.

## KB webapp ↔ source sync

Whenever a JS source file is significantly modified, update the relevant
`agent/kb/` file in the same session:
- `pitfalls.org` — if a new pitfall is discovered or an existing one is fixed
- `components.org` — if module behaviour or routing logic changes
- `architecture.org` — if the overall data flow or layer structure changes

## Module map — guide ECA (S-006)

> **Before reading any frontend source:** identify the target domain below and load **only that file**.
> Never load the full `chorus-web.js` (12 lines of bootstrap — no logic there since S-006).
> `eca__read_file` is unlimited but reading a 1 500-line module is always better than a 10 000-line monolith.

| Domain | File(s) to read first | Lines |
|---|---|---|
| Global state, MCP layer, init | `ui/data.js` | 536 |
| Auth ECA, login flow, services status, settings | `ui/auth.js` | 1 007 |
| Corpus modal, ajout source normative (sbcRollback/sbcMerge) | `ui/corpus.js` | 1 642 |
| Dashboard, sidebar, sandbox navigation, breadcrumb | `ui/navigation.js` | 535 |
| Pipeline feed, ecaShowCmd, inference engine panel | `ui/pipeline.js` | 1 487 |
| Vue projet, onglet Aperçu, audit import | `ui/project.js` | 746 |
| Renderers Markdown/org-mode, rule viewer, terminal helpers | `ui/renderers.js` | 1 374 |
| Terminal ECA, task center, ring buffer, WEB-025d | `ui/terminal.js` | 1 779 |
| Onglet Tests, convergence loop, strengthen/fix | `ui/tests.js` | 1 064 |
| Thésaurus (onglet projet), assistant, post-confirmation | `ui/thesaurus-panel.js` | 982 |
| Bootstrap SPA (router entry point) | `chorus-web.js` (12 l. — boot only) | 12 |
| Route terminal (SSE, spawn, validation) | `server/routes/terminal.js` | 101 |
| Logique métier terminal (session, ask_user, taskboard) | `server/services/terminal-service.js` | 912 |
| MCP tools lecture sandbox/KB | `mcp/tools/sandbox.js` + `mcp/tools/kb-agent.js` | ~1 850 |

## Triggers and skills

> Load via `eca__read_file` absolute path `$WEBAPP/agent/skills/` — execute immediately.

| Trigger | Type | Skill | Agent |
|---|---|---|---|
| `web-test WEB-NNN [--unit\|--e2e\|--all] [--headless] [--run-only]` | command | `./agent/skills/web-test.md` — generates and runs the acceptance test suite for WEB-NNN: unit (Node assert, routes/MCP/parsers) + E2E Playwright (Brave snap, `evaluate()` required, ⛔ screenshots). Creates `test/WEB-NNN-<slug>.unit.js` and/or `test/WEB-NNN-<slug>.e2e.js`. Updates `:TESTS:` in `webapp.org`. | `code` |
| `deep-webapp [<focus>]` | command | `./agent/skills/deep-webapp.md` — deep implementation analysis of chorus-web JS sources; maps internal data flows, documents non-obvious mechanisms, identifies extension points. Focus options: `eca-client` · `terminal` · `thesaurus` · `auth` · `scanner` *(omit for full analysis)* | `architect` |
| `deep-cross [<focus>]` | command | `$ENGINE/agent/skills/deep-chorus.md` **then** `./agent/skills/deep-webapp.md` → cross-layer deep analysis (Engine Perl + Web Node.js): integration boundary, data contracts, error propagation, KB/state consistency, extension points. Focus options: `eca-bridge` · `pipeline` · `auth` · `thesaurus` *(omit for full cross-layer analysis)* | `architect` |
| `skills [--all]` | meta | `eca__directory_tree $WEBAPP/agent/skills/` → name + status `✅` loaded / `○` available. Also lists `$ENGINE/agent/skills/`. Without `--all`: sub-skills hidden. | `fast` |
