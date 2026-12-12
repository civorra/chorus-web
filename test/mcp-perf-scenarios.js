/**
 * test/mcp-perf-scenarios.js — Scénarios de benchmark MCP (WEB-039 / ENG-101)
 *
 * Chaque scénario décrit :
 *   - la commande à lancer dans le terminal ECA de la webapp
 *   - les tools MCP attendus (avec MCP activé)
 *   - les fichiers qui seraient lus via eca__read_file sans MCP (pour estimer les tokens)
 *
 * Lancer : node test/mcp-perf-runner.js [--sandbox <id>] [--mcp-only] [--no-mcp-only]
 */

'use strict';

const SANDBOX = process.env.PERF_SANDBOX || '03-contruction-bois-HABITATION';

// ── Estimation des tokens "économisés" par appel MCP ──────────────────────
//
// Source : tailles réelles mesurées sur sandbox 03-contruction-bois-HABITATION.
// 1 token ≈ 4 caractères (estimation Claude).
//
//  Fichier                    | Taille approx | Tokens approx
//  ---------------------------|---------------|---------------
//  agent/chorus/index.org     | 6 KB          | 1 500
//  agent/chorus/<slug>.org    | 15 KB × 4 ag. | 3 750 × 4
//  rules/<ag>/R<NN>-*.yml     | 2.5 KB        |   625
//  README.org                 | 20 KB         | 5 000
//  .last-check-results.json   | 10 KB         | 2 500
//
//  Réponse MCP (JSON structuré, données tabulaires uniquement)
//  chorus_sandbox_index       | ~400 B        |   100
//  chorus_kb_all_agents (×4)  | ~6 KB         | 1 500
//  chorus_kb_agent_slots (×1) | ~1.5 KB       |   375
//  chorus_rule_content (×1)   | ~2.5 KB       |   625  (brut + parsed)
//  chorus_coverage_report     | ~300 B        |    75
//  chorus_run_report          | ~2 KB         |   500
//  chorus_thesaurus_stats     | ~200 B        |    50

const TOKEN_SAVINGS = {
  chorus_sandbox_index:      1500 - 100,       // 1 400
  chorus_kb_all_agents:      (3750 * 4) - 1500, // 13 500
  chorus_kb_agent_slots:     3750 - 375,        //  3 375
  chorus_kb_rule_catalog:    0,                 // inclus dans kb_agent_slots
  chorus_kb_aliases:         0,                 // lookup ponctuel
  chorus_slot_registry:      3750 - 375,        //  3 375 (similaire kb_agent_slots)
  chorus_coverage_report:    5000 - 75,         //  4 925
  chorus_run_report:         2500 - 500,        //  2 000
  chorus_rule_content:       625 - 625,         //      0 (taille similaire, bénéfice = structure)
  chorus_thesaurus_stats:    1500 - 50,         //  1 450
  chorus_kb_helpers:         0,
  chorus_kb_pitfalls_index:  0,
};

