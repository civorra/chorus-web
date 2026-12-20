'use strict';
/**
 * test/WEB-069-blackboard.unit.js — Tests unitaires BlackboardEngine (T01–T14)
 *
 * Usage : node test/WEB-069-blackboard.unit.js
 *
 * Tests Couche 1 (BlackboardEngine) avec MockStorage en mémoire.
 * Zéro dépendance MCP, zéro fichier, zéro réseau.
 *
 * Référence : $WIP/webapp/WEB-069.org § Acceptance tests
 */

const assert = require('assert');
const { BlackboardEngine } = require('../mcp/lib/BlackboardEngine');

// ── MockStorage — IStorage en mémoire ─────────────────────────────────────

class MockStorage {
  constructor() {
    this._slots   = new Map();   // key → SlotObject
    this._locks   = new Map();   // resource → LockObject
    this._history = [];
  }

  async getSlot(key) {
    const s = this._slots.get(key);
    return s ? { ...s } : null;
  }

  async setSlot(key, slot) {
    const prev = this._slots.get(key) || null;
    this._slots.set(key, { ...slot });
    return { prev };
  }

  async querySlots(filters = {}) {
    let slots = [...this._slots.entries()].map(([key, slot]) => ({ key, ...slot }));

    if (filters.namespace)
      slots = slots.filter(s => s.key.startsWith(filters.namespace));

    if (filters.session)
      slots = slots.filter(s => s.session === filters.session);

    if (Array.isArray(filters.tags) && filters.tags.length > 0)
      slots = slots.filter(s =>
        filters.tags.every(tag => (s.tags || []).includes(tag))
      );

    if (filters.type)
      slots = slots.filter(s => s.type === filters.type);

    if (!filters.include_expired) {
      const now = new Date();
      slots = slots.filter(s => !s.ttl || new Date(s.ttl) >= now);
    }

    slots.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    if (filters.limit) slots = slots.slice(0, filters.limit);
    return slots;
  }

  async deleteSlot(key) {
    this._slots.delete(key);
  }

  async acquireLock(resource, session, ttlMinutes, reason) {
    const existing = this._locks.get(resource);
    if (existing) {
      return {
        acquired:    false,
        resource,
        locked_by:   existing.session,
        acquired_at: existing.acquired_at,
        expires_at:  existing.expires_at,
        reason:      existing.reason,
      };
    }
    const now       = new Date();
    const expires_at = new Date(now.getTime() + ttlMinutes * 60_000).toISOString();
    const lock = { session, reason, acquired_at: now.toISOString(), expires_at };
    this._locks.set(resource, lock);
    return { acquired: true, resource, session, acquired_at: lock.acquired_at, expires_at };
  }

  async releaseLock(resource, session) {
    const existing = this._locks.get(resource);
    if (!existing) return { released: false, error: 'NOT_LOCKED' };
    if (existing.session !== session) {
      return { released: false, error: 'WRONG_SESSION',
        message: `Lock owned by ${existing.session}` };
    }
    this._locks.delete(resource);
    return { released: true, resource };
  }

  async expireLocksNow() {
    const now = new Date();
    for (const [resource, lock] of this._locks.entries()) {
      if (new Date(lock.expires_at) < now) this._locks.delete(resource);
    }
  }

  async getSnapshot(namespace) {
    let slots = [...this._slots.entries()].map(([key, s]) => ({ key, ...s }));
    if (namespace) slots = slots.filter(s => s.key.startsWith(namespace));
    const locks   = [...this._locks.entries()].map(([r, l]) => ({ resource: r, ...l }));
    return { slots, locks, history: [...this._history] };
  }

  async clearSlots(namespace, expiredOnly) {
    const now     = new Date();
    const deleted = [];
    for (const [key, slot] of this._slots.entries()) {
      if (namespace && !key.startsWith(namespace)) continue;
      if (expiredOnly && (!slot.ttl || new Date(slot.ttl) >= now)) continue;
      this._slots.delete(key);
      deleted.push(key);
    }
    return { deleted_count: deleted.length, keys_deleted: deleted };
  }

