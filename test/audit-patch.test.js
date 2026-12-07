/**
 * test/audit-patch.test.js — Tests d'intégration WEB-035
 *
 * Couvre : server/routes/audit-patch.js (PATCH patch-comblables)
 *
 * Lancer : SANDBOXES=/tmp/chorus-test-wb035 node test/audit-patch.test.js
 */

'use strict';

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

process.env.SANDBOXES   = '/tmp/chorus-test-wb035';
process.env.CHORUS_HOME = '/tmp/chorus-test';

const SB_ID   = 'test-sb';
const ENTITY  = 'batiment';
const PROJ_ID = 'project-import-test-wb035';

const sbPath   = path.join(process.env.SANDBOXES, SB_ID);
const workDir  = path.join(sbPath, 'workspace', ENTITY);
const projFile = path.join(workDir, `${PROJ_ID}.json`);

const projectFixture = () => ({
  _import: { source_file: 'test.pdf', date: '2026-12-07' },
  _audit: {
    run: true, date: '2026-12-07',
    gaps_comblables: 2, patches_applied: 0, patch_applied: false,
    gaps_comblables_detail: [
      { element: 'elem-01', slot: 'surface_m2', valeur: 150, justification: 'page 3' },
      { element: 'elem-02', slot: 'nb_etages',  valeur: 2,   justification: 'page 7' },
    ],
  },
  elements: [
    { id: 'elem-01', type_element: 'batiment', surface_m2: null, nb_etages: 2  },
    { id: 'elem-02', type_element: 'batiment', surface_m2: 300,  nb_etages: null },
  ],
});

// ── Helpers ──────────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

function setup() {
  fs.rmSync(process.env.SANDBOXES, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(projFile, JSON.stringify(projectFixture(), null, 2));
  console.log(`📁 Fixtures créées dans ${workDir}`);
}
function teardown() { fs.rmSync(process.env.SANDBOXES, { recursive: true, force: true }); }

function mockReq(params = {}, body = {}) { return { params, body }; }
function mockRes() {
  const r = { _status: 200, _json: null };
  r.status = s => { r._status = s; return r; };
  r.json   = j => { r._json  = j; return r; };
  return r;
}

function getHandler() {
  // Clear cache pour relire avec les nouvelles env vars
  Object.keys(require.cache)
    .filter(k => k.includes('chorus/') || k.includes('routes/audit-patch'))
    .forEach(k => delete require.cache[k]);
  const router = require('../server/routes/audit-patch');
  for (const layer of router.stack) {
    if (layer.route?.methods?.patch) return layer.route.stack[0].handle;
  }
  throw new Error('Handler PATCH patch-comblables introuvable');
}

// ── Tests ────────────────────────────────────────────────────────────────────
function runTests() {
  setup();
  const h = getHandler();
  console.log('\n── PATCH audit/patch-comblables ────────────────────────────');

  test('400 si entityId manquant', () => {
    const res = mockRes();
    h(mockReq({ sbId: SB_ID, projId: PROJ_ID }, {}), res);
    assert.strictEqual(res._status, 400);
  });

  test('404 si sandbox inexistant', () => {
    const res = mockRes();
    h(mockReq({ sbId: 'inexistant', projId: PROJ_ID }, { entityId: ENTITY }), res);
    assert.strictEqual(res._status, 404);
  });

  test('423 WIP_LOCKED si .chorus-wip.md présent', () => {
    const wip = path.join(sbPath, '.chorus-wip.md');
    fs.writeFileSync(wip, '# WIP\n');
    const res = mockRes();
    h(mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY }), res);
    fs.unlinkSync(wip);
    assert.strictEqual(res._status, 423);
    assert.strictEqual(res._json.error, 'WIP_LOCKED');
  });

  test('200 : patch nominal — 2 gaps appliqués', () => {
    const res = mockRes();
    h(mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._json));
    assert.ok(res._json.ok);
    assert.strictEqual(res._json.patched, 2);
  });

  test('JSON projet effectivement modifié sur disque', () => {
    const data = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    assert.strictEqual(data.elements.find(e => e.id === 'elem-01').surface_m2, 150);
    assert.strictEqual(data.elements.find(e => e.id === 'elem-02').nb_etages,  2);
    assert.ok(data._audit.patch_applied);
    assert.strictEqual(data._audit.patches_applied, 2);
  });

  test('gaps_comblables_detail vidé après patch complet', () => {
    const data = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    assert.deepStrictEqual(data._audit.gaps_comblables_detail, []);
  });

  test('re-appel idempotent → patched=0', () => {
    const res = mockRes();
    h(mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY }), res);
    assert.strictEqual(res._status, 200);
    assert.strictEqual(res._json.patched, 0);
  });

  test('400 si _audit absent', () => {
    fs.writeFileSync(projFile, JSON.stringify({ elements: [] }, null, 2));
    const res = mockRes();
    h(mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY }), res);
    assert.strictEqual(res._status, 400);
    fs.writeFileSync(projFile, JSON.stringify(projectFixture(), null, 2));
  });

  test('422 NO_DETAIL si gaps_comblables>0 mais detail vide (skill ancien)', () => {
    // Simule un _audit écrit par une version ancienne sans gaps_comblables_detail
    const ancient = {
      _audit: { run: true, gaps_comblables: 3, patches_applied: 0, patch_applied: false,
                gaps_comblables_detail: [] },
      elements: [{ id: 'e1', type_element: 'batiment' }],
    };
    fs.writeFileSync(projFile, JSON.stringify(ancient, null, 2));
    const res = mockRes();
    h(mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY }), res);
    assert.strictEqual(res._status, 422);
    assert.strictEqual(res._json.error, 'NO_DETAIL');
    fs.writeFileSync(projFile, JSON.stringify(projectFixture(), null, 2));
  });

  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

runTests();
