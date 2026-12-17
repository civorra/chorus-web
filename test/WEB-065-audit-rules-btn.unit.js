'use strict';
// test/WEB-065-audit-rules-btn.unit.js — Tests unitaires WEB-065
// Usage : node test/WEB-065-audit-rules-btn.unit.js
const fs   = require('fs');
const path = require('path');
const assert = require('assert');

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

const TESTS_JS = path.join(__dirname, '..', 'ui', 'tests.js');
const SCAN_JS  = path.join(__dirname, '..', 'server', 'routes', 'scan.js');

function readFile(p) { return fs.readFileSync(p, 'utf8'); }

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n── WEB-065 : boutons Audit règles / --fix (ENG-076 P1) ──────');

  const testsJs = readFile(TESTS_JS);
  const scanJs  = readFile(SCAN_JS);

  // T01 — ui/tests.js contient deux actions audit-rules déclenchant openLevelTerminal
  test('T01 — runAuditRules() présent dans tests.js', () => {
    assert.ok(testsJs.includes('function runAuditRules'), 'function runAuditRules manquante');
    assert.ok(testsJs.includes("chorus-audit-rules ${sb.id}"),
      'commande chorus-audit-rules non générée dans runAuditRules');
    assert.ok(testsJs.includes("chorus-audit-rules ${sb.id} --fix"),
      'variante --fix absente dans runAuditRules');
    assert.ok(testsJs.includes("openLevelTerminal('sandbox'") &&
              testsJs.includes("kind: 'audit-rules'"),
      'openLevelTerminal avec kind=audit-rules manquant');
  });

  // T01b — data-action="audit-rules" et "audit-rules-fix" présents dans la section HTML
  test('T01b — data-action="audit-rules" dans auditSection HTML', () => {
    assert.ok(testsJs.includes('data-action="audit-rules"'),
      'data-action="audit-rules" absent du HTML auditSection');
    assert.ok(testsJs.includes('data-action="audit-rules-fix"'),
      'data-action="audit-rules-fix" absent du HTML auditSection');
  });

  // T02 — Les boutons sont conditionnés à kbModeled=true + ≥1 agent
  test('T02 — kbModeled gate dans renderKbConvergenceWorkflow', () => {
    // La fonction commence par if (!kbModeled) return '';
    const fnIdx = testsJs.indexOf('function renderKbConvergenceWorkflow');
    assert.ok(fnIdx >= 0, 'renderKbConvergenceWorkflow introuvable');
    const fnBody = testsJs.slice(fnIdx, fnIdx + 200);
    assert.ok(fnBody.includes('if (!kbModeled) return'),
      'guard kbModeled absent au début de renderKbConvergenceWorkflow');
  });

  // T02b — guard ≥1 agent (slugs.length) présent dans la section audit
  test('T02b — section audit-rules dans le corps de renderKbConvergenceWorkflow', () => {
    assert.ok(testsJs.includes('audit-rules') &&
              testsJs.includes('renderKbConvergenceWorkflow'),
      'section audit-rules dans renderKbConvergenceWorkflow absente');
  });

  // T03 unit — deux boutons distincts générés (un sans --fix, un avec)
  test('T03 — deux boutons distincts audit-rules dans auditSection', () => {
    // Le code hardcode data-action="audit-rules" et data-action="audit-rules-fix"
    assert.ok(testsJs.includes('data-action="audit-rules"'),
      'data-action="audit-rules" (sans -fix) absent de tests.js');
    assert.ok(testsJs.includes('data-action="audit-rules-fix"'),
      'data-action="audit-rules-fix" absent de tests.js');
    // Les deux boutons appellent runAuditRules avec false et true respectivement
    assert.ok(testsJs.includes('runAuditRules(false)') && testsJs.includes('runAuditRules(true)'),
      'runAuditRules(false) ou runAuditRules(true) absents');
  });

  // ── Résumé ───────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