  async appendHistory(entry, historySize) {
    this._history.push(entry);
    if (this._history.length > historySize) this._history.shift();
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function makeEngine(opts = {}) {
  return new BlackboardEngine({ storage: new MockStorage(), ...opts });
}

let passed = 0;
let failed = 0;

function test(label, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      r.then(() => { console.log(`  ✅ ${label}`); passed++; })
       .catch(err => { console.error(`  ❌ ${label}\n     ${err.message}`); failed++; });
    } else {
      console.log(`  ✅ ${label}`);
      passed++;
    }
  } catch (err) {
    console.error(`  ❌ ${label}\n     ${err.message}`);
    failed++;
  }
}

async function run() {
  console.log('\n── WEB-069 — BlackboardEngine unit tests (T01–T14) ──\n');

  // ── T01 ─ set nouveau slot ────────────────────────────────────────────
  test('T01 — set nouveau slot → upserted:created, version:1', async () => {
    const e = makeEngine();
    const r = await e.set('ticket/ENG-112/phase', { step: 1 }, { session: 'eca-1' });
    assert.strictEqual(r.ok,       true,      'ok doit être true');
    assert.strictEqual(r.upserted, 'created', 'upserted doit être "created"');
    assert.strictEqual(r.version,  1,         'version doit être 1');
    assert.strictEqual(r.previous_version, null, 'previous_version doit être null');
  });

  // ── T02 ─ set slot existant ───────────────────────────────────────────
  test('T02 — set slot existant → upserted:updated, version:2', async () => {
    const e = makeEngine();
    await e.set('ticket/ENG-112/phase', { step: 1 }, { session: 'eca-1' });
    const r = await e.set('ticket/ENG-112/phase', { step: 2 }, { session: 'eca-1' });
    assert.strictEqual(r.ok,              true,      'ok doit être true');
    assert.strictEqual(r.upserted,        'updated', 'upserted doit être "updated"');
    assert.strictEqual(r.version,         2,         'version doit être 2');
    assert.strictEqual(r.previous_version, 1,        'previous_version doit être 1');
  });

  // ── T03 ─ get clé existante ───────────────────────────────────────────
  test('T03 — get clé existante → slot complet retourné', async () => {
    const e = makeEngine();
    await e.set('global/decision/x', 'ma décision', { session: 'eca-1', type: 'decision' });
    const r = await e.get('global/decision/x');
    assert.strictEqual(r.ok,           true,       'ok doit être true');
    assert.strictEqual(r.expired,      false,      'expired doit être false');
    assert.strictEqual(r.slot.value,   'ma décision', 'value doit être préservée');
    assert.strictEqual(r.slot.type,    'decision', 'type doit être "decision"');
    assert.strictEqual(r.slot.session, 'eca-1',    'session doit être "eca-1"');
    assert.strictEqual(r.slot.version, 1,          'version doit être 1');
    assert.strictEqual(r.slot.key,     'global/decision/x', 'key doit être présente');
  });

  // ── T04 ─ get clé absente ─────────────────────────────────────────────
  test('T04 — get clé absente → NOT_FOUND', async () => {
    const e = makeEngine();
    const r = await e.get('global/inexistant/key');
    assert.strictEqual(r.ok,    false,       'ok doit être false');
    assert.strictEqual(r.error, 'NOT_FOUND', 'error doit être NOT_FOUND');
  });

  // ── T05 ─ query filtre namespace ──────────────────────────────────────
  test('T05 — query namespace:"sandbox/" → uniquement slots du namespace', async () => {
    const e = makeEngine();
    await e.set('sandbox/05-building/sp',  'SP1', { session: 'eca-1' });
    await e.set('sandbox/03-rgs/sp',       'SP2', { session: 'eca-1' });
    await e.set('global/active_story',     'S-011', { session: 'eca-1' });
    const r = await e.query({ namespace: 'sandbox/' });
    assert.strictEqual(r.ok,    true, 'ok doit être true');
    assert.strictEqual(r.count, 2,    'count doit être 2');
    assert.ok(r.slots.every(s => s.key.startsWith('sandbox/')), 'tous les slots dans sandbox/');
  });

  // ── T06 ─ query filtre tags AND ───────────────────────────────────────
  test('T06 — query tags AND → les deux tags requis', async () => {
    const e = makeEngine();
    await e.set('ticket/ENG-112/phase', 1, { session: 'eca-1',
      tags: ['story:S-010', 'chorus-pdf'] });
    await e.set('ticket/ENG-116/phase', 1, { session: 'eca-1',
      tags: ['story:S-011'] });
    await e.set('global/decision/x',   'x', { session: 'eca-1',
      tags: ['story:S-010', 'architecture'] });

    const r = await e.query({ tags: ['story:S-010', 'chorus-pdf'] });
    assert.strictEqual(r.count, 1, 'seul le slot avec LES DEUX tags doit être retourné');
    assert.strictEqual(r.slots[0].key, 'ticket/ENG-112/phase');
  });

  // ── T07 ─ lock ressource libre ────────────────────────────────────────
  test('T07 — lock ressource libre → acquired:true', async () => {
    const e = makeEngine();
    const r = await e.lock('sandbox/05-building', 'eca-1', 60, 'chorus-feed Phase 3');
    assert.strictEqual(r.ok,       true, 'ok doit être true');
    assert.strictEqual(r.acquired, true, 'acquired doit être true');
    assert.ok(r.expires_at,             'expires_at doit être présent');
  });

  // ── T08 ─ lock ressource déjà verrouillée ─────────────────────────────
  test('T08 — lock ressource prise → acquired:false + locked_by', async () => {
    const e = makeEngine();
    await e.lock('sandbox/05-building', 'eca-1', 60);
    const r = await e.lock('sandbox/05-building', 'eca-2', 30);
    assert.strictEqual(r.ok,        true,   'ok doit être true');
    assert.strictEqual(r.acquired,  false,  'acquired doit être false');
    assert.strictEqual(r.locked_by, 'eca-1', 'locked_by doit être "eca-1"');
    assert.ok(r.expires_at,                 'expires_at doit être présent');
  });

  // ── T09 ─ lock TTL expiré → auto-libération ───────────────────────────
  test('T09 — lock TTL expiré → auto-libéré + acquired:true', async () => {
    const storage = new MockStorage();
    // Injecter un verrou déjà expiré directement dans le storage
    storage._locks.set('file/chorus-pdf.md', {
      session:     'eca-1',
      reason:      'ancien verrou',
      acquired_at: new Date(Date.now() - 120_000).toISOString(),
      expires_at:  new Date(Date.now() - 60_000).toISOString(),  // expiré il y a 1 min
    });
    const e = new BlackboardEngine({ storage });
    const r = await e.lock('file/chorus-pdf.md', 'eca-2', 30);
    assert.strictEqual(r.ok,       true, 'ok doit être true');
    assert.strictEqual(r.acquired, true, 'le verrou expiré doit être auto-libéré');
    assert.strictEqual(r.session,  'eca-2', 'le nouveau session doit être eca-2');
  });

  // ── T10 ─ unlock mauvaise session ─────────────────────────────────────
  test('T10 — unlock mauvaise session → WRONG_SESSION', async () => {
    const e = makeEngine();
    await e.lock('branch/feat/ENG-112', 'eca-1', 60);
    const r = await e.unlock('branch/feat/ENG-112', 'eca-2');
    assert.strictEqual(r.ok,              true,          'ok doit être true');
    assert.strictEqual(r.released,        false,         'released doit être false');
    assert.strictEqual(r.error,           'WRONG_SESSION', 'error doit être WRONG_SESSION');
  });

  // ── T11 ─ snapshot summary ────────────────────────────────────────────
  test('T11 — snapshot("summary") → namespaces + active_locks + recent', async () => {
    const e = makeEngine();
    await e.set('ticket/ENG-112/phase',   1,   { session: 'eca-1' });
    await e.set('global/active_story',    'S-011', { session: 'eca-1' });
    await e.set('sandbox/05-building/sp', 'SP1', { session: 'eca-2' });
    await e.lock('sandbox/05-building', 'eca-1', 60);

    const r = await e.snapshot(null, 'summary');
    assert.strictEqual(r.ok,          true, 'ok doit être true');
    assert.strictEqual(r.total_slots, 3,    'total_slots doit être 3');
    assert.strictEqual(r.active_locks, 1,   'active_locks doit être 1');
    assert.ok(r.namespaces['ticket'],        'namespace ticket doit être présent');
    assert.ok(r.namespaces['global'],        'namespace global doit être présent');
    assert.ok(r.namespaces['sandbox'],       'namespace sandbox doit être présent');
    assert.ok(r.active_sessions.includes('eca-1'), 'eca-1 doit être dans active_sessions');
    assert.ok(r.active_sessions.includes('eca-2'), 'eca-2 doit être dans active_sessions');
    assert.ok(Array.isArray(r.recent),       'recent doit être un tableau');
  });

  // ── T12 ─ clear expired_only:true ─────────────────────────────────────
  test('T12 — clear(expiredOnly:true) → purge TTL expirés uniquement', async () => {
    const storage = new MockStorage();
    // Slot expiré
    storage._slots.set('session/eca-1/ctx', {
      value: 'x', type: 'string', session: 'eca-1',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      ttl: new Date(Date.now() - 60_000).toISOString(),  // expiré
      version: 1, tags: [], note: null,
    });
    // Slot actif
    storage._slots.set('global/active_story', {
      value: 'S-011', type: 'string', session: 'eca-1',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      ttl: null, version: 1, tags: [], note: null,
    });
    const e = new BlackboardEngine({ storage });
    const r = await e.clear(null, true, 'eca-1');
    assert.strictEqual(r.ok,            true, 'ok doit être true');
    assert.strictEqual(r.deleted_count, 1,    'seul le slot expiré doit être supprimé');
    assert.ok(r.keys_deleted.includes('session/eca-1/ctx'), 'le slot expiré doit être dans keys_deleted');
    // Le slot actif doit encore être là
    const remaining = await e.get('global/active_story');
    assert.strictEqual(remaining.ok, true, 'le slot actif doit encore exister');
  });

  // ── T13 ─ clear expired_only:false sans namespace → UNSAFE_CLEAR ──────
  test('T13 — clear(expiredOnly:false) sans namespace → UNSAFE_CLEAR', async () => {
    const e = makeEngine();
    const r = await e.clear(null, false, 'eca-1');
    assert.strictEqual(r.ok,    false,          'ok doit être false');
    assert.strictEqual(r.error, 'UNSAFE_CLEAR', 'error doit être UNSAFE_CLEAR');
  });

  // ── T14 ─ delete slot existant ────────────────────────────────────────
  test('T14 — delete slot existant → deleted:true', async () => {
    const e = makeEngine();
    await e.set('handoff/eca-1/eca-2/status', 'reprendre T16', { session: 'eca-1' });
    const r = await e.delete('handoff/eca-1/eca-2/status', 'eca-1');
    assert.strictEqual(r.ok,      true, 'ok doit être true');
    assert.strictEqual(r.deleted, true, 'deleted doit être true');
    // Vérifier que le slot n'existe plus
    const check = await e.get('handoff/eca-1/eca-2/status');
    assert.strictEqual(check.ok, false,       'le slot supprimé ne doit plus exister');
    assert.strictEqual(check.error, 'NOT_FOUND', 'error doit être NOT_FOUND');
  });

  // ── Résultat ──────────────────────────────────────────────────────────
  // Attendre que les tests async soient terminés
  await new Promise(r => setTimeout(r, 100));
  console.log(`\n── Résultat : ${passed} ✅  ${failed} ❌  (${passed + failed} tests) ──\n`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('FATAL:', err); process.exit(1); });
