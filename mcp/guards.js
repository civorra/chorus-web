/**
 * mcp/guards.js — Guards transversaux du service MCP
 *
 * - checkWipLock     : détecte .chorus-wip.md → 423
 * - checkWhitelist   : valide le chemin relatif contre la liste blanche MVP → 403
 * - atomicWrite      : écriture tmp → fsync → rename (POSIX atomique)
 * - errorResponse    : formate une erreur en réponse MCP structurée
 */

'use strict';

const fs   = require('fs');
const path = require('path');

const SANDBOXES_DIR = () => process.env.SANDBOXES || '/chorus/engine/sandboxes';

// ── Liste blanche MVP ─────────────────────────────────────────────────────
//
// Seuls ces deux patterns (relatifs à la racine sandbox) sont accessibles
// en écriture par le service MCP.
//
//   workspace/<entity>/thesaurus.org     ← chorus_thesaurus_resolve / add
//   workspace/<entity>/project-import-*.json  ← chorus_audit_patch
//
// Les fichiers KB core (agent/chorus/*.org, rules/**/*.yml, Helpers.pm,
// .kb-hash) ne sont JAMAIS touchés — violation → 403.

const RE_THESAURUS    = /^workspace\/[^/]+\/thesaurus\.org$/;
const RE_PROJECT_JSON = /^workspace\/[^/]+\/project-import-[^/]+\.json$/;

// ── Helpers ───────────────────────────────────────────────────────────────

function sandboxPath(sandbox) {
  return path.join(SANDBOXES_DIR(), sandbox);
}

/**
 * Lance une erreur 423 si .chorus-wip.md est présent dans le sandbox.
 * chorus-feed et MCP ne doivent jamais écrire en même temps.
 */
function checkWipLock(sandbox) {
  const wip = path.join(sandboxPath(sandbox), '.chorus-wip.md');
  if (fs.existsSync(wip)) {
    const err = new Error(
      `Sandbox "${sandbox}" locked by an active chorus-feed session (.chorus-wip.md present)`
    );
    err.code       = 'WIP_LOCKED';
    err.httpStatus = 423;
    throw err;
  }
}

/**
 * Vérifie que le chemin relatif (depuis la racine sandbox) est dans la
 * liste blanche avant toute écriture. Lance 403 sinon.
 *
 * @param {string} relPath  chemin relatif, ex: "workspace/batiment/thesaurus.org"
 */
function checkWhitelist(relPath) {
  if (!RE_THESAURUS.test(relPath) && !RE_PROJECT_JSON.test(relPath)) {
    const err = new Error(`Path not in MCP write whitelist: "${relPath}"`);
    err.code       = 'WHITELIST_VIOLATION';
    err.httpStatus = 403;
    throw err;
  }
}

/**
 * Écriture atomique POSIX : écrit dans <path>.mcp.tmp, fsync, puis rename.
 * rename(2) est atomique → pas de fenêtre de corruption même en cas de crash.
 */
function atomicWrite(filePath, content) {
  const tmp = `${filePath}.mcp.tmp`;
  const fd  = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

/**
 * Formate une Error en réponse MCP d'erreur structurée.
 * { ok, error (code), message }
 */
function errorResponse(err) {
  const code = err.code || 'INTERNAL_ERROR';
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({ ok: false, error: code, message: err.message }),
    }],
    isError: true,
  };
}

module.exports = { sandboxPath, checkWipLock, checkWhitelist, atomicWrite, errorResponse };
