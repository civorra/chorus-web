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
const { atomicWrite, errorResponse } = require('./utils/atomic-write');
const { logToolCall }        = require('../logger');

const BB_ROOT    = () => process.env.BB_ROOT            || '/chorus/eca/bb';
const BB_PROJECT = () => process.env.BB_DEFAULT_PROJECT || 'chorus';

// Map<"<bb_root>|<project>", BlackboardEngine> — un engine par projet
const _engines = new Map();

/**
 * Retourne (ou crée) l'engine pour le projet donné.
 * @param {string} [project] — surcharge BB_DEFAULT_PROJECT si fourni
 */
function engine(project) {
  const bbRoot   = BB_ROOT();
  const bbProject = project || BB_PROJECT();
  const key      = `${bbRoot}|${bbProject}`;
  if (!_engines.has(key)) {
    _engines.set(key, new BlackboardEngine({
      storage: new ShardedOrgStorage({
        bbDir: path.join(bbRoot, bbProject),
        atomicWrite,
      }),
    }));
  }
  return _engines.get(key);
}

function resetEngine() { _engines.clear(); }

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

  const project = z.string().optional()
    .describe('Projet blackboard cible (défaut: BB_DEFAULT_PROJECT)');

  srv.tool('bb_set',
    'Écrire ou mettre à jour un slot dans le blackboard.',
    {
      key:         z.string(),
      value:       z.any(),
      session:     z.string(),
      project,
      type:        z.enum(['string','number','json','decision','discovery','handoff']).optional(),
      sandbox:     z.string().optional(),
      ticket:      z.string().optional(),
      story:       z.string().optional(),
      tags:        z.array(z.string()).optional(),
      ttl_minutes: z.number().optional(),
      note:        z.string().optional(),
    },
    makeHandler('bb_set', ({ key, value, project: p, ...meta }) => engine(p).set(key, value, meta))
  );

  srv.tool('bb_get',
    'Lire un slot du blackboard par clé exacte.',
    { key: z.string(), project },
    makeHandler('bb_get', ({ key, project: p }) => engine(p).get(key))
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
      project,
    },
    makeHandler('bb_query', ({ project: p, ...filters }) => engine(p).query(filters))
  );

  srv.tool('bb_delete',
    'Supprimer un slot du blackboard.',
    { key: z.string(), session: z.string(), project },
    makeHandler('bb_delete', ({ key, session, project: p }) => engine(p).delete(key, session))
  );

  srv.tool('bb_lock',
    'Acquérir un verrou de ressource (non-bloquant).',
    {
      resource:    z.string(),
      session:     z.string(),
      ttl_minutes: z.number().optional(),
      reason:      z.string().optional(),
      project,
    },
    makeHandler('bb_lock',
      ({ resource, session, ttl_minutes = 60, reason = null, project: p }) =>
        engine(p).lock(resource, session, ttl_minutes, reason))
  );

  srv.tool('bb_unlock',
    'Libérer un verrou de ressource.',
    { resource: z.string(), session: z.string(), project },
    makeHandler('bb_unlock', ({ resource, session, project: p }) => engine(p).unlock(resource, session))
  );

  srv.tool('bb_snapshot',
    'Vue d\'ensemble du blackboard.',
    {
      namespace: z.string().optional(),
      format:    z.enum(['summary', 'json']).optional(),
      project,
    },
    makeHandler('bb_snapshot',
      ({ namespace = null, format = 'summary', project: p }) => engine(p).snapshot(namespace, format))
  );

  srv.tool('bb_clear',
    'Purge sélective des slots du blackboard.',
    {
      session:      z.string(),
      namespace:    z.string().optional(),
      expired_only: z.boolean().optional(),
      project,
    },
    makeHandler('bb_clear',
      ({ session, namespace = null, expired_only = true, project: p }) =>
        engine(p).clear(namespace, expired_only, session))
  );
}

module.exports = { registerBlackboardTools, resetEngine };
