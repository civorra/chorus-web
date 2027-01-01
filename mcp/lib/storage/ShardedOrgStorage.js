'use strict';
/**
 * mcp/lib/storage/ShardedOrgStorage.js — Backend org-mode shardé (WEB-069)
 *
 * Couche 1 de l'architecture blackboard MCP — implémente IStorage.
 * Un fichier org par namespace dans BB_ROOT/<project>/ :
 *
 *   global.org           ← namespace global/
 *   sessions.org         ← namespace session/
 *   locks.org            ← verrous (toujours petit, fréquent)
 *   history.org          ← table org append-only (ring buffer)
 *   sandbox/<name>.org   ← namespace sandbox/<name>/
 *   ticket/<id>.org      ← namespace ticket/<id>/
 *   story/<id>.org       ← namespace story/<id>/
 *   handoff/<from>.org   ← namespace handoff/<from>/
 *   discovery.org        ← namespace discovery/
 *   ...
 *
 * Format org d'un slot :
 *
 *   ** ticket/ENG-112/phase
 *   :PROPERTIES:
 *   :SESSION:  eca-1
 *   :TYPE:     json
 *   :VERSION:  3
 *   :CREATED:  2026-12-20T14:00:00Z
 *   :UPDATED:  2026-12-20T15:00:00Z
 *   :TTL:      nil
 *   :TAGS:     sandbox:05-building story:S-010
 *   :END:
 *
 *   #+begin_src json
 *   { "current": 2, "status": "implementation" }
 *   #+end_src
 *
 * Référence : $WIP/WIP-007-blackboard-mcp-study.md § 5, § 10.2
 */

const fs   = require('fs');
const path = require('path');

const FILE_HEADER = (ns) =>
  `# Blackboard ECA — shard: ${ns}\n` +
  `# NE PAS MODIFIER DIRECTEMENT — accès via chorus_bb_* (MCP) uniquement\n`;

// ── Namespaces avec sous-répertoire ──────────────────────────────────────
const SUB_DIR_NS = new Set([
  'sandbox', 'ticket', 'story', 'handoff',
  'compliance', 'alert', 'review', 'decision', 'feed',
]);

class ShardedOrgStorage {

  /**
   * @param {object} opts
   * @param {string}   opts.bbDir            — chemin absolu du répertoire BB du projet
   * @param {function} opts.atomicWrite       — atomicWrite(filePath, content) depuis guards.js
   * @param {number}   [opts.historyFlushSize=10] — nb d'entrées accumulées avant flush disque
   */
  constructor({ bbDir, atomicWrite, historyFlushSize = 10 }) {
    if (!bbDir)       throw new Error('ShardedOrgStorage: bbDir is required');
    if (!atomicWrite) throw new Error('ShardedOrgStorage: atomicWrite is required');
    this._bbDir            = bbDir;
    this._atomic           = atomicWrite;
    this._historyBuffer    = [];          // entrées en attente de flush
    this._historyFlushSize = historyFlushSize;
  }

  // ── Résolution du chemin shard ────────────────────────────────────────

  /**
   * Résout le fichier shard pour une clé donnée.
   * "ticket/ENG-112/phase"  → bbDir/ticket/ENG-112.org
   * "global/decision/x"     → bbDir/global.org
   * "session/eca-1/ctx"     → bbDir/sessions.org
   */
  _shardPath(key) {
    const parts = key.split('/');
    const ns    = parts[0];

    if (SUB_DIR_NS.has(ns)) {
      const id = parts[1] || 'default';
      return path.join(this._bbDir, ns, id + '.org');
    }

    // Namespaces à fichier plat (toutes les sessions ensemble)
    if (ns === 'session') return path.join(this._bbDir, 'sessions.org');

    return path.join(this._bbDir, ns + '.org');
  }

  // ── Bootstrap ─────────────────────────────────────────────────────────

