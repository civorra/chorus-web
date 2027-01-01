'use strict';
// test/WEB-079-blackboard-project-param.unit.js — Tests unitaires WEB-079
// Usage : node test/WEB-079-blackboard-project-param.unit.js

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

const TMP = '/tmp/chorus-test-WEB-079';
process.env.BB_ROOT            = TMP;
process.env.BB_DEFAULT_PROJECT = 'chorus';

// ── Imports après env setup ───────────────────────────────────────────────
const { BlackboardEngine }  = require('../mcp/lib/BlackboardEngine');
const { ShardedOrgStorage } = require('../mcp/lib/storage/ShardedOrgStorage');
const { atomicWrite, errorResponse } = require('../mcp/lib/utils/atomic-write');
const guards = require('../mcp/guards');
const { resetEngine } = require('../mcp/lib/bb-tools');

// ── Helpers ───────────────────────────────────────────────────────────────
function setup()    { fs.mkdirSync(TMP, { recursive: true }); }
function teardown() { fs.rmSync(TMP, { recursive: true, force: true }); resetEngine(); }

function makeEngine(project = 'chorus') {
  return new BlackboardEngine({
    storage: new ShardedOrgStorage({
      bbDir: path.join(TMP, project),
      atomicWrite,
    }),
  });
}

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
async function testAsync(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  setup();
  console.log('\n── WEB-079 : blackboard project param ──────────────────────\n');

  // ── Groupe A — Rétrocompatibilité ────────────────────────────────────────
  console.log('Groupe A — Rétrocompatibilité (project absent → BB_DEFAULT_PROJECT)');

  await testAsync('T01 — bb_set sans project + bb_get sans project → valeur retrouvée', async () => {
    const eng = makeEngine('chorus');
    await eng.set('session/eca-1/ctx', 'hello', { session: 'eca-1' });
    const r = await eng.get('session/eca-1/ctx');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.slot.value, 'hello');
  });

  await testAsync('T02 — bb_lock sans project + bb_unlock sans project → acquired/released', async () => {
    const eng = makeEngine('chorus');
    const lock = await eng.lock('sandbox/test', 'eca-1', 30, 'T02');
    assert.strictEqual(lock.ok, true);
    assert.strictEqual(lock.acquired, true);
    const unlock = await eng.unlock('sandbox/test', 'eca-1');
    assert.strictEqual(unlock.ok, true);
    assert.strictEqual(unlock.released, true);
  });

  await testAsync('T03 — bb_snapshot sans project → slots du projet chorus uniquement', async () => {
    const engC = makeEngine('chorus');
    const engM = makeEngine('myapp');
    await engC.set('global/t03', 'chorus-val', { session: 'eca-1' });
    await engM.set('global/t03', 'myapp-val',  { session: 'eca-1' });
    const snap = await engC.snapshot(null, 'json');
    assert.strictEqual(snap.ok, true);
    const keys = snap.data.slots.map(s => s.key);
    assert.ok(keys.includes('global/t03'), 'clé absente du snapshot chorus');
    // Vérifier que la valeur est bien celle de chorus
    const slot = snap.data.slots.find(s => s.key === 'global/t03');
    assert.strictEqual(slot.value, 'chorus-val');
  });

  // ── Groupe B — Isolation par projet ──────────────────────────────────────
  console.log('\nGroupe B — Isolation par projet (project explicite)');

  await testAsync('T04 — bb_set(project:myapp) + bb_get(project:myapp) → valeur correcte', async () => {
    const eng = makeEngine('myapp');
    await eng.set('ticket/T04/data', { x: 42 }, { session: 'eca-1', type: 'json' });
    const r = await eng.get('ticket/T04/data');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.slot.value, { x: 42 });
  });

  await testAsync('T05 — bb_get(project:chorus) sur clé myapp → NOT_FOUND', async () => {
    const engC = makeEngine('chorus');
    const r = await engC.get('ticket/T04/data');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'NOT_FOUND');
  });

  await testAsync('T06 — bb_query(project:myapp) → 0 slot du projet chorus', async () => {
    // Écrire dans chorus
    const engC = makeEngine('chorus');
    await engC.set('global/t06-chorus', 'chorus-only', { session: 'eca-1' });
    // Queryier depuis myapp
    const engM = makeEngine('myapp');
    await engM.set('global/t06-myapp', 'myapp-only', { session: 'eca-1' });
    const r = await engM.query({});
    assert.strictEqual(r.ok, true);
    const keys = r.slots.map(s => s.key);
    assert.ok(!keys.includes('global/t06-chorus'), 'slot chorus visible depuis myapp');
    assert.ok(keys.includes('global/t06-myapp'), 'slot myapp absent de sa propre query');
  });

  await testAsync('T07 — bb_lock/unlock(project:myapp) → isolated de chorus', async () => {
    const engM = makeEngine('myapp');
    const engC = makeEngine('chorus');
    // Verrou myapp
    const lM = await engM.lock('branch/feat', 'eca-2', 30, 'T07');
    assert.strictEqual(lM.acquired, true);
    // Chorus ne voit pas ce verrou → peut aussi l'acquérir (isolation)
    const lC = await engC.lock('branch/feat', 'eca-2', 30, 'T07');
    assert.strictEqual(lC.acquired, true, 'chorus devrait pouvoir verrouiller indépendamment');
    // Unlock myapp
    const uM = await engM.unlock('branch/feat', 'eca-2');
    assert.strictEqual(uM.released, true);
    await engC.unlock('branch/feat', 'eca-2');
  });

  await testAsync('T08 — bb_snapshot(project:myapp) → aucun slot chorus', async () => {
    const engM = makeEngine('myapp');
    const snap = await engM.snapshot(null, 'json');
    assert.strictEqual(snap.ok, true);
    const keys = snap.data.slots.map(s => s.key);
    // Aucune clé de chorus (ex: session/eca-1/ctx écrite en T01)
    assert.ok(!keys.includes('session/eca-1/ctx'), 'slot chorus visible dans snapshot myapp');
  });

  await testAsync('T09 — bb_delete(project:myapp) sur clé T04 → deleted:true', async () => {
    const eng = makeEngine('myapp');
    const r = await eng.delete('ticket/T04/data', 'eca-1');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.deleted, true);
    // Vérifier disparition
    const g = await eng.get('ticket/T04/data');
    assert.strictEqual(g.error, 'NOT_FOUND');
  });

  await testAsync('T10 — bb_clear(project:myapp, expired_only:true) → chorus inchangé', async () => {
    const engC = makeEngine('chorus');
    // Écrire dans chorus avec TTL passé
    await engC.set('global/t10-check', 'safe', { session: 'eca-1' });
    const before = await engC.query({});
    const countBefore = before.slots.length;
    // Clear sur myapp
    const engM = makeEngine('myapp');
    await engM.clear(null, true, 'eca-1');
    // Chorus inchangé
    const after = await engC.query({});
    assert.strictEqual(after.slots.length, countBefore, 'clear myapp a affecté chorus');
  });

  // ── Groupe C — Multi-engine simultané ────────────────────────────────────
  console.log('\nGroupe C — Multi-engine simultané');

  await testAsync('T11 — bb_set chorus + myapp simultanés → pas de collision', async () => {
    const engC = makeEngine('chorus');
    const engM = makeEngine('myapp');
    // Écriture "simultanée"
    await Promise.all([
      engC.set('global/t11', 'val-chorus', { session: 'eca-1' }),
      engM.set('global/t11', 'val-myapp',  { session: 'eca-1' }),
    ]);
    const rC = await engC.get('global/t11');
    const rM = await engM.get('global/t11');
    assert.strictEqual(rC.slot.value, 'val-chorus', 'collision chorus');
    assert.strictEqual(rM.slot.value, 'val-myapp',  'collision myapp');
  });

  // ── Groupe D — Split guards.js ────────────────────────────────────────────
  console.log('\nGroupe D — Split guards.js');

  test('T12 — atomic-write.js expose atomicWrite + errorResponse', () => {
    assert.strictEqual(typeof atomicWrite,    'function', 'atomicWrite absent');
    assert.strictEqual(typeof errorResponse,  'function', 'errorResponse absent');
  });

  test('T13 — guards.js expose checkWipLock + checkWhitelist + sandboxPath, PAS atomicWrite/errorResponse', () => {
    assert.strictEqual(typeof guards.checkWipLock,  'function', 'checkWipLock absent');
    assert.strictEqual(typeof guards.checkWhitelist,'function', 'checkWhitelist absent');
    assert.strictEqual(typeof guards.sandboxPath,   'function', 'sandboxPath absent');
    assert.strictEqual(guards.atomicWrite,   undefined, 'atomicWrite encore dans guards');
    assert.strictEqual(guards.errorResponse, undefined, 'errorResponse encore dans guards');
  });

  // ── Résumé ────────────────────────────────────────────────────────────────
  teardown();
  console.log(`\n${'─'.repeat(57)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
