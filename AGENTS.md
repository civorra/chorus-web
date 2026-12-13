# Instructions — Chorus Web

## Paths (relative to the repository root)

| Alias | Path |
|---|---|
| `$WEBAPP` | `.` — repository root |
| `$SKILLS` | `./agent/skills/` — versioned ECA skills |
| `$EAKB` | `./agent/kb/` — ECA KB on chorus-web internals (versioned in git) |

> `./agent/kb/` = ECA KB sur les internals chorus-web — **lire avant tout travail sur les sources JS**, mettre à jour dans la même session.

## Project

- **Domain:** Node.js / Express web frontend for the Chorus Engine pipeline
- **Stack:** Node.js · Express · Vanilla JS (SPA) · Docker
- **ECA integration:** remote eca-server via HTTPS + SSE (`eca-client.js`)
- **Commits:** conventional format (`type(scope): message`)

## Template ticket WEB (`$WIP/webapp/WEB-NNN.org`)

```org
#+TITLE: WEB-NNN — <titre>
#+CUSTOM_ID: WEB-NNN
#+DATE: YYYY-MM-DD

* TODO [#A] WEB-NNN — <titre>
:PROPERTIES:
:CUSTOM_ID: WEB-NNN
:DATE: YYYY-MM-DD
:END:

<Description du problème ou de la feature — 2-4 lignes.>

** Acceptance tests
   - [unit] T01 — <description du cas nominal> → <comportement attendu>
   - [unit] T02 — <description du cas d'erreur> → <code HTTP ou exception>
   - [E2E]  T03 — <description du comportement UI>
                  assert: evaluate(() => document.querySelector(…))
   - [E2E]  T04 — <description état après reload / async>
                  assert: waitForFunction(() => …)
```

**Règles :**
- Section `** Acceptance tests` **obligatoire** pour tout ticket modifiant backend ou frontend.
- `[unit]` = testable sans browser (route, MCP tool, parser, guard).
- `[E2E]` = requiert Playwright + webapp running ; préciser `assert:` si l'assertion est non triviale.
- `TNN` séquentiel depuis T01 — reporté tel quel dans `:TESTS:` à la clôture.
- Exceptions autorisées sans plan : corrections CSS/typo, refactorisations internes sans changement de comportement observable.

## Protocole de validation ticket WEB (pré-approuvé)

⛔ Un ticket WEB ne peut pas passer `DONE` sans que `web-test` ait tourné.

Protocole **automatique** à la fin de chaque implémentation WEB-NNN, avant tout passage à DONE :

```
(1) web-test WEB-NNN --all       ← gate obligatoire, pré-approuvé
(2) 0 ❌ obligatoire
    └─ [E2E] skippés si webapp inaccessible → non bloquants, signalés ⏭
(3) :TESTS: mis à jour dans webapp.org
(4) emacsclient revert-buffer webapp.org
(5) Seulement après → statut DONE dans webapp.org
```

> ECA doit invoquer `web-test WEB-NNN` **sans attendre une instruction explicite** dès
> que l'implémentation d'un ticket est terminée. C'est une étape du workflow, pas une
> option.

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

> Charger via `eca__read_file` chemin absolu `$WEBAPP/agent/skills/` — exécuter immédiatement.

| Trigger | Type | Skill | Agent |
|---|---|---|---|
| `web-test WEB-NNN [--unit\|--e2e\|--all] [--headless] [--run-only]` | command · **auto gate avant DONE** | `./agent/skills/web-test.md` — génère et exécute la suite de tests d'acceptance du ticket WEB-NNN : unit (Node assert, routes/MCP/parsers) + E2E Playwright (Brave snap, `evaluate()` obligatoire, ⛔ screenshots). Crée `test/WEB-NNN-<slug>.unit.js` et/ou `test/WEB-NNN-<slug>.e2e.js`. Met à jour `:TESTS:` dans `webapp.org`. | `code` |
| `deep-webapp [<focus>]` | command | `./agent/skills/deep-webapp.md` — deep implementation analysis of chorus-web JS sources; maps internal data flows, documents non-obvious mechanisms, identifies extension points. Focus options: `eca-client` · `terminal` · `thesaurus` · `auth` · `scanner` *(omit for full analysis)* | `architect` |
| `deep-cross [<focus>]` | command | `$ENGINE/agent/skills/deep-chorus.md` **then** `./agent/skills/deep-webapp.md` → cross-layer deep analysis (Engine Perl + Web Node.js): integration boundary, data contracts, error propagation, KB/state consistency, extension points. Focus options: `eca-bridge` · `pipeline` · `auth` · `thesaurus` *(omit for full cross-layer analysis)* | `architect` |
| `skills [--all]` | meta | `eca__directory_tree $WEBAPP/agent/skills/` → name + status `✅` loaded / `○` available. **Complète la liste de `$ENGINE/agent/skills/`** — afficher les deux répertoires ensemble. Sans `--all` : sous-skills masqués (aucun actuellement dans `$WEBAPP`). | `fast` |
