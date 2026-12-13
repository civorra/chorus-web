'use strict';
// test/WEB-046-data-refresh.unit.js — Tests unitaires WEB-046
// Usage : node test/WEB-046-data-refresh.unit.js

const fs   = require('fs');
const path = require('path');

let passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-046 unit : Data refresh ─────────────────────────────');

  const src = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.html'), 'utf8');

  // ── selectProject est async ───────────────────────────────────
  test('T-unit-1 — selectProject() est async', () => {
    if (!src.includes('async function selectProject(')) throw new Error('selectProject n\'est pas async');
  });

  // ── loadProjectDetail est défini ──────────────────────────────
  test('T-unit-2 — loadProjectDetail() est défini', () => {
    if (!src.includes('async function loadProjectDetail(')) throw new Error('loadProjectDetail absent');
  });

  // ── chorus_project_detail appelé dans loadProjectDetail ───────
  test('T-unit-3 — chorus_project_detail appelé via mcpFetch()', () => {
    if (!src.includes("mcpFetch('chorus_project_detail'")) throw new Error('chorus_project_detail non appelé');
  });

  // ── visibilitychange debounce présent ─────────────────────────
  test('T-unit-4 — visibilitychange listener avec debounce 5000ms', () => {
    if (!src.includes("'visibilitychange'")) throw new Error('visibilitychange absent');
    if (!src.includes('5000')) throw new Error('debounce 5000 ms absent');
  });

  // ── indicateur timestamp dans le HTML ────────────────────────
  test('T-unit-5 — #pv-refresh-timestamp présent dans chorus-web.html', () => {
    if (!html.includes('id="pv-refresh-timestamp"')) throw new Error('#pv-refresh-timestamp absent du HTML');
    if (!html.includes('refresh-timestamp')) throw new Error('classe refresh-timestamp absente');
  });

  // ── window._lastRefreshTs exposé ─────────────────────────────
  test('T-unit-6 — window._lastRefreshTs exposé pour les tests E2E', () => {
    if (!src.includes('window._lastRefreshTs')) throw new Error('window._lastRefreshTs absent');
  });

  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
