'use strict';
/**
 * mcp/lib/BlackboardEngine.js — Moteur blackboard générique (WEB-069)
 *
 * Couche 2 de l'architecture blackboard MCP :
 *   - Aucune dépendance MCP, Chorus ou ECA
 *   - Reçoit un backend `storage` par injection (IStorage)
 *   - API publique : set / get / query / delete / lock / unlock / snapshot / clear
 *   - Retourne toujours { ok, ... } — jamais throw vers l'appelant
 *   - TTL, versioning, ring buffer history délégués au storage
 *
 * Référence : $WIP/WIP-007-blackboard-mcp-study.md § 10.1
 *
 * IStorage — interface que le backend doit implémenter :
 *   async getSlot(key)
 *   async setSlot(key, slot)
 *   async querySlots(filters)
 *   async deleteSlot(key)
 *   async acquireLock(resource, session, ttlMinutes, reason)
 *   async releaseLock(resource, session)
 *   async expireLocksNow()
 *   async getSnapshot(namespace)
 *   async clearSlots(namespace, expiredOnly)
 *   async appendHistory(entry, historySize)
 */

const MAX_KEY_LEN    = 256;
const MAX_TTL_MIN    = 480;   // 8h
const DEFAULT_TTL    = 60;    // minutes (verrous)
const HISTORY_PREV_MAX = 200; // chars tronqués dans prev_value

class BlackboardEngine {

  /**
   * @param {object} opts
   * @param {object} opts.storage      — backend IStorage (requis)
   * @param {number} [opts.historySize=200] — taille ring buffer history
   */
  constructor({ storage, historySize = 200 }) {
    if (!storage) throw new Error('BlackboardEngine: storage is required');
    this._storage     = storage;
    this._historySize = historySize;
    this._mutex       = new Map(); // sérialisation par clé (set / delete)
  }

  // ── Utilitaires privés ────────────────────────────────────────────────

  _validateKey(key) {
    if (typeof key !== 'string' || !key.includes('/'))
      return { valid: false, error: 'INVALID_KEY',
        message: `Key must be "<namespace>/<subkey>", got: "${key}"` };
    if (key.length > MAX_KEY_LEN)
      return { valid: false, error: 'INVALID_KEY',
        message: `Key too long (max ${MAX_KEY_LEN} chars)` };
    if (key.startsWith('lock/'))
      return { valid: false, error: 'RESERVED_NAMESPACE',
        message: 'Namespace "lock/" is reserved for internal engine use' };
    return { valid: true };
  }

  _autoType(value) {
    if (typeof value === 'number')                    return 'number';
    if (typeof value === 'object' && value !== null)  return 'json';
    return 'string';
  }

  _buildTags(meta) {
    const tags = new Set(Array.isArray(meta.tags) ? meta.tags : []);
    if (meta.sandbox) tags.add(`sandbox:${meta.sandbox}`);
    if (meta.ticket)  tags.add(`ticket:${meta.ticket}`);
    if (meta.story)   tags.add(`story:${meta.story}`);
    return [...tags];
  }

  _now() { return new Date().toISOString(); }

  _ttlFromMinutes(minutes) {
    if (!minutes) return null;
    return new Date(Date.now() + minutes * 60_000).toISOString();
  }

  _truncate(val) {
    if (val === null || val === undefined) return null;
    const s = typeof val === 'string' ? val : JSON.stringify(val);
    return s.length > HISTORY_PREV_MAX ? s.slice(0, HISTORY_PREV_MAX) + '…' : s;
  }

  /**
   * Sérialise les accès concurrents sur une même clé.
   *
   * Protège la séquence getSlot → [yield microtask] → setSlot/deleteSlot
   * contre une interférence d'une autre requête entre les deux awaits.
   * Node.js est mono-thread mais les `await` créent des points de suspension
   * dans la file des microtasks où une autre requête peut s'intercaler.
   *
   * Pattern : chaîne de Promises par clé. Chaque opération attend la fin
   * de la précédente avant de s'exécuter. La Map est purgée automatiquement
   * dès qu'aucune opération n'est en attente sur la clé.
   *
   * @param {string}   key
   * @param {Function} fn  — () => Promise<any>
   * @returns {Promise<any>}
   */
  _exclusive(key, fn) {
    const prev   = this._mutex.get(key) ?? Promise.resolve();
    const next   = prev.then(() => fn(), () => fn()); // toujours exécuter fn
    const silent = next.then(() => {}, () => {});     // chaîne silencieuse
    this._mutex.set(key, silent);
    silent.then(() => {
      if (this._mutex.get(key) === silent) this._mutex.delete(key);
    });
    return next;
  }

