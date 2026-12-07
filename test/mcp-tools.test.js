/**
 * test/mcp-tools.test.js — Tests d'intégration pour server/routes/mcp-tools.js
 *
 * Crée des fixtures temporaires dans /tmp/chorus-test-sandbox, appelle les
 * handlers Express en mode "injection directe" (sans démarrer le serveur HTTP).
 *
 * Lancer : SANDBOXES=/tmp/chorus-test-sandbox node test/mcp-tools.test.js
 */

'use strict';

const fs      = require('fs');
const path    = require('path');
const assert  = require('assert');
const http    = require('http');

// ── Setup : sandbox de test ───────────────────────────────────────────────
const SANDBOXES = '/tmp/chorus-test-sandbox';
process.env.SANDBOXES = SANDBOXES;
process.env.CHORUS_HOME = '/tmp/chorus-test';
process.env.ECA_SERVER_URL = 'http://localhost:7777';
process.env.ECA_REMOTE_PASSWORD = 'test';

const SB_ID   = 'test-sb';
const ENTITY  = 'batiment';
const PROJ_ID = 'project-import-test-001';

const sbPath      = path.join(SANDBOXES, SB_ID);
const workDir     = path.join(sbPath, 'workspace', ENTITY);
const projFile    = path.join(workDir, `${PROJ_ID}.json`);
const thesFile    = path.join(workDir, 'thesaurus.org');

// ── Fixture : projet avec _audit.gaps_comblables_detail ───────────────────
const projectFixture = {
  _import: { source_file: 'test.pdf', date: '2026-12-07' },
  _audit: {
    run:  true,
    date: '2026-12-07',
    gaps_comblables: 2,
    gaps_partiels:   0,
    gaps_absents:    0,
    gaps_mapping:    0,
    patches_applied: 0,
    patch_applied:   false,
    gaps_comblables_detail: [
      { element: 'elem-01', slot: 'surface_m2',    valeur: 150,    justification: 'page 3' },
      { element: 'elem-02', slot: 'nb_etages',     valeur: 2,      justification: 'page 7' },
    ],
  },
  elements: [
    { id: 'elem-01', type_element: 'batiment', surface_m2: null, nb_etages: 2 },
    { id: 'elem-02', type_element: 'batiment', surface_m2: 300,  nb_etages: null },
  ],
};

// ── Fixture : thésaurus avec entrée Pending ───────────────────────────────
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
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}`);
    console.error(`     ${err.message}`);
    failed++;
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}`);
    console.error(`     ${err.message}`);
    failed++;
  }
}

// Mock request / response Express
function mockReq(params = {}, body = {}) {
  return { params, body };
}
function mockRes() {
  const r = { _status: 200, _json: null };
  r.status = (s) => { r._status = s; return r; };
  r.json   = (j) => { r._json = j; return r; };
  return r;
}

