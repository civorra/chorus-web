/**
 * mcp/logger.js — Log structuré JSON pour le service MCP
 *
 * Chaque appel outil produit une ligne JSON sur stdout (docker logs)
 * et dans un fichier rotatif journalier (MCP_LOG_DIR ou /chorus/web/mcp/logs/).
 *
 * Format d'une ligne :
 * {
 *   "ts"         : "2026-12-07T14:23:01.234Z",
 *   "tool"       : "bb_set",
 *   "args"       : {"key":"session/eca-1/ctx","project":"chorus","session":"eca-1"},
 *   "consumer"   : "eca-skill",          // X-Chorus-Client header
 *   "ok"         : true,
 *   "error_code" : null,                 // ex: "NOT_FOUND", "WIP_LOCKED"
 *   "duration_ms": 12
 * }
 *
 * Analyse rapide :
 *   docker logs web-mcp-blackboard-1 -f                          # live
 *   docker logs web-mcp-blackboard-1 | jq -r '.tool' | sort | uniq -c
 *   docker logs web-mcp-blackboard-1 | jq 'select(.ok == false)' # erreurs
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

// Stockage du contexte de requête (consumer) propagé via AsyncLocalStorage
// Pas de dépendance à la requête HTTP dans les tool handlers.
const requestCtx = new AsyncLocalStorage();

/** Lance fn() avec le consumer associé à cette requête. */
function runWithConsumer(consumer, fn) {
  return requestCtx.run({ consumer }, fn);
}

/** Retourne le consumer de la requête courante, ou 'unknown'. */
function currentConsumer() {
  return requestCtx.getStore()?.consumer || 'unknown';
}

const LOG_DIR = process.env.MCP_LOG_DIR || '/chorus/web/mcp/logs';

function _logFilePath() {
  const date = new Date().toISOString().slice(0, 10);
  return path.join(LOG_DIR, `mcp-${date}.ndjson`);
}

function _write(line) {
  // 1) stdout — capturé par `docker logs`
  process.stdout.write(line + '\n');
  // 2) fichier rotatif journalier — persistant pour analyse
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(_logFilePath(), line + '\n', 'utf8');
  } catch { /* non-bloquant — le log fichier est best-effort */ }
}

/**
 * Loggue un appel outil MCP.
 *
 * @param {object} opts
 * @param {string}  opts.tool        - nom du tool MCP
 * @param {object}  opts.args        - arguments (sandbox, entity, term, ...)
 * @param {string}  opts.consumer    - X-Chorus-Client ou 'unknown'
 * @param {boolean} opts.ok          - résultat de l'appel
 * @param {string}  [opts.error_code]- code d'erreur si !ok
 * @param {number}  opts.duration_ms - durée de l'appel
 */
function logToolCall({ tool, args, ok, error_code, duration_ms }) {
  const entry = {
    ts:          new Date().toISOString(),
    tool,
    args:        _sanitizeArgs(args),
    consumer:    currentConsumer(),
    ok,
    error_code:  error_code || null,
    duration_ms: Math.round(duration_ms),
  };
  _write(JSON.stringify(entry));
}

/**
 * Loggue un événement non-outil (health check, tools/list, erreur serveur).
 */
function logEvent({ event, detail, duration_ms }) {
  const entry = {
    ts:          new Date().toISOString(),
    event,
    detail:      detail || null,
    consumer:    currentConsumer(),
    duration_ms: Math.round(duration_ms || 0),
  };
  _write(JSON.stringify(entry));
}

/**
 * Sanitize les args pour le log :
 *   - tronque les valeurs string > 120 chars (corpus volumineux)
 *   - conserve sandbox, entity, term, decision, gap_id intacts
 */
function _sanitizeArgs(args) {
  if (!args || typeof args !== 'object') return args;
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string' && v.length > 120) {
      out[k] = v.slice(0, 120) + '…';
    } else {
      out[k] = v;
    }
  }
  return out;
}

module.exports = { logToolCall, logEvent, runWithConsumer, currentConsumer };
