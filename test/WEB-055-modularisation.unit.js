'use strict';
// test/WEB-055-modularisation.unit.js — Tests unitaires WEB-055
// Usage : node test/WEB-055-modularisation.unit.js

const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const BASE = path.resolve(__dirname, '..');
const MODULES = [
  'ui/data.js', 'ui/auth.js', 'ui/corpus.js', 'ui/navigation.js',
  'ui/pipeline.js', 'ui/project.js', 'ui/renderers.js',
  'ui/terminal.js', 'ui/tests.js', 'ui/thesaurus-panel.js',
];

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

console.log('\n── WEB-055 : Modularisation chorus-web.js ───────────────────');

// ── T01 — chorus-web.js (bootstrap) < 500 lignes ──────────────────────────
test('T01 — chorus-web.js (bootstrap) < 500 lignes', () => {
  const src = fs.readFileSync(path.join(BASE, 'chorus-web.js'), 'utf8');
  const lines = src.split('\n').length;
  assert.ok(lines < 500, `chorus-web.js a ${lines} lignes (max 500)`);
  console.log(`       → ${lines} lignes`);
});

// ── T02 — Chaque module ui/*.js < 2000 lignes ─────────────────────────────
test('T02 — Chaque module ui/*.js < 2000 lignes', () => {
  const oversize = [];
  for (const mod of MODULES) {
    const p = path.join(BASE, mod);
    assert.ok(fs.existsSync(p), `Module manquant : ${mod}`);
    const lines = fs.readFileSync(p, 'utf8').split('\n').length;
    console.log(`       → ${mod}: ${lines} l.`);
    if (lines >= 2000) oversize.push(`${mod}: ${lines} l.`);
  }
  assert.ok(oversize.length === 0,
    `Modules > 2000 lignes : ${oversize.join(', ')}`);
});

// ── T03 — Aucun nom de function dupliqué entre modules ────────────────────
test('T03 — Aucun nom de function dupliqué entre modules', () => {
  // Extraire toutes les déclarations function foo() et const foo = (async)? function?
  const fnRe = /(?:^|\n)(?:async\s+)?function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/g;
  const constFnRe = /(?:^|\n)(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s+)?(?:function|\()/g;

  const seen = {};
  const dups = [];

  for (const mod of MODULES) {
    const src = fs.readFileSync(path.join(BASE, mod), 'utf8');
    const names = new Set();

    let m;
    while ((m = fnRe.exec(src)) !== null) names.add(m[1]);
    fnRe.lastIndex = 0;
    while ((m = constFnRe.exec(src)) !== null) names.add(m[1]);
    constFnRe.lastIndex = 0;

    for (const name of names) {
      if (seen[name] && seen[name] !== mod) {
        dups.push(`${name} (${seen[name]} + ${mod})`);
      } else {
        seen[name] = mod;
      }
    }
  }

  if (dups.length > 0) {
    // Tolérance : noms génériques très courts (ex: init, _)
    const realDups = dups.filter(d => !d.match(/^(_|cb|fn|ok|err|r|d|e) /));
    assert.ok(realDups.length === 0,
      `Fonctions dupliquées entre modules :\n     ${realDups.slice(0, 10).join('\n     ')}`);
  }
});

// ── T07 — Un ticket typique → un seul module à lire ──────────────────────
test('T07 — Un ticket typique → un seul module à lire', () => {
  // Vérification manuelle documentée pour 3 tickets représentatifs
  const checks = [
    // WEB-033 : assistant thésaurus → ui/thesaurus-panel.js
    { ticket: 'WEB-033', fn: 'startThesaurusAssistant', module: 'ui/thesaurus-panel.js' },
    // WEB-052 : task center → ui/terminal.js (inclut task center L5568)
    { ticket: 'WEB-052', fn: 'lvlTermUpdateTaskboard', module: 'ui/terminal.js' },
    // WEB-022 : tests tab → ui/tests.js
    { ticket: 'WEB-022', fn: 'renderTestingTab', module: 'ui/tests.js' },
  ];

  for (const { ticket, fn, module: mod } of checks) {
    const src = fs.readFileSync(path.join(BASE, mod), 'utf8');
    const found = src.includes(fn);
    assert.ok(found, `${ticket}: fonction ${fn} introuvable dans ${mod}`);
    const lines = src.split('\n').length;
    assert.ok(lines < 2000,
      `${ticket}: ${mod} = ${lines} l. — encore trop lourd pour lecture ciblée`);
    console.log(`       → ${ticket}: ${fn} ∈ ${mod} (${lines} l.) ✓`);
  }
});

// ── Résumé ─────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(57)}`);
console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
if (failed > 0) process.exit(1);
