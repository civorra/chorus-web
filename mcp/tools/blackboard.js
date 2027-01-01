'use strict';
/**
 * mcp/tools/blackboard.js — Câblage MCP blackboard (WEB-069 Passe C)
 *
 * Couche 3 de l'architecture blackboard MCP — spécifique Chorus/ECA.
 * Enregistre les 8 tools chorus_bb_* et délègue toutes les opérations
 * à un BlackboardEngine singleton instancié avec ShardedOrgStorage.
 *
 * Variables d'environnement :
 *   BB_ROOT            (défaut : /chorus/eca/bb) — racine multi-projets
 *   BB_DEFAULT_PROJECT (défaut : chorus)         — projet courant (Mode A)
 *
 * Chemin effectif du storage : path.join(BB_ROOT, BB_DEFAULT_PROJECT)
 *   ex : /chorus/eca/bb/chorus/
 *
 * Pour le Mode B (service multi-projets, S-013), il suffira de passer
 * le project dynamiquement : path.join(BB_ROOT, args.project).
 *
 * Référence : $WIP/WIP-007-blackboard-mcp-study.md § 10.3
 */

'use strict';

const path  = require('path');
const { BlackboardEngine }   = require('../lib/BlackboardEngine');
const { ShardedOrgStorage }  = require('../lib/storage/ShardedOrgStorage');
const { atomicWrite, errorResponse } = require('../lib/utils/atomic-write');
const { logToolCall }        = require('../logger');

// ── Singleton engine ──────────────────────────────────────────────────────

const BB_ROOT    = () => process.env.BB_ROOT            || '/chorus/eca/bb';
const BB_PROJECT = () => process.env.BB_DEFAULT_PROJECT || 'chorus';

let _engine = null;

/** Retourne l'engine singleton (créé à la première demande). */
function engine() {
  if (!_engine) {
    _engine = new BlackboardEngine({
      storage: new ShardedOrgStorage({
        bbDir:       path.join(BB_ROOT(), BB_PROJECT()),
        atomicWrite,
      }),
    });
  }
  return _engine;
}

/** Reset le singleton (utile pour les tests ou changement de config). */
function resetEngine() { _engine = null; }

// ── Helpers MCP ───────────────────────────────────────────────────────────

