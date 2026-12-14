'use strict';
// test/WEB-058-confirm-corpus-add.unit.js — Tests unitaires WEB-058
// Usage : node test/WEB-058-confirm-corpus-add.unit.js
// Vérifie : sbcRollback + sbcMerge utilisent confirmDialog, plus de confirm() natif

const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const SRC_PATH = path.resolve(__dirname, '../chorus-web.js');
const src = fs.readFileSync(SRC_PATH, 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

console.log('\n── WEB-058 : confirm() natifs → confirmDialog (corpus-add) ──');

// ── T01 — 0 occurrence de confirm( dans chorus-web.js ─────────────────────
test('T01 — 0 occurrence de confirm( dans chorus-web.js', () => {
  const matches = src.match(/(?<!\w)confirm\s*\(/g) || [];
  if (matches.length !== 0)
    throw new Error(`${matches.length} occurrence(s) de confirm() encore présentes`);
});

// ── T02 — sbcRollback est async et appelle confirmDialog({ destructive: true }) ─
test('T02 — sbcRollback est async et appelle confirmDialog avec destructive:true', () => {
  // Extraire le corps de sbcRollback jusqu'à la première fermeture de fonction
  const rollbackMatch = src.match(/async function sbcRollback\b[\s\S]+?^}/m);
  assert.ok(rollbackMatch, 'async function sbcRollback introuvable — pas async ou manquante');
  const body = rollbackMatch[0];
  assert.ok(
    body.includes('confirmDialog('),
    'sbcRollback n\'appelle pas confirmDialog()'
  );
  assert.ok(
    body.includes('destructive: true') || body.includes('destructive:true'),
    'sbcRollback ne passe pas destructive:true à confirmDialog'
  );
  assert.ok(
    !body.match(/(?<!\w)confirm\s*\(/),
    'sbcRollback contient encore un appel confirm() natif'
  );
});

// ── T03 — sbcMerge est async et appelle confirmDialog ──────────────────────
test('T03 — sbcMerge est async et appelle confirmDialog', () => {
  const mergeMatch = src.match(/async function sbcMerge\b[\s\S]+?^}/m);
  assert.ok(mergeMatch, 'async function sbcMerge introuvable — pas async ou manquante');
  const body = mergeMatch[0];
  assert.ok(
    body.includes('confirmDialog('),
    'sbcMerge n\'appelle pas confirmDialog()'
  );
  assert.ok(
    !body.match(/(?<!\w)confirm\s*\(/),
    'sbcMerge contient encore un appel confirm() natif'
  );
});

// ── T07 — réexécution test WEB-045 T02 (gate non-régression) ───────────────
test('T07 — WEB-045/T02 : 0 confirm() dans chorus-web.js (non-régression)', () => {
  const count = (src.match(/(?<!\w)confirm\s*\(/g) || []).length;
  if (count !== 0)
    throw new Error(`WEB-045/T02 régression — ${count} confirm() présents`);
});

// ── Résumé ─────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(57)}`);
console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
if (failed > 0) process.exit(1);