  async _history(op, key, session, prevValue = null) {
    try {
      await this._storage.appendHistory({
        ts:         this._now(),
        op,
        key,
        session:    session || 'unknown',
        prev_value: this._truncate(prevValue),
      }, this._historySize);
    } catch { /* non-bloquant — le log d'historique ne doit jamais bloquer */ }
  }

  // ── API publique ──────────────────────────────────────────────────────

  /**
   * Écrire ou mettre à jour un slot.
   *
   * @param {string} key     — "<namespace>/<subkey>"
   * @param {*}      value   — string | number | object | array
   * @param {object} meta    — { session(req), type?, sandbox?, ticket?, story?,
   *                             tags?, ttl_minutes?, note? }
   * @returns {{ ok, key, upserted, version, previous_version }}
   */
  async set(key, value, meta = {}) {
    // Validation rapide hors mutex (pas de dépendance état partagé)
    const kv = this._validateKey(key);
    if (!kv.valid) return { ok: false, error: kv.error, message: kv.message };
    if (!meta.session)
      return { ok: false, error: 'MISSING_SESSION', message: 'session is required' };
    if (value === undefined || value === null)
      return { ok: false, error: 'MISSING_VALUE', message: 'value is required' };

    return this._exclusive(key, () => this._doSet(key, value, meta));
  }

  async _doSet(key, value, meta) {
    try {
      const now  = this._now();
      const prev = await this._storage.getSlot(key);

      const slot = {
        value,
        type:       meta.type  || this._autoType(value),
        session:    meta.session,
        created_at: prev ? prev.created_at : now,
        updated_at: now,
        ttl:        meta.ttl_minutes
                      ? this._ttlFromMinutes(meta.ttl_minutes)
                      : (prev ? prev.ttl : null),
        version:    (prev ? prev.version : 0) + 1,
        tags:       this._buildTags(meta),
        note:       meta.note ?? null,
      };

      await this._storage.setSlot(key, slot);
      await this._history('set', key, meta.session, prev?.value ?? null);

      return {
        ok:               true,
        key,
        upserted:         prev ? 'updated' : 'created',
        version:          slot.version,
        previous_version: prev ? prev.version : null,
      };
    } catch (err) {
      return { ok: false, error: 'BB_WRITE_ERROR', message: err.message };
    }
  }

  /**
   * Lire un slot par clé exacte.
   *
   * @param {string} key
   * @returns {{ ok, slot, expired }} | {{ ok:false, error, key }}
   */
  async get(key) {
    try {
      const kv = this._validateKey(key);
      if (!kv.valid) return { ok: false, error: kv.error, message: kv.message };

      const slot = await this._storage.getSlot(key);
      if (!slot) return { ok: false, error: 'NOT_FOUND', key };

      const expired = slot.ttl ? new Date(slot.ttl) < new Date() : false;
      return { ok: true, slot: { key, ...slot }, expired };
    } catch (err) {
      return { ok: false, error: 'BB_READ_ERROR', message: err.message };
    }
  }

  /**
   * Recherche filtrée multi-critères.
   *
   * @param {object} filters — { namespace?, session?, tags?, type?,
   *                             sandbox?, ticket?, story?,
   *                             include_expired?, limit? }
   * @returns {{ ok, count, slots[] }}
   */
  async query(filters = {}) {
    try {
      const slots = await this._storage.querySlots(filters);
      return { ok: true, count: slots.length, slots };
    } catch (err) {
      return { ok: false, error: 'BB_READ_ERROR', message: err.message };
    }
  }

  /**
   * Supprimer un slot.
   *
   * @param {string} key
   * @param {string} session — loggué dans l'historique
   * @returns {{ ok, key, deleted }}
   */
  async delete(key, session) {
    const kv = this._validateKey(key);
    if (!kv.valid) return { ok: false, error: kv.error, message: kv.message };
    if (!session)  return { ok: false, error: 'MISSING_SESSION' };

    return this._exclusive(key, () => this._doDelete(key, session));
  }