// ── Setup des fixtures ────────────────────────────────────────────────────
function setupFixtures() {
  fs.rmSync(SANDBOXES, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(projFile, JSON.stringify(projectFixture, null, 2));
  fs.writeFileSync(thesFile, thesaurusFixture);
  console.log(`📁 Fixtures créées dans ${workDir}`);
}

function teardown() {
  fs.rmSync(SANDBOXES, { recursive: true, force: true });
}

// ── Charger les routes (après avoir positionné SANDBOXES) ─────────────────
// On extrait les handlers directement du router pour les tester sans HTTP
function extractHandlers() {
  // Clear require cache pour relire avec les nouvelles env vars
  delete require.cache[require.resolve('../chorus/fs')];
  delete require.cache[require.resolve('../chorus')];
  delete require.cache[require.resolve('../server/routes/mcp-tools')];

  const router = require('../server/routes/mcp-tools');
  const handlers = {};
  for (const layer of router.stack) {
    if (!layer.route) continue;
    const routePath   = layer.route.path;
    const routeMethod = Object.keys(layer.route.methods)[0]; // 'patch' ou 'post'
    handlers[`${routeMethod}:${routePath}`] = layer.route.stack[0].handle;
  }
  return handlers;
}

// ── TESTS ─────────────────────────────────────────────────────────────────

async function runTests() {
  setupFixtures();

  console.log('\n── Test WEB-035 : patch-comblables ─────────────────────────');
  const handlers = extractHandlers();
  const patchHandler = handlers['patch:/sandboxes/:sbId/projects/:projId/audit/patch-comblables'];

  if (!patchHandler) {
    console.error('❌ Handler patch-comblables introuvable dans le router');
    failed++;
  } else {

    // Test 1 : entityId manquant → 400
    test('400 si entityId manquant', () => {
      const req = mockReq({ sbId: SB_ID, projId: PROJ_ID }, {});
      const res = mockRes();
      patchHandler(req, res);
      assert.strictEqual(res._status, 400, `attendu 400, got ${res._status}`);
      assert.ok(res._json.error, 'doit avoir un champ error');
    });

    // Test 2 : sandbox inexistant → 404
    test('404 si sandbox inexistant', () => {
      const req = mockReq({ sbId: 'inexistant', projId: PROJ_ID }, { entityId: ENTITY });
      const res = mockRes();
      patchHandler(req, res);
      assert.strictEqual(res._status, 404, `attendu 404, got ${res._status}`);
    });

    // Test 3 : WIP lock → 423
    test('423 si .chorus-wip.md présent', () => {
      const wipPath = path.join(sbPath, '.chorus-wip.md');
      fs.writeFileSync(wipPath, '# WIP\n');
      const req = mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY });
      const res = mockRes();
      patchHandler(req, res);
      fs.unlinkSync(wipPath);
      assert.strictEqual(res._status, 423, `attendu 423, got ${res._status}`);
      assert.strictEqual(res._json.error, 'WIP_LOCKED');
    });

    // Test 4 : patch nominal → 200 + 2 patchés
    test('patch nominal : 2 gaps comblables appliqués', () => {
      const req = mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY });
      const res = mockRes();
      patchHandler(req, res);
      assert.strictEqual(res._status, 200, `attendu 200, got ${res._status}: ${JSON.stringify(res._json)}`);
      assert.ok(res._json.ok, 'ok doit être true');
      assert.strictEqual(res._json.patched, 2, `attendu 2 patchés, got ${res._json.patched}`);
    });

    // Test 5 : vérifier que le JSON projet est bien modifié
    test('project JSON effectivement modifié sur disque', () => {
      const data = JSON.parse(fs.readFileSync(projFile, 'utf8'));
      const e01 = data.elements.find(e => e.id === 'elem-01');
      const e02 = data.elements.find(e => e.id === 'elem-02');
      assert.strictEqual(e01.surface_m2, 150, `surface_m2 devrait être 150, got ${e01.surface_m2}`);
      assert.strictEqual(e02.nb_etages,  2,   `nb_etages devrait être 2, got ${e02.nb_etages}`);
      assert.ok(data._audit.patch_applied,     '_audit.patch_applied devrait être true');
      assert.strictEqual(data._audit.patches_applied, 2);
    });

    // Test 6 : re-appel → 0 gaps (gaps_comblables_detail vidé)
    test('re-appel après patch complet → 0 gaps à patcher', () => {
      const req = mockReq({ sbId: SB_ID, projId: PROJ_ID }, { entityId: ENTITY });
      const res = mockRes();
      patchHandler(req, res);
      assert.strictEqual(res._status, 200);
      assert.strictEqual(res._json.patched, 0);
    });
  }

  console.log('\n── Test WEB-035 : guards.js (MCP server) ───────────────────');
  const { checkWipLock, checkWhitelist, atomicWrite } = require('../mcp/guards');

  test('checkWipLock : pass si pas de .chorus-wip.md', () => {
    // Pas d'erreur attendue
    checkWipLock(SB_ID); // devrait passer (pas de wip dans le sandbox test)
  });

  test('checkWipLock : throw WIP_LOCKED si .chorus-wip.md présent', () => {
    const wipPath = path.join(sbPath, '.chorus-wip.md');
    fs.writeFileSync(wipPath, '# WIP\n');
    try {
      let threw = false;
      try { checkWipLock(SB_ID); } catch (e) { threw = true; assert.strictEqual(e.code, 'WIP_LOCKED'); }
      assert.ok(threw, 'devrait lever une erreur WIP_LOCKED');
    } finally {
      fs.unlinkSync(wipPath);
    }
  });

  test('checkWhitelist : accepte workspace/<entity>/thesaurus.org', () => {
    checkWhitelist(`workspace/${ENTITY}/thesaurus.org`);
  });

  test('checkWhitelist : accepte workspace/<entity>/project-import-xxx.json', () => {
    checkWhitelist(`workspace/${ENTITY}/project-import-123456.json`);
  });

  test('checkWhitelist : refuse agent/chorus/agent.org', () => {
    let threw = false;
    try { checkWhitelist('agent/chorus/agent.org'); } catch (e) { threw = true; assert.strictEqual(e.code, 'WHITELIST_VIOLATION'); }
    assert.ok(threw, 'devrait lever WHITELIST_VIOLATION');
  });

  test('checkWhitelist : refuse rules/slug/R01.yml', () => {
    let threw = false;
    try { checkWhitelist('rules/agent/R01-test.yml'); } catch (e) { threw = true; }
    assert.ok(threw, 'devrait lever une erreur sur rules/');
  });

  test('atomicWrite : écrit et renomme proprement', () => {
    const target = path.join(workDir, 'atomic-test.txt');
    atomicWrite(target, 'contenu test atomique');
    assert.ok(fs.existsSync(target), 'fichier doit exister après atomicWrite');
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'contenu test atomique');
    assert.ok(!fs.existsSync(`${target}.mcp.tmp`), 'fichier .tmp ne doit pas subsister');
    fs.unlinkSync(target);
  });

  console.log('\n── Test MCP server : chorus_thesaurus_resolve ──────────────');
  // Tester les fonctions cœur directement (sans zod, sans McpServer)
  const { resolveThesaurus, addThesaurus } = require('../mcp/tools/thesaurus');

  await testAsync('chorus_thesaurus_resolve : term Pending → Confirmed', async () => {
    fs.writeFileSync(thesFile, thesaurusFixture);
    const result = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Surface habitable', decision: 'confirmed',
      alias: 'batiment', source_import: 'import-report-001',
    });
    const parsed = JSON.parse(result.content[0].text);
    assert.ok(parsed.ok, `attendu ok=true, got: ${JSON.stringify(parsed)}`);
    assert.ok(typeof parsed.entries_count === 'number', 'entries_count doit être un nombre');
    const content = fs.readFileSync(thesFile, 'utf8');
    assert.ok(content.includes('Surface habitable'), 'Surface habitable doit être dans Aliases');
    assert.ok(!content.includes('Surface habitable | type_element: batiment | ⚠️'), 'ne doit plus être en Pending');
  });

  await testAsync('chorus_thesaurus_resolve : term inexistant → NOT_FOUND', async () => {
    const result = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'TermeInexistant', decision: 'confirmed', alias: 'batiment',
    });
    const parsed = JSON.parse(result.content[0].text);
    assert.ok(!parsed.ok, 'attendu ok=false');
    assert.strictEqual(parsed.error, 'NOT_FOUND');
  });

  await testAsync('chorus_thesaurus_resolve : out_of_scope → Out-of-scope section', async () => {
    const result = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Nombre d\'étages', decision: 'out_of_scope',
      source_import: 'import-report-001',
    });
    const parsed = JSON.parse(result.content[0].text);
    assert.ok(parsed.ok, `attendu ok=true, got: ${JSON.stringify(parsed)}`);
    const content = fs.readFileSync(thesFile, 'utf8');
    assert.ok(content.includes("Nombre d'étages"), 'terme doit être dans Out-of-scope');
  });

  await testAsync('chorus_thesaurus_add : ajoute alias direct', async () => {
    const result = await addThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Hauteur sous plafond', alias: 'batiment', level: 2,
    });
    const parsed = JSON.parse(result.content[0].text);
    assert.ok(parsed.ok, `attendu ok=true, got: ${JSON.stringify(parsed)}`);
    const content = fs.readFileSync(thesFile, 'utf8');
    assert.ok(content.includes('Hauteur sous plafond'), 'alias doit être dans Aliases');
  });

  await testAsync('chorus_thesaurus_add : doublon → CONFLICT', async () => {
    const result = await addThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Hauteur sous plafond', alias: 'batiment', level: 2,
    });
    const parsed = JSON.parse(result.content[0].text);
    assert.ok(!parsed.ok, 'attendu ok=false');
    assert.strictEqual(parsed.error, 'CONFLICT');
  });

  // ── Résumé ──────────────────────────────────────────────────────────────
  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('❌ Erreur fatale dans les tests :', err);
  process.exit(1);
});
