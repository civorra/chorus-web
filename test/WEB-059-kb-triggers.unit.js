'use strict';
// test/WEB-059-kb-triggers.unit.js — Tests unitaires WEB-059
// Usage : node test/WEB-059-kb-triggers.unit.js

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
  console.log('\n── WEB-059 : KB webapp — triggers formels de lecture ─────────────────────');

  const components   = readFile('agent/kb/components.org');
  const agents       = readFile('AGENTS.md');
  const webtest      = readFile('agent/skills/web-test.md');
  const architecture = readFile('agent/kb/architecture.org');
  const pitfalls     = readFile('agent/kb/pitfalls.org');

  // T01 — components.org contient ui/terminal.js et terminal-service.js
  test('T01 — components.org contient ui/terminal.js', () => {
    assert.ok(components.includes('ui/terminal.js'),
      'ui/terminal.js absent de components.org');
  });
  test('T01b — components.org contient terminal-service.js', () => {
    assert.ok(components.includes('terminal-service.js'),
      'terminal-service.js absent de components.org');
  });

  // T02 — AGENTS.md contient un tableau de triggers KB formels (≥4 lignes avec components.org)
  test('T02 — AGENTS.md contient triggers KB formels avec components.org', () => {
    const occurrences = (agents.match(/components\.org/g) || []).length;
    assert.ok(occurrences >= 4,
      `Trop peu de références à components.org dans AGENTS.md (${occurrences} < 4)`);
  });
  test('T02b — AGENTS.md contient une section "KB webapp — triggers de lecture formels"', () => {
    assert.ok(agents.includes('KB webapp — triggers de lecture formels'),
      'Section triggers KB formels absente de AGENTS.md');
  });

  // T03 — web-test.md contient une Phase 0 de lecture KB avec components.org
  test('T03 — web-test.md contient "Phase 0"', () => {
    assert.ok(webtest.includes('Phase 0'),
      '"Phase 0" absent de web-test.md');
  });
  test('T03b — web-test.md contient "components.org"', () => {
    assert.ok(webtest.includes('components.org'),
      '"components.org" absent de web-test.md');
  });

  // T04 — AGENTS.md contient une update matrix par type de changement (≥4 lignes)
  test('T04 — AGENTS.md contient une update matrix (section KB ↔ source sync)', () => {
    assert.ok(agents.includes('update matrix') || agents.includes('Update matrix') ||
              agents.includes('KB webapp ↔ source sync'),
      'Section update matrix absente de AGENTS.md');
    // vérifier ≥4 entrées dans la matrix
    const rows = (agents.match(/components\.org|pitfalls\.org|architecture\.org/g) || []).length;
    assert.ok(rows >= 4,
      `Update matrix trop courte (${rows} entrées < 4)`);
  });

  // T05 — Les 3 fichiers KB contiennent #+LAST_COMMIT:
  test('T05 — components.org contient #+LAST_COMMIT:', () => {
    assert.ok(components.includes('#+LAST_COMMIT:'),
      '#+LAST_COMMIT: absent de components.org');
  });
  test('T05b — architecture.org contient #+LAST_COMMIT:', () => {
    assert.ok(architecture.includes('#+LAST_COMMIT:'),
      '#+LAST_COMMIT: absent de architecture.org');
  });
  test('T05c — pitfalls.org contient #+LAST_COMMIT:', () => {
    assert.ok(pitfalls.includes('#+LAST_COMMIT:'),
      '#+LAST_COMMIT: absent de pitfalls.org');
  });

  // T06 — AGENTS.md documente la convention #+LAST_COMMIT:
  test('T06 — AGENTS.md documente la convention #+LAST_COMMIT:', () => {
    assert.ok(agents.includes('LAST_COMMIT'),
      'Convention LAST_COMMIT non documentée dans AGENTS.md');
  });
  test('T06b — AGENTS.md contient une commande git de vérification du drift', () => {
    assert.ok(agents.includes('git log'),
      'Commande git log absente de AGENTS.md (vérification drift)');
  });

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
