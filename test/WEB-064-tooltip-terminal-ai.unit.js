'use strict';
// test/WEB-064-tooltip-terminal-ai.unit.js — Tests unitaires WEB-064
// Usage : node test/WEB-064-tooltip-terminal-ai.unit.js
const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const FILES = {
  html:  path.join(REPO, 'chorus-web.html'),
  nav:   path.join(REPO, 'ui', 'navigation.js'),
  proj:  path.join(REPO, 'ui', 'project.js'),
  rend:  path.join(REPO, 'ui', 'renderers.js'),
};

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

function countOld(content) {
  const needle = 'title="Terminal ECA';
  let n = 0, pos = 0;
  while ((pos = content.indexOf(needle, pos)) !== -1) { n++; pos += needle.length; }
  return n;
}
function countNew(content) {
  const needle = 'title="Terminal AI';
  let n = 0, pos = 0;
  while ((pos = content.indexOf(needle, pos)) !== -1) { n++; pos += needle.length; }
  return n;
}

async function run() {
  console.log('\n── WEB-064 : tooltips «Terminal ECA» → «Terminal AI» ───────────────────');

  const html = fs.readFileSync(FILES.html, 'utf8');
  const nav  = fs.readFileSync(FILES.nav,  'utf8');
  const proj = fs.readFileSync(FILES.proj, 'utf8');
  const rend = fs.readFileSync(FILES.rend, 'utf8');

  // T01 — 0 title="Terminal ECA" dans chorus-web.html
  test('T01 — 0 tooltip «Terminal ECA» dans chorus-web.html', () => {
    assert.strictEqual(countOld(html), 0, `Trouvé ${countOld(html)} occurrence(s)`);
  });

  // T02 — 0 title="Terminal ECA" dans ui/navigation.js
  test('T02 — 0 tooltip «Terminal ECA» dans ui/navigation.js', () => {
    assert.strictEqual(countOld(nav), 0, `Trouvé ${countOld(nav)} occurrence(s)`);
  });

  // T03 — 0 title="Terminal ECA" dans ui/project.js
  test('T03 — 0 tooltip «Terminal ECA» dans ui/project.js', () => {
    assert.strictEqual(countOld(proj), 0, `Trouvé ${countOld(proj)} occurrence(s)`);
  });

  // T04 — 0 title="Terminal ECA" dans ui/renderers.js
  test('T04 — 0 tooltip «Terminal ECA» dans ui/renderers.js', () => {
    assert.strictEqual(countOld(rend), 0, `Trouvé ${countOld(rend)} occurrence(s)`);
  });

  // T05 — présence de title="Terminal AI" dans chacun des 4 fichiers (≥1)
  test('T05 — title="Terminal AI" présent dans les 4 fichiers', () => {
    assert.ok(countNew(html) >= 1, `chorus-web.html : ${countNew(html)} occurrences`);
    assert.ok(countNew(nav)  >= 1, `navigation.js : ${countNew(nav)} occurrences`);
    assert.ok(countNew(proj) >= 1, `project.js : ${countNew(proj)} occurrences`);
    assert.ok(countNew(rend) >= 1, `renderers.js : ${countNew(rend)} occurrences`);
  });

  // T05b — comptage total : 11 remplacements (2+3+3+3)
  test('T05b — total 11 tooltips «Terminal AI» remplacés', () => {
    const total = countNew(html) + countNew(nav) + countNew(proj) + countNew(rend);
    assert.strictEqual(total, 11, `Total trouvé : ${total} (attendu 11)`);
  });

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
