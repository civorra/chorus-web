/**
 * test/mcp-tools.test.js — Tests unitaires WEB-036 (mcp/ container)
 *
 * Couvre : mcp/guards.js + mcp/tools/thesaurus.js + mcp/tools/audit.js
 * Les tests des routes Express (WEB-033 / WEB-035) sont dans leurs propres fichiers :
 *   test/audit-patch.test.js      (feat/WEB-035-patch-audit-no-terminal)
 *   test/thesaurus-assist.test.js (feat/WEB-033-thesaurus-mcp-assist)
 *
 * Lancer : SANDBOXES=/tmp/chorus-test-sandbox node test/mcp-tools.test.js
 */

'use strict';

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

process.env.SANDBOXES  = '/tmp/chorus-test-sandbox';
process.env.CHORUS_HOME = '/tmp/chorus-test';

const SB_ID  = 'test-sb';
const ENTITY = 'batiment';

const sbPath  = path.join(process.env.SANDBOXES, SB_ID);
const workDir = path.join(sbPath, 'workspace', ENTITY);
const thesFile = path.join(workDir, 'thesaurus.org');

const thesaurusFixture = `#+TITLE: Thésaurus test
#+UPDATED: 2026-12-07

* Aliases — type_element
  | Project term | KB type_element | Confidence | Source import | KB hash | Scope |
  |---|---|---|---|---|---|

* Aliases — slot values
  | Project term | KB slot | KB value | Confidence | Source import | KB hash | Scope |
  |---|---|---|---|---|---|---|

* Pending
  | Project term | Proposed mapping | Flag | Source import | Scope |
  |---|---|---|---|---|
  | Surface habitable | type_element: batiment | ⚠️ _a_confirmer | import-report-001 | ${ENTITY} |
  | Nombre d'étages | type_element: batiment | ⚠️ _a_confirmer | import-report-001 | ${ENTITY} |

* Out-of-scope
  | Project term | Note | — | Source import |
  |---|---|---|---|
`;

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
async function testAsync(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

function setup() {
  fs.rmSync(process.env.SANDBOXES, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(thesFile, thesaurusFixture);
  console.log(`📁 Fixtures créées dans ${workDir}`);
}
function teardown() { fs.rmSync(process.env.SANDBOXES, { recursive: true, force: true }); }

// ═══════════════════════════════════════════════════════════════════════════
async function runTests() {
  setup();

  // ── mcp/guards.js ────────────────────────────────────────────────────
  console.log('\n── mcp/guards.js ───────────────────────────────────────────');
  const { checkWipLock, checkWhitelist, atomicWrite } = require('../mcp/guards');

  test('checkWipLock : pass si pas de .chorus-wip.md', () => {
    checkWipLock(SB_ID);
  });

  test('checkWipLock : WIP_LOCKED si .chorus-wip.md présent', () => {
    const wip = path.join(sbPath, '.chorus-wip.md');
    fs.writeFileSync(wip, '# WIP\n');
    let threw = false;
    try { checkWipLock(SB_ID); } catch (e) { threw = true; assert.strictEqual(e.code, 'WIP_LOCKED'); }
    fs.unlinkSync(wip);
    assert.ok(threw, 'doit lever WIP_LOCKED');
  });

  test('checkWhitelist : accepte workspace/<entity>/thesaurus.org', () => {
    checkWhitelist(`workspace/${ENTITY}/thesaurus.org`);
  });

  test('checkWhitelist : accepte workspace/<entity>/project-import-xxx.json', () => {
    checkWhitelist(`workspace/${ENTITY}/project-import-123456.json`);
  });

  test('checkWhitelist : refuse agent/chorus/agent.org', () => {
    let threw = false;
    try { checkWhitelist('agent/chorus/agent.org'); }
    catch (e) { threw = true; assert.strictEqual(e.code, 'WHITELIST_VIOLATION'); }
    assert.ok(threw);
  });

  test('checkWhitelist : refuse rules/slug/R01.yml', () => {
    let threw = false;
    try { checkWhitelist('rules/agent/R01-test.yml'); } catch { threw = true; }
    assert.ok(threw);
  });

  test('atomicWrite : écrit et renomme proprement', () => {
    const target = path.join(workDir, 'atomic-test.txt');
    atomicWrite(target, 'contenu test atomique');
    assert.ok(fs.existsSync(target));
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'contenu test atomique');
    assert.ok(!fs.existsSync(`${target}.mcp.tmp`));
    fs.unlinkSync(target);
  });

  // ── mcp/tools/thesaurus.js ───────────────────────────────────────────
  console.log('\n── mcp/tools/thesaurus.js ──────────────────────────────────');
  const { resolveThesaurus, addThesaurus } = require('../mcp/tools/thesaurus');

  await testAsync('resolveThesaurus : Pending → Confirmed', async () => {
    fs.writeFileSync(thesFile, thesaurusFixture);
    const r = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY, term: 'Surface habitable',
      decision: 'confirmed', alias: 'batiment', source_import: 'import-report-001',
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    assert.ok(typeof p.entries_count === 'number');
    const c = fs.readFileSync(thesFile, 'utf8');
    assert.ok(c.includes('Surface habitable'));
    assert.ok(!c.match(/Surface habitable.*⚠️/));
  });

  await testAsync('resolveThesaurus : terme inexistant → NOT_FOUND', async () => {
    const r = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY, term: 'TermeInexistant',
      decision: 'confirmed', alias: 'batiment',
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'NOT_FOUND');
  });

  await testAsync("resolveThesaurus : out_of_scope → Out-of-scope section", async () => {
    const r = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY, term: "Nombre d'étages",
      decision: 'out_of_scope', source_import: 'import-report-001',
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    const c = fs.readFileSync(thesFile, 'utf8');
    assert.ok(c.includes("Nombre d'étages"));
  });

  await testAsync('addThesaurus : ajoute alias direct en Confirmed', async () => {
    const r = await addThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Hauteur sous plafond', alias: 'batiment', level: 2,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    assert.ok(fs.readFileSync(thesFile, 'utf8').includes('Hauteur sous plafond'));
  });

  await testAsync('addThesaurus : doublon → CONFLICT', async () => {
    const r = await addThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Hauteur sous plafond', alias: 'batiment', level: 2,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'CONFLICT');
  });

  // ── mcp/tools/audit.js ───────────────────────────────────────────────
  console.log('\n── mcp/tools/audit.js ──────────────────────────────────────');
  const { patchAudit } = require('../mcp/tools/audit');

  // Créer un project-import JSON de test
  const projId   = 'project-import-test-001';
  const projFile = path.join(workDir, `${projId}.json`);
  const auditFixture = {
    _audit: {
      run: true, date: '2026-12-07', gaps_comblables: 1,
      gaps: [{
        id: 'gap-001', element_id: 'elem-01', field: 'surface_m2',
        classification: 'comblable', suggested_value: 150, gap_status: 'pending',
      }],
    },
    elements: [{ id: 'elem-01', type_element: 'batiment', surface_m2: null }],
  };
  fs.writeFileSync(projFile, JSON.stringify(auditFixture, null, 2));

  await testAsync('patchAudit : patch gap comblable via gap_id', async () => {
    const r = await patchAudit({
      sandbox: SB_ID, project_file: `${projId}.json`,
      gap_id: 'gap-001', value: 150,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    assert.strictEqual(p.field_patched, 'elem-01.surface_m2');
    assert.strictEqual(p.gap_status, 'resolved');
    const data = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    assert.strictEqual(data.elements[0].surface_m2, 150);
    assert.strictEqual(data._audit.gaps[0].gap_status, 'resolved');
  });

  await testAsync('patchAudit : gap déjà résolu → CONFLICT', async () => {
    const r = await patchAudit({
      sandbox: SB_ID, project_file: `${projId}.json`,
      gap_id: 'gap-001', value: 999,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'CONFLICT');
  });

  await testAsync('patchAudit : gap_id inexistant → NOT_FOUND', async () => {
    const r = await patchAudit({
      sandbox: SB_ID, project_file: `${projId}.json`,
      gap_id: 'gap-inexistant', value: 0,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'NOT_FOUND');
  });

  // ── mcp/tools/thesaurus.js — lookup ─────────────────────────────────
  console.log('\n── chorus_thesaurus_lookup ─────────────────────────────────');
  const { lookupThesaurus } = require('../mcp/tools/thesaurus');

  await testAsync('lookup : terme Confirmed → {found:true, section:confirmed}', async () => {
    // Surface habitable a été confirmée plus haut
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: ENTITY, term: 'Surface habitable' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.found, JSON.stringify(p));
    assert.strictEqual(p.section, 'confirmed');
    assert.ok(p.alias);
  });

  await testAsync('lookup : terme Pending → {found:true, section:pending}', async () => {
    fs.writeFileSync(thesFile, thesaurusFixture); // reset
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: ENTITY, term: 'Surface habitable' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.found);
    assert.strictEqual(p.section, 'pending');
  });

  await testAsync('lookup : terme absent → {found:false}', async () => {
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: ENTITY, term: 'TermeInexistant' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.found);
  });

  await testAsync('lookup : thésaurus absent → {found:false, reason}', async () => {
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: 'entity-inexistante', term: 'X' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.found);
    assert.ok(p.reason);
  });

  // ── mcp/tools/registry.js ────────────────────────────────────────────
  console.log('\n── chorus_slot_registry ────────────────────────────────────');
  const { slotRegistry } = require('../mcp/tools/registry');

  const agentDir  = path.join(sbPath, 'agent', 'chorus');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'agent-test.org'), `#+TITLE: Agent test
* Frame catalogue

** batiment
   Slots d'entrée   : [surface_m2, nb_etages]
   Slots calculés   : [conforme_surface]

** escalier
   Slots d'entrée   : [largeur_cm, nb_marches]
   Slots calculés   : [conforme_escalier]
`);

  await testAsync('slot_registry : retourne agents + type_elements + slots', async () => {
    const r = await slotRegistry({ sandbox: SB_ID });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.agents.includes('agent-test'), JSON.stringify(p.agents));
    assert.ok(p.type_elements.includes('batiment'));
    assert.ok(p.type_elements.includes('escalier'));
    assert.ok(p.slots_by_agent['agent-test'].slots.includes('surface_m2'));
  });

  await testAsync('slot_registry : sandbox sans agent/chorus/ → agents:[]', async () => {
    const r = await slotRegistry({ sandbox: 'sandbox-inexistant' });
    const p = JSON.parse(r.content[0].text);
    assert.deepStrictEqual(p.agents, []);
    assert.ok(p.reason);
  });

  // ── Résumé ───────────────────────────────────────────────────────────
  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('❌ Erreur fatale :', err.message);
  process.exit(1);
});
