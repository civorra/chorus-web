'use strict';
/**
 * mcp/lib/utils/atomic-write.js — Utilitaires génériques (WEB-079)
 *
 * Extraits de mcp/guards.js : fonctions sans dépendance Chorus.
 * Utilisables dans tout contexte MCP (blackboard, outils tiers, etc.)
 */

const fs = require('fs');

/**
 * Écriture atomique POSIX : écrit dans <path>.mcp.tmp, fsync, puis rename.
 * rename(2) est atomique → pas de fenêtre de corruption même en cas de crash.
 *
 * @param {string} filePath — chemin absolu du fichier cible
 * @param {string} content  — contenu à écrire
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
 *
 * @param {Error} err
 * @returns {{ content: [{type, text}], isError: true }}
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

module.exports = { atomicWrite, errorResponse };