const SCENARIOS = [
  {
    id: 'S1',
    name: 'chorus-audit-rules',
    description: 'Audit sémantique YAML vs .org — 4 agents, 25+ règles',
    cmd: `chorus-audit-rules ${SANDBOX}`,
    timeout_ms: 240_000,
    expected_tools_with_mcp: [
      'chorus_kb_agent_slots',    // ×4 (Phase 0 — slot dict par agent)
      'chorus_kb_rule_catalog',   // ×4 (Phase 0 — catalog par agent)
      'chorus_kb_pitfalls_index', // ×4 (Phase 2 — index pitfalls)
      'chorus_rule_content',      // ×N (Phase 3 — ciblage règle individuelle)
    ],
    // Sans MCP : 4 × eca__read_file(<slug>.org) [slots] +
    //            4 × eca__read_file(<slug>.org) [catalog] +
    //            N × eca__read_file(<rule>.yml) [Phase 3]
    files_read_without_mcp: { org: 8, yml: 25 },
    notes: 'Phase 3 (chorus_rule_content) ciblée sur les règles problématiques uniquement',
  },
  {
    id: 'S2',
    name: 'chorus-create-project',
    description: 'Génération projet de test — KB complète + pipeline index en 1 appel',
    cmd: `chorus-create-project ${SANDBOX} project-mcp-perf-test.json`,
    timeout_ms: 180_000,
    expected_tools_with_mcp: [
      'chorus_sandbox_index',  // ×1 (Phase 0.1 — WEB-039)
      'chorus_kb_all_agents',  // ×1 (Phase 0.2 — ENG-090)
    ],
    // Sans MCP : 1 × eca__read_file(index.org) + 4 × eca__read_file(<slug>.org)
    files_read_without_mcp: { org: 5, yml: 0 },
    notes: 'Gain le plus net : kb_all_agents remplace 4 lectures org',
    cleanup: (sandbox) => {
      // Supprimer le fichier de test généré
      const sbPath = `${process.env.SANDBOXES || '/chorus/engine/sandboxes'}/${sandbox}`;
      try { require('fs').unlinkSync(`${sbPath}/project-mcp-perf-test.json`); } catch {}
    },
  },
  {
    id: 'S3',
    name: 'chorus-strengthen (cache hit)',
    description: 'Analyse gaps — coverage + run_report depuis MCP, sans re-run pipeline',
    cmd: `chorus-strengthen ${SANDBOX}`,
    timeout_ms: 300_000,
    expected_tools_with_mcp: [
      'chorus_coverage_report',  // ×1 (Phase 0 — WEB-039)
      'chorus_run_report',       // ×1 (Phase 1.1 — WEB-039)
      'chorus_kb_rule_catalog',  // ×N (Phase 3 — lecture catalog)
      'chorus_kb_agent_slots',   // ×N (Phase 3 — lecture slots)
    ],
    // Sans MCP : 1 × eca__read_file(README.org) +
    //            1 × eca__read_file(.last-check-results.json) +
    //            N × eca__read_file(<slug>.org) [Phase 3]
    files_read_without_mcp: { org: 6, yml: 0 },
    notes: 'Prérequis : .last-check-results.json présent (chorus-check --all déjà exécuté)',
  },
  {
    id: 'S4',
    name: 'chorus-kb-maintenance',
    description: 'Maintenance KB — sandbox_index + rule_content sur règles modifiées',
    cmd: `chorus-kb-maintenance ${SANDBOX} --since HEAD~2`,
    timeout_ms: 240_000,
    expected_tools_with_mcp: [
      'chorus_slot_registry',   // ×1 (Phase 0.1 — agents slugs)
      'chorus_sandbox_index',   // ×1 (Phase 0.1 — WEB-039 : namespace + pipeline order)
      'chorus_kb_rule_catalog', // ×N (Phase 2 — catalog par agent)
      'chorus_rule_content',    // ×K (Phase 2.2 — YAML side de chaque règle touchée — WEB-039)
    ],
    // Sans MCP : 1 × eca__read_file(index.org) +
    //            N × eca__read_file(<slug>.org) [catalog] +
    //            K × eca__read_file(<rule>.yml) [Phase 2.2]
    files_read_without_mcp: { org: 5, yml: 8 },
    notes: '--since HEAD~2 : environ 8 règles dans la fenêtre git pour ce sandbox',
  },
];

/** Calcule l'économie de tokens estimée depuis la liste des appels MCP observés. */
function estimateTokensSaved(mcpCalls) {
  let total = 0;
  for (const call of mcpCalls) {
    total += TOKEN_SAVINGS[call.tool] || 0;
  }
  return total;
}

/** Estimation du nombre de eca__read_file économisés depuis les appels MCP. */
function estimateFilesReadsSaved(mcpCalls) {
  const tools = mcpCalls.map(c => c.tool);
  let saved = 0;
  // chorus_kb_all_agents = 1 appel → N lectures org économisées
  const allAgentsCalls = tools.filter(t => t === 'chorus_kb_all_agents').length;
  saved += allAgentsCalls * 4; // 4 agents dans le sandbox de test
  // chorus_kb_agent_slots / slot_registry = 1 par agent
  saved += tools.filter(t => t === 'chorus_kb_agent_slots' || t === 'chorus_slot_registry').length;
  // chorus_sandbox_index = 1 lecture org économisée
  saved += tools.filter(t => t === 'chorus_sandbox_index').length;
  // chorus_coverage_report = 1 lecture README.org économisée
  saved += tools.filter(t => t === 'chorus_coverage_report').length;
  // chorus_run_report = 1 lecture JSON économisée
  saved += tools.filter(t => t === 'chorus_run_report').length;
  // chorus_rule_content = 1 lecture yml économisée
  saved += tools.filter(t => t === 'chorus_rule_content').length;
  // chorus_thesaurus_stats = 1 lecture org économisée
  saved += tools.filter(t => t === 'chorus_thesaurus_stats').length;
  return saved;
}

module.exports = { SCENARIOS, SANDBOX, TOKEN_SAVINGS, estimateTokensSaved, estimateFilesReadsSaved };
