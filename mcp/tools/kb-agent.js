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
 * Extrait les colonnes d'une ligne déclarant des slots :
 *   FR (actuel) : "Slots d'entrée : slot1, slot2"  /  "Slots optionnels: slot1"
 *   EN (Option B ENG-034) : "Input slots : slot1"  /  "Optional slots: slot1"
 *
 * Note bilingue (ENG-034) : tous les sandboxes actuels utilisent les formes FR.
 * Les formes EN sont défensives — activées si ENG-034 choisit Option B.
 */
function parseSlotsLine(line) {
  const m = line.match(
    /(?:Slots?\s+(?:d['']entr[ée]e|optionnels?|required|input|optional|computed)|(?:Input|Required|Optional|Computed|Calculated)\s+slots?)\s*:\s*(.+)/i
  );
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
  // FR (actuel) : "* Dictionnaire des slots"
  // EN (ENG-034 Option B) : "* Slot Dictionary" / "* Slot dictionary"
  const slotSection = extractSection(lines, /^\* (?:Dictionnaire des slots|Slot [Dd]ictionar(?:y|ie))\b/, 1);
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
  // FR (actuel) : "* Catalogue des Frames"
  // EN (ENG-034 Option B) : "* Frame Catalogue" / "* Frame Catalog"
  const frameSection = extractSection(lines, /^\* (?:Catalogue des Frames|Frame [Cc]atalog(?:ue)?)\b/, 1);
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
    // "Slots d'entrée : ..." / "Input slots : ..." / "Required slots : ..."
    if (/Slots\s+d['']entr[ée]e|(?:Input|Required)\s+slots?/i.test(line)) {
      currentRequired = parseSlotsLine(line);
    }
    // "Slots optionnels: ..." / "Optional slots: ..."
    if (/Slots\s+optionnels?|Optional\s+slots?/i.test(line)) {
      currentOptional = parseSlotsLine(line);
    }
  }

  // ── 3. Aliases (Ontologie § Thésaurus + sections ** Aliases) ────────
  const aliases = {};   // term (lowercase) → { type_element, source }

  // 3a. Ontologie § Thésaurus extensions
  // FR (actuel) : "* Ontologie"
  // EN (ENG-034 Option B) : "* Ontology"
  const ontoSection = extractSection(lines, /^\* (?:Ontologie|Ontolog(?:y|ie))\b/, 1);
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

/**
 * Parse le Catalogue de règles d'un fichier <slug>.org.
 * Table org-mode attendue : | ID | fichier.yml | description |
 * Accepte : "* Catalogue de règles", "* Catalogue des règles", variantes accentuées.
 */
function parseRuleCatalog(orgPath) {
  const content = fs.readFileSync(orgPath, 'utf8');
  const lines   = content.split('\n');

  // FR (actuel) : "* Catalogue de règles" / "* Catalogue des règles"
  // EN (ENG-034 Option B) : "* Rule Catalogue" / "* Rule Catalog"
  const catalogSection = extractSection(
    lines,
    /^\* (?:Catalogue\s+(?:de|des)\s+r[èe]gles?|Rule\s+[Cc]atalog(?:ue)?)\b/i,
    1
  );
  const rows  = parseOrgTable(catalogSection);
  const rules = [];

  for (const row of rows) {
    if (row.length < 2) continue;
    const id   = row[0].trim();
    const file = row[1].trim();
    const desc = (row[2] || '').trim();
    // Ignorer les lignes d'en-tête
    if (!id || /^(ID|R[èe]gle|Regle|Rule)$/i.test(id)) continue;
    if (!file || !file.endsWith('.yml')) continue;
    rules.push({ id, file, description: desc });
  }

  return { rules, rule_count: rules.length };
}

