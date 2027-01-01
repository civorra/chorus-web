/**
 * mcp/tools/thesaurus.js — Outils MCP de gestion du thésaurus (write)
 *
 * - chorus_thesaurus_resolve : déplace un terme Pending → Confirmed ou Out-of-scope
 * - chorus_thesaurus_add     : ajoute un alias directement en Confirmed (bypass Pending)
 *
 * Thésaurus ciblé : workspace/<entity>/thesaurus.org (WEB-027, Niveau 3).
 * Écriture atomique via guards.atomicWrite. Guard WIP + liste blanche appliqués.
 *
 * Nomenclature (ENG-085) :
 *   term  = project term (colonne 0 de Pending — ce que l'ingénieur a écrit dans son projet)
 *   alias = KB type_element cible (colonne 1 de Aliases — ce que le moteur connaît)
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { sandboxPath, checkWipLock, checkWhitelist } = require('../guards');
const { atomicWrite, errorResponse } = require('../lib/utils/atomic-write');
const { logToolCall } = require('../logger');

// ── Helpers org-mode minimaux ─────────────────────────────────────────────

/**
 * Localise une section org (* ou **) par heading regex.
 * Retourne { headingIdx, start, end } ou null.
 */
function _findSection(lines, regex) {
  const idx = lines.findIndex(l => regex.test(l.trim()));
  if (idx === -1) return null;
  const level = (lines[idx].match(/^\*+/) || ['*'])[0].length;
  let end = lines.length;
  for (let i = idx + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(\*+)\s+\S/);
    if (m && m[1].length <= level) { end = i; break; }
  }
  return { headingIdx: idx, start: idx + 1, end };
}

/**
 * Trouve l'index du dernier data-row (ligne non-séparateur) dans la plage
 * [start, end[ d'une section org-table.
 */
function _findLastDataRow(lines, start, end) {
  let last = null;
  for (let i = start; i < end; i++) {
    const t = lines[i].trim();
    if (!t.startsWith('|')) continue;
    if (/^\|[-+]+\|?$/.test(t)) continue;  // séparateur
    last = i;
  }
  return last;
}

/** Formate des cellules en ligne org-table (style chorus : 2 espaces d'indent). */
function _makeRow(cells) {
  return `  | ${cells.join(' | ')} |`;
}

/** Résout le chemin workspace/<entity>/thesaurus.org pour un sandbox. */
function _thesaurusPath(sbPath, entity) {
  return path.join(sbPath, 'workspace', entity, 'thesaurus.org');
}

// ── chorus_thesaurus_resolve ──────────────────────────────────────────────

