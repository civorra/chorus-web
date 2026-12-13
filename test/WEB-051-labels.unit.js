'use strict';
// test/WEB-051-labels.unit.js — Tests unitaires WEB-051
// Usage : node test/WEB-051-labels.unit.js
const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.join(__dirname, '..');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-051 Unit : labels.js + cohérence linguistique ────────────────');

  // ── T01 — labels.js exporte ≥ 50 clés ────────────────────────────────
  test('T01 — ui/labels.js exporte un objet LABELS avec ≥ 50 clés', () => {
    const labelsPath = path.join(REPO, 'ui', 'labels.js');
    assert.ok(fs.existsSync(labelsPath), 'ui/labels.js absent');
    const src = fs.readFileSync(labelsPath, 'utf8');

    // Count top-level keys: each line matching '  \'key.xxx\':' pattern
    const keyMatches = src.match(/^\s+'[\w.]+'\s*:/gm);
    assert.ok(keyMatches, 'Aucune clé trouvée dans ui/labels.js');
    const keyCount = keyMatches.length;
    assert.ok(keyCount >= 50,
      `ui/labels.js a ${keyCount} clé(s) — attendu ≥ 50`);
  });

  // ── T02 — 0 libellé EN mixte hardcodé dans chorus-web.js ─────────────
  test('T02 — 0 libellé EN mixte hardcodé dans chorus-web.js (hors commentaires)', () => {
    const jsPath = path.join(REPO, 'chorus-web.js');
    assert.ok(fs.existsSync(jsPath), 'chorus-web.js absent');
    const lines = fs.readFileSync(jsPath, 'utf8').split('\n');

    // Known mixed EN labels from ticket description (excluding inline comments)
    const forbidden = [
      { pat: /['"`]Not imported['"`]/, label: 'Not imported' },
      { pat: /['"`]✓ Imported['"`]/,  label: '✓ Imported' },
      { pat: /['"`]Imported['"`]/,    label: 'Imported (badge)' },
      { pat: /Sandboxes overview/,    label: 'Sandboxes overview' },
      { pat: /New sandbox/,           label: 'New sandbox' },
      { pat: /Available \(not imported\)/, label: 'Available (not imported)' },
    ];

    const violations = [];
    lines.forEach((line, i) => {
      // Skip pure comment lines
      const stripped = line.replace(/\/\/.*$/, '').trim();
      if (!stripped) return;
      forbidden.forEach(({ pat, label }) => {
        if (pat.test(stripped)) {
          violations.push(`L${i + 1}: "${label}" — ${line.trim().slice(0, 80)}`);
        }
      });
    });

    assert.strictEqual(violations.length, 0,
      `${violations.length} libellé(s) EN mixte(s) trouvé(s) dans chorus-web.js :\n  ${violations.join('\n  ')}`);
  });

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
