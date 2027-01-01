/**
 * mcp/tools/registry.js — chorus_slot_registry (read-only, ENG-087)
 *
 * Retourne tous les type_elements et slots connus dans les agents KB d'un sandbox.
 * Remplace la lecture de N fichiers agent/chorus/<slug>.org dans chorus-import-project
 * pour vérifier qu'un alias proposé correspond à un type_element connu.
 *
 * Read-only — pas de WIP guard requis.
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { sandboxPath } = require('../guards');
const { errorResponse } = require('../lib/utils/atomic-write');
const { logToolCall } = require('../logger');

// ── Parser Frame catalogue ────────────────────────────────────────────────

const FRAME_CATALOGUE_RE = /^\*+\s+(Frame\s+catalog(?:ue)?|Catalogue\s+des\s+Frames)\s*$/i;

function _extractFrames(content) {
  const lines  = content.split('\n');
  const startI = lines.findIndex(l => FRAME_CATALOGUE_RE.test(l.trim()));
  if (startI === -1) return [];

  const sectionLevel = (lines[startI].match(/^\*+/) || ['*'])[0].length;
  const frames       = [];
  let current        = null;

  for (let i = startI + 1; i < lines.length; i++) {
    const line = lines[i];
    const hm   = line.trim().match(/^(\*+)\s+(.+)/);
    if (hm) {
      const level = hm[1].length;
      if (level <= sectionLevel) break;
      if (/^type_element\s*[=~]/i.test(hm[2])) continue;
      if (level === sectionLevel + 1) {
        current = { name: hm[2].trim(), inputs: [], computed: [], optional: [] };
        frames.push(current);
      }
      continue;
    }
    if (!current) continue;

    const mIn  = line.match(/(?:Slots?\s+d['']entr[eé]e|Input\s+slots?)\s*:\s*(.+)/i);
    const mCal = line.match(/(?:Slots?\s+calcul[eé]s?|Computed\s+slots?)\s*:\s*(.+)/i);
    const mOpt = line.match(/(?:Slots?\s+optionnels?|Optional\s+slots?)\s*:\s*(.+)/i);

    if (mIn)  current.inputs   = mIn[1].replace(/[\[\]]/g, '').split(',').map(s => s.trim()).filter(Boolean);
    if (mCal) current.computed = mCal[1].replace(/[\[\]]/g, '').split(',').map(s => s.trim()).filter(Boolean);
    if (mOpt) current.optional = mOpt[1].replace(/[\[\]]/g, '').split(',').map(s => s.trim()).filter(Boolean);
  }
  return frames;
}

// ── chorus_slot_registry ──────────────────────────────────────────────────

async function slotRegistry({ sandbox }) {
  const _t = Date.now();
  try {
    const sbPath   = sandboxPath(sandbox);
    const agentDir = path.join(sbPath, 'agent', 'chorus');

    if (!fs.existsSync(agentDir)) {
      logToolCall({ tool: 'chorus_slot_registry', args: { sandbox },
        ok: true, duration_ms: Date.now() - _t });
      return { content: [{ type: 'text', text: JSON.stringify({
        agents: [], type_elements: [], slots_by_agent: {},
        reason: `agent/chorus/ absent dans sandbox "${sandbox}"`,
      }) }] };
    }

    const orgFiles = fs.readdirSync(agentDir).filter(f => f.endsWith('.org')).sort();
    const agents   = [];
    const allTypeEls   = new Set();
    const slotsByAgent = {};

    for (const f of orgFiles) {
      const agentName = f.replace(/\.org$/, '');
      let content;
      try { content = fs.readFileSync(path.join(agentDir, f), 'utf8'); }
      catch { continue; }

      const frames       = _extractFrames(content);
      const typeElements = [...new Set(frames.map(fr => fr.name))];
      const allSlots     = [...new Set(frames.flatMap(fr => [
        ...fr.inputs, ...fr.computed, ...fr.optional,
      ]))];

      typeElements.forEach(te => allTypeEls.add(te));
      agents.push(agentName);
      slotsByAgent[agentName] = { type_elements: typeElements, slots: allSlots };
    }

    logToolCall({ tool: 'chorus_slot_registry', args: { sandbox },
      ok: true, duration_ms: Date.now() - _t });
    return { content: [{ type: 'text', text: JSON.stringify({
      agents,
      type_elements: [...allTypeEls],
      slots_by_agent: slotsByAgent,
    }) }] };

  } catch (err) {
    logToolCall({ tool: 'chorus_slot_registry', args: { sandbox },
      ok: false, error_code: err.code || 'INTERNAL_ERROR', duration_ms: Date.now() - _t });
    return errorResponse(err);
  }
}

// ── Enregistrement ────────────────────────────────────────────────────────

function registerRegistryTools(server) {
  const { z } = require('zod');

  server.tool(
    'chorus_slot_registry',
    'Return all known type_elements and slots from the agent KB of a sandbox. ' +
    'Replaces reading N agent/*.org files to validate a proposed alias. Read-only.',
    { sandbox: z.string().describe('Sandbox name') },
    async (args) => slotRegistry(args)
  );
}

module.exports = { registerRegistryTools, slotRegistry };