async function resolveThesaurus({ sandbox, entity, term, decision, alias, source_import }) {
  const _t = Date.now();
  try {
    checkWipLock(sandbox);
    const relPath = `workspace/${entity}/thesaurus.org`;
    checkWhitelist(relPath);

    const sbPath  = sandboxPath(sandbox);
    const orgPath = _thesaurusPath(sbPath, entity);

    if (!fs.existsSync(orgPath)) {
      return errorResponse(Object.assign(
        new Error(`Thesaurus not found for entity "${entity}" in sandbox "${sandbox}"`),
        { code: 'NOT_FOUND' }
      ));
    }

    const content = fs.readFileSync(orgPath, 'utf8');
    const lines   = content.split('\n');
    const today   = new Date().toISOString().slice(0, 10);

    // 1) Localiser la section Pending et la ligne correspondant à term
    const pendingBounds = _findSection(lines, /^\*\s+Pending$/i);
    if (!pendingBounds) {
      return errorResponse(Object.assign(
        new Error(`Section "* Pending" not found in ${entity}/thesaurus.org`),
        { code: 'NOT_FOUND' }
      ));
    }

    let rowIdx    = -1;
    let rowCells  = null;
    for (let i = pendingBounds.start; i < pendingBounds.end; i++) {
      const t = lines[i].trim();
      if (!t.startsWith('|') || /^\|[-+]+\|?$/.test(t)) continue;
      const cells = t.split('|').slice(1, -1).map(c => c.trim());
      if (cells[0] !== term) continue;
      // si source_import fourni, vérifier la colonne 3
      if (source_import && cells[3] && cells[3] !== source_import) continue;
      rowIdx   = i;
      rowCells = cells;
      break;
    }

    if (rowIdx === -1) {
      return errorResponse(Object.assign(
        new Error(`Term "${term}" not found in Pending section of ${entity}/thesaurus.org`),
        { code: 'NOT_FOUND' }
      ));
    }

    // 2) Supprimer la ligne de Pending
    lines.splice(rowIdx, 1);

    // 3) Ajouter dans la section cible
    if (decision === 'confirmed') {
      if (!alias) {
        return errorResponse(Object.assign(
          new Error('"alias" (KB type_element) is required when decision="confirmed"'),
          { code: 'INTERNAL_ERROR' }
        ));
      }
      const confidence = `✅ confirmed (mcp ${today})`;
      const teRow = _makeRow([
        term, alias, confidence,
        rowCells[3] || '—', '—', entity,
      ]);

      const teBounds = _findSection(lines, /^\*\s+Aliases\s*(—|-)\s*type_element/i);
      if (!teBounds) {
        return errorResponse(Object.assign(
          new Error(`Section "* Aliases — type_element" not found in ${entity}/thesaurus.org`),
          { code: 'NOT_FOUND' }
        ));
      }
      const lastRow = _findLastDataRow(lines, teBounds.start, teBounds.end);
      if (lastRow !== null) lines.splice(lastRow + 1, 0, teRow);
      else                  lines.splice(teBounds.end,  0, teRow);

    } else {  // out_of_scope
      const outRow = _makeRow([term, rowCells[1] || '—', '—', rowCells[3] || '—']);

      const outBounds = _findSection(lines, /^\*\s+Out-of-scope/i);
      if (!outBounds) {
        return errorResponse(Object.assign(
          new Error(`Section "* Out-of-scope" not found in ${entity}/thesaurus.org`),
          { code: 'NOT_FOUND' }
        ));
      }
      const lastRow = _findLastDataRow(lines, outBounds.start, outBounds.end);
      if (lastRow !== null) lines.splice(lastRow + 1, 0, outRow);
      else                  lines.splice(outBounds.end,  0, outRow);
    }

    // 4) Compter les entrées Confirmed après modification (pour la réponse)
    const finalLines    = lines;
    const teBoundsF     = _findSection(finalLines, /^\*\s+Aliases\s*(—|-)\s*type_element/i);
    let   entries_count = 0;
    if (teBoundsF) {
      for (let i = teBoundsF.start; i < teBoundsF.end; i++) {
        const t = finalLines[i].trim();
        if (!t.startsWith('|') || /^\|[-+]+\|?$/.test(t)) continue;
        const cells = t.split('|').slice(1, -1).map(c => c.trim());
        if (cells[0] && cells[0] !== 'Project term') entries_count++;
      }
    }

    // 5) Écriture atomique
    atomicWrite(orgPath, lines.join('\n'));

    logToolCall({ tool: 'chorus_thesaurus_resolve',
      args: { sandbox, entity, term, decision },
      ok: true, duration_ms: Date.now() - _t });
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ ok: true, shard_updated: relPath, entries_count }),
      }],
    };

  } catch (err) {
    logToolCall({ tool: 'chorus_thesaurus_resolve',
      args: { sandbox, entity, term, decision },
      ok: false, error_code: err.code || 'INTERNAL_ERROR', duration_ms: Date.now() - _t });
    return errorResponse(err);
  }
}

// ── chorus_thesaurus_add ──────────────────────────────────────────────────

