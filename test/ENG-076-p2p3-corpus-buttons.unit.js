'use strict';
// test/ENG-076-p2p3-corpus-buttons.unit.js — Tests unitaires ENG-076 P2 + P3
// Usage : node test/ENG-076-p2p3-corpus-buttons.unit.js

const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── ENG-076 P2+P3 : boutons Corpus scoping-split + corpus-directives ──────');

  const corpusJs = readFile('ui/corpus.js');
  const scanJs   = readFile('server/routes/scan.js');

  // ── T05 — P2 : --split présent dans ui/corpus.js ─────────────────────────
  test('T05 — ui/corpus.js contient "--split" (chorus-corpus-scoping --split)', () => {
    assert.ok(corpusJs.includes('--split'),
      '"--split" absent de ui/corpus.js');
  });
  test('T05b — ui/corpus.js contient data-action="scoping-split"', () => {
    assert.ok(corpusJs.includes('data-action="scoping-split"'),
      'data-action="scoping-split" absent de ui/corpus.js');
  });
  test('T05c — ui/corpus.js contient sbcLaunchScopingSplit', () => {
    assert.ok(corpusJs.includes('sbcLaunchScopingSplit'),
      'fonction sbcLaunchScopingSplit absente de ui/corpus.js');
  });
  test('T05d — bouton scoping-split conditionné à scopingConfirmed && !kbModeled', () => {
    assert.ok(corpusJs.includes('scopingConfirmed && !kbModeled'),
      'Condition scopingConfirmed && !kbModeled absente du rendu P2');
  });

  // ── T07 — P3 : corpus-directives présent dans ui/corpus.js ───────────────
  test('T07 — ui/corpus.js contient "corpus-directives"', () => {
    assert.ok(corpusJs.includes('corpus-directives'),
      '"corpus-directives" absent de ui/corpus.js');
  });
  test('T07b — ui/corpus.js contient data-action="corpus-directives"', () => {
    assert.ok(corpusJs.includes('data-action="corpus-directives"'),
      'data-action="corpus-directives" absent de ui/corpus.js');
  });
  test('T07c — ui/corpus.js contient sbcLaunchCorpusDirectives', () => {
    assert.ok(corpusJs.includes('sbcLaunchCorpusDirectives'),
      'fonction sbcLaunchCorpusDirectives absente de ui/corpus.js');
  });
  test('T07d — bouton corpus-directives conditionné à scopingConfirmed && !hasCorpusDirectives', () => {
    assert.ok(corpusJs.includes('scopingConfirmed && !hasCorpusDirectives'),
      'Condition scopingConfirmed && !hasCorpusDirectives absente du rendu P3');
  });

  // ── Vérifications backend (scan.js) ──────────────────────────────────────
  test('T05e — scan.js expose hasScoping dans la réponse corpus/sources', () => {
    assert.ok(scanJs.includes('hasScoping'),
      'hasScoping absent de server/routes/scan.js');
  });
  test('T05f — scan.js expose scopingConfirmed dans la réponse corpus/sources', () => {
    assert.ok(scanJs.includes('scopingConfirmed'),
      'scopingConfirmed absent de server/routes/scan.js');
  });
  test('T07e — scan.js expose hasCorpusDirectives dans la réponse corpus/sources', () => {
    assert.ok(scanJs.includes('hasCorpusDirectives'),
      'hasCorpusDirectives absent de server/routes/scan.js');
  });
  test('T07f — scan.js lit CORPUS-DIRECTIVES.md pour hasCorpusDirectives', () => {
    assert.ok(scanJs.includes('CORPUS-DIRECTIVES.md'),
      'CORPUS-DIRECTIVES.md absent du calcul dans scan.js');
  });

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
