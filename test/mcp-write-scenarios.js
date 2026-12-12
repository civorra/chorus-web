/**
 * test/mcp-write-scenarios.js — Scénarios de validation WEB-040
 *
 * Valide les 4 tools MCP écriture métadonnées sur le sandbox réel
 * 03-contruction-bois-HABITATION (sandbox standard de référence).
 *
 * Scénarios :
 *   W1 — chorus-audit-rules         → MCP READ  : chorus_kb_all_agents + chorus_kb_rule_catalog
 *   W2 — MCP write ciblé motif      → MCP WRITE : chorus_non_conformity_motif_add (direct ECA)
 *   W3 — chorus-audit-import        → MCP WRITE : chorus_audit_block_write
 *
 * Notes de conception :
 *   - W1 : chorus-audit-rules --fix applique les corrections syntaxiques (MULTISTATEMENT,
 *     UTF8) via eca__edit_file (comportement correct). MISSING-MOTIF (§3.6) est 🟡 MINOR
 *     et nécessite un texte de motif métier — ECA le signale sans l'injecter
 *     automatiquement (risque d'injecter un motif incorrect). Le test W1 valide donc le
 *     chemin MCP READ, et W2 teste le MCP WRITE chorus_non_conformity_motif_add
 *     via une commande ECA directe ciblée.
 *   - chorus_rule_trace_add : toutes les règles du sandbox 03 ont déjà _rule_trace →
 *     idempotence testée via le résultat skipped_reason: already_present attendu.
 *   - chorus_readme_counters_update : vérifié en disque post-W2 (audit-import appelle le
 *     tool en fin de session).
 *
 * Lancer : node test/mcp-write-runner.js [--scenario W1|W2|W3] [--headless]
 */

'use strict';

const fs   = require('fs');
const path = require('path');

