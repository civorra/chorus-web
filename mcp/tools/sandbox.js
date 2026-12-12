/**
 * mcp/tools/sandbox.js — WEB-039 : 6 nouveaux tools lecture seule
 *
 *   chorus_sandbox_index      — pipeline, agents, namespaces depuis index.org
 *   chorus_coverage_report    — compteurs couverture depuis README.org
 *   chorus_run_report         — résultats dernier chorus-check (.last-check-results.json)
 *   chorus_rule_content       — contenu d'une règle YAML ciblée
 *   chorus_kb_diff            — fichiers .org/.yml modifiés depuis un sha git
 *   chorus_thesaurus_stats    — compteurs thésaurus (confirmed/pending/out-of-scope)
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
  const lines = fs.readFileSync(indexPath, 'utf8').split('\n');
  const pipeStart = lines.findIndex(l => /^\* Pipeline\b/i.test(l));
  const pipeline_order = [];
  if (pipeStart !== -1) {
    for (let i = pipeStart + 1; i < lines.length; i++) {
      if (/^\* \S/.test(lines[i])) break;
      const m = lines[i].match(/^\s*\|\s*(\d+)\s*\|\s*([a-z][a-z0-9-]+)\s*\|/);
      if (m) pipeline_order.push({ pos: parseInt(m[1]), slug: m[2].trim() });
    }
  }
  pipeline_order.sort((a, b) => a.pos - b.pos);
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
        let total_conforme = 0, total_non_conforme = 0, total_unprocessed = 0;
        for (const f of (data.files || [])) {
          total_conforme     += f.conforme      || 0;
          total_non_conforme += f.non_conforme  || 0;
          total_unprocessed  += f.unprocessed   || 0;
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
          summary: { total_conforme, total_non_conforme, total_unprocessed },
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

// ── Exports ────────────────────────────────────────────────────────────────

module.exports = {
  // Tool registration
  registerSandboxIndexTool,
  registerCoverageReportTool,
  registerRunReportTool,
  registerRuleContentTool,
  registerKbDiffTool,
  registerThesaurusStatsTool,
  // Parseurs exportés pour les tests unitaires
  parseSandboxIndex,
  parseCoverageReport,
  parseThesaurusStats,
  findRuleFile,
  parseYamlRule,
};
