'use strict';
// test/WEB-077-noncontrole-display.unit.js — Tests unitaires WEB-077
// Usage : node test/WEB-077-noncontrole-display.unit.js

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Fixtures inlined depuis ui/renderers.js ───────────────────────────────
// (fonctions navigateur inlinées pour test Node.js — doit rester synchronisé)
function elementVerdictIcon(verdict) {
  switch (verdict) {
    case 'CONFORME':     return '✅';
    case 'NON_CONFORME': return '❌';
    case 'NON_CONTROLE': return '⬜';
    default:             return '⬜';
  }
}
function elementVerdictLabel(verdict) {
  switch (verdict) {
    case 'CONFORME':     return 'Conforme';
    case 'NON_CONFORME': return 'Non conforme';
    case 'NON_CONTROLE': return 'Non évalué';
    default:             return `⬜ Inconnu (${verdict})`;
  }
}

// ── Fixture : chorus_run_report (sandbox.js logic inlinée) ────────────────
function summarizeRunReport(data) {
  let total_conforme = 0, total_non_conforme = 0, total_non_controle = 0, total_unprocessed = 0;
  for (const f of (data.files || [])) {
    total_conforme      += f.conforme      || 0;
    total_non_conforme  += f.non_conforme  || 0;
    total_non_controle  += f.non_controle  || 0;
    total_unprocessed   += f.unprocessed   || 0;
  }
  return { total_conforme, total_non_conforme, total_non_controle, total_unprocessed };
}

// ── Fixture : rowsFromRunReport (pipeline.js logic inlinée) ──────────────
function rowsFromRunReport(data) {
  const CONFORME_VALUES     = ['CONFORME', 'YES', 'SOLVED', 1, true];
  const NON_CONFORME_VALUES = ['NON_CONFORME', 'NO', 'FAILED', 0];
  return (data.elements || []).map(e => {
    const status = e.a_confirmer
      ? 'A_CONFIRMER'
      : CONFORME_VALUES.includes(e.verdict)
        ? 'CONFORME'
        : NON_CONFORME_VALUES.includes(e.verdict)
          ? 'NON_CONFORME'
          : e.verdict === 'NON_CONTROLE' ? 'NON_CONTROLE'
          : e.verdict === '(unprocessed)' ? 'UNPROCESSED'
          : 'A_CONFIRMER';
    return { ref: e.id, status, rawVerdict: e.verdict };
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────
console.log('\n── WEB-077 : Affichage NON_CONTROLE (⬜) dans la vue rapport ─────');

// T01 — elementVerdictIcon("NON_CONTROLE") → ⬜
test('T01 — elementVerdictIcon("NON_CONTROLE") → ⬜', () => {
  assert.strictEqual(elementVerdictIcon('NON_CONTROLE'), '⬜',
    'NON_CONTROLE doit retourner ⬜');
});

// T02 — elementVerdictLabel("NON_CONTROLE") → "Non évalué"
test('T02 — elementVerdictLabel("NON_CONTROLE") → "Non évalué"', () => {
  assert.strictEqual(elementVerdictLabel('NON_CONTROLE'), 'Non évalué',
    'NON_CONTROLE doit retourner "Non évalué"');
});

// T03 — chorus_run_report summary : n_non_controle exposé
test('T03 — summarizeRunReport exposes non_controle_count', () => {
  const data = {
    files: [
      { conforme: 5, non_conforme: 2, non_controle: 3, unprocessed: 0 },
      { conforme: 2, non_conforme: 1, non_controle: 1, unprocessed: 0 },
    ]
  };
  const summary = summarizeRunReport(data);
  assert.strictEqual(summary.total_non_controle, 4,
    'total_non_controle doit être 4');
  assert.strictEqual(summary.total_conforme, 7,
    'total_conforme doit être 7');
  assert.strictEqual(summary.total_non_conforme, 3,
    'total_non_conforme doit être 3');
});

// T04 — Verdict inconnu → fallback ⬜ Inconnu (guard défensif, pas de crash)
test('T04 — Verdict inconnu → fallback ⬜ Inconnu (pas de crash)', () => {
  const icon  = elementVerdictIcon('VERDICT_BIZARRE');
  const label = elementVerdictLabel('VERDICT_BIZARRE');
  assert.strictEqual(icon, '⬜',
    'Verdict inconnu → icône ⬜ défensive');
  assert.ok(label.includes('⬜') && label.includes('Inconnu'),
    'Verdict inconnu → label contient ⬜ Inconnu');
});

// T04b — rowsFromRunReport : NON_CONTROLE → status NON_CONTROLE (pas A_CONFIRMER)
test('T04b — rowsFromRunReport: verdict NON_CONTROLE → status NON_CONTROLE', () => {
  const data = {
    elements: [
      { id: 'e1', verdict: 'CONFORME',     a_confirmer: false },
      { id: 'e2', verdict: 'NON_CONFORME', a_confirmer: false },
      { id: 'e3', verdict: 'NON_CONTROLE', a_confirmer: false },
      { id: 'e4', verdict: '(unprocessed)',a_confirmer: false },
    ]
  };
  const rows = rowsFromRunReport(data);
  assert.strictEqual(rows[0].status, 'CONFORME');
  assert.strictEqual(rows[1].status, 'NON_CONFORME');
  assert.strictEqual(rows[2].status, 'NON_CONTROLE',
    'NON_CONTROLE verdict → status NON_CONTROLE');
  assert.strictEqual(rows[3].status, 'UNPROCESSED',
    '(unprocessed) legacy → UNPROCESSED');
});

// T04c — summarizeRunReport : backward compat (sans non_controle) → 0
test('T04c — summarizeRunReport: backward compat sans non_controle → 0', () => {
  const data = {
    files: [
      { conforme: 10, non_conforme: 2, unprocessed: 1 },  // pas de non_controle
    ]
  };
  const summary = summarizeRunReport(data);
  assert.strictEqual(summary.total_non_controle, 0,
    'Sans n_non_controle dans le JSON → 0 (rétrocompat)');
});

// ── Résumé ────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(55)}`);
console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
if (failed > 0) process.exit(1);
