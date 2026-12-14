'use strict';
// test/WEB-057-module-map.unit.js — Tests unitaires WEB-057
// Usage : node test/WEB-057-module-map.unit.js

const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const BASE = path.resolve(__dirname, '..');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

console.log('\n── WEB-057 : Module map ECA ─────────────────────────────────');

// ── T01 — web/AGENTS.md contient la section "Module map — guide ECA" ───────
test('T01 — AGENTS.md contient la section "Module map — guide ECA (S-006)"', () => {
  const src = fs.readFileSync(path.join(BASE, 'AGENTS.md'), 'utf8');
  assert.ok(src.includes('Module map — guide ECA'),
    'Section "Module map — guide ECA" absente de AGENTS.md');
  // Vérifier quelques modules clés dans le tableau
  const modules = ['ui/data.js', 'ui/terminal.js', 'ui/thesaurus-panel.js',
                   'ui/corpus.js', 'server/services/terminal-service.js'];
  for (const m of modules) {
    assert.ok(src.includes(m), `${m} absent du module map AGENTS.md`);
  }
  console.log(`       → Section + ${modules.length} modules vérifiés ✓`);
});

// ── T02 — agent/kb/components.org contient une entrée par module ui/*.js ───
test('T02 — components.org contient une entrée par module ui/*.js', () => {
  const src = fs.readFileSync(path.join(BASE, 'agent/kb/components.org'), 'utf8');
  const modules = [
    'ui/data.js', 'ui/auth.js', 'ui/corpus.js', 'ui/navigation.js',
    'ui/pipeline.js', 'ui/project.js', 'ui/renderers.js',
    'ui/terminal.js', 'ui/tests.js', 'ui/thesaurus-panel.js',
  ];
  for (const m of modules) {
    assert.ok(src.includes(m), `${m} absent de components.org`);
  }
  // Vérifier la présence du serveur terminal
  assert.ok(src.includes('terminal-service.js'),
    'terminal-service.js absent de components.org');
  console.log(`       → ${modules.length + 1} modules documentés ✓`);
});

// ── T03 — Rétrospectivement : les 5 tickets passés → module < 2000 lignes ──
test('T03 — 5 tickets passés → module cible unique < 2000 lignes', () => {
  const checks = [
    // WEB-033 : thesaurus-panel.js
    { ticket: 'WEB-033', fn: 'startThesaurusAssistant', module: 'ui/thesaurus-panel.js' },
    // WEB-043 : navigation.js (homepage + sandbox view)
    { ticket: 'WEB-043', fn: 'renderGlobalDashboard', module: 'ui/navigation.js' },
    // WEB-050 : dialog.js (ui/ existing)
    { ticket: 'WEB-050', fn: 'confirmDialog', module: 'ui/notifications.js' },
    // WEB-052 : terminal.js (task center)
    { ticket: 'WEB-052', fn: 'lvlTermUpdateTaskboard', module: 'ui/terminal.js' },
    // WEB-022 : tests.js
    { ticket: 'WEB-022', fn: 'renderTestingTab', module: 'ui/tests.js' },
  ];

  for (const { ticket, fn, module: mod } of checks) {
    const src = fs.readFileSync(path.join(BASE, mod), 'utf8');
    assert.ok(src.includes(fn), `${ticket}: ${fn} introuvable dans ${mod}`);
    const lines = src.split('\n').length;
    assert.ok(lines < 2000, `${ticket}: ${mod} = ${lines} l. (> 2000)`);
    console.log(`       → ${ticket}: ${fn} ∈ ${mod} (${lines} l.) ✓`);
  }
});

// ── T04 — Aucune référence à "chorus-web.js" dans le module map (hors bootstrap) ──
test('T04 — Module map AGENTS.md : chorus-web.js signalé comme bootstrap uniquement', () => {
  const src = fs.readFileSync(path.join(BASE, 'AGENTS.md'), 'utf8');
  // chorus-web.js peut apparaître mais doit être clairement marqué comme bootstrap
  assert.ok(src.includes('boot'), `chorus-web.js pas signalé comme bootstrap dans AGENTS.md`);
  // Le module map ne doit pas suggérer de lire chorus-web.js pour de la logique
  const lines = src.split('\n').filter(l => l.includes('chorus-web.js'));
  for (const l of lines) {
    const hasBootIndicator = l.includes('boot') || l.includes('Bootstrap') ||
                              l.includes('12 l') || l.includes('router') || l.includes('12');
    if (!hasBootIndicator) {
      // Tolérance: si la ligne n'est pas dans le tableau de module map, c'est OK
      const inTable = l.trim().startsWith('|');
      if (inTable) {
        assert.ok(hasBootIndicator,
          `chorus-web.js mentionné sans indicateur bootstrap dans le module map :\n     ${l}`);
      }
    }
  }
});

// ── Résumé ─────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(57)}`);
console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
if (failed > 0) process.exit(1);
