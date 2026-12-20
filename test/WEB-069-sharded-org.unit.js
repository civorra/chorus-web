'use strict';
/**
 * test/WEB-069-sharded-org.unit.js — Tests unitaires ShardedOrgStorage (T15–T20)
 *
 * Usage : node test/WEB-069-sharded-org.unit.js
 *
 * Tests Couche 2 (ShardedOrgStorage) avec filesystem réel dans /tmp/.
 * Exécution séquentielle : chaque test attend la fin du précédent.
 */

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');
const { ShardedOrgStorage } = require('../mcp/lib/storage/ShardedOrgStorage');

// ── Fixtures ───────────────────────────────────────────────────────────────

const TMP = '/tmp/chorus-test-WEB-069-org';

function setup() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
}
function teardown() {
  fs.rmSync(TMP, { recursive: true, force: true });
}

/** atomicWrite minimal pour les tests */
function atomicWrite(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.test.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function makeStorage(subDir = 'chorus') {
  const bbDir = path.join(TMP, subDir);
  return new ShardedOrgStorage({ bbDir, atomicWrite });
}

let passed = 0;
let failed = 0;

/** Exécute un test de façon séquentielle et isolée (setup/teardown autour) */
async function test(label, fn) {
  setup();
  try {
    await fn();
    console.log(`  ✅ ${label}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${label}\n     ${err.message}`);
    if (process.env.BB_TEST_DEBUG) console.error(err.stack);
    failed++;
  } finally {
    teardown();
  }
}

async function run() {
  console.log('\n── WEB-069 — ShardedOrgStorage unit tests (T15–T20) ──\n');

  // ── T15 ─ round-trip valeur JSON ────────────────────────────────────────
  await test('T15 — setSlot puis getSlot : valeur JSON structurée préservée (round-trip)', async () => {
    const s   = makeStorage();
    const val = { current: 2, status: 'implementation', nested: { x: [1, 2, 3] } };

    await s.setSlot('ticket/ENG-112/phase', {
      value: val, type: 'json', session: 'eca-1',
      created_at: '2026-12-20T14:00:00Z', updated_at: '2026-12-20T14:00:00Z',
      ttl: null, version: 1, tags: ['sandbox:05-building'], note: null,
    });

    const got = await s.getSlot('ticket/ENG-112/phase');
    assert.ok(got,                                   'slot doit exister');
    assert.deepStrictEqual(got.value, val,            'value JSON doit être préservée');
    assert.strictEqual(got.type,    'json',           'type doit être json');
    assert.strictEqual(got.version, 1,               'version doit être 1');
    assert.deepStrictEqual(got.tags, ['sandbox:05-building'], 'tags doivent être préservés');
  });

  // ── T16 ─ round-trip valeur narrative (type decision) ──────────────────
  await test('T16 — setSlot type decision : valeur texte org préservée (round-trip)', async () => {
    const s   = makeStorage();
    const val = '--eca-vision devient le mode par défaut après merge ENG-112.\nImpact : chorus-pdf.md · WEB-068';

    await s.setSlot('global/decision/pdf-mode', {
      value: val, type: 'decision', session: 'eca-1',
      created_at: '2026-12-20T14:30:00Z', updated_at: '2026-12-20T14:30:00Z',
      ttl: null, version: 1, tags: ['story:S-010', 'architecture'], note: 'Décision clé',
    });

    const got = await s.getSlot('global/decision/pdf-mode');
    assert.ok(got,                              'slot doit exister');
    assert.strictEqual(got.type, 'decision',   'type doit être decision');
    assert.ok(got.value.includes('--eca-vision'),   'valeur doit contenir --eca-vision');
    assert.ok(got.value.includes('chorus-pdf.md'), 'valeur doit contenir chorus-pdf.md');
    assert.strictEqual(got.note, 'Décision clé',   'note doit être préservée');
    assert.ok((got.tags || []).includes('story:S-010'),    'tag story:S-010 doit être présent');
    assert.ok((got.tags || []).includes('architecture'),   'tag architecture doit être présent');
  });

  // ── T17 ─ _shardPath : ticket ────────────────────────────────────────────
  await test('T17 — _shardPath("ticket/ENG-112/phase") → bb/ticket/ENG-112.org', () => {
    const s    = makeStorage();
    const got  = s._shardPath('ticket/ENG-112/phase');
    const want = path.join(TMP, 'chorus', 'ticket', 'ENG-112.org');
    assert.strictEqual(got, want, `attendu: ${want}\nobtenu: ${got}`);
  });

  // ── T18 ─ _shardPath : global ────────────────────────────────────────────
  await test('T18 — _shardPath("global/decision/x") → bb/global.org', () => {
    const s    = makeStorage();
    const got  = s._shardPath('global/decision/x');
    const want = path.join(TMP, 'chorus', 'global.org');
    assert.strictEqual(got, want, `attendu: ${want}\nobtenu: ${got}`);
  });

  // ── T19 ─ shard absent → bootstrap + fichier créé ──────────────────────
  await test('T19 — shard absent → bootstrap automatique + slot écrit et lisible', async () => {
    const s = makeStorage();
    // Le répertoire bbDir n'existe pas encore
    assert.ok(!fs.existsSync(path.join(TMP, 'chorus')),
      'bbDir ne doit pas encore exister avant le premier write');

    await s.setSlot('sandbox/05-building/sp', {
      value: 'SP1', type: 'string', session: 'eca-1',
      created_at: '2026-12-20T14:00:00Z', updated_at: '2026-12-20T14:00:00Z',
      ttl: null, version: 1, tags: [], note: null,
    });

    const shardFile = path.join(TMP, 'chorus', 'sandbox', '05-building.org');
    assert.ok(fs.existsSync(shardFile), 'fichier shard doit avoir été créé');

    const got = await s.getSlot('sandbox/05-building/sp');
    assert.ok(got,                     'slot doit être récupérable après bootstrap');
    assert.strictEqual(got.value, 'SP1', 'valeur doit être SP1');
    assert.strictEqual(got.session, 'eca-1', 'session doit être eca-1');
  });

  // ── T20 ─ isolation par projet ──────────────────────────────────────────
  await test('T20 — deux projets → bbDir distincts → zéro interférence', async () => {
    const chorus  = makeStorage('chorus');
    const clientX = makeStorage('client-x');

    await chorus.setSlot('global/active_story', {
      value: 'S-011', type: 'string', session: 'eca-1',
      created_at: '2026-12-20T14:00:00Z', updated_at: '2026-12-20T14:00:00Z',
      ttl: null, version: 1, tags: [], note: null,
    });
    await clientX.setSlot('global/active_story', {
      value: 'CLIENT-STORY-1', type: 'string', session: 'agent-1',
      created_at: '2026-12-20T14:00:00Z', updated_at: '2026-12-20T14:00:00Z',
      ttl: null, version: 1, tags: [], note: null,
    });

    const fromChorus  = await chorus.getSlot('global/active_story');
    const fromClientX = await clientX.getSlot('global/active_story');

    assert.ok(fromChorus,  'chorus doit avoir un slot');
    assert.ok(fromClientX, 'client-x doit avoir un slot');
    assert.strictEqual(fromChorus.value,  'S-011',          'chorus doit avoir S-011');
    assert.strictEqual(fromClientX.value, 'CLIENT-STORY-1', 'client-x doit avoir CLIENT-STORY-1');

    // Fichiers distincts sur disque
    const chorusFile  = path.join(TMP, 'chorus',   'global.org');
    const clientXFile = path.join(TMP, 'client-x', 'global.org');
    assert.ok(fs.existsSync(chorusFile),  'fichier chorus/global.org doit exister');
    assert.ok(fs.existsSync(clientXFile), 'fichier client-x/global.org doit exister');

    // Pas de fuite cross-projet
    const chorusSlots  = await chorus.querySlots({});
    const clientXSlots = await clientX.querySlots({});
    assert.ok(chorusSlots.every( s => s.value !== 'CLIENT-STORY-1'),
      'chorus ne doit pas voir les slots de client-x');
    assert.ok(clientXSlots.every(s => s.value !== 'S-011'),
      'client-x ne doit pas voir les slots de chorus');
  });

  // ── Résultat ────────────────────────────────────────────────────────────
  console.log(`\n── Résultat : ${passed} ✅  ${failed} ❌  (${passed + failed} tests) ──\n`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('FATAL:', err.stack); process.exit(1); });
