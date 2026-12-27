/**
 * mcp/tools/sandbox.js — WEB-039/WEB-042 : tools lecture seule
 *
 *   chorus_sandbox_index      — pipeline, agents, namespaces depuis index.org (WEB-039, fix * Agents WEB-042)
 *   chorus_coverage_report    — compteurs couverture depuis README.org
 *   chorus_run_report         — résultats dernier chorus-check (.last-check-results.json)
 *   chorus_rule_content       — contenu d'une règle YAML ciblée
 *   chorus_kb_diff            — fichiers .org/.yml modifiés depuis un sha git
 *   chorus_thesaurus_stats    — compteurs thésaurus (confirmed/pending/out-of-scope)
 *   chorus_scan_all           — scan léger tous sandboxes (WEB-042)
 *   chorus_sandbox_detail     — scan complet d'un sandbox (WEB-042)
 *   chorus_entity_list        — liste des entities d'un sandbox (WEB-042)
 *   chorus_project_list       — liste des projets d'une entity (WEB-042)
 *   chorus_project_detail     — détail complet d'un projet (WEB-042)
 *   chorus_testing_status     — testing iso/edges/cross/scale (WEB-042)
 *   chorus_feed_status        — état feed-unattended (WEB-042)
 *   chorus_corpus_sources     — liste corpus/sources/ avec statut (WEB-042)
 *   chorus_agent_org          — contenu brut agent/<slug>.org (WEB-042)
 *   chorus_rule_list          — liste des règles YAML d'un agent (WEB-042)
 *   chorus_run_report_detail  — run-report complet + explain/synthese links (WEB-042)
 *
 * Tous read-only — aucune écriture, aucun atomicWrite.
 * Header X-Chorus-Client loggué via logger.js (ENG-097).
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { logToolCall } = require('../logger');

const SANDBOXES_DIR = () => process.env.SANDBOXES || '/chorus/engine/sandboxes';

// ── Utilitaires ────────────────────────────────────────────────────────────

/** Compte les lignes de données d'une table org dans une section donnée. */
function countOrgTableRows(lines, sectionRe) {
  const startIdx = lines.findIndex(l => sectionRe.test(l));
  if (startIdx === -1) return 0;
  let count = 0;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^\* \S/.test(lines[i])) break;
    if (!lines[i].trim().startsWith('|')) continue;
    if (/^\|[-+: ]+\|/.test(lines[i].trim())) continue; // séparateur
    const cells = lines[i].trim().split('|').slice(1, -1).map(c => c.trim());
    if (cells[0] && !/^(Project term|Terme|Terme projet|Pos|ID|Slot|Agent)$/i.test(cells[0])) {
      count++;
    }
  }
  return count;
}

// ── Parseurs exportables ───────────────────────────────────────────────────

function parseSandboxIndex(indexPath) {
  const content = fs.readFileSync(indexPath, 'utf8');
  const lines   = content.split('\n');

  // ── Pipeline / Agents table ───────────────────────────────────────────
  // Supporte deux formats de heading (WEB-042) :
  //   Ancien  : "* Pipeline[...]"  — col: pos | module | slug | kb | status   (slug en col 2)
  //   Nouveau : "* Agents"         — col: #   | Slug   | ...                   (slug en col 1)
  //   Alias   : "* Agents" avec "Agent" en tête de col 1                       (idem)
  const sectionStart = lines.findIndex(l => /^\*\s+(Pipeline\b|Agents)\b/i.test(l));
  const pipeline_order = [];

  if (sectionStart !== -1) {
    // Lire l'en-tête de table pour détecter le format
    let headerRow = null;
    for (let i = sectionStart + 1; i < lines.length; i++) {
      if (/^\* \S/.test(lines[i])) break;
      const trim = lines[i].trim();
      if (trim.startsWith('|') && !/^\|[-+: ]+\|/.test(trim)) {
        headerRow = trim.split('|').slice(1, -1).map(c => c.trim());
        break;
      }
    }

    // Nouveau format = "Slug" ou "Agent" en position 1 de l'en-tête
    const isNewFormat = headerRow && /^(slug|agent)$/i.test(headerRow[1] || '');
    // Seuil min de colonnes : nouveau = 2, ancien = 5
    const minCols = isNewFormat ? 2 : 5;

    for (let i = sectionStart + 1; i < lines.length; i++) {
      if (/^\* \S/.test(lines[i])) break;
      const trim = lines[i].trim();
      if (!trim.startsWith('|')) continue;
      if (/^\|[-+: ]+\|/.test(trim)) continue; // séparateur
      const cells = trim.split('|').slice(1, -1).map(c => c.trim());
      if (cells.length < minCols) continue;
      if (!/^\d+$/.test(cells[0])) continue; // pas une ligne de données
      const pos  = parseInt(cells[0]);
      const slug = isNewFormat ? cells[1] : cells[2];
      if (!slug) continue;
      pipeline_order.push({ pos, slug });
    }
  }
  pipeline_order.sort((a, b) => a.pos - b.pos);

  // ── Namespaces Perl ───────────────────────────────────────────────────
  const nsStart = lines.findIndex(l => /^\* Namespace Perl\b/i.test(l));
  const namespaces = [];
  if (nsStart !== -1) {
    for (let i = nsStart + 1; i < lines.length; i++) {
      if (/^\* \S/.test(lines[i])) break;
      const m = lines[i].match(/^\s*:\s+(\S+)/);
      if (m) namespaces.push(m[1].trim());
    }
  }

  const agents = pipeline_order.map(a => a.slug);
  return { agents, pipeline_order, namespaces, agent_count: agents.length };
}

