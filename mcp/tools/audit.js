/**
 * mcp/tools/audit.js — Outil MCP de correction des gaps d'audit import
 *
 * - chorus_audit_patch : patch un gap "comblable" dans un project-import-*.json
 *
 * Localise le gap via _audit.gaps[].id, applique la valeur sur l'élément
 * correspondant, marque le gap "resolved". Écriture atomique.
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { sandboxPath, checkWipLock, checkWhitelist } = require('../guards');
const { atomicWrite, errorResponse } = require('../lib/utils/atomic-write');
const { logToolCall } = require('../logger');

// ── Localisation du fichier projet dans workspace/ ────────────────────────

/**
 * Cherche <filename> dans workspace/<entity>/<filename> pour toutes les
 * entités du sandbox. Retourne { fullPath, entity } ou null.
 */
function _findProjectFile(sbPath, filename) {
  const wsPath = path.join(sbPath, 'workspace');
  let entries;
  try { entries = fs.readdirSync(wsPath, { withFileTypes: true }); }
  catch { return null; }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(wsPath, entry.name, filename);
    if (fs.existsSync(candidate)) return { fullPath: candidate, entity: entry.name };
  }
  return null;
}

// ── chorus_audit_patch ────────────────────────────────────────────────────

async function patchAudit({ sandbox, project_file, gap_id, value }) {
  const _t = Date.now();
  try {
    checkWipLock(sandbox);

    const sbPath = sandboxPath(sandbox);
    const found  = _findProjectFile(sbPath, project_file);

    if (!found) {
      return errorResponse(Object.assign(
        new Error(`Project file "${project_file}" not found in workspace/ of sandbox "${sandbox}"`),
        { code: 'NOT_FOUND' }
      ));
    }

    const relPath = `workspace/${found.entity}/${project_file}`;
    checkWhitelist(relPath);

    // Lire le JSON projet
    const raw = fs.readFileSync(found.fullPath, 'utf8');
    let data;
    try { data = JSON.parse(raw); }
    catch {
      return errorResponse(Object.assign(
        new Error(`Invalid JSON in "${project_file}"`),
        { code: 'INTERNAL_ERROR' }
      ));
    }

    // Localiser le gap dans _audit.gaps[]
    const gaps   = (data._audit && Array.isArray(data._audit.gaps)) ? data._audit.gaps : [];
    const gapIdx = gaps.findIndex(g => g.id === gap_id);

    if (gapIdx === -1) {
      return errorResponse(Object.assign(
        new Error(`Gap "${gap_id}" not found in _audit.gaps`),
        { code: 'NOT_FOUND' }
      ));
    }

    const gap = gaps[gapIdx];

    // Guard: gap déjà résolu
    if (gap.gap_status === 'resolved') {
      return errorResponse(Object.assign(
        new Error(`Gap "${gap_id}" is already resolved`),
        { code: 'CONFLICT' }
      ));
    }

    // Guard: seuls les gaps "comblable" sont patchables via MCP
    if (gap.classification && gap.classification !== 'comblable') {
      return errorResponse(Object.assign(
        new Error(
          `Gap "${gap_id}" has classification "${gap.classification}" — ` +
          `only "comblable" gaps (✅) can be patched via MCP. ` +
          `"${gap.classification}" gaps require a chorus-feed --enrich or KB modification.`
        ),
        { code: 'WHITELIST_VIOLATION' }
      ));
    }

    // Récupérer element_id et field depuis le gap
    const { element_id, field } = gap;
    if (!element_id || !field) {
      return errorResponse(Object.assign(
        new Error(`Gap "${gap_id}" is missing required fields: element_id="${element_id}", field="${field}"`),
        { code: 'INTERNAL_ERROR' }
      ));
    }

    // Localiser l'élément dans elements[]
    const elements = Array.isArray(data.elements) ? data.elements : [];
    const elemIdx  = elements.findIndex(e => e.id === element_id);

    if (elemIdx === -1) {
      return errorResponse(Object.assign(
        new Error(`Element "${element_id}" not found in elements[] of "${project_file}"`),
        { code: 'NOT_FOUND' }
      ));
    }

    // Appliquer le patch
    const today = new Date().toISOString().slice(0, 10);
    data.elements[elemIdx][field] = value;

    // Mettre à jour le statut du gap
    data._audit.gaps[gapIdx].gap_status   = 'resolved';
    data._audit.gaps[gapIdx].resolved_at  = today;
    data._audit.gaps[gapIdx].resolved_via = 'mcp:chorus_audit_patch';

    // Écriture atomique
    atomicWrite(found.fullPath, JSON.stringify(data, null, 2));

    logToolCall({ tool: 'chorus_audit_patch',
      args: { sandbox, project_file, gap_id },
      ok: true, duration_ms: Date.now() - _t });
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok:            true,
          field_patched: `${element_id}.${field}`,
          gap_id,
          gap_status:    'resolved',
        }),
      }],
    };

  } catch (err) {
    logToolCall({ tool: 'chorus_audit_patch',
      args: { sandbox, project_file, gap_id },
      ok: false, error_code: err.code || 'INTERNAL_ERROR', duration_ms: Date.now() - _t });
    return errorResponse(err);
  }
}

// ── Enregistrement ────────────────────────────────────────────────────────

function registerAuditTools(server) {
  const { z } = require('zod');

  server.tool(
    'chorus_audit_patch',
    'Patch a "comblable" (✅) gap identified by chorus-audit-import: set a missing field value on the target element in a project-import JSON and mark the gap as resolved.',
    {
      sandbox:      z.string().describe('Sandbox name'),
      project_file: z.string()
                     .describe('Project JSON filename only (e.g. "project-import-1234567890.json")'),
      gap_id:       z.string().describe('Gap identifier from _audit.gaps[].id'),
      value:        z.union([z.string(), z.number(), z.boolean()])
                     .describe('Value to assign to the missing field on the element'),
    },
    async (args) => patchAudit(args)
  );
}

// Export de la fonction cœur (sans zod) pour les tests unitaires hôte
module.exports = { registerAuditTools, patchAudit };