async function addThesaurus({ sandbox, entity, term, alias }) {
  const _t = Date.now();
  try {
    checkWipLock(sandbox);
    const relPath = `workspace/${entity}/thesaurus.org`;
    checkWhitelist(relPath);

    const sbPath  = sandboxPath(sandbox);
    const orgPath = _thesaurusPath(sbPath, entity);
    const today   = new Date().toISOString().slice(0, 10);

    if (!fs.existsSync(orgPath)) {
      return errorResponse(Object.assign(
        new Error(`Thesaurus not found for entity "${entity}" in sandbox "${sandbox}"`),
        { code: 'NOT_FOUND' }
      ));
    }

    const content = fs.readFileSync(orgPath, 'utf8');
    const lines   = content.split('\n');

    // Localiser Aliases — type_element
    const teBounds = _findSection(lines, /^\*\s+Aliases\s*(—|-)\s*type_element/i);
    if (!teBounds) {
      return errorResponse(Object.assign(
        new Error(`Section "* Aliases — type_element" not found in ${entity}/thesaurus.org`),
        { code: 'NOT_FOUND' }
      ));
    }

    // Vérifier doublon (term + alias)
    for (let i = teBounds.start; i < teBounds.end; i++) {
      const t = lines[i].trim();
      if (!t.startsWith('|') || /^\|[-+]+\|?$/.test(t)) continue;
      const cells = t.split('|').slice(1, -1).map(c => c.trim());
      if (cells[0] === term && cells[1] === alias) {
        return errorResponse(Object.assign(
          new Error(`Alias already exists: "${term}" → "${alias}"`),
          { code: 'CONFLICT' }
        ));
      }
    }

    // Insérer la nouvelle ligne
    const confidence = `✅ confirmed (mcp-add ${today})`;
    const teRow  = _makeRow([term, alias, confidence, '—', '—', entity]);
    const lastRow = _findLastDataRow(lines, teBounds.start, teBounds.end);
    if (lastRow !== null) lines.splice(lastRow + 1, 0, teRow);
    else                  lines.splice(teBounds.end,  0, teRow);

    atomicWrite(orgPath, lines.join('\n'));

    logToolCall({ tool: 'chorus_thesaurus_add',
      args: { sandbox, entity, term, alias },
      ok: true, duration_ms: Date.now() - _t });
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ ok: true, shard_updated: relPath }),
      }],
    };

  } catch (err) {
    logToolCall({ tool: 'chorus_thesaurus_add',
      args: { sandbox, entity, term },
      ok: false, error_code: err.code || 'INTERNAL_ERROR', duration_ms: Date.now() - _t });
    return errorResponse(err);
  }
}

// ── chorus_thesaurus_lookup ───────────────────────────────────────────────
//
// Lookup ponctuel d'un project term dans workspace/<entity>/thesaurus.org.
// Cherche dans Aliases (confirmed) puis Pending.
// Read-only — pas de WIP guard requis.