function parseCoverageReport(readmePath, agent) {
  const content = fs.readFileSync(readmePath, 'utf8');
  const lines   = content.split('\n');
  let deferred_c = null, deferred_s = null, coverage_pct = null, sp_status = null;
  for (const line of lines) {
    if (deferred_c === null) {
      const m = line.match(/^\s*#\s*Deferred-C\s*:\s*(\d+)/i);
      if (m) deferred_c = parseInt(m[1]);
    }
    if (deferred_s === null) {
      const m = line.match(/^\s*#\s*Deferred-S\s*:\s*(\d+)/i);
      if (m) deferred_s = parseInt(m[1]);
    }
    if (coverage_pct === null) {
      const m = line.match(/^\s*#\s*Coverage\s+estim[eé]e\s*:\s*~?([\d.]+)%/i);
      if (m) coverage_pct = parseFloat(m[1]);
    }
    if (sp_status === null) {
      const m = line.match(/^\s*#\s*Passe\s+\d+\s+SP\s*:\s*(.+)/i);
      if (m) sp_status = m[1].trim();
    }
  }
  const sp1 = /STABILITY POINT SP1 ATTEINT/i.test(content);
  const sp2 = /STABILITY POINT SP2 ATTEINT/i.test(content);
  const integratedRe = agent
    ? new RegExp(`^\\*+\\s+✅\\s+Integrated\\s+—\\s+${agent}\\s+\\((\\d+)\\s+rules?`, 'i')
    : /^\*+\s+✅\s+Integrated\s+—\s+\S+\s+\((\d+)\s+rules?/i;
  let total_rules = 0;
  for (const line of lines) {
    const m = integratedRe.exec(line);
    if (m) total_rules += parseInt(m[1]);
  }
  return { deferred_c, deferred_s, deferred_total: (deferred_c ?? 0) + (deferred_s ?? 0),
           coverage_pct, sp1, sp2, sp_status, total_rules: total_rules || null };
}

function parseThesaurusStats(thesPath) {
  const lines = fs.readFileSync(thesPath, 'utf8').split('\n');
  const confirmed_type   = countOrgTableRows(lines, /^\* Aliases\s*[—-]\s*type_element/i);
  const confirmed_values = countOrgTableRows(lines, /^\* Aliases\s*[—-]\s*(?:slot\s+values?|valeurs\s+de\s+slots?)/i);
  const pending_count    = countOrgTableRows(lines, /^\* Pending\b/i);
  const out_of_scope     = countOrgTableRows(lines, /^\* (?:Out-of-scope|Hors-p[eé]rim[eè]tre)\b/i);
  return { confirmed_type_element: confirmed_type, confirmed_slot_values: confirmed_values,
           confirmed_total: confirmed_type + confirmed_values, pending_count, out_of_scope_count: out_of_scope };
}

// ── Tool : chorus_sandbox_index ────────────────────────────────────────────

function registerSandboxIndexTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_sandbox_index',
    'Retourne le pipeline, la liste ordonnée des agents et les namespaces Perl depuis index.org. Remplace eca__read_file(index.org) pour les données structurées dans chorus-kb-maintenance, chorus-check Phase 2 et chorus-create-project Phase 0.2.',
    {
      sandbox: z.string().describe('Nom du sandbox (ex: 03-contruction-bois-HABITATION)'),
    },
    async ({ sandbox }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const indexPath = path.join(SANDBOXES_DIR(), sandbox, 'agent', 'chorus', 'index.org');
        if (!fs.existsSync(indexPath)) {
          errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            error: 'NOT_FOUND', message: `index.org absent dans sandbox "${sandbox}"`,
            agents: [], pipeline_order: [], namespaces: [], agent_count: 0,
          }) }] };
        }
        const result = parseSandboxIndex(indexPath);
        return { content: [{ type: 'text', text: JSON.stringify({ sandbox, ...result }) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'PARSE_ERROR', message: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_sandbox_index', args: { sandbox }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_coverage_report ─────────────────────────────────────────

function registerCoverageReportTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_coverage_report',
    'Retourne les compteurs de couverture (Deferred-C/S, Coverage%, SP1/SP2) depuis README.org. Remplace eca__read_file(README.org) pour les compteurs dans chorus-strengthen, chorus-feed-coverage et chorus-review-kb.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().optional().describe('Slug agent pour filtrage (optionnel — global si absent)'),
    },
    async ({ sandbox, agent }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const readmePath = path.join(SANDBOXES_DIR(), sandbox, 'README.org');
        if (!fs.existsSync(readmePath)) {
          errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            error: 'NOT_FOUND', message: `README.org absent dans sandbox "${sandbox}"`,
          }) }] };
        }
        const result = parseCoverageReport(readmePath, agent);
        return { content: [{ type: 'text', text: JSON.stringify({ sandbox, agent: agent || null, ...result }) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'PARSE_ERROR', message: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_coverage_report', args: { sandbox, agent }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_run_report ───────────────────────────────────────────────

function registerRunReportTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_run_report',
    'Retourne les résultats du dernier chorus-check depuis .last-check-results.json. Remplace eca__read_file(.last-check-results.json) + parse JSON dans chorus-strengthen et chorus-complete-report.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      entity:  z.string().optional().describe('Nom de l\'entité workspace (optionnel — cherche d\'abord workspace/<entity>/, puis racine sandbox)'),
    },
    async ({ sandbox, entity }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbDir   = path.join(SANDBOXES_DIR(), sandbox);
        const candidates = [];
        if (entity) candidates.push(path.join(sbDir, 'workspace', entity, '.last-check-results.json'));
        candidates.push(path.join(sbDir, '.last-check-results.json'));

        const jsonPath = candidates.find(p => fs.existsSync(p));
        if (!jsonPath) {
          errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            error: 'NOT_FOUND',
            message: `Aucun .last-check-results.json trouvé dans sandbox "${sandbox}"${entity ? ` (entity: ${entity})` : ''}`,
          }) }] };
        }

        const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

        // Résumé des verdicts agrégés
        let total_conforme = 0, total_non_conforme = 0, total_non_controle = 0, total_unprocessed = 0;
        for (const f of (data.files || [])) {
          total_conforme      += f.conforme      || 0;
          total_non_conforme  += f.non_conforme  || 0;
          total_non_controle  += f.non_controle  || 0;  // ENG-119
          total_unprocessed   += f.unprocessed   || 0;
        }

        return { content: [{ type: 'text', text: JSON.stringify({
          sandbox,
          entity:              entity || null,
          source_file:         path.relative(sbDir, jsonPath),
          timestamp:           data.timestamp,
          converged:           data.converged,
          overall_discordances: data.overall_discordances ?? null,
          overall_total:       data.overall_total ?? null,
          rule_trace_gaps:     data.rule_trace_gaps ?? null,
          files:               data.files || [],
          summary: { total_conforme, total_non_conforme, total_non_controle, total_unprocessed },
        }) }] };
      } catch (err) {
        ok = false; errorCode = err instanceof SyntaxError ? 'INVALID_JSON' : 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ error: errorCode, message: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_run_report', args: { sandbox, entity }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_rule_content ─────────────────────────────────────────────

/** Résout le fichier .yml d'une règle depuis son ID (R01, R01-slug ou R01-slug.yml). */
function findRuleFile(sbDir, agent, ruleId) {
  const rulesDir = path.join(sbDir, 'rules', agent);
  if (!fs.existsSync(rulesDir)) return null;
  const files = fs.readdirSync(rulesDir).filter(f => f.endsWith('.yml')).sort();

  // 1. Correspondance exacte (avec ou sans .yml)
  const exact = ruleId.endsWith('.yml') ? ruleId : ruleId + '.yml';
  if (files.includes(exact)) return path.join(rulesDir, exact);

  // 2. Préfixe normalisé : "R01" → R01-*.yml
  const prefix = ruleId.toUpperCase().replace(/\.YML$/i, '').split('-')[0]; // "R01"
  const hit = files.find(f => f.toUpperCase().startsWith(prefix + '-') || f.toUpperCase() === prefix + '.YML');
  return hit ? path.join(rulesDir, hit) : null;
}

/** Extrait les blocs clés d'un fichier YAML Chorus (en-tête commentaire + clés YAML). */
function parseYamlRule(content) {
  const lines = content.split('\n');
  const header_lines = [];
  const blocks = {};

  let inHeader = true;
  let currentKey = null;
  let currentLines = [];

  const YAML_KEYS = /^(RULE|REGLE|FIND|CHERCHER|CONDITION|ACTION|EFFET|PREMISES|PREMISSES)\s*:/i;

  for (const line of lines) {
    if (inHeader && line.startsWith('#')) {
      header_lines.push(line.replace(/^#\s?/, ''));
      continue;
    }
    if (inHeader && !line.startsWith('#')) inHeader = false;

    const m = YAML_KEYS.exec(line);
    if (m) {
      if (currentKey) blocks[currentKey] = currentLines.join('\n').trim();
      currentKey  = m[1].toUpperCase();
      currentLines = [line.replace(YAML_KEYS, '').trim()];
    } else if (currentKey) {
      currentLines.push(line);
    }
  }
  if (currentKey) blocks[currentKey] = currentLines.join('\n').trim();

  return { header_comment: header_lines.join('\n').trim(), blocks };
}

function registerRuleContentTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_rule_content',
    'Retourne le contenu d\'une règle YAML ciblée (en-tête + blocs RULE/FIND/CONDITION/ACTION). Remplace eca__read_file sur chaque .yml dans chorus-audit-rules Phase 3 et chorus-kb-maintenance Phase 3 pour le ciblage précis d\'une règle individuelle.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent (ex: agent-reaction-feu)'),
      rule_id: z.string().describe('ID de règle : "R01", "R01-slug" ou "R01-slug.yml"'),
    },
    async ({ sandbox, agent, rule_id }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbDir   = path.join(SANDBOXES_DIR(), sandbox);
        const rulePath = findRuleFile(sbDir, agent, rule_id);

        if (!rulePath) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            error: 'NOT_FOUND',
            message: `Règle "${rule_id}" non trouvée pour agent "${agent}" dans sandbox "${sandbox}"`,
          }) }] };
        }

        const content = fs.readFileSync(rulePath, 'utf8');
        const { header_comment, blocks } = parseYamlRule(content);

        return { content: [{ type: 'text', text: JSON.stringify({
          sandbox,
          agent,
          rule_id,
          file_path:      path.relative(path.join(SANDBOXES_DIR(), sandbox), rulePath),
          content_raw:    content,
          header_comment,
          blocks,
        }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'ERROR', message: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_rule_content', args: { sandbox, agent, rule_id }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_kb_diff ──────────────────────────────────────────────────

function registerKbDiffTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_kb_diff',
    'Retourne les fichiers .org et .yml modifiés depuis un sha git dans le sandbox (si le sandbox est un dépôt git). Remplace git log + N eca__read_file dans chorus-kb-maintenance --since.',
    {
      sandbox:   z.string().describe('Nom du sandbox'),
      since_sha: z.string().describe('SHA git depuis lequel lister les modifications'),
    },
    async ({ sandbox, since_sha }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbDir = path.join(SANDBOXES_DIR(), sandbox);

        // Vérifier que c'est un repo git
        const check = spawnSync('git', ['-C', sbDir, 'rev-parse', '--git-dir'],
          { encoding: 'utf8', timeout: 3000 });
        if (check.error || check.status !== 0) {
          return { content: [{ type: 'text', text: JSON.stringify({
            is_git_sandbox: false,
            message: `Le sandbox "${sandbox}" n'est pas un dépôt git`,
            changed_org: [], changed_yml: [], since_sha, commit_count: 0,
          }) }] };
        }

        // Fichiers modifiés depuis le sha
        const diff = spawnSync('git', ['-C', sbDir, 'diff', '--name-only', since_sha,
          '--', 'agent/chorus/', 'rules/'], { encoding: 'utf8', timeout: 5000 });

        if (diff.status !== 0) {
          ok = false; errorCode = 'GIT_ERROR';
          return { content: [{ type: 'text', text: JSON.stringify({
            error: 'GIT_ERROR',
            message: (diff.stderr || '').trim() || `git diff failed (sha inconnu : ${since_sha})`,
          }) }] };
        }

        const files      = diff.stdout.split('\n').filter(Boolean);
        const changed_org = files.filter(f => f.endsWith('.org'));
        const changed_yml = files.filter(f => f.endsWith('.yml'));

        // Nombre de commits depuis le sha
        const log = spawnSync('git', ['-C', sbDir, 'log', '--oneline', `${since_sha}..HEAD`],
          { encoding: 'utf8', timeout: 3000 });
        const commit_count = log.stdout.split('\n').filter(Boolean).length;

        return { content: [{ type: 'text', text: JSON.stringify({
          sandbox, since_sha, is_git_sandbox: true,
          changed_org, changed_yml,
          total_changed: files.length,
          commit_count,
        }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'ERROR', message: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_kb_diff', args: { sandbox, since_sha }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_thesaurus_stats ─────────────────────────────────────────

function registerThesaurusStatsTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_thesaurus_stats',
    'Retourne les compteurs du thésaurus d\'une entité (confirmed/pending/out-of-scope) sans charger le fichier complet. Remplace eca__read_file(thesaurus.org) dans chorus-import-project Phase 0.5 quand seul le résumé est nécessaire.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      entity:  z.string().describe('Nom de l\'entité (ex: KERNEACH)'),
    },
    async ({ sandbox, entity }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const thesPath = path.join(SANDBOXES_DIR(), sandbox, 'workspace', entity, 'thesaurus.org');
        if (!fs.existsSync(thesPath)) {
          errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            found: false,
            message: `thesaurus.org absent pour entité "${entity}" dans sandbox "${sandbox}"`,
            confirmed_type_element: 0, confirmed_slot_values: 0, confirmed_total: 0,
            pending_count: 0, out_of_scope_count: 0,
          }) }] };
        }
        const stats = parseThesaurusStats(thesPath);
        return { content: [{ type: 'text', text: JSON.stringify({ sandbox, entity, found: true, ...stats }) }] };
      } catch (err) {
        ok = false; errorCode = 'PARSE_ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'PARSE_ERROR', message: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_thesaurus_stats', args: { sandbox, entity }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Helpers partagés WEB-042 ───────────────────────────────────────────────

/**
 * Scan léger d'un sandbox (ne lit PAS les .org agents).
 * Utilisé par chorus_scan_all pour la homepage.
 */
function lightScanSandbox(sbId) {
  const sbPath = path.join(SANDBOXES_DIR(), sbId);
  let name = sbId, norm = '', desc = '', standard = '', icon = '📋';

  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(sbPath, 'config.json'), 'utf8'));
    name     = cfg.name     || name;
    norm     = cfg.norm     || '';
    desc     = cfg.desc     || cfg.description || '';
    standard = cfg.standard || norm;
    icon     = cfg.icon     || '📋';
  } catch {}

  // Nombre d'entities
  let entity_count = 0;
  try {
    entity_count = fs.readdirSync(path.join(sbPath, 'workspace'), { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.')).length;
  } catch {}

  // Nombre de projets importés (workspace/*/projet-*.json | project-*.json)
  let project_count = 0;
  let projects_imported = 0;
  try {
    const wsPath = path.join(sbPath, 'workspace');
    for (const eDir of fs.readdirSync(wsPath, { withFileTypes: true })) {
      if (!eDir.isDirectory() || eDir.name.startsWith('.')) continue;
      const ePath = path.join(wsPath, eDir.name);
      const files = fs.readdirSync(ePath).filter(f =>
        /^(projet|project)[-_].*\.json$/i.test(f) &&
        !f.endsWith('.label.json') && !f.endsWith('.thesaurus.json')
      );
      project_count += files.length;
      projects_imported += files.length;
    }
  } catch {}

  // Conformité moyenne depuis .last-check-results.json
  let compliance_avg = null;
  let last_run_date  = null;
  try {
    const cr = JSON.parse(fs.readFileSync(path.join(sbPath, '.last-check-results.json'), 'utf8'));
    if (cr.files && cr.files.length) {
      let totalConf = 0, totalFrames = 0;
      for (const f of cr.files) {
        totalConf   += (f.conforme   || 0);
        totalFrames += ((f.conforme || 0) + (f.non_conforme || 0) + (f.unprocessed || 0));
      }
      compliance_avg = totalFrames > 0 ? Math.round((totalConf / totalFrames) * 100) : null;
    }
    last_run_date = cr.timestamp ? cr.timestamp.slice(0, 10) : null;
  } catch {}

  // Feed status
  let feed_status_summary = null;
  try {
    const fs_ = JSON.parse(fs.readFileSync(path.join(sbPath, '.chorus-unattended-state.json'), 'utf8'));
    feed_status_summary = fs_.status || 'waiting';
  } catch {}

  const kb_modeled            = fs.existsSync(path.join(sbPath, 'agent', 'chorus', 'index.org'));
  const has_scoping           = fs.existsSync(path.join(sbPath, 'SCOPING.md'));
  const has_corpus_directives = fs.existsSync(path.join(sbPath, 'CORPUS-DIRECTIVES.md'));

  return { id: sbId, name, norm, standard, desc, icon, entity_count, project_count,
           projects_imported, compliance_avg, last_run_date, kb_modeled, has_scoping,
           has_corpus_directives, feed_status_summary };
}

// ── Tool : chorus_scan_all ─────────────────────────────────────────────────

function registerScanAllTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_scan_all',
    'Retourne la liste légère de tous les sandboxes (métadonnées, counters, kb_modeled). Remplace GET /api/scan pour la homepage — ne lit pas les .org agents.',
    {},
    async () => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbDir = SANDBOXES_DIR();
        const ids   = fs.readdirSync(sbDir, { withFileTypes: true })
          .filter(e => e.isDirectory() && !e.name.startsWith('.'))
          .map(e => e.name)
          .sort();
        const sandboxes = ids.map(id => { try { return lightScanSandbox(id); } catch { return { id, error: true }; } });
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sandboxes }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_scan_all', args: {}, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_sandbox_detail ──────────────────────────────────────────

function registerSandboxDetailTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_sandbox_detail',
    'Retourne le scan complet d\'un sandbox (entities[], projects[], testing, feedStatus, strengthenReport). Remplace GET /api/sandboxes/:sbId.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
    },
    async ({ sandbox }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        // Déléguer au scanner Node.js (qui contient toute la logique)
        const scanner = require('../../chorus/scanner');
        const sb = scanner.scanSandbox(sandbox);
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sandbox: sb }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_sandbox_detail', args: { sandbox }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_entity_list ─────────────────────────────────────────────

function registerEntityListTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_entity_list',
    'Retourne la liste des entities d\'un sandbox avec project_count et has_thesaurus.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
    },
    async ({ sandbox }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const wsPath = path.join(SANDBOXES_DIR(), sandbox, 'workspace');
        if (!fs.existsSync(wsPath)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, entities: [] }) }] };
        }
        const entities = fs.readdirSync(wsPath, { withFileTypes: true })
          .filter(e => e.isDirectory() && !e.name.startsWith('.'))
          .map(e => {
            const id        = e.name;
            const ePath     = path.join(wsPath, id);
            const label     = id.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
            let project_count = 0;
            try {
              project_count = fs.readdirSync(ePath)
                .filter(f => /^(projet|project)[-_].*\.json$/i.test(f) &&
                             !f.endsWith('.label.json') && !f.endsWith('.thesaurus.json')).length;
            } catch {}
            const has_thesaurus = fs.existsSync(path.join(ePath, 'thesaurus.org'));
            return { id, label, path: `workspace/${id}`, project_count, has_thesaurus };
          });
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, entities }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_entity_list', args: { sandbox }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_project_list ────────────────────────────────────────────

function registerProjectListTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_project_list',
    'Retourne la liste des projets d\'une entity avec state, compliance, verdict, has_audit.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      entity:  z.string().describe('Nom de l\'entity'),
    },
    async ({ sandbox, entity }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const scanner     = require('../../chorus/scanner');
        const { buildRunReportIndex } = require('../../chorus/reports');
        const sbPath      = path.join(SANDBOXES_DIR(), sandbox);
        const rrIndex     = buildRunReportIndex(sbPath);
        const entityPath  = path.join(sbPath, 'workspace', entity);
        if (!fs.existsSync(entityPath)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `Entity "${entity}" introuvable` }) }] };
        }
        const entityData = scanner.scanEntity(sbPath, entity, rrIndex);
        const projects = (entityData.projects || []).map(p => ({
          id:         p.id,
          state:      p.state,
          compliance: p.compliance,
          verdict:    p.verdict,
          entity,
          label:      p.name,
          reportFile: p.reportFile,
          has_audit:  !!(p.audit && p.audit.run),
          has_thesaurus_pending: !!(p.hasUnintegratedThesaurus),
          last_run_date: p.reportData?.date || null,
        }));
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, projects }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_project_list', args: { sandbox, entity }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_project_detail ──────────────────────────────────────────

function registerProjectDetailTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_project_detail',
    'Retourne le détail complet d\'un projet importé (elements[], _audit, run reports index, explain/synthese links).',
    {
      sandbox:      z.string().describe('Nom du sandbox'),
      entity:       z.string().describe('Nom de l\'entity'),
      project_slug: z.string().describe('Slug du projet (ex: project-import-1796666115873)'),
    },
    async ({ sandbox, entity, project_slug }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const scanner     = require('../../chorus/scanner');
        const { buildRunReportIndex } = require('../../chorus/reports');
        const sbPath      = path.join(SANDBOXES_DIR(), sandbox);
        const rrIndex     = buildRunReportIndex(sbPath);
        const entityPath  = path.join(sbPath, 'workspace', entity);
        const jsonFile    = path.join(entityPath, `${project_slug}.json`);
        if (!fs.existsSync(jsonFile)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `Projet "${project_slug}" introuvable` }) }] };
        }
        const proj = scanner.scanFlatProject(entityPath, project_slug, jsonFile, rrIndex);
        // Ajouter les elements[] du JSON importé
        let elements = [];
        try { elements = JSON.parse(fs.readFileSync(jsonFile, 'utf8')).elements || []; } catch {}
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, project: { ...proj, elements } }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_project_detail', args: { sandbox, entity, project_slug }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_testing_status ──────────────────────────────────────────

function registerTestingStatusTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_testing_status',
    'Retourne l\'état des 4 stratégies de test (iso/edges/cross/scale) d\'un sandbox : fichier, date, dernière exécution, convergence.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
    },
    async ({ sandbox }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const scanner = require('../../chorus/scanner');
        const sb = scanner.scanSandbox(sandbox);
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, testing: sb.testing }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_testing_status', args: { sandbox }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_feed_status ─────────────────────────────────────────────

function registerFeedStatusTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_feed_status',
    'Retourne l\'état du feed-unattended depuis .chorus-unattended-state.json. Remplace GET /api/sandboxes/:sbId/feed-status.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
    },
    async ({ sandbox }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbPath = path.join(SANDBOXES_DIR(), sandbox);
        const p      = path.join(sbPath, '.chorus-unattended-state.json');
        if (!fs.existsSync(p)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, found: false }) }] };
        }
        const d = JSON.parse(fs.readFileSync(p, 'utf8'));
        return { content: [{ type: 'text', text: JSON.stringify({
          ok: true, found: true,
          status:       d.status        || 'waiting',
          current_file: d.current_file  || null,
          passes_done:  d.passes_done   || 0,
          max_passes:   d.max_passes    || 0,
          last_update:  d.last_update   || null,
          next_action:  d.next_action   || null,
          stop_reason:  d.stop_reason   || null,
        }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_feed_status', args: { sandbox }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_corpus_sources ──────────────────────────────────────────

function registerCorpusSourcesTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_corpus_sources',
    'Retourne la liste des fichiers corpus/sources/ avec leur statut (integrated/converted/raw). Remplace GET /api/sandboxes/:sbId/corpus/sources.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
    },
    async ({ sandbox }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbPath     = path.join(SANDBOXES_DIR(), sandbox);
        const sourcesDir = path.join(sbPath, 'corpus', 'sources');
        if (!fs.existsSync(sourcesDir)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sources: [] }) }] };
        }
        // Lire CORPUS-LOG.md pour les slugs déjà intégrés
        const logPath         = path.join(sbPath, 'corpus', 'CORPUS-LOG.md');
        const integratedSlugs = new Set();
        if (fs.existsSync(logPath)) {
          for (const line of fs.readFileSync(logPath, 'utf8').split('\n')) {
            const m = line.match(/^\|\s*[\d-]+\s*\|\s*([^|]+?)\s*\|\s*[^|]+\s*\|\s*([^|]+?)\s*\|/);
            if (m && m[2] && /enrich|intégr/i.test(m[2])) integratedSlugs.add(m[1].trim());
          }
        }
        // Lister les .md dans corpus/ (hors sources/)
        const corpusMds = new Set();
        try {
          for (const f of fs.readdirSync(path.join(sbPath, 'corpus')))
            if (f.endsWith('.md')) corpusMds.add(f);
        } catch {}

        // Helpers split (WEB-061)
        const _splitCount = (sDir, fname) => {
          if (!/\.pdf$/i.test(fname)) return 0;
          const sd = path.join(sDir, 'split');
          if (!fs.existsSync(sd)) return 0;
          try { return fs.readdirSync(sd).filter(f => /\.pdf$/i.test(f) && fs.statSync(path.join(sd, f)).isFile()).length; }
          catch { return 0; }
        };
        const _splitConverted = (sbP, slugStr) => {
          const sf = path.join(sbP, `.chorus-split-state-${slugStr}.json`);
          if (!fs.existsSync(sf)) return 0;
          try { return (JSON.parse(fs.readFileSync(sf, 'utf8')).sections || []).filter(s => s.status === 'done').length; }
          catch { return 0; }
        };

        const sources = fs.readdirSync(sourcesDir)
          .filter(f => {
            if (f.startsWith('.')) return false;
            // Exclude subdirectories (e.g. split/ created by ENG-104 large-PDF split)
            // Only files are normative sources — transient work dirs must stay hidden.
            try { return fs.statSync(path.join(sourcesDir, f)).isFile(); } catch { return false; }
          })
          .map(filename => {
            const ext  = path.extname(filename).toLowerCase();
            const slug = path.basename(filename, ext).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
            const mdFile = [...corpusMds].find(m => {
              const b = path.basename(m, '.md')
                .replace(/^\d+-/, '')
                .replace(/-(text|vision|content)$/, '');
              return b === slug || b === path.basename(filename, ext).toLowerCase();
            }) || null;
            let status = 'raw';
            if (mdFile && integratedSlugs.has(slug)) status = 'integrated';
            else if (mdFile) status = 'converted';
            const split_count     = _splitCount(sourcesDir, filename);
            const split_converted = split_count > 0 ? _splitConverted(sbPath, slug) : 0;
            return { filename, ext, status, md_file: mdFile, split_count, split_converted };
          });
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sources }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_corpus_sources', args: { sandbox }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_agent_org ───────────────────────────────────────────────

function registerAgentOrgTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_agent_org',
    'Retourne le contenu brut d\'un fichier agent/chorus/<slug>.org. Remplace GET /api/sandboxes/:sbId/agents/:slug/org.',
    {
      sandbox:    z.string().describe('Nom du sandbox'),
      agent_slug: z.string().describe('Slug de l\'agent (ex: agent-acoustique)'),
    },
    async ({ sandbox, agent_slug }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        if (!/^[\w-]+$/.test(agent_slug)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'INVALID_SLUG' }) }] };
        }
        const orgPath = path.join(SANDBOXES_DIR(), sandbox, 'agent', 'chorus', `${agent_slug}.org`);
        if (!fs.existsSync(orgPath)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `${agent_slug}.org introuvable` }) }] };
        }
        const content = fs.readFileSync(orgPath, 'utf8');
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sandbox, agent_slug, content }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_agent_org', args: { sandbox, agent_slug }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_rule_list ───────────────────────────────────────────────

function registerRuleListTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_rule_list',
    'Retourne la liste des règles YAML d\'un agent (id, file, slug).',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent'),
    },
    async ({ sandbox, agent }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        if (!/^[\w-]+$/.test(agent)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'INVALID_AGENT' }) }] };
        }
        const rulesDir = path.join(SANDBOXES_DIR(), sandbox, 'rules', agent);
        if (!fs.existsSync(rulesDir)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, rules: [], rule_count: 0 }) }] };
        }
        const rules = fs.readdirSync(rulesDir)
          .filter(f => f.endsWith('.yml'))
          .sort()
          .map(f => ({
            id:   f.replace(/\.yml$/, '').split('-')[0].toUpperCase(),  // "R01"
            file: f,
            slug: f.replace(/\.yml$/, ''),
          }));
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, rules, rule_count: rules.length }) }] };
      } catch (err) {
        ok = false; errorCode = 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_rule_list', args: { sandbox, agent }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_run_report_detail ───────────────────────────────────────

function registerRunReportDetailTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_run_report_detail',
    'Retourne le run-report complet (tous les éléments, non tronqué) + liens explain_file/synthese_file par timestamp.',
    {
      sandbox:      z.string().describe('Nom du sandbox'),
      entity:       z.string().describe('Nom de l\'entity'),
      project_slug: z.string().describe('Slug du projet (ex: project-import-1796666115873)'),
      report_file:  z.string().optional().describe('Nom du fichier run-report-*.json (optionnel — dernier si absent)'),
    },
    async ({ sandbox, entity, project_slug, report_file }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        const sbPath     = path.join(SANDBOXES_DIR(), sandbox);
        const entityPath = path.join(sbPath, 'workspace', entity);
        const reportsDir = path.join(entityPath, 'reports');

        // Lister les run-reports de ce projet
        let reportFiles = [];
        try {
          reportFiles = fs.readdirSync(reportsDir)
            .filter(f => f.startsWith('run-report-') && f.endsWith('.json') &&
                         (f.includes(project_slug) || f.includes(project_slug.replace(/^(projet|project)[-_]/i, ''))))
            .sort();
        } catch {}

        // Si aucun run-report lié au slug exact, chercher tous les run-reports
        if (!reportFiles.length) {
          try {
            reportFiles = fs.readdirSync(reportsDir)
              .filter(f => f.startsWith('run-report-') && f.endsWith('.json'))
              .sort();
          } catch {}
        }

        const target = report_file || reportFiles[reportFiles.length - 1] || null;
        if (!target) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'NOT_FOUND', message: 'Aucun run-report trouvé' }) }] };
        }

        const rPath = path.join(reportsDir, target);
        if (!fs.existsSync(rPath)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `run-report "${target}" introuvable` }) }] };
        }

        const data = JSON.parse(fs.readFileSync(rPath, 'utf8'));

        // Résoudre explain_file / synthese_file par timestamp
        let explain_file = null, synthese_file = null;
        try {
          let ts = target.match(/run-report-(\d{8}-\d{6})\.json/)?.[1] ?? null;
          if (!ts) {
            const compact = target.match(/run-report-(\d{14})\.json/)?.[1];
            if (compact) ts = compact.slice(0, 8) + '-' + compact.slice(8);
          }
          if (ts) {
            const checkReports = fs.readdirSync(reportsDir)
              .filter(f => (f.startsWith('explain-') || f.startsWith('synthese-')) && f.endsWith('.md'));
            explain_file  = checkReports.find(f => f.startsWith('explain-')  && f.includes(ts)) || null;
            synthese_file = checkReports.find(f => f.startsWith('synthese-') && f.includes(ts)) || null;
          }
        } catch {}

        return { content: [{ type: 'text', text: JSON.stringify({
          ok: true, sandbox, entity, project_slug,
          report_file: target,
          explain_file, synthese_file,
          ...data,
        }) }] };
      } catch (err) {
        ok = false; errorCode = err instanceof SyntaxError ? 'INVALID_JSON' : 'ERROR';
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }] };
      } finally {
        logToolCall({ tool: 'chorus_run_report_detail', args: { sandbox, entity, project_slug, report_file }, ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Exports ────────────────────────────────────────────────────────────────

module.exports = {
  // Tool registration — WEB-039
  registerSandboxIndexTool,
  registerCoverageReportTool,
  registerRunReportTool,
  registerRuleContentTool,
  registerKbDiffTool,
  registerThesaurusStatsTool,
  // Tool registration — WEB-042
  registerScanAllTool,
  registerSandboxDetailTool,
  registerEntityListTool,
  registerProjectListTool,
  registerProjectDetailTool,
  registerTestingStatusTool,
  registerFeedStatusTool,
  registerCorpusSourcesTool,
  registerAgentOrgTool,
  registerRuleListTool,
  registerRunReportDetailTool,
  // Parseurs exportés pour les tests unitaires
  parseSandboxIndex,
  parseCoverageReport,
  parseThesaurusStats,
  findRuleFile,
  parseYamlRule,
  lightScanSandbox,
};
