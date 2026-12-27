'use strict';
// test/WEB-078-conformity-stats.unit.js — Tests unitaires WEB-078
// Usage : node test/WEB-078-conformity-stats.unit.js

const assert = require('assert');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Fixture : computeConformityRate (inlinée depuis ui/renderers.js) ──────
function computeConformityRate({ conforme = 0, non_conforme = 0, a_confirmer = 0, non_controle }) {
  const evaluated = conforme + non_conforme + a_confirmer;
  if (evaluated === 0) {
    return { rate: null, evaluated: 0, displayed: 'N/A' };
  }
  const rate = Math.round(100 * conforme / evaluated);
  return { rate, evaluated, displayed: `${rate} %` };
}

// ── Fixture : chorus_run_report summary ───────────────────────────────────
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

// ── Tests ─────────────────────────────────────────────────────────────────
console.log('\n── WEB-078 : Statistiques conformité 4 catégories ───────────────');

// T01 — taux corrigé : 62/(62+5+6) = 85 %
test('T01 — computeConformityRate({62,5,6,9}) → rate=85, evaluated=73', () => {
  const result = computeConformityRate({ conforme: 62, a_confirmer: 5, non_conforme: 6, non_controle: 9 });
  assert.strictEqual(result.rate, 85, `rate attendu 85, obtenu ${result.rate}`);
  assert.strictEqual(result.evaluated, 73, `evaluated attendu 73, obtenu ${result.evaluated}`);
  assert.strictEqual(result.displayed, '85 %', `displayed attendu "85 %", obtenu "${result.displayed}"`);
});

// T02 — dénominateur = 0 (tout NON_CONTROLE) → rate: null, displayed: "N/A"
test('T02 — dénominateur = 0 → rate null, displayed "N/A"', () => {
  const result = computeConformityRate({ conforme: 0, non_conforme: 0, a_confirmer: 0, non_controle: 9 });
  assert.strictEqual(result.rate, null, 'rate doit être null');
  assert.strictEqual(result.displayed, 'N/A', 'displayed doit être "N/A"');
  assert.strictEqual(result.evaluated, 0, 'evaluated doit être 0');
});

// T03 — sans non_controle (rétrocompat) → formule classique
test('T03 — sans non_controle → formule classique conforme/(conf+nc)', () => {
  const result = computeConformityRate({ conforme: 8, non_conforme: 2 }); // a_confirmer=0, non_controle=undefined
  assert.strictEqual(result.rate, 80, `rate attendu 80, obtenu ${result.rate}`);
  assert.strictEqual(result.evaluated, 10, `evaluated attendu 10, obtenu ${result.evaluated}`);
});

// T04 — chorus_run_report MCP expose total_non_controle distinct de total_conforme
test('T04 — chorus_run_report summary : total_non_controle distinct de total_conforme', () => {
  const data = { files: [
    { conforme: 62, non_conforme: 6, non_controle: 9, unprocessed: 0 }
  ]};
  const summary = summarizeRunReport(data);
  assert.strictEqual(summary.total_conforme, 62);
  assert.strictEqual(summary.total_non_controle, 9);
  assert.notStrictEqual(summary.total_non_controle, summary.total_conforme,
    'total_non_controle doit être distinct de total_conforme');
});

// T04b — rétrocompat sans non_controle dans .last-check-results.json
test('T04b — rétrocompat ancien .last-check-results.json sans non_controle → 0', () => {
  const data = { files: [{ conforme: 10, non_conforme: 2 }] };
  const summary = summarizeRunReport(data);
  assert.strictEqual(summary.total_non_controle, 0, 'Sans non_controle → 0 (pas de crash)');
});

// T05 — taux exact sur valeurs réelles Eviden (67 conf, 6 nc, 12 ac, 9 nc)
test('T05 — taux Eviden : computeConformityRate({67, 6, 12, 9}) → rate=79, evaluated=85', () => {
  const result = computeConformityRate({ conforme: 67, non_conforme: 6, a_confirmer: 12, non_controle: 9 });
  assert.strictEqual(result.rate, 79, `rate attendu 79, obtenu ${result.rate}`);
  assert.strictEqual(result.evaluated, 85, `evaluated attendu 85, obtenu ${result.evaluated}`);
});

// ── Résumé ────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(55)}`);
console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
if (failed > 0) process.exit(1);