function registerKbRuleCatalogTool(srv) {
  const { z } = require('zod');  // lazy — disponible dans mcp/node_modules

  srv.tool(
    'chorus_kb_rule_catalog',
    'Retourne le Catalogue de règles d\'un agent KB (ID, fichier .yml, description). Utilisé par chorus-audit-rules Phase 2.1 pour vérifier la bijection YAML ↔ Catalogue : chaque fichier .yml doit avoir une entrée, et vice-versa.',
    {
      sandbox: z.string().describe('Nom du sandbox (ex: 03-contruction-bois-HABITATION)'),
      agent:   z.string().describe('Slug de l\'agent (ex: agent-acoustique)'),
    },
    async ({ sandbox, agent }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const orgPath = path.join(SANDBOXES_DIR(), sandbox, 'agent', 'chorus', `${agent}.org`);
        if (!fs.existsSync(orgPath)) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            error:   'NOT_FOUND',
            message: `Agent org non trouvé : ${agent}.org dans sandbox "${sandbox}"`,
          }) }] };
        }
        const { rules, rule_count } = parseRuleCatalog(orgPath);
        return { content: [{ type: 'text', text: JSON.stringify({
          agent, sandbox, rules, rule_count,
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

// ── Tool : chorus_kb_helpers ─────────────────────────────────────────────────

/**
 * Résout le chemin de Helpers.pm pour un slug agent donné.
 * Cherche lib/**\/Agent\/<AgentClass>\/Helpers.pm sous $SANDBOX.
 * AgentClass = slug sans préfixe "agent-", mots en PascalCase.
 *   "agent-habitation-neuve" → "HabitationNeuve"
 *   "agent-erp-neufs"        → "ErpNeufs"
 */
function agentSlugToClass(slug) {
  return slug
    .replace(/^agent-/, '')
    .split('-')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

function findHelpersPm(sandboxDir, agentSlug) {
  const agentClass = agentSlugToClass(agentSlug);
  const libDir     = path.join(sandboxDir, 'lib');
  if (!fs.existsSync(libDir)) return null;

  function search(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(dir, entry.name);
      // Vérifie lib/<ns>/Agent/<AgentClass>/Helpers.pm
      const candidate = path.join(sub, 'Agent', agentClass, 'Helpers.pm');
      if (fs.existsSync(candidate)) return candidate;
      const deeper = search(sub);
      if (deeper) return deeper;
    }
    return null;
  }
  return search(libDir);
}

/**
 * Extrait les blocs "sub name { ... }" d'un contenu Perl.
 * Utilise un comptage de profondeur d'accolades pour gérer les imbrications.
 * Retourne [{name, body}]
 */
function extractPerlSubs(content) {
  const subs = [];
  const subStartRe = /^sub\s+(\w+)\s*\{/gm;
  let m;
  while ((m = subStartRe.exec(content)) !== null) {
    const name  = m[1];
    let   depth = 1;
    let   i     = m.index + m[0].length;
    const start = i;
    while (i < content.length && depth > 0) {
      if (content[i] === '{') depth++;
      else if (content[i] === '}') depth--;
      i++;
    }
    subs.push({ name, body: content.slice(start, i - 1) });
  }
  return subs;
}

/**
 * Parse Helpers.pm et retourne les données structurées.
 *
 * 3 patterns reconnus (générés par chorus-templates.md) :
 *   P1 — Hash lookup : my %h = (key => val, ...); return $h{$p} // $default;
 *   P2 — Calcul      : return ceil($x * 0.05);
 *   P3 — Comparaison : return $f->get('slot') OP val ? 'V1' : 'V2';
 *
 * Helpers ne matchant aucun pattern → parse_warnings[] (comportement safe).
 *
 * ⛔ Règle d'or (ENG-095) : ce parser ne doit JAMAIS être la source primaire
 * des valeurs threshold dans threshold_registry. Il enrichit uniquement
 * direction + coefficient + entries pour les slots déjà seedés par Passe 1 MCP.
 */
function parseHelpersPm(pmPath) {
  const content = fs.readFileSync(pmPath, 'utf8');

  // @EXPORT_OK
  const exportMatch = content.match(/@EXPORT_OK\s*=\s*qw\(([^)]+)\)/);
  const exported = exportMatch
    ? exportMatch[1].trim().split(/\s+/).filter(Boolean)
    : [];

  const subs         = extractPerlSubs(content);
  const helpers      = [];
  const parse_warnings = [];

  for (const { name, body } of subs) {
    // ── P1 — Hash lookup ────────────────────────────────────────────────────
    // my %hash = ( k1 => v1, k2 => v2, ... ); return $hash{$p} // $default;
    const hashMatch = body.match(/my\s+%\w+\s*=\s*\(([^)]+)\)/s);
    if (hashMatch) {
      const entries = [];
      const pairRe  = /(\w+)\s*=>\s*([\d.]+)/g;
      let   pair;
      while ((pair = pairRe.exec(hashMatch[1])) !== null) {
        entries.push({ key: pair[1], value: parseFloat(pair[2]) });
      }
      if (entries.length > 0) {
        const defMatch = body.match(/\/\/\s*([\d.]+)/);
        helpers.push({
          name,
          type:    'hash_lookup',
          entries,
          default: defMatch ? parseFloat(defMatch[1]) : null,
        });
        continue;
      }
    }

    // ── P2 — Calcul (ceil/floor + multiplication) ────────────────────────────
    // return ceil($x * 0.05);  /  return $x / 20;
    const ceilMatch = body.match(/return\s+(?:ceil|floor)\s*\(\s*\$\w+\s*\*\s*([\d.]+)\s*\)/);
    if (ceilMatch) {
      helpers.push({ name, type: 'calculation', operator: 'ceil_multiply', coefficient: parseFloat(ceilMatch[1]) });
      continue;
    }
    const divMatch = body.match(/return\s+(?:ceil|floor)\s*\(\s*\$\w+\s*\/\s*([\d.]+)\s*\)/);
    if (divMatch) {
      helpers.push({ name, type: 'calculation', operator: 'ceil_divide', divisor: parseFloat(divMatch[1]) });
      continue;
    }

    // ── P3 — Comparaison directe → verdict ──────────────────────────────────
    // return $f->get('slot') OP val ? 'V1' : 'V2';
    // return $v OP val ? 'V1' : 'V2';
    const cmpMatch = body.match(
      /return\s+(?:\$\w+->get\(\s*['"](\w+)['"]\s*\)|\$\w+)\s*([><=!]+)\s*([\d.]+)\s*\?\s*['"](\w+)['"]\s*:\s*['"](\w+)['"]/
    );
    if (cmpMatch) {
      helpers.push({
        name,
        type:           'threshold_check',
        slots_read:     cmpMatch[1] ? [cmpMatch[1]] : [],
        threshold:      parseFloat(cmpMatch[3]),
        direction:      cmpMatch[2],
        verdict_match:  cmpMatch[4],
        verdict_no_match: cmpMatch[5],
      });
      continue;
    }

    // ── Complexe → parse_warnings ────────────────────────────────────────────
    parse_warnings.push(name);
  }

  return {
    helpers,
    exported,
    parse_warnings,
    helper_count: subs.length,
    parsed_count: helpers.length,
  };
}

function registerKbHelpersTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_kb_helpers',
    'Parse Helpers.pm d\'un agent et retourne les fonctions helper structurées (hash_lookup, calculation, threshold_check). Utilisé par chorus-stress Phase 0.3 Passe 2 pour enrichir threshold_registry avec direction et coefficient précis. ⛔ Ne jamais utiliser pour overrider les valeurs threshold de Passe 1 (MCP org).',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent (ex: agent-habitation-neuve)'),
    },
    async ({ sandbox, agent }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbDir  = path.join(SANDBOXES_DIR(), sandbox);
        const pmPath = findHelpersPm(sbDir, agent);
        if (!pmPath) {
          return { content: [{ type: 'text', text: JSON.stringify({
            agent, sandbox, helpers: [], exported: [],
            parse_warnings: [], helper_count: 0, parsed_count: 0,
            reason: `Helpers.pm non trouvé pour ${agent} dans sandbox "${sandbox}"`,
          }) }] };
        }
        const result = parseHelpersPm(pmPath);
        return { content: [{ type: 'text', text: JSON.stringify({ agent, sandbox, ...result }) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({
          error: 'PARSE_ERROR', message: err.message,
        }) }] };
      } finally {
        logToolCall({ tool: 'chorus_kb_helpers', args: { sandbox, agent },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_kb_pitfalls_index ──────────────────────────────────────────

/**
 * Parse la section "* Contraintes & Pitfalls" (ou "* Constraints & Pitfalls")
 * d'un fichier <slug>.org et retourne un index structurel des items.
 *
 * Formats reconnus (d'après les sandboxes réels) :
 *   F1 — Liste numérotée : "  N. Art. X — titre ..."  (ex: agent-acoustique.org)
 *   F2 — Liste à puces   : "  - Art. X : titre ..."   (ex: agent-erp-neufs.org)
 *
 * Pour chaque item, extrait :
 *   - title        : première ligne de l'item (truncated à 120 chars)
 *   - rules_concerned : références R\d+ trouvées dans le texte de l'item
 *   - slots_concerned : noms de slots entre backticks `slot_name`
 *
 * ⛔ Contrainte architecturale (ENG-096) :
 *   Cet index est ADDITIF — il annote les findings, ne décide jamais
 *   si eca__read_file est nécessaire. La section narrative est toujours
 *   chargée via eca__read_file pour toute analyse sémantique.
 */
function parsePitfallsIndex(orgPath) {
  const content = fs.readFileSync(orgPath, 'utf8');
  const lines   = content.split('\n');

  // Trouver la section (FR ou EN, avec ou sans espace autour de &)
  const sectionRe = /^\*\s+(?:Contraintes|Constraints)\s*[&]\s*Pitfalls\b/i;
  const sectionIdx = lines.findIndex(l => sectionRe.test(l));
  if (sectionIdx === -1) return { pitfalls: [], pitfall_count: 0, parse_coverage: 1, unparsed_items: 0 };

  // Extraire jusqu'à la prochaine section level 1
  let endIdx = lines.length;
  for (let i = sectionIdx + 1; i < lines.length; i++) {
    if (/^\*\s+\S/.test(lines[i])) { endIdx = i; break; }
  }
  const sectionLines = lines.slice(sectionIdx + 1, endIdx);

  // Découper en items — numérotés "  N. " ou bullets "  - "
  const itemStartRe = /^(\s{1,4})(?:(\d+)\.\s|-\s)/;
  const items = [];
  let currentLines = [];
  let currentId = null;

  for (const line of sectionLines) {
    const m = itemStartRe.exec(line);
    if (m) {
      if (currentLines.length > 0) items.push({ id: currentId, lines: currentLines });
      currentId = m[2] ? parseInt(m[2], 10) : null;
      currentLines = [line.replace(/^\s+(?:\d+\.\s|-\s)/, '').trim()];
    } else if (currentLines.length > 0 && line.trim()) {
      currentLines.push(line.trim());
    } else if (currentLines.length > 0 && !line.trim()) {
      // Ligne vide = fin d'item
      items.push({ id: currentId, lines: currentLines });
      currentLines = [];
      currentId = null;
    }
  }
  if (currentLines.length > 0) items.push({ id: currentId, lines: currentLines });

  // Parser chaque item
  const pitfalls    = [];
  let   unparsed    = 0;
  let   seqId       = 1;

  for (const item of items) {
    if (!item.lines.length) { unparsed++; continue; }
    const fullText = item.lines.join(' ');
    const title    = item.lines[0].slice(0, 120);

    // Règles : R01, R02-cheminement-erp-largeur, etc.
    const rulesRaw = fullText.match(/\bR\d{2,3}(?:-[\w-]+)?\b/g) || [];
    const rules_concerned = [...new Set(rulesRaw.map(r => r.replace(/-.*$/, '')))]; // normalise à R01

    // Slots : `slot_name` entre backticks (majuscules tolérées), ou $e->{slot_name}
    const slotsBt  = [...(fullText.matchAll(/`([a-z][a-zA-Z0-9_]{2,})`/g))].map(m => m[1]);
    const slotsRef = [...(fullText.matchAll(/\$\w+->\{(\w+)\}/g))].map(m => m[1]);
    const slots_concerned = [...new Set([...slotsBt, ...slotsRef])];

    if (!title) { unparsed++; continue; }

    pitfalls.push({
      id:               `P${item.id ?? seqId}`,
      title,
      rules_concerned,
      slots_concerned,
    });
    seqId++;
  }

  const total_items  = items.length;
  const parse_coverage = total_items > 0
    ? Math.round((pitfalls.length / total_items) * 100) / 100
    : 1;

  return {
    pitfalls,
    pitfall_count:   pitfalls.length,
    parse_coverage,
    unparsed_items:  unparsed,
  };
}

function registerKbPitfallsIndexTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_kb_pitfalls_index',
    'Retourne un index structurel des items de la section "Contraintes & Pitfalls" d\'un agent KB (titre + règles + slots concernés). INDEX ADDITIF uniquement — ne remplace jamais eca__read_file pour l\'analyse sémantique. Utilisé pour annoter les findings de chorus-audit-rules Phase 2.2 avec les pitfall IDs pertinents.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent (ex: agent-acoustique)'),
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
        const result = parsePitfallsIndex(orgPath);
        return { content: [{ type: 'text', text: JSON.stringify({ agent, sandbox, ...result }) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({
          error: 'PARSE_ERROR', message: err.message,
        }) }] };
      } finally {
        logToolCall({ tool: 'chorus_kb_pitfalls_index', args: { sandbox, agent },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

module.exports = { registerKbAgentTools, registerKbAllAgentsTool, registerKbRuleCatalogTool,
                   registerKbHelpersTool, registerKbPitfallsIndexTool,
                   parseAgentOrg, parseRuleCatalog, parseHelpersPm, parsePitfallsIndex };
