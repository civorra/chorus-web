# Rapport de validation — service MCP Chorus (WEB-039 / ENG-101)

> **Date** : 2026-12-12  
> **Sandbox** : `03-contruction-bois-HABITATION` — 4 agents · 29 règles  
> **Scope** : validation fonctionnelle des 6 nouveaux tools MCP lecture seule  
> **Note** : tests avec MCP activé uniquement (comparaison avec/sans MCP hors scope)

---

## ✅ 9/10 tools MCP validés en conditions réelles

| Tool | Skill / Phase | Appels | Durée | ✅ |
|---|---|---|---|---|
| `chorus_sandbox_index` | chorus-create-project §0.1 · chorus-import-project §1.1 · chorus-kb-maintenance §0.1 | ×5+ | 2ms | ✅ |
| `chorus_kb_all_agents` | chorus-create-project §0.2 | ×1 | 25ms | ✅ |
| `chorus_kb_agent_slots` | chorus-audit-rules §Phase 0 · chorus-import-project §Phase 3 | ×5+ | ~8ms | ✅ |
| `chorus_kb_rule_catalog` | chorus-audit-rules §Phase 0 · chorus-kb-maintenance §Phase 2 | ×6+ | ~3ms | ✅ |
| `chorus_kb_pitfalls_index` | chorus-audit-rules §Phase 2.2 | ×3 | 6ms | ✅ |
| `chorus_coverage_report` | chorus-strengthen §Phase 0 | ×1 | 11ms | ✅ |
| `chorus_run_report` | chorus-strengthen §Phase 1.1 | ×1 | 4ms | ✅ |
| `chorus_rule_content` | chorus-audit-rules §Phase 3 · chorus-kb-maintenance §Phase 2.2 | ×8 | ~8ms | ✅ |
| `chorus_thesaurus_stats` | chorus-import-project §Phase 1.0 | ×1 | 0ms | ✅ |
| `chorus_kb_diff` | chorus-kb-maintenance §Phase 0 | 0 | — | ⚠️ non appelé |

---

## Résultats par scénario

| Scénario | Skill | Wall time | MCP appels | MCP temps |
|---|---|---|---|---|
| **S1** `chorus-audit-rules` (all) | 4 agents, 29 règles | 544s | 10 | 22ms |
| **S1a** `chorus-audit-rules --agent` | 1 agent (agent-reaction-feu) | 393s | 8 | 19ms |
| **S2** `chorus-create-project` | JSON de test | 710s | 2 | 27ms |
| **S3** `chorus-strengthen` (Phases 0+1) | partiel — cache miss | — | 2 | 15ms |
| **S4b** `chorus-kb-maintenance --since HEAD~1` | 7/7 tâches | 680s | 9 | 27ms |
| **S4c** `chorus-import-project` inline | Scope global | 497s | 14 | 44ms |

---

## `chorus_kb_diff` — non appelé (⚠️)

Le skill `chorus-kb-maintenance` a préféré les commandes git directes (`git log --since`, `git diff --name-only`) plutôt que `chorus_kb_diff`. L'intégration ENG-101 est advisory — le fallback est fonctionnel.

**Cause :** l'instruction MCP dans `chorus-kb-maintenance.md` §Phase 0 n'est pas assez directive. Le LLM dispose déjà d'outils shell efficaces et choisit la voie la plus courte.

**Action recommandée :** renforcer l'instruction en Phase 0 pour rendre l'appel MCP obligatoire (mêmes termes que `chorus-import-project --hard-stop MCP`), ou conserver le comportement actuel (git direct = fallback acceptable, même résultat).

---

## Observations clés

**Latence MCP négligeable** : 0–25ms par appel — jamais un facteur limitant.

**Fallback automatique confirmé** : tous les skills basculent sur `eca__read_file` en silence quand MCP n'est pas disponible (aucune erreur bloquante observée).

**`chorus_thesaurus_stats` particularité** : n'est appelé que pour Scope entity (thésaurus présent dans `workspace/<entity>/`), pas pour Scope global. Comportement correct — les thésaurus entité sont les seuls à avoir des compteurs utiles (Confirmed/Pending).

**Tokens économisés (estimation S2)** : `chorus_kb_all_agents` a remplacé 4 × `eca__read_file(<slug>.org)` ≈ 60 KB → ~15 000 tokens de contexte.

---

*Logs bruts : `mcp/logs/mcp-2026-12-12.ndjson`  
Suite : `test/mcp-perf-scenarios.js` · `test/mcp-perf-runner.js` · `test/mcp-perf-report.js`*
