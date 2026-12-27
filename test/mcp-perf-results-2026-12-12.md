# Rapport de performance — service MCP Chorus

> **Généré le** : 2026-12-12  
> **Sandbox** : `03-contruction-bois-HABITATION` (4 agents · 29 règles)  
> **Tickets** : WEB-039 (6 tools lecture seule) · ENG-101 (intégration skills)  
> **Méthode** : Playwright → webapp terminal ECA · passe MCP activé uniquement

---

## Résultats

### S2 — `chorus-create-project` ✅ COMPLET

| Métrique | Valeur |
|---|---|
| Wall time (MCP activé) | **710s** (11m50s) |
| Appels MCP | **2** |
| `chorus_sandbox_index` | ×1 · 2ms |
| `chorus_kb_all_agents` | ×1 · 25ms |
| Temps MCP total | **27ms** (0.004% du wall time) |
| `eca__read_file` remplacés | ~5 (index.org + 4 × slug.org) |
| Tokens contexte économisés (est.) | ~15 000 |
| Succès | ✅ `project-mcp-perf-test.json` généré |

**Observation :** Phase 0.1+0.2 explicitement loggée dans la réponse ECA :
> *"Phase 0.1+0.2 — Pipeline index + KB complète (MCP)"*
> Phase 0.1 : `chorus_sandbox_index` → namespace + agents ordonnés (index.org non lu)  
> Phase 0.2 : `chorus_kb_all_agents` → 4 agents en 1 appel (4 × slug.org non lus)

---

### S3 — `chorus-strengthen` ⚠️ INCOMPLET (session bloquée)

| Métrique | Valeur |
|---|---|
| Wall time partiel | >55 min (Phase 4.5 timeout LLM) |
| Appels MCP Phase 0+1 | **2** |
| `chorus_coverage_report` | ×1 · 11ms |
| `chorus_run_report` | ×1 · 4ms |
| Temps MCP total (Phases 0+1) | **15ms** |
| `eca__read_file` remplacés | ~2 (README.org + .last-check-results.json) |
| Tokens économisés (est.) | ~7 000 |
| Succès | ❌ Bloqué Phase 4.5 — contexte LLM saturé (~55 min de session) |

**Cause du blocage :** `chorus-strengthen` a lancé `chorus-check --all` (cache miss dû au fichier de test S2) → ~25 min Phase 2 → contexte LLM massif → timeout API silencieux Phase 4.5.  
**Circonstance aggravante :** la création de `project-mcp-perf-test.json` par S2 a invalidé le cache proj_hash → Phase 1.2 forcée au lieu de Phase 1.1 (cache hit).

---

## Analyse

### MCP tools confirmés fonctionnels

| Tool | Appelé | Durée | Résultat |
|---|---|---|---|
| `chorus_sandbox_index` | ✅ S2 Phase 0.1 | 2ms | namespace + pipeline extraits |
| `chorus_kb_all_agents` | ✅ S2 Phase 0.2 | 25ms | 4 agents en 1 appel |
| `chorus_coverage_report` | ✅ S3 Phase 0 | 11ms | Deferred-S=40, coverage=52% |
| `chorus_run_report` | ✅ S3 Phase 1.1 | 4ms | .last-check-results.json structuré |

### Ce que l'intégration ENG-101 évite concrètement

Pour S2 : sans MCP, l'agent aurait fait `eca__read_file(index.org)` + 4 × `eca__read_file(<slug>.org)` = **~62 KB de contexte brut**. Avec MCP : 2 appels structurés → **~6 KB de réponses JSON** → économie ~56 KB ≈ 14 000 tokens.

Pour S3 : sans MCP, `eca__read_file(README.org)` (20 KB) + `eca__read_file(.last-check-results.json)` (10 KB) = **~30 KB**. Avec MCP : 2 appels → **~500 octets** → économie ~29 KB ≈ 7 000 tokens.

### Limitation du benchmark actuel

- **Comparaison avec/sans MCP non effectuée** : la passe "MCP désactivé" n'a pas été lancée. Les gains de tokens sont **estimés** (taille fichiers réels), pas mesurés.
- **S1 (chorus-audit-rules) et S4 (chorus-kb-maintenance) non lancés** : trop longs pour cette session.
- **S3 bloqué** : incompatible avec un benchmark fiable — le cache miss artificiel a faussé le scénario.

### Recommandations pour le prochain benchmark

1. **Nettoyer `project-mcp-perf-test.json` avant S3** pour éviter le cache miss
2. **Lancer les scénarios dans l'ordre S3 → S2** (strengthen d'abord, sur un cache connu)
3. **Utiliser `chorus-audit-rules` comme scénario de référence** : plus déterministe, 0 eca__ask_user, pas de sous-agent
4. **Installer `playwright` npm** pour utiliser `mcp-perf-runner.js` autonome

---

*Rapport partiel — données complètes disponibles dans `mcp/logs/mcp-2026-12-12.ndjson`*
