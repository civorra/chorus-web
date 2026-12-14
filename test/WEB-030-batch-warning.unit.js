'use strict';
// test/WEB-030-batch-warning.unit.js — Tests unitaires WEB-030
// Usage : node test/WEB-030-batch-warning.unit.js
const fs     = require('fs');
const assert = require('assert');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Parsing statique de ui/tests.js ──────────────────────────────────────
const src = fs.readFileSync(`${__dirname}/../ui/tests.js`, 'utf8');

async function run() {
  console.log('\n── WEB-030 : warning --batch timeout ───────────────────────');

  // T01 — le tooltip contient "Peut timeout"
  test('T01 — tooltip bouton "Générer tous" contient "Peut timeout"', () => {
    assert.ok(src.includes('Peut timeout'),
      '"Peut timeout" absent du tooltip dans ui/tests.js');
  });

  // T02 — le tooltip mentionne les boutons individuels en cas d'échec
  test('T02 — tooltip mentionne les boutons individuels en cas d\'échec', () => {
    assert.ok(src.includes('boutons individuels'),
      '"boutons individuels" absent du tooltip dans ui/tests.js');
  });

  // T03 — la note de warning est présente dans le HTML rendu (kbModeled)
  test('T03 — note de warning présente dans renderTestingTab (kbModeled)', () => {
    assert.ok(src.includes('sous-agents en parallèle'),
      'Note "sous-agents en parallèle" absente dans ui/tests.js');
  });

  // T04 — le bouton "Générer tous" N'est PAS disabled (toujours actif)
  test('T04 — bouton "Générer tous" toujours actif (pas de disabled conditionnel)', () => {
    // On vérifie qu'il n'y a pas de logique disabled sur generateAllTests
    const btnLine = src.match(/generateAllTests[^\n]*/g) || [];
    const anyDisabled = btnLine.some(l => l.includes('disabled') && l.includes('generateAllTests'));
    assert.ok(!anyDisabled,
      'Le bouton generateAllTests a un "disabled" conditionnel — attendu toujours actif');
  });

  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
