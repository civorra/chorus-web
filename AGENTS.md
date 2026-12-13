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

## WEB ticket template (`$WIP/webapp/WEB-NNN.org`)

```org
#+TITLE: WEB-NNN — <title>
#+CUSTOM_ID: WEB-NNN
#+DATE: YYYY-MM-DD

* TODO [#A] WEB-NNN — <title>
:PROPERTIES:
:CUSTOM_ID: WEB-NNN
:DATE: YYYY-MM-DD
:END:

<Description of the problem or feature — 2-4 lines.>

** Acceptance tests
   - [unit] T01 — <nominal case description> → <expected behaviour>
   - [unit] T02 — <error case description> → <HTTP code or exception>
   - [E2E]  T03 — <UI behaviour description>
                  assert: evaluate(() => document.querySelector(…))
   - [E2E]  T04 — <state after reload / async>
                  assert: waitForFunction(() => …)
```

**Rules:**
- Section `** Acceptance tests` **required** for any ticket modifying backend or frontend.
- `[unit]` = testable without browser (route, MCP tool, parser, guard).
- `[E2E]` = requires Playwright + running webapp; specify `assert:` when the assertion is non-trivial.
- `TNN` sequential from T01 — reported as-is in `:TESTS:` at close.
- Exceptions allowed without a plan: CSS/typo fixes, internal refactors with no observable behaviour change.

## WEB ticket validation protocol (pre-approved)

⛔ A WEB ticket cannot be set to `DONE` without `web-test` having run.

**Automatic** protocol at the end of each WEB-NNN implementation, before any DONE status:

```
(1) web-test WEB-NNN --all       ← mandatory gate, pre-approved
(2) 0 ❌ required
    └─ [E2E] skipped if webapp unreachable → non-blocking, flagged ⏭
(3) :TESTS: updated in webapp.org
(4) emacsclient revert-buffer webapp.org
(5) Only then → set DONE in webapp.org
```

> ECA must invoke `web-test WEB-NNN` **without waiting for an explicit instruction** as
> soon as a ticket's implementation is complete. This is a workflow step, not an option.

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

## Triggers and skills

> Load via `eca__read_file` absolute path `$WEBAPP/agent/skills/` — execute immediately.

| Trigger | Type | Skill | Agent |
|---|---|---|---|
| `web-test WEB-NNN [--unit\|--e2e\|--all] [--headless] [--run-only]` | command · **auto gate before DONE** | `./agent/skills/web-test.md` — generates and runs the acceptance test suite for WEB-NNN: unit (Node assert, routes/MCP/parsers) + E2E Playwright (Brave snap, `evaluate()` required, ⛔ screenshots). Creates `test/WEB-NNN-<slug>.unit.js` and/or `test/WEB-NNN-<slug>.e2e.js`. Updates `:TESTS:` in `webapp.org`. | `code` |
| `deep-webapp [<focus>]` | command | `./agent/skills/deep-webapp.md` — deep implementation analysis of chorus-web JS sources; maps internal data flows, documents non-obvious mechanisms, identifies extension points. Focus options: `eca-client` · `terminal` · `thesaurus` · `auth` · `scanner` *(omit for full analysis)* | `architect` |
| `deep-cross [<focus>]` | command | `$ENGINE/agent/skills/deep-chorus.md` **then** `./agent/skills/deep-webapp.md` → cross-layer deep analysis (Engine Perl + Web Node.js): integration boundary, data contracts, error propagation, KB/state consistency, extension points. Focus options: `eca-bridge` · `pipeline` · `auth` · `thesaurus` *(omit for full cross-layer analysis)* | `architect` |
| `skills [--all]` | meta | `eca__directory_tree $WEBAPP/agent/skills/` → name + status `✅` loaded / `○` available. Also lists `$ENGINE/agent/skills/`. Without `--all`: sub-skills hidden. | `fast` |