async function lookupThesaurus({ sandbox, entity, term }) {
  const _t = Date.now();
  try {
    const sbPath  = sandboxPath(sandbox);
    const orgPath = _thesaurusPath(sbPath, entity);

    if (!fs.existsSync(orgPath)) {
      logToolCall({ tool: 'chorus_thesaurus_lookup',
        args: { sandbox, entity, term },
        ok: true, duration_ms: Date.now() - _t });
      return { content: [{ type: 'text',
        text: JSON.stringify({ found: false, reason: 'thesaurus_not_found' }) }] };
    }

    const content = fs.readFileSync(orgPath, 'utf8');
    const lines   = content.split('\n');

    // 1) Aliases — type_element (Confirmed)
    const teBounds = _findSection(lines, /^\*\s+Aliases\s*(—|-)\s*type_element/i);
    if (teBounds) {
      for (let i = teBounds.start; i < teBounds.end; i++) {
        const t = lines[i].trim();
        if (!t.startsWith('|') || /^\|[-+]+\|?$/.test(t)) continue;
        const cells = t.split('|').slice(1, -1).map(c => c.trim());
        if (cells[0] === term) {
          const result = { found: true, section: 'confirmed',
            alias: cells[1] || null, confidence: cells[2] || null,
            source_import: cells[3] || null };
          logToolCall({ tool: 'chorus_thesaurus_lookup',
            args: { sandbox, entity, term },
            ok: true, duration_ms: Date.now() - _t });
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        }
      }
    }

    // 2) Pending
    const pendingBounds = _findSection(lines, /^\*\s+Pending$/i);
    if (pendingBounds) {
      for (let i = pendingBounds.start; i < pendingBounds.end; i++) {
        const t = lines[i].trim();
        if (!t.startsWith('|') || /^\|[-+]+\|?$/.test(t)) continue;
        const cells = t.split('|').slice(1, -1).map(c => c.trim());
        if (cells[0] === term) {
          const result = { found: true, section: 'pending',
            proposed: cells[1] || null, source_import: cells[3] || null };
          logToolCall({ tool: 'chorus_thesaurus_lookup',
            args: { sandbox, entity, term },
            ok: true, duration_ms: Date.now() - _t });
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        }
      }
    }

    logToolCall({ tool: 'chorus_thesaurus_lookup',
      args: { sandbox, entity, term },
      ok: true, duration_ms: Date.now() - _t });
    return { content: [{ type: 'text', text: JSON.stringify({ found: false }) }] };

  } catch (err) {
    logToolCall({ tool: 'chorus_thesaurus_lookup',
      args: { sandbox, entity, term },
      ok: false, error_code: err.code || 'INTERNAL_ERROR', duration_ms: Date.now() - _t });
    return errorResponse(err);
  }
}

// ── Enregistrement ────────────────────────────────────────────────────────

function registerThesaurusTools(server) {
  const { z } = require('zod');

  server.tool(
    'chorus_thesaurus_resolve',
    'Move a Pending term to Confirmed (with KB type_element alias) or Out-of-scope in workspace/<entity>/thesaurus.org.',
    {
      sandbox:       z.string().describe('Sandbox name'),
      entity:        z.string().describe('Entity name (thesaurus shard, e.g. "batiment")'),
      term:          z.string().describe('Project term in the Pending section (column 0)'),
      decision:      z.enum(['confirmed', 'out_of_scope']).describe('"confirmed" or "out_of_scope"'),
      alias:         z.string().optional()
                      .describe('KB type_element to map to — required when decision="confirmed"'),
      level:         z.number().int().min(1).max(3).optional()
                      .describe('Alignment confidence: 1=certain, 2=probable, 3=to_confirm'),
      source_import: z.string().optional()
                      .describe('Source import identifier (optional, helps disambiguate when multiple rows share the same term)'),
    },
    async (args) => resolveThesaurus(args)
  );

  server.tool(
    'chorus_thesaurus_add',
    'Add a new confirmed alias directly to workspace/<entity>/thesaurus.org, bypassing the Pending workflow.',
    {
      sandbox: z.string().describe('Sandbox name'),
      entity:  z.string().describe('Entity name (thesaurus shard)'),
      term:    z.string().describe('Project term to add as confirmed alias'),
      alias:   z.string().describe('KB type_element this term maps to'),
      level:   z.number().int().min(1).max(3)
                .describe('Alignment confidence: 1=certain, 2=probable, 3=to_confirm'),
    },
    async (args) => addThesaurus(args)
  );

  server.tool(
    'chorus_thesaurus_lookup',
    'Look up a project term in the entity thesaurus. Returns the first match (Confirmed > Pending). Read-only.',
    {
      sandbox: z.string().describe('Sandbox name'),
      entity:  z.string().describe('Entity name (thesaurus shard)'),
      term:    z.string().describe('Project term to look up'),
    },
    async (args) => lookupThesaurus(args)
  );
}

// Export des fonctions cœur (sans zod) pour les tests unitaires hôte
module.exports = { registerThesaurusTools, resolveThesaurus, addThesaurus, lookupThesaurus };
