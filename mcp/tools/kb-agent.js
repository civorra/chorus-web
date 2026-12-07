/**
 * mcp/tools/kb-agent.js — ENG-088 : données KB structurées pour les skills d'import
 *
 * 2 tools read-only :
 *   chorus_kb_agent_slots  — slot dictionary + frame catalogue d'un agent KB
 *   chorus_kb_aliases      — lookup d'un terme dans les alias d'un agent
 *
 * Remplace la lecture complète de <slug>.org dans chorus-import-project Phase 3
 * et chorus-audit-import Phase 1 : −94% de contexte LLM pour la phase d'alignement.
 *
 * Parser : sections tabulaires du fichier org uniquement (Dictionnaire des slots,
 *   Catalogue des Frames, Ontologie § Thésaurus / Aliases). Le contenu narratif
 *   (Contraintes & Pitfalls, exemples) n'est PAS extrait — il reste accessible via
 *   eca__read_file pour les cas ambigus nécessitant un raisonnement dense.
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { logToolCall } = require('../logger');
// zod chargé lazily dans registerKbAgentTools (non disponible hors conteneur Docker)

const SANDBOXES_DIR = () => process.env.SANDBOXES || '/chorus/engine/sandboxes';

// ── Utilitaires org-mode ──────────────────────────────────────────────────

/**
 * Extrait le bloc de texte entre une section de niveau N et la prochaine
 * section de niveau ≤ N.
 * headingPattern : regex qui matche la ligne de titre (ex: /^\* Catalogue/)
 */
function extractSection(lines, headingPattern, stopLevel = 1) {
  const start = lines.findIndex(l => headingPattern.test(l));
  if (start === -1) return [];
  const stopRe = new RegExp(`^\\*{1,${stopLevel}}\\s+\\S`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (stopRe.test(lines[i]) && lines[i] !== lines[start]) { end = i; break; }
  }
  return lines.slice(start, end);
}

/**
 * Parse les lignes d'un tableau org-mode en tableaux de cellules.
 * Ignore les séparateurs `|---|---|`.
 */
function parseOrgTable(lines) {
  return lines
    .filter(l => l.trim().startsWith('|') && !/^\|[-+:]+\|?$/.test(l.trim()))
    .map(l => l.trim().split('|').slice(1, -1).map(c => c.trim()))
    .filter(cells => cells.length > 0 && cells[0] !== '');
}

/**
 * Extrait les colonnes d'une ligne "Slots d'entrée : slot1, slot2, ..."
 * et "Slots optionnels: slot1, ..."
 */
function parseSlotsLine(line) {
  const m = line.match(/Slots\s+(?:d['']entr[ée]e|optionnels)\s*:\s*(.+)/i);
  if (!m) return [];
  return m[1].split(',').map(s => s.trim()).filter(Boolean);
}

// ── Parser principal ──────────────────────────────────────────────────────

/**
 * Parse le fichier <slug>.org et retourne les données structurées :
 * { slots, frames, aliases }
 */