  _ensureDir(filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  // ── Parsing org-mode ──────────────────────────────────────────────────

  /**
   * Lit et parse un fichier shard → Map<key, SlotObject>
   */
  _readShardMap(filePath) {
    if (!fs.existsSync(filePath)) return new Map();
    try {
      return this._parseShard(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return new Map();
    }
  }

  /**
   * Parse le contenu d'un fichier shard → Map<key, SlotObject>
   */
  _parseShard(content) {
    const lines    = content.split('\n');
    const result   = new Map();
    // Indices des headings "** <key>"
    const headings = [];
    for (let i = 0; i < lines.length; i++) {
      if (/^\*\* \S/.test(lines[i])) {
        headings.push({ key: lines[i].slice(3).trim(), lineIdx: i });
      }
    }
    for (let h = 0; h < headings.length; h++) {
      const { key, lineIdx } = headings[h];
      const end = (h + 1 < headings.length) ? headings[h + 1].lineIdx : lines.length;
      const slot = this._parseSlotSection(lines, lineIdx + 1, end);
      if (slot) result.set(key, slot);
    }
    return result;
  }

  /**
   * Parse la section d'un slot (lignes entre son heading et le suivant)
   */
  _parseSlotSection(lines, start, end) {
    // Trouver :PROPERTIES: ... :END:
    let propStart = -1;
    let propEnd   = -1;
    for (let i = start; i < end; i++) {
      if (lines[i].trim() === ':PROPERTIES:') propStart = i + 1;
      if (lines[i].trim() === ':END:' && propStart !== -1) { propEnd = i; break; }
    }
    if (propStart === -1 || propEnd === -1) return null;

    // Parser les propriétés
    const props = {};
    for (let i = propStart; i < propEnd; i++) {
      const m = lines[i].match(/^:([A-Z_]+):\s*(.*)/);
      if (m) props[m[1]] = m[2].trim();
    }
    if (!props.SESSION) return null;

    // Extraire les lignes de valeur (après :END:, avant le prochain heading)
    const valueLines = lines.slice(propEnd + 1, end);
    const type       = props.TYPE || 'string';
    const value      = this._parseValue(valueLines, type);

    return {
      value,
      type,
      session:    props.SESSION,
      created_at: props.CREATED || new Date().toISOString(),
      updated_at: props.UPDATED || new Date().toISOString(),
      ttl:        (props.TTL && props.TTL !== 'nil') ? props.TTL : null,
      version:    parseInt(props.VERSION || '1', 10),
      tags:       props.TAGS ? props.TAGS.trim().split(/\s+/).filter(Boolean) : [],
      note:       props.NOTE || null,
    };
  }

  /**
   * Parse la valeur selon son type
   */
  _parseValue(lines, type) {
    if (type === 'json') {
      const s = lines.findIndex(l => /^\s*#\+begin_src\s+json\s*$/i.test(l));
      const e = lines.findIndex(l => /^\s*#\+end_src\s*$/i.test(l));
      if (s !== -1 && e > s) {
        const raw = lines.slice(s + 1, e).join('\n').trim();
        try { return JSON.parse(raw); } catch { return raw; }
      }
      return null;
    }
    if (type === 'number') {
      const txt = lines.map(l => l.trim()).filter(Boolean).join('');
      const n   = parseFloat(txt);
      return isNaN(n) ? 0 : n;
    }
    // string / decision / discovery / handoff → texte brut
    return lines
      .filter(l => !/^\s*#\+(begin|end)_src\s*/i.test(l))
      .join('\n')
      .trim();
  }

  // ── Sérialisation org-mode ────────────────────────────────────────────

  /**
   * Sérialise un slot en bloc org-mode
   */
  _serializeSlot(key, slot) {
    const tags = Array.isArray(slot.tags) && slot.tags.length > 0
      ? slot.tags.join(' ') : '';
    const ttl  = slot.ttl || 'nil';

    let valueStr;
    if (slot.type === 'json') {
      const json = typeof slot.value === 'string'
        ? slot.value
        : JSON.stringify(slot.value, null, 2);
      valueStr = `\n#+begin_src json\n${json}\n#+end_src\n`;
    } else if (slot.type === 'number') {
      valueStr = `\n${slot.value}\n`;
    } else {
      const v = (slot.value !== null && slot.value !== undefined)
        ? String(slot.value) : '';
      valueStr = v ? `\n${v}\n` : '\n';
    }

    const propLines = [
      `:SESSION:  ${slot.session}`,
      `:TYPE:     ${slot.type || 'string'}`,
      `:VERSION:  ${slot.version || 1}`,
      `:CREATED:  ${slot.created_at}`,
      `:UPDATED:  ${slot.updated_at}`,
      `:TTL:      ${ttl}`,
    ];
    if (tags)      propLines.push(`:TAGS:     ${tags}`);
    if (slot.note) propLines.push(`:NOTE:     ${slot.note}`);

    return [
      `** ${key}`,
      ':PROPERTIES:',
      ...propLines,
      ':END:',
      valueStr,
    ].join('\n');
  }

  /**
   * Sérialise tous les slots d'un shard en contenu org-mode complet
   */
  _serializeShard(slots, label = '') {
    const updated = new Date().toISOString();
    const header  = `${FILE_HEADER(label)}#+LAST_UPDATED: ${updated}\n`;
    if (slots.size === 0) return header + '\n';
    return header + '\n' +
      [...slots.entries()]
        .map(([key, slot]) => this._serializeSlot(key, slot))
        .join('\n') + '\n';
  }

  /**
   * Écrit un shard sur disque de façon atomique
   */
  _writeShardMap(filePath, slots, label = '') {
    this._ensureDir(filePath);
    this._atomic(filePath, this._serializeShard(slots, label));
  }

  // ── Verrous (locks.org) ───────────────────────────────────────────────

  get _locksPath() { return path.join(this._bbDir, 'locks.org'); }

  _readLocks() {
    if (!fs.existsSync(this._locksPath)) return new Map();
    try {
      const lines   = fs.readFileSync(this._locksPath, 'utf8').split('\n');
      const locks   = new Map();
      const headings = [];
      for (let i = 0; i < lines.length; i++) {
        if (/^\*\* \S/.test(lines[i])) {
          headings.push({ resource: lines[i].slice(3).trim(), lineIdx: i });
        }
      }
      for (let h = 0; h < headings.length; h++) {
        const { resource, lineIdx } = headings[h];
        const end = (h + 1 < headings.length) ? headings[h + 1].lineIdx : lines.length;

        let pStart = -1, pEnd = -1;
        for (let i = lineIdx + 1; i < end; i++) {
          if (lines[i].trim() === ':PROPERTIES:') pStart = i + 1;
          if (lines[i].trim() === ':END:' && pStart !== -1) { pEnd = i; break; }
        }
        if (pStart === -1) continue;

        const props = {};
        for (let i = pStart; i < pEnd; i++) {
          const m = lines[i].match(/^:([A-Z_]+):\s*(.*)/);
          if (m) props[m[1]] = m[2].trim();
        }
        if (props.SESSION) {
          locks.set(resource, {
            session:     props.SESSION,
            reason:      props.REASON      || null,
            acquired_at: props.ACQUIRED_AT || new Date().toISOString(),
            expires_at:  props.EXPIRES_AT  || new Date(Date.now() + 3_600_000).toISOString(),
          });
        }
      }
      return locks;
    } catch { return new Map(); }
  }

  _writeLocks(locks) {
    this._ensureDir(this._locksPath);
    const updated = new Date().toISOString();
    const lines   = [`${FILE_HEADER('locks')}#+LAST_UPDATED: ${updated}\n`];
    for (const [resource, lock] of locks.entries()) {
      lines.push(`\n** ${resource}`);
      lines.push(':PROPERTIES:');
      lines.push(`:SESSION:     ${lock.session}`);
      if (lock.reason) lines.push(`:REASON:      ${lock.reason}`);
      lines.push(`:ACQUIRED_AT: ${lock.acquired_at}`);
      lines.push(`:EXPIRES_AT:  ${lock.expires_at}`);
      lines.push(':END:');
    }
    this._atomic(this._locksPath, lines.join('\n') + '\n');
  }

  // ── Historique (history.org) ──────────────────────────────────────────

  get _historyPath() { return path.join(this._bbDir, 'history.org'); }

  _readHistory() {
    if (!fs.existsSync(this._historyPath)) return [];
    const content = fs.readFileSync(this._historyPath, 'utf8');
    return content.split('\n')
      .filter(l => l.startsWith('| ') &&
        !l.startsWith('| Timestamp') &&
        !l.startsWith('|-') &&
        l.trim() !== '|')
      .map(l => {
        const cells = l.split('|').slice(1, -1).map(c => c.trim());
        return { ts: cells[0], op: cells[1], key: cells[2], session: cells[3] };
      });
  }

  _writeHistory(entries) {
    this._ensureDir(this._historyPath);
    const updated = new Date().toISOString();
    const lines   = [
      `${FILE_HEADER('history')}#+TITLE: Blackboard ECA — history`,
      `#+LAST_UPDATED: ${updated}`,
      '',
      '* History',
      '',
      '| Timestamp                | Op       | Key                           | Session  |',
      '|--------------------------|----------|-------------------------------|----------|',
    ];
    for (const e of entries) {
      const ts   = (e.ts      || '').padEnd(24).slice(0, 24);
      const op   = (e.op      || '').padEnd(8).slice(0, 8);
      const key  = (e.key     || '').padEnd(29).slice(0, 29);
      const sess = (e.session || '').padEnd(8).slice(0, 8);
      lines.push(`| ${ts} | ${op} | ${key} | ${sess} |`);
    }
    this._atomic(this._historyPath, lines.join('\n') + '\n');
  }

  // ── Collecte des fichiers shards pour les queries ─────────────────────

  _collectShardFiles(filters = {}) {
    const ns = filters.namespace;
    if (!fs.existsSync(this._bbDir)) return [];

    if (ns) {
      const parts = ns.replace(/\/$/, '').split('/');
      const topNs = parts[0];

      if (topNs === 'session') {
        const f = path.join(this._bbDir, 'sessions.org');
        return fs.existsSync(f) ? [f] : [];
      }

      if (SUB_DIR_NS.has(topNs)) {
        const subDir = path.join(this._bbDir, topNs);
        if (parts.length > 1) {
          const f = path.join(subDir, parts[1] + '.org');
          return fs.existsSync(f) ? [f] : [];
        }
        if (!fs.existsSync(subDir)) return [];
        return fs.readdirSync(subDir)
          .filter(f => f.endsWith('.org'))
          .map(f => path.join(subDir, f));
      }

      const f = path.join(this._bbDir, topNs + '.org');
      return fs.existsSync(f) ? [f] : [];
    }

    // Pas de filtre namespace → tous les shards
    return this._allShardFiles();
  }

  _allShardFiles() {
    const result = [];
    const excluded = new Set(['locks.org', 'history.org']);
    const scan = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory())                            { scan(full); }
        else if (entry.name.endsWith('.org')
              && !excluded.has(entry.name))                { result.push(full); }
      }
    };
    scan(this._bbDir);
    return result;
  }

  // ── Interface IStorage ────────────────────────────────────────────────

  async getSlot(key) {
    return this._readShardMap(this._shardPath(key)).get(key) || null;
  }

  async setSlot(key, slot) {
    const filePath = this._shardPath(key);
    const shard    = this._readShardMap(filePath);
    const prev     = shard.get(key) || null;
    shard.set(key, slot);
    this._writeShardMap(filePath, shard, key.split('/')[0]);
    return { prev };
  }

  async querySlots(filters = {}) {
    const files   = this._collectShardFiles(filters);
    const now     = new Date();
    const results = [];

    for (const file of files) {
      const shard = this._readShardMap(file);
      for (const [key, slot] of shard.entries()) {
        if (filters.namespace && !key.startsWith(filters.namespace)) continue;
        if (filters.session   && slot.session !== filters.session)   continue;
        if (filters.type      && slot.type    !== filters.type)      continue;
        if (Array.isArray(filters.tags) && filters.tags.length > 0) {
          if (!filters.tags.every(t => (slot.tags || []).includes(t))) continue;
        }
        if (filters.sandbox) {
          if (!(slot.tags || []).includes(`sandbox:${filters.sandbox}`)) continue;
        }
        if (filters.ticket) {
          if (!(slot.tags || []).includes(`ticket:${filters.ticket}`)) continue;
        }
        if (!filters.include_expired && slot.ttl && new Date(slot.ttl) < now) continue;
        results.push({ key, ...slot });
      }
    }

    results.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    return filters.limit ? results.slice(0, filters.limit) : results;
  }

  async deleteSlot(key) {
    const filePath = this._shardPath(key);
    const shard    = this._readShardMap(filePath);
    shard.delete(key);
    this._writeShardMap(filePath, shard, key.split('/')[0]);
  }

  async acquireLock(resource, session, ttlMinutes, reason) {
    const locks    = this._readLocks();
    const existing = locks.get(resource);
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
    const now        = new Date();
    const expires_at = new Date(now.getTime() + ttlMinutes * 60_000).toISOString();
    const lock       = { session, reason, acquired_at: now.toISOString(), expires_at };
    locks.set(resource, lock);
    this._writeLocks(locks);
    return { acquired: true, resource, session, acquired_at: lock.acquired_at, expires_at };
  }

  async releaseLock(resource, session) {
    const locks    = this._readLocks();
    const existing = locks.get(resource);
    if (!existing) return { released: false, error: 'NOT_LOCKED' };
    if (existing.session !== session) {
      return { released: false, error: 'WRONG_SESSION',
        message: `Lock owned by ${existing.session}, cannot release from ${session}` };
    }
    locks.delete(resource);
    this._writeLocks(locks);
    return { released: true, resource };
  }

  async expireLocksNow() {
    const locks   = this._readLocks();
    const now     = new Date();
    let changed   = false;
    for (const [resource, lock] of locks.entries()) {
      if (new Date(lock.expires_at) < now) { locks.delete(resource); changed = true; }
    }
    if (changed) this._writeLocks(locks);
  }

  async getSnapshot(namespace) {
    this._flushHistoryBuffer();   // garantit la cohérence avant lecture
    const slots  = await this.querySlots({ namespace, include_expired: true });
    const locks  = [...this._readLocks().entries()]
                     .map(([resource, lock]) => ({ resource, ...lock }));
    const history = this._readHistory();
    return { slots, locks, history };
  }

  async clearSlots(namespace, expiredOnly) {
    const files   = this._collectShardFiles({ namespace });
    const now     = new Date();
    const deleted = [];

    for (const file of files) {
      const shard   = this._readShardMap(file);
      let   changed = false;
      for (const [key, slot] of shard.entries()) {
        if (namespace && !key.startsWith(namespace)) continue;
        if (expiredOnly && (!slot.ttl || new Date(slot.ttl) >= now)) continue;
        shard.delete(key);
        deleted.push(key);
        changed = true;
      }
      if (changed) this._writeShardMap(file, shard, namespace || '');
    }
    return { deleted_count: deleted.length, keys_deleted: deleted };
  }

  /**
   * Vide le buffer en mémoire dans history.org.
   * Appelé automatiquement quand le buffer est plein,
   * et en tête de getSnapshot() pour garantir la cohérence.
   * @param {number} historySize — taille max du ring buffer (défaut: 200)
   */
  _flushHistoryBuffer(historySize = 200) {
    if (this._historyBuffer.length === 0) return;
    const buf      = this._historyBuffer.splice(0);  // drain atomique (sync)
    const existing = this._readHistory();
    const updated  = [...buf, ...existing].slice(0, historySize);
    this._writeHistory(updated);
  }

  async appendHistory(entry, historySize = 200) {
    this._historyBuffer.unshift(entry);
    if (this._historyBuffer.length >= this._historyFlushSize) {
      this._flushHistoryBuffer(historySize);
    }
  }
}

module.exports = { ShardedOrgStorage };