const SANDBOX = process.env.WRITE_SANDBOX || '03-contruction-bois-HABITATION';
// Chemin sandbox : hôte (exécution runner) ou Docker (si SANDBOXES défini)
// Le runner s'exécute sur l'hôte ; les écritures ECA vont dans le même dossier
// monté en volume dans Docker → même chemin physique via le bind-mount.
const SANDBOXES_DIR = process.env.SANDBOXES
  || process.env.CHORUS_SANDBOXES
  || (() => {
    const { execSync } = require('child_process');
    // Auto-détecter depuis docker-compose : SANDBOXES=${SANDBOXES:-/chorus/engine/sandboxes}
    try {
      const env = execSync('docker compose --project-directory /home/civ/Chorus/web config 2>/dev/null | grep SANDBOXES | head -1', { stdio: 'pipe' }).toString();
      const m = env.match(/SANDBOXES[=:]\s*["']?([^"'\s]+)/);
      if (m?.[1] && m[1] !== '/chorus/sandboxes/current') return m[1];
    } catch {}
    // Fallback : chemin hôte standard
    const { existsSync } = require('fs');
    if (existsSync('/home/civ/Chorus/sandboxes/current')) return '/home/civ/Chorus/sandboxes/current';
    return '/chorus/sandboxes/current';
  })();
const SB_PATH = path.join(SANDBOXES_DIR, SANDBOX);

// ── Snapshots avant/après pour vérifications disque ───────────────────────

function countRulesWithoutField(field) {
  const rulesDir = path.join(SB_PATH, 'rules');
  if (!fs.existsSync(rulesDir)) return 0;
  let missing = 0;
  for (const agent of fs.readdirSync(rulesDir)) {
    const agentDir = path.join(rulesDir, agent);
    if (!fs.statSync(agentDir).isDirectory()) continue;
    for (const f of fs.readdirSync(agentDir).filter(f => f.endsWith('.yml'))) {
      const content = fs.readFileSync(path.join(agentDir, f), 'utf8');
      if (!content.includes(`'${field}'`) && !content.includes(`"${field}"`)) missing++;
    }
  }
  return missing;
}

function getAuditDate(entity, slug) {
  const jsonPath = path.join(SB_PATH, 'workspace', entity,
    slug.startsWith('project-import-') ? `${slug}.json` : `project-import-${slug}.json`);
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const d = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    return d._audit?.date || null;
  } catch { return null; }
}

function getReadmeCounters() {
  const readme = path.join(SB_PATH, 'README.org');
  if (!fs.existsSync(readme)) return {};
  const content = fs.readFileSync(readme, 'utf8');
  const deferredC = content.match(/# Deferred-C\s*:\s*(\d+)/i)?.[1];
  const deferredS = content.match(/# Deferred-S\s*:\s*(\d+)/i)?.[1];
  const coverage  = content.match(/# Coverage estim[eé]e\s*:\s*([^\n]+)/i)?.[1]?.trim();
  return {
    deferred_c: deferredC !== undefined ? parseInt(deferredC) : null,
    deferred_s: deferredS !== undefined ? parseInt(deferredS) : null,
    coverage,
  };
}

// ── Scénarios ─────────────────────────────────────────────────────────────

const SCENARIOS = [
  {
    id: 'W1',
    name: 'chorus-audit-rules (MCP READ validé)',
    description:
      'Exécute chorus-audit-rules sur le sandbox 03. ' +
      'Vérifie que les tools MCP lecture sont bien utilisés : ' +
      'chorus_kb_all_agents + chorus_kb_rule_catalog ×4. ' +
      'Note : les corrections syntaxiques (MULTISTATEMENT, UTF8) passent par ' +
      'eca__edit_file (comportement correct). MISSING-MOTIF (§3.6) est flaggé ' +
      'mais non auto-injecté (texte métier requis).',
    cmd: `chorus-audit-rules ${SANDBOX} --fix`,
    timeout_ms: 480_000,

    // W1 valide MCP READ — les tools write sont testés en W2/W3
    expected_write_tools: [],
    min_write_calls: 0,
    expected_read_tools: ['chorus_kb_all_agents', 'chorus_kb_rule_catalog'],
    min_read_calls: 5,  // 1 kb_all_agents + 4 kb_rule_catalog (1/agent)

    pre_snapshot() {
      return {
        missing_motif: countRulesWithoutField('non_conformity_motif'),
        audit_status: (() => {
          const f = path.join(SB_PATH, 'agent', '.audit-rules-status');
          return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : null;
        })(),
      };
    },
    verify_disk(pre) {
      // W1 : le fichier .audit-rules-status doit avoir été mis à jour aujourd'hui
      const statusFile = path.join(SB_PATH, 'agent', '.audit-rules-status');
      const today = new Date().toISOString().slice(0, 10);
      const statusContent = fs.existsSync(statusFile)
        ? fs.readFileSync(statusFile, 'utf8').trim() : null;
      const statusOk = statusContent && statusContent.startsWith(today);
      return {
        ok: statusOk,
        detail: `.audit-rules-status : ${statusContent?.slice(0, 60) || 'absent'}`
                + (statusOk ? ' ✅' : ' ❌ (non mis à jour aujourd\'hui)'),
      };
    },
    cleanup: null,
  },

  {
    id: 'W2',
    name: 'MCP WRITE ciblé : chorus_non_conformity_motif_add',
    description:
      'Demande à ECA d\'utiliser directement le tool MCP pour ajouter un motif ' +
      'à la règle R03-parement-systeme (agent-securite-incendie-facades, sandbox 03). ' +
      'Vérifie chorus_non_conformity_motif_add appelé + modification disque.',
    cmd: `Utilise le tool MCP chorus_non_conformity_motif_add pour ajouter le motif "Résistance au feu de paroi insuffisante" à la règle R03-parement-systeme de l'agent agent-securite-incendie-facades dans le sandbox 03-contruction-bois-HABITATION. Header X-Chorus-Client: eca-skill-chorus-audit-rules.`,
    timeout_ms: 120_000,

    expected_write_tools: ['chorus_non_conformity_motif_add'],
    min_write_calls: 1,

    pre_snapshot() {
      const ruleFile = path.join(SB_PATH, 'rules', 'agent-securite-incendie-facades',
        'R03-parement-systeme.yml');
      const content = fs.existsSync(ruleFile) ? fs.readFileSync(ruleFile, 'utf8') : '';
      return {
        has_motif: content.includes("'non_conformity_motif'") || content.includes('"non_conformity_motif"'),
        rule_exists: fs.existsSync(ruleFile),
      };
    },
    verify_disk(pre) {
      const ruleFile = path.join(SB_PATH, 'rules', 'agent-securite-incendie-facades',
        'R03-parement-systeme.yml');
      const content = fs.existsSync(ruleFile) ? fs.readFileSync(ruleFile, 'utf8') : '';
      const hasMotif = content.includes("'non_conformity_motif'") || content.includes('"non_conformity_motif"');
      if (pre.has_motif) {
        // Déjà présent : idempotent — pas d'écriture attendue
        return { ok: true, detail: 'non_conformity_motif déjà présent — idempotent ✅' };
      }
      return {
        ok: hasMotif,
        detail: `non_conformity_motif dans R03-parement-systeme.yml : ${hasMotif ? '✅ présent' : '❌ absent'}`,
      };
    },
    cleanup: null,
  },

  {
    id: 'W3',
    name: 'chorus-audit-import (chorus_audit_block_write)',
    description:
      'Ré-exécute chorus-audit-import sur KERNEACH/1796666115873. ' +
      '_audit.date = 2026-12-10 → chorus_audit_block_write met à jour la date à aujourd\'hui.',
    cmd: `chorus-audit-import ${SANDBOX} workspace/KERNEACH/project-import-1796666115873.json`,
    timeout_ms: 900_000,  // 15 min — chorus-audit-import sur un grand JSON prend 8-10 min

    expected_write_tools: ['chorus_audit_block_write'],
    min_write_calls: 1,

    pre_snapshot() {
      return { audit_date: getAuditDate('KERNEACH', '1796666115873') };
    },
    verify_disk(pre) {
      const after = getAuditDate('KERNEACH', '1796666115873');
      const today = new Date().toISOString().slice(0, 10);
      return {
        ok: after !== null && after === today,
        detail: `_audit.date : "${pre.audit_date}" → "${after}"` +
                (after === today ? ' ✅ (aujourd\'hui)' : ` ❌ (attendu: ${today})`),
      };
    },
    cleanup: null,
  },
];

module.exports = { SCENARIOS, SANDBOX, SB_PATH, getAuditDate, getReadmeCounters };