function parseAgentOrg(orgPath) {
  const content = fs.readFileSync(orgPath, 'utf8');
  const lines   = content.split('\n');

  // ── 1. Dictionnaire des slots ───────────────────────────────────────
  const slotSection = extractSection(lines, /^\* Dictionnaire des slots\b/, 1);
  const slotRows    = parseOrgTable(slotSection);
  const slots = {};
  for (const row of slotRows) {
    if (row.length < 2) continue;
    const name = row[0];
    if (!name || name.startsWith('Slot')) continue;
    const type = row[1] || '';
    const desc = row[2] || '';
    // Extraire les seuils numériques depuis la description
    const thresholds = [];
    for (const m of desc.matchAll(/[≥≤<>]=?\s*([\d.,]+)\s*([a-zA-Z°%]*)/g)) {
      const val = parseFloat(m[1].replace(',', '.'));
      if (!isNaN(val)) thresholds.push(val);
    }
    slots[name] = {
      type:       type.toLowerCase(),
      description: desc.slice(0, 120),
      ...(thresholds.length ? { threshold: thresholds[0] } : {}),
    };
  }

  // ── 2. Catalogue des Frames ─────────────────────────────────────────
  const frameSection = extractSection(lines, /^\* Catalogue des Frames\b/, 1);
  const frames = {};

  let currentRequired = [];
  let currentOptional = [];

  for (const line of frameSection) {
    // "   *** type_element = <name>" → (peut être indenté)
    const teMatch = line.match(/^\s*\*{3,}\s+type_element\s*=\s*(\w+)/);
    if (teMatch) {
      frames[teMatch[1]] = {
        required: [...currentRequired],
        optional: [...currentOptional],
      };
      continue;
    }
    // "** FrameName" → nouveau groupe de frames, réinitialise les slots
    if (/^\s*\*{2}\s+\S/.test(line) && !/^\s*\*{3}/.test(line)) {
      currentRequired = [];
      currentOptional = [];
    }
    // "Slots d'entrée : ..."
    if (/Slots\s+d['']entr[ée]e/i.test(line)) {
      currentRequired = parseSlotsLine(line);
    }
    // "Slots optionnels: ..."
    if (/Slots\s+optionnels/i.test(line)) {
      currentOptional = parseSlotsLine(line);
    }
  }

  // ── 3. Aliases (Ontologie § Thésaurus + sections ** Aliases) ────────
  const aliases = {};   // term (lowercase) → { type_element, source }

  // 3a. Ontologie § Thésaurus extensions
  const ontoSection = extractSection(lines, /^\* Ontologie\b/, 1);
  const thesSection = extractSection(ontoSection, /^\*{2}\s+Th[ée]saurus\b/, 2);
  const thesRows    = parseOrgTable(thesSection);
  for (const row of thesRows) {
    if (row.length < 2 || !row[0] || row[0].startsWith('Terme')) continue;
    const term    = row[0].toLowerCase().trim();
    const equiv   = row[1].trim();
    // Equiv peut contenir plusieurs type_elements séparés par " / "
    const types = equiv.split('/').map(t => t.trim()).filter(Boolean);
    if (types.length > 0) {
      aliases[term] = { type_element: types[0], all: types, source: 'thesaurus' };
    }
  }

  // 3b. Sections "** Aliases" explicites
  const aliasSection = extractSection(lines, /^\*{1,2}\s+Aliases\b/, 2);
  const aliasRows    = parseOrgTable(aliasSection);
  for (const row of aliasRows) {
    if (row.length < 2 || !row[0] || row[0].startsWith('Terme') || row[0].startsWith('Project')) continue;
    const term      = row[0].toLowerCase().trim();
    const typeElem  = row[1].trim();
    if (typeElem && !typeElem.startsWith('Equivalent')) {
      aliases[term] = { type_element: typeElem, source: 'aliases' };
    }
  }

  return { slots, frames, aliases, type_elements: Object.keys(frames) };
}

// ── Tool : chorus_kb_agent_slots ─────────────────────────────────────────

