'use strict';
/**
 * mcp/lib/bb-tools.js — Tools bb_* génériques (WEB-074 / S-013)
 *
 * Version générique de mcp/tools/blackboard.js :
 * - Tools nommés bb_* (sans préfixe chorus_)
 * - Même moteur BlackboardEngine + ShardedOrgStorage (WEB-069)
 * - X-Chorus-Client: eca-bb-service (ENG-097)
 * - Utilisé par mcp/blackboard-server.js (container autonome)
 */

'use strict';

const path = require('path');
const { BlackboardEngine }   = require('./BlackboardEngine');
const { ShardedOrgStorage }  = require('./storage/ShardedOrgStorage');
const { atomicWrite, errorResponse } = require('../guards');
const { logToolCall }        = require('../logger');

const BB_ROOT    = () => process.env.BB_ROOT            || '/chorus/eca/bb';
const BB_PROJECT = () => process.env.BB_DEFAULT_PROJECT || 'chorus';

let _engine    = null;
let _engineKey = null;   // "<bb_root>|<bb_project>" — détecte les changements env

function engine() {
  const key = `${BB_ROOT()}|${BB_PROJECT()}`;
  if (!_engine || _engineKey !== key) {
    _engine = new BlackboardEngine({
      storage: new ShardedOrgStorage({
        bbDir: path.join(BB_ROOT(), BB_PROJECT()),
        atomicWrite,
      }),
    });
    _engineKey = key;
  }
  return _engine;
}

function resetEngine() { _engine = null; _engineKey = null; }

function ok(result) {
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

// ── Helpers ────────────────────────────────────────────────────────────────

function makeHandler(toolName, fn) {
  return async (args) => {
    const start = Date.now(); let _ok = true; let errorCode = null;
    try {
      const r = await fn(args);
      if (r && !r.ok) { _ok = false; errorCode = r.error; }
      return ok(r);
    } catch (err) {
      _ok = false; errorCode = err.code || 'ERROR';
      return errorResponse(err);
    } finally {
      logToolCall({ tool: toolName, args, _ok, error_code: errorCode,
        duration_ms: Date.now() - start });
    }
  };
}

// ── Enregistrement des 8 tools bb_* ──────────────────────────────────────

function registerBlackboardTools(srv) {
  const { z } = require('zod');

  srv.tool('bb_set',
    'Écrire ou mettre à jour un slot dans le blackboard.',
    {
      key:         z.string(),
      value:       z.any(),
      session:     z.string(),
      type:        z.enum(['string','number','json','decision','discovery','handoff']).optional(),
      sandbox:     z.string().optional(),
      ticket:      z.string().optional(),
      story:       z.string().optional(),
      tags:        z.array(z.string()).optional(),
      ttl_minutes: z.number().optional(),
      note:        z.string().optional(),
    },
    makeHandler('bb_set', ({ key, value, ...meta }) => engine().set(key, value, meta))
  );

  srv.tool('bb_get',
    'Lire un slot du blackboard par clé exacte.',
    { key: z.string() },
    makeHandler('bb_get', ({ key }) => engine().get(key))
  );

  srv.tool('bb_query',
    'Recherche filtrée dans le blackboard.',
    {
      namespace:       z.string().optional(),
      session:         z.string().optional(),
      sandbox:         z.string().optional(),
      ticket:          z.string().optional(),
      story:           z.string().optional(),
      tags:            z.array(z.string()).optional(),
      type:            z.string().optional(),
      include_expired: z.boolean().optional(),
      limit:           z.number().optional(),
    },
    makeHandler('bb_query', (args) => engine().query(args))
  );

  srv.tool('bb_delete',
    'Supprimer un slot du blackboard.',
    { key: z.string(), session: z.string() },
    makeHandler('bb_delete', ({ key, session }) => engine().delete(key, session))
  );

  srv.tool('bb_lock',
    'Acquérir un verrou de ressource (non-bloquant).',
    {
      resource:    z.string(),
      session:     z.string(),
      ttl_minutes: z.number().optional(),
      reason:      z.string().optional(),
    },
    makeHandler('bb_lock',
      ({ resource, session, ttl_minutes = 60, reason = null }) =>
        engine().lock(resource, session, ttl_minutes, reason))
  );

  srv.tool('bb_unlock',
    'Libérer un verrou de ressource.',
    { resource: z.string(), session: z.string() },
    makeHandler('bb_unlock', ({ resource, session }) => engine().unlock(resource, session))
  );

  srv.tool('bb_snapshot',
    'Vue d\'ensemble du blackboard.',
    {
      namespace: z.string().optional(),
      format:    z.enum(['summary', 'json']).optional(),
    },
    makeHandler('bb_snapshot',
      ({ namespace = null, format = 'summary' }) => engine().snapshot(namespace, format))
  );

  srv.tool('bb_clear',
    'Purge sélective des slots du blackboard.',
    {
      session:      z.string(),
      namespace:    z.string().optional(),
      expired_only: z.boolean().optional(),
    },
    makeHandler('bb_clear',
      ({ session, namespace = null, expired_only = true }) =>
        engine().clear(namespace, expired_only, session))
  );
}

module.exports = { registerBlackboardTools, resetEngine };