  async _doDelete(key, session) {
    try {
      const existing = await this._storage.getSlot(key);
      if (!existing) return { ok: true, key, deleted: false, error: 'NOT_FOUND' };

      await this._storage.deleteSlot(key);
      await this._history('delete', key, session, existing.value);
      return { ok: true, key, deleted: true };
    } catch (err) {
      return { ok: false, error: 'BB_WRITE_ERROR', message: err.message };
    }
  }

  /**
   * Acquérir un verrou de ressource (non-bloquant).
   *
   * @param {string} resource    — identifiant de la ressource
   * @param {string} session     — session qui demande le verrou
   * @param {number} ttlMinutes  — expiration obligatoire (défaut: 60, max: 480)
   * @param {string} [reason]    — motif lisible
   * @returns {{ ok, acquired, resource, session?, locked_by?, expires_at? }}
   */
  async lock(resource, session, ttlMinutes = DEFAULT_TTL, reason = null) {
    try {
      if (!resource) return { ok: false, error: 'MISSING_RESOURCE' };
      if (!session)  return { ok: false, error: 'MISSING_SESSION' };
      if (ttlMinutes > MAX_TTL_MIN)
        return { ok: false, error: 'TTL_TOO_LONG',
          message: `Max TTL is ${MAX_TTL_MIN} minutes` };

      await this._storage.expireLocksNow();
      const result = await this._storage.acquireLock(
        resource, session, ttlMinutes, reason
      );
      if (result.acquired) await this._history('lock', resource, session);
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: 'BB_LOCK_ERROR', message: err.message };
    }
  }

  /**
   * Libérer un verrou.
   *
   * @param {string} resource
   * @param {string} session — seule la session propriétaire peut déverrouiller
   * @returns {{ ok, released, resource }}
   */
  async unlock(resource, session) {
    try {
      if (!resource) return { ok: false, error: 'MISSING_RESOURCE' };
      if (!session)  return { ok: false, error: 'MISSING_SESSION' };

      await this._storage.expireLocksNow();
      const result = await this._storage.releaseLock(resource, session);
      if (result.released) await this._history('unlock', resource, session);
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: 'BB_LOCK_ERROR', message: err.message };
    }
  }

  /**
   * Vue d'ensemble du blackboard (ou d'un namespace).
   *
   * @param {string|null} [namespace] — préfixe de clé à filtrer
   * @param {string}      [format]    — "summary" (défaut) | "json"
   * @returns {{ ok, ... }}
   */
  async snapshot(namespace = null, format = 'summary') {
    try {
      await this._storage.expireLocksNow();
      const data = await this._storage.getSnapshot(namespace);

      if (format === 'json') return { ok: true, data };

      // Format summary
      const nsCounts = {};
      for (const slot of (data.slots || [])) {
        const ns = slot.key.split('/')[0];
        nsCounts[ns] = (nsCounts[ns] || 0) + 1;
      }

      const activeSessions = [
        ...new Set((data.slots || []).map(s => s.session).filter(Boolean))
      ];

      const recent = [...(data.history || [])]
        .sort((a, b) => new Date(b.ts) - new Date(a.ts))
        .slice(0, 10);

      return {
        ok:              true,
        total_slots:     (data.slots   || []).length,
        active_locks:    (data.locks   || []).length,
        history_entries: (data.history || []).length,
        namespaces:      nsCounts,
        active_sessions: activeSessions,
        locks:           data.locks || [],
        recent,
      };
    } catch (err) {
      return { ok: false, error: 'BB_READ_ERROR', message: err.message };
    }
  }

  /**
   * Purge sélective des slots.
   *
   * @param {string|null} [namespace]  — restreint la purge
   * @param {boolean}     expiredOnly  — REQUIS — refus si false sans namespace
   * @param {string}      session      — loggué
   * @returns {{ ok, deleted_count, keys_deleted[] }}
   */
  async clear(namespace = null, expiredOnly = true, session) {
    try {
      if (!session)
        return { ok: false, error: 'MISSING_SESSION' };
      if (!expiredOnly && !namespace)
        return { ok: false, error: 'UNSAFE_CLEAR',
          message: 'expired_only:false requires a namespace filter' };

      const result = await this._storage.clearSlots(namespace, expiredOnly);
      await this._history('clear', namespace || '*', session);
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: 'BB_WRITE_ERROR', message: err.message };
    }
  }
}

module.exports = { BlackboardEngine };