function registerKbAgentTools(srv) {
  const { z } = require('zod');  // lazy — disponible dans mcp/node_modules

  srv.tool(
    'chorus_kb_agent_slots',
    'Retourne le dictionnaire de slots et le catalogue de Frames d\'un agent KB (données tabulaires uniquement). Remplace eca__read_file(<slug>.org) pour la validation des types et slots dans chorus-import-project Phase 3.',
    {
      sandbox: z.string().describe('Nom du sandbox (ex: 03-contruction-bois-HABITATION)'),
      agent:   z.string().describe('Slug de l\'agent (ex: agent-accessibilite-pmr)'),
    },
    async ({ sandbox, agent }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const orgPath = path.join(SANDBOXES_DIR(), sandbox, 'agent', 'chorus', `${agent}.org`);
        if (!fs.existsSync(orgPath)) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            error: 'NOT_FOUND',
            message: `Agent org non trouvé : ${agent}.org dans sandbox "${sandbox}"`,
          }) }] };
        }
        const { slots, frames } = parseAgentOrg(orgPath);
        const result = { agent, sandbox, slots, frames,
          type_elements: Object.keys(frames),
          slot_count: Object.keys(slots).length,
          frame_count: Object.keys(frames).length,
        };
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({
          error: 'PARSE_ERROR', message: err.message,
        }) }] };
      } finally {
        logToolCall({ tool: 'chorus_kb_agent_slots', args: { sandbox, agent },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );

  // ── Tool : chorus_kb_aliases ──────────────────────────────────────────

  srv.tool(
    'chorus_kb_aliases',
    'Cherche si un terme brut (extrait du document source) correspond à un type_element connu dans les Aliases d\'un agent KB. Lookup ponctuel — évite de charger tout le fichier .org pour une recherche.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent à interroger'),
      term:    z.string().describe('Terme brut tel qu\'il apparaît dans le document source'),
    },
    async ({ sandbox, agent, term }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const orgPath = path.join(SANDBOXES_DIR(), sandbox, 'agent', 'chorus', `${agent}.org`);
        if (!fs.existsSync(orgPath)) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            found: false, error: 'NOT_FOUND',
            message: `Agent org non trouvé : ${agent}.org`,
          }) }] };
        }
        const { aliases } = parseAgentOrg(orgPath);
        const key     = term.toLowerCase().trim();
        const hit     = aliases[key];

        // Si pas de match exact, chercher un match partiel
        let confidence = 'exact';
        let matched    = hit;
        if (!hit) {
          // Chercher si le terme contient une entrée connue ou vice-versa
          const partial = Object.entries(aliases).find(([k]) =>
            key.includes(k) || k.includes(key)
          );
          if (partial) {
            matched    = partial[1];
            confidence = 'partial';
          }
        }

        if (matched) {
          return { content: [{ type: 'text', text: JSON.stringify({
            found:        true,
            type_element: matched.type_element,
            all_types:    matched.all || [matched.type_element],
            confidence,
            alias_source: matched.source,
          }) }] };
        }
        return { content: [{ type: 'text', text: JSON.stringify({ found: false }) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({
          found: false, error: 'PARSE_ERROR', message: err.message,
        }) }] };
      } finally {
        logToolCall({ tool: 'chorus_kb_aliases', args: { sandbox, agent, term },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_kb_all_agents ──────────────────────────────────────────

function registerKbAllAgentsTool(srv) {
  const { z } = require('zod');  // lazy — disponible dans mcp/node_modules

  srv.tool(
    'chorus_kb_all_agents',
    'Retourne en 1 appel les données KB structurées de TOUS les agents d\'un sandbox (batch de chorus_kb_agent_slots). Utilisé par chorus-create-project et chorus-stress pour dériver les thresholds et frames sans charger N fichiers .org.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
    },
    async ({ sandbox }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const agentDir = path.join(SANDBOXES_DIR(), sandbox, 'agent', 'chorus');
        if (!fs.existsSync(agentDir)) {
          return { content: [{ type: 'text', text: JSON.stringify({
            agents: [], by_agent: {}, all_type_elements: [], all_slots: {},
            reason: `agent/chorus/ absent dans sandbox "${sandbox}"`,
          }) }] };
        }

        const orgFiles = fs.readdirSync(agentDir)
          .filter(f => f.endsWith('.org') && f !== 'index.org')
          .sort();

        const by_agent = {};
        const all_type_elements = new Set();
        const all_slots = {};

        for (const f of orgFiles) {
          const slug = f.replace(/\.org$/, '');
          try {
            const data = parseAgentOrg(path.join(agentDir, f));
            by_agent[slug] = {
              slots:         data.slots,
              frames:        data.frames,
              type_elements: data.type_elements,
              slot_count:    Object.keys(data.slots).length,
              frame_count:   Object.keys(data.frames).length,
            };
            data.type_elements.forEach(t => all_type_elements.add(t));
            Object.assign(all_slots, data.slots);
          } catch (err) {
            by_agent[slug] = { error: err.message, slots: {}, frames: {}, type_elements: [] };
          }
        }

        const result = {
          sandbox,
          agents:            orgFiles.map(f => f.replace(/\.org$/, '')),
          by_agent,
          all_type_elements: [...all_type_elements].sort(),
          all_slots,
          agent_count:       orgFiles.length,
          total_type_elements: all_type_elements.size,
          total_slots:       Object.keys(all_slots).length,
        };
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({
          error: 'ERROR', message: err.message,
        }) }] };
      } finally {
        logToolCall({ tool: 'chorus_kb_all_agents', args: { sandbox },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_kb_rule_catalog ────────────────────────────────────────

function registerKbRuleCatalogTool(srv) {
  const { z } = require('zod');  // lazy — disponible dans mcp/node_modules

  srv.tool(
    'chorus_kb_rule_catalog',
    'Retourne le catalogue de règles d\'un agent KB (section * Catalogue des règles du .org). ' +
    'Utilisé par chorus-audit-rules Phase 2.1 et chorus-kb-maintenance Phase 5.2 pour vérifier ' +
    'la bijection YAML ↔ Rule Catalog sans charger tout le .org.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent (ex: agent-accessibilite-pmr)'),
    },
    async ({ sandbox, agent }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const orgPath = path.join(SANDBOXES_DIR(), sandbox, 'agent', 'chorus', `${agent}.org`);
        if (!fs.existsSync(orgPath)) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            error: 'NOT_FOUND',
            message: `Agent org non trouvé : ${agent}.org dans sandbox "${sandbox}"`,
          }) }] };
        }
        const rules = parseRuleCatalog(orgPath);
        return { content: [{ type: 'text', text: JSON.stringify({
          agent,
          sandbox,
          rules,
          rule_count: rules.length,
        }) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({
          error: 'PARSE_ERROR', message: err.message,
        }) }] };
      } finally {
        logToolCall({ tool: 'chorus_kb_rule_catalog', args: { sandbox, agent },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

/**
 * Parse la section "* Catalogue des règles" d'un fichier .org.
 * Retourne [{id, file, frame, corpus_ref, verdict}]
 * - id         : "R01" (colonne 1)
 * - file       : "r01-cheminement-ext.yml" (colonne 2 + ".yml")
 * - frame      : "Cheminement" (colonne 3)
 * - corpus_ref : "Art. 2 §II.2 arrête-PMR" (colonne 4)
 * - verdict    : "verdict_cheminement" (colonne 5)
 */
function parseRuleCatalog(orgPath) {
  const content = fs.readFileSync(orgPath, 'utf8');
  const lines   = content.split('\n');

  // Trouver la section * Catalogue des règles (ou * Catalogue de règles)
  const start = lines.findIndex(l => /^\*\s+Catalogue\s+des?\s+règles\b/i.test(l.trim()));
  if (start === -1) return [];

  // Fin = prochaine section level 1
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\*\s+\S/.test(lines[i])) { end = i; break; }
  }

  const rows = lines.slice(start, end)
    .filter(l => l.trim().startsWith('|') && !/^\|[-+:]+\|?$/.test(l.trim()))
    .map(l => l.trim().split('|').slice(1, -1).map(c => c.trim()));

  const rules = [];
  for (const cells of rows) {
    if (!cells[0] || cells[0] === 'ID' || cells[0] === '#') continue;
    const id    = cells[0].trim();
    const slug  = cells[1] ? cells[1].trim() : '';
    // Ajouter .yml si absent
    const file  = slug ? (slug.endsWith('.yml') ? slug : `${slug}.yml`) : '';
    rules.push({
      id,
      file,
      frame:      cells[2] ? cells[2].trim() : '',
      corpus_ref: cells[3] ? cells[3].trim() : '',
      verdict:    cells[4] ? cells[4].trim() : '',
    });
  }
  return rules;
}

module.exports = { registerKbAgentTools, registerKbAllAgentsTool,
                   registerKbRuleCatalogTool, parseAgentOrg, parseRuleCatalog };
