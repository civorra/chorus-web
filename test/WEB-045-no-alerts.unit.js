'use strict';
// test/WEB-045-no-alerts.unit.js — Tests unitaires WEB-045
// Usage : node test/WEB-045-no-alerts.unit.js

const fs   = require('fs');
const path = require('path');

let passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-045 unit : No alerts ────────────────────────────────');

  const src = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.js'), 'utf8');

  // ── T01 — 0 alert( dans chorus-web.js ────────────────────────
  test('T01 — 0 occurrence de alert( dans chorus-web.js', () => {
    // Regex stricte : alert( pas précédé d'un \w (exclut "unconfirm(", "revert-buffer", etc.)
    const matches = [...src.matchAll(/(?<!\w)alert\s*\(/g)];
    if (matches.length > 0) throw new Error(`${matches.length} occurrence(s) de alert() encore présentes`);
  });

  // ── T02 — 0 confirm( dans chorus-web.js ──────────────────────
  test('T02 — 0 occurrence de confirm( dans chorus-web.js', () => {
    const matches = [...src.matchAll(/(?<!\w)confirm\s*\(/g)];
    if (matches.length > 0) throw new Error(`${matches.length} occurrence(s) de confirm() encore présentes`);
  });

  // ── T02b — showNotification présent ──────────────────────────
  test('T02b — showNotification utilisé dans chorus-web.js', () => {
    if (!src.includes('showNotification(')) throw new Error('showNotification absent de chorus-web.js');
    const count = (src.match(/showNotification\s*\(/g) || []).length;
    if (count < 15) throw new Error(`Seulement ${count} appels showNotification (attendu ≥ 15)`);
  });

  // ── T02c — confirmDialog présent ─────────────────────────────
  test('T02c — confirmDialog utilisé dans chorus-web.js', () => {
    if (!src.includes('confirmDialog(')) throw new Error('confirmDialog absent de chorus-web.js');
    const count = (src.match(/confirmDialog\s*\(/g) || []).length;
    if (count < 10) throw new Error(`Seulement ${count} appels confirmDialog (attendu ≥ 10)`);
  });

  // ── T03b — aucune stack trace brute dans les messages ─────────
  test('T03b — messages d\'erreur ne contiennent pas "Error:" dans le champ message', () => {
    // Les appels showNotification({message: ...}) ne doivent pas mettre err.message dans message
    // On cherche les patterns : showNotification({...message: `Error: ...` ou message: err.message
    const badPatterns = [
      /showNotification\s*\(\s*\{[^}]*message\s*:\s*`[^`]*Error:/g,
      /showNotification\s*\(\s*\{[^}]*message\s*:\s*err\.message/g,
      /showNotification\s*\(\s*\{[^}]*message\s*:\s*e\.message/g,
    ];
    for (const re of badPatterns) {
      const m = [...src.matchAll(re)];
      if (m.length > 0) throw new Error(`Pattern non-sécurisé détecté (${m.length} occurrence(s)) : ${re}`);
    }
  });

  // ── Résumé ────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
