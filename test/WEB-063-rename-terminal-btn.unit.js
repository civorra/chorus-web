'use strict';
// test/WEB-063-rename-terminal-btn.unit.js — Tests unitaires WEB-063
// Usage : node test/WEB-063-rename-terminal-btn.unit.js
const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

function countOccurrences(content, needle) {
  let count = 0, pos = 0;
  while ((pos = content.indexOf(needle, pos)) !== -1) { count++; pos += needle.length; }
  return count;
}

async function run() {
  console.log('\n── WEB-063 : rename «🖥️ Terminal ECA» buttons → «🖥️ Agent» ─────────────');

  const html = fs.readFileSync(path.join(REPO, 'chorus-web.html'), 'utf8');
  const ren  = fs.readFileSync(path.join(REPO, 'ui', 'renderers.js'), 'utf8');

  // T01 — aucune occurrence du libellé «🖥️ Terminal ECA» dans chorus-web.html
  test('T01 — 0 occurrence «🖥️ Terminal ECA» dans chorus-web.html', () => {
    const count = countOccurrences(html, '🖥️ Terminal ECA');
    assert.strictEqual(count, 0,
      `Trouvé ${count} occurrence(s) de «🖥️ Terminal ECA» — doit être 0`);
  });

  // T02 — aucune occurrence du libellé «🖥️ Terminal ECA» dans ui/renderers.js
  test('T02 — 0 occurrence «🖥️ Terminal ECA» dans ui/renderers.js', () => {
    const count = countOccurrences(ren, '🖥️ Terminal ECA');
    assert.strictEqual(count, 0,
      `Trouvé ${count} occurrence(s) de «🖥️ Terminal ECA» — doit être 0`);
  });

  // T01b — les boutons sont bien remplacés par «🖥️ Agent» dans chorus-web.html
  test('T01b — présence de «🖥️ Agent» dans chorus-web.html (boutons renommés)', () => {
    const count = countOccurrences(html, '🖥️ Agent');
    assert.ok(count >= 2,
      `Attendu ≥2 occurrences de «🖥️ Agent» dans chorus-web.html, trouvé ${count}`);
  });

  // T02b — le bouton dynamique renderers.js est bien «🖥️ Agent»
  test('T02b — présence de «🖥️ Agent» dans ui/renderers.js (bouton dynamique)', () => {
    const count = countOccurrences(ren, '🖥️ Agent');
    assert.ok(count >= 1,
      `Attendu ≥1 occurrence de «🖥️ Agent» dans ui/renderers.js, trouvé ${count}`);
  });

  // T01c — les boutons icône seule «🖥️» sans texte sont inchangés dans html
  test('T01c — boutons icône seule «🖥️» (sans "Agent" ni "Terminal ECA") conservés', () => {
    // vérifie qu'au moins un bouton avec seulement l'emoji existe encore
    const hasIconOnly = />\s*🖥️\s*<\/button>/.test(html);
    assert.ok(hasIconOnly,
      'Aucun bouton icône seule «🖥️» trouvé — ces boutons ne devaient pas être modifiés');
  });

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
