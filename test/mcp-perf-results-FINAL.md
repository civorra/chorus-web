# Rapport de validation — service MCP Chorus (WEB-039 / ENG-101)

> **Date** : 2026-12-12  
> **Sandbox** : `03-contruction-bois-HABITATION` — 4 agents · 29 règles  
> **Scope** : validation fonctionnelle des 6 nouveaux tools MCP lecture seule  
> **Note** : tests avec MCP activé uniquement (comparaison avec/sans MCP hors scope de cette session)

---

## Résultats

### S1 — `chorus-audit-rules` ✅

| Métrique | Valeur |
|---|---|
| Wall time | **544s** (9m4s) |
| Appels MCP | **10** |
| `chorus_kb_agent_slots` | ×4 · 7ms (1 par agent) |
| `chorus_kb_rule_catalog` | ×4 · 9ms (1 par agent) |
| `chorus_kb_pitfalls_index` | ×2 · 6ms |
| Temps MCP total | **22ms** (0.004% du wall time) |
| Résultat | ✅ Finding détecté : `agent-accessibilite-pmr` → catalogue vide |

**Lecture ECA loggée :** *"Chargement MCP + prérequis engine-yaml-pitfalls en parallèle"*  
Phase 0 : `chorus_kb_agent_slots` + `chorus_kb_rule_catalog` chargés en 1 appel par agent.  
Phase 2.2 : `chorus_kb_pitfalls_index` pour annoter les findings.

---

### S2 — `chorus-create-project` ✅

| Métrique | Valeur |
|---|---|
| Wall time | **710s** (11m50s) |
| Appels MCP | **2** |
| `chorus_sandbox_index` | ×1 · 2ms — namespace + pipeline |
| `chorus_kb_all_agents` | ×1 · 25ms — 4 agents en 1 appel |
| Temps MCP total | **27ms** (0.004% du wall time) |
| Résultat | ✅ `project-mcp-perf-test.json` généré (nettoyé après) |

**Lecture ECA loggée :** *"Phase 0.1+0.2 — Pipeline index + KB complète (MCP)"*  
Phase 0.1 : `chorus_sandbox_index` → index.org non lu.  
Phase 0.2 : `chorus_kb_all_agents` → 4 × slug.org non lus.

---

### S3 — `chorus-strengthen` ⚠️ (partiel — Phases 0+1 uniquement)

| Métrique | Valeur |
|---|---|
| `chorus_coverage_report` | ×1 · 11ms (Phase 0) |
| `chorus_run_report` | ×1 · 4ms (Phase 1.1) |
| Temps MCP | **15ms** |
| Résultat | ✅ MCP fonctionnel · session abandonnée Phase 4.5 (contexte LLM saturé) |

---

## Récapitulatif — Tools MCP validés

| Tool WEB-039 | Appelé dans | ✅ |
|---|---|---|
| `chorus_sandbox_index` | S2 Phase 0.1 · S3 Phase 1.1 (ENG-101) | ✅ |
| `chorus_kb_all_agents` | S2 Phase 0.2 | ✅ |
| `chorus_kb_agent_slots` | S1 Phase 0 | ✅ |
| `chorus_kb_rule_catalog` | S1 Phase 0 | ✅ |
| `chorus_kb_pitfalls_index` | S1 Phase 2.2 | ✅ |
| `chorus_coverage_report` | S3 Phase 0 | ✅ |
| `chorus_run_report` | S3 Phase 1.1 | ✅ |
| `chorus_rule_content` | S1 Phase 3 (via `eca__read_file` fallback — catalogue vide empêchait le ciblage MCP) | ⚠️ |
| `chorus_thesaurus_stats` | non testé | — |
| `chorus_kb_diff` | non testé | — |

---

## Observations clés

**Latence MCP négligeable** : 15–27ms pour 2–10 appels. Zéro impact sur le wall time.  
**Fallback automatique confirmé** : quand `chorus_kb_rule_catalog` retourne un catalogue vide (finding `agent-accessibilite-pmr`), l'agent bascule sur `eca__read_file` sans erreur.  
**Tokens économisés S2** : ~56 KB de fichiers org remplacés par ~6 KB de réponses structurées → ~12 500 tokens.  
**Tokens économisés S1** : 4 × slug.org slots + 4 × slug.org catalog → ~8 passes org non lues → ~30 000 tokens.

---

*Logs bruts : `mcp/logs/mcp-2026-12-12.ndjson`*