function ok(result) {
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

// ── Tool : chorus_bb_set ──────────────────────────────────────────────────

function registerBbSetTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_set',
    'Écrire ou mettre à jour un slot dans le blackboard ECA. ' +
    'key doit être "<namespace>/<subkey>" (ex: "ticket/ENG-112/phase"). ' +
    'Namespaces : global/ session/ sandbox/ ticket/ story/ handoff/ discovery/.',
    {
      key:         z.string().describe('Clé du slot : "<namespace>/<subkey>"'),
      value:       z.any().describe('Valeur : string | number | object | array'),
      session:     z.string().describe('Identifiant de la session auteur (ex: "eca-1")'),
      type:        z.enum(['string','number','json','decision','discovery','handoff'])
                     .optional().describe('Type sémantique (auto-détecté si absent)'),
      sandbox:     z.string().optional().describe('Scope sandbox → ajoute tag "sandbox:<sandbox>"'),
      ticket:      z.string().optional().describe('Scope ticket → ajoute tag "ticket:<ticket>"'),
      story:       z.string().optional().describe('Scope story → ajoute tag "story:<story>"'),
      tags:        z.array(z.string()).optional().describe('Tags libres supplémentaires'),
      ttl_minutes: z.number().optional().describe('Expiration en minutes (défaut: jamais)'),
      note:        z.string().optional().describe('Commentaire humain court'),
    },
    async (args) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const { key, value, ...meta } = args;
        const r = await engine().set(key, value, meta);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_set',
          args: { key: args.key, session: args.session }, _ok, error_code: errorCode,
          duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_bb_get ──────────────────────────────────────────────────

function registerBbGetTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_get',
    'Lire un slot du blackboard par clé exacte. ' +
    'Retourne { ok, slot, expired } ou { ok:false, error:"NOT_FOUND" }.',
    {
      key: z.string().describe('Clé exacte du slot'),
    },
    async ({ key }) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const r = await engine().get(key);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_get', args: { key },
          _ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_bb_query ────────────────────────────────────────────────

function registerBbQueryTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_query',
    'Recherche filtrée dans le blackboard. ' +
    'Filtres combinables : namespace (préfixe), session, sandbox, ticket, story, tags (AND), type. ' +
    'Retourne { ok, count, slots[] } triés par updated_at desc.',
    {
      namespace:       z.string().optional().describe('Préfixe de clé (ex: "sandbox/", "ticket/ENG-112/")'),
      session:         z.string().optional().describe('Filtre par session auteur'),
      sandbox:         z.string().optional().describe('Filtre par tag "sandbox:<sandbox>"'),
      ticket:          z.string().optional().describe('Filtre par tag "ticket:<ticket>"'),
      story:           z.string().optional().describe('Filtre par tag "story:<story>"'),
      tags:            z.array(z.string()).optional().describe('Filtre AND sur les tags'),
      type:            z.string().optional().describe('Filtre par type sémantique'),
      include_expired: z.boolean().optional().describe('Inclure les slots TTL expirés (défaut: false)'),
      limit:           z.number().optional().describe('Nombre max de résultats (défaut: 50)'),
    },
    async (args) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const r = await engine().query(args);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_query', args,
          _ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_bb_delete ───────────────────────────────────────────────

function registerBbDeleteTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_delete',
    'Supprimer un slot du blackboard. ' +
    'Retourne { ok, key, deleted }. Jamais de suppression des verrous (utiliser chorus_bb_unlock).',
    {
      key:     z.string().describe('Clé exacte du slot à supprimer'),
      session: z.string().describe('Session qui supprime (loggué pour auditabilité)'),
    },
    async ({ key, session }) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const r = await engine().delete(key, session);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_delete', args: { key, session },
          _ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_bb_lock ─────────────────────────────────────────────────

function registerBbLockTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_lock',
    'Acquérir un verrou de ressource (non-bloquant). ' +
    'Retourne { ok, acquired:true, expires_at } si disponible, ' +
    'ou { ok, acquired:false, locked_by, expires_at, reason } si déjà verrouillée. ' +
    'Les verrous expirés sont auto-libérés avant la tentative.',
    {
      resource:    z.string().describe('Ressource à verrouiller (ex: "sandbox/05-building", "file/chorus-pdf.md")'),
      session:     z.string().describe('Session qui demande le verrou'),
      ttl_minutes: z.number().optional().describe('Durée du verrou en minutes (défaut: 60, max: 480)'),
      reason:      z.string().optional().describe('Motif lisible (visible par les autres sessions)'),
    },
    async ({ resource, session, ttl_minutes = 60, reason = null }) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const r = await engine().lock(resource, session, ttl_minutes, reason);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_lock', args: { resource, session, ttl_minutes },
          _ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_bb_unlock ───────────────────────────────────────────────

function registerBbUnlockTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_unlock',
    'Libérer un verrou de ressource. ' +
    'Seule la session propriétaire peut déverrouiller. ' +
    'Retourne { ok, released } ou { ok, released:false, error:"WRONG_SESSION" }.',
    {
      resource: z.string().describe('Ressource à déverrouiller'),
      session:  z.string().describe('Session propriétaire du verrou'),
    },
    async ({ resource, session }) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const r = await engine().unlock(resource, session);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_unlock', args: { resource, session },
          _ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_bb_snapshot ─────────────────────────────────────────────

function registerBbSnapshotTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_snapshot',
    'Vue d\'ensemble du blackboard (ou d\'un namespace). ' +
    'format:"summary" (défaut) → { total_slots, active_locks, namespaces, active_sessions, recent }. ' +
    'format:"json" → données brutes complètes. ' +
    'C\'est la commande du trigger `bb` dans AGENTS.md.',
    {
      namespace: z.string().optional().describe('Restreindre à un namespace (ex: "ticket/", "sandbox/05-building/")'),
      format:    z.enum(['summary', 'json']).optional().describe('Format de sortie (défaut: "summary")'),
    },
    async ({ namespace = null, format = 'summary' }) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const r = await engine().snapshot(namespace, format);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_snapshot', args: { namespace, format },
          _ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_bb_clear ────────────────────────────────────────────────

function registerBbClearTool(srv) {
  const { z } = require('zod');
  srv.tool(
    'chorus_bb_clear',
    'Purge sélective des slots du blackboard. ' +
    'expired_only:true (défaut) → supprime uniquement les slots TTL expirés. ' +
    'expired_only:false → requiert un namespace (sécurité UNSAFE_CLEAR). ' +
    'Retourne { ok, deleted_count, keys_deleted[] }.',
    {
      session:      z.string().describe('Session qui purge (loggué pour auditabilité)'),
      namespace:    z.string().optional().describe('Restreindre la purge à un namespace'),
      expired_only: z.boolean().optional().describe('Purger uniquement les TTL expirés (défaut: true)'),
    },
    async ({ session, namespace = null, expired_only = true }) => {
      const start = Date.now(); let _ok = true; let errorCode = null;
      try {
        const r = await engine().clear(namespace, expired_only, session);
        if (!r.ok) { _ok = false; errorCode = r.error; }
        return ok(r);
      } catch (err) {
        _ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_bb_clear', args: { session, namespace, expired_only },
          _ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Enregistrement groupé ─────────────────────────────────────────────────

function registerBlackboardTools(server) {
  registerBbSetTool(server);
  registerBbGetTool(server);
  registerBbQueryTool(server);
  registerBbDeleteTool(server);
  registerBbLockTool(server);
  registerBbUnlockTool(server);
  registerBbSnapshotTool(server);
  registerBbClearTool(server);
}

module.exports = {
  registerBlackboardTools,
  resetEngine,  // exporté pour les tests
};
