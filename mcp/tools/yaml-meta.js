/**
 * mcp/tools/yaml-meta.js — WEB-040 : 4 tools écriture métadonnées
 *
 *   chorus_rule_trace_add          — ajoute `_rule_trace` dans ACTION/EFFET d'une règle YAML
 *   chorus_non_conformity_motif_add — ajoute `non_conformity_motif` dans ACTION/EFFET
 *   chorus_audit_block_write        — écrit le bloc `_audit` dans un project-import JSON
 *   chorus_readme_counters_update   — met à jour les lignes compteurs dans README.org
 *
 * Contraintes :
 *   - JAMAIS CONDITION/ACTION/PREMISES : uniquement champs additifs traçabilité/affichage
 *   - atomicWrite() sur tous les writes
 *   - WIP guard + whitelist sur tous les writes
 *   - Idempotent : si le champ est déjà présent → skipped_reason: "already_present"
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { sandboxPath, checkWipLock, checkWhitelist } = require('../guards');
const { atomicWrite, errorResponse } = require('../lib/utils/atomic-write');
const { logToolCall } = require('../logger');

const SANDBOXES_DIR = () => process.env.SANDBOXES || '/chorus/engine/sandboxes';

// ── Utilitaires YAML rule ──────────────────────────────────────────────────

/**
 * Résout le chemin d'une règle YAML par rule_id (R01, R01-slug, R01-slug.yml).
 * Réutilise la même logique que chorus_rule_content (sandbox.js).
 */
function findRuleFile(sbDir, agent, ruleId) {
  const rulesDir = path.join(sbDir, 'rules', agent);
  if (!fs.existsSync(rulesDir)) return null;
  const files = fs.readdirSync(rulesDir).filter(f => f.endsWith('.yml')).sort();
  const exact = ruleId.endsWith('.yml') ? ruleId : ruleId + '.yml';
  if (files.includes(exact)) return path.join(rulesDir, exact);
  const prefix = ruleId.toUpperCase().replace(/\.YML$/i, '').split('-')[0];
  const hit = files.find(f => f.toUpperCase().startsWith(prefix + '-') || f.toUpperCase() === prefix + '.YML');
  return hit ? path.join(rulesDir, hit) : null;
}

/**
 * Injecte une ligne Perl `  $f->set('<slot>', '<value>');` dans le bloc
 * ACTION/EFFET/REGLE d'un fichier YAML Chorus, si elle n'est pas déjà présente.
 *
 * Stratégie : trouver le bloc EFFET/ACTION, insérer avant la première ligne
 * `  }` de fermeture de do{}, ou en avant-dernière position du bloc.
 *
 * @returns {{ updated: bool, reason?: string }} — reason si skipped
 */
function injectPerlLine(content, slot, value) {
  const lines = content.split('\n');

  // Vérifier absence préalable
  const slotRe = new RegExp(`['"]${slot}['"]`);
  if (lines.some(l => slotRe.test(l))) {
    return { updated: false, skipped_reason: 'already_present' };
  }

  // Trouver le début du bloc EFFET ou ACTION
  const effetIdx = lines.findIndex(l =>
    /^(EFFET|ACTION)\s*:\s*\|/.test(l.trim()) ||
    /^(EFFET|ACTION)\s*:\s*>/.test(l.trim())
  );
  if (effetIdx === -1) return { updated: false, skipped_reason: 'no_effet_block' };

  // Trouver la fin du bloc EFFET : prochaine ligne niveau racine (sans indent) ≠ vide
  let blockEnd = lines.length;
  for (let i = effetIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') continue;
    if (l.length > 0 && l[0] !== ' ' && l[0] !== '\t' && !l.startsWith('  ')) {
      // Ligne racine → fin du bloc
      if (/^[A-Z_]+\s*:/.test(l.trim())) { blockEnd = i; break; }
    }
  }

  // Point d'insertion : avant la première `  }` fermante dans le bloc,
  // sinon juste avant blockEnd
  const newLine = `  $f->set('${slot}', '${value}');`;
  let insertIdx = blockEnd;
  for (let i = effetIdx + 1; i < blockEnd; i++) {
    if (lines[i].trimEnd() === '  }' || lines[i].trimEnd() === '  };') {
      insertIdx = i;
      break;
    }
  }

  lines.splice(insertIdx, 0, newLine);
  return { updated: true, content: lines.join('\n') };
}

// ── Tool : chorus_rule_trace_add ───────────────────────────────────────────

function registerRuleTraceAddTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_rule_trace_add',
    'Ajoute `$f->set(\'_rule_trace\', value)` dans le bloc EFFET/ACTION d\'une règle YAML si absent. Atomique + WIP guard. Idempotent (skipped_reason si déjà présent).',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent (ex: agent-reaction-feu)'),
      rule_id: z.string().describe('ID de règle : "R01", "R01-slug" ou "R01-slug.yml"'),
      value:   z.string().describe('Valeur à écrire, ex: "R01" ou "R01-classement-conv-bois"'),
    },
    async ({ sandbox, agent, rule_id, value }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        checkWipLock(sandbox);
        const sbDir    = path.join(SANDBOXES_DIR(), sandbox);
        const rulePath = findRuleFile(sbDir, agent, rule_id);
        if (!rulePath) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            ok: false, error: 'NOT_FOUND',
            message: `Règle "${rule_id}" non trouvée pour agent "${agent}" dans sandbox "${sandbox}"`,
          }) }] };
        }

        const relPath = path.relative(sbDir, rulePath);
        checkWhitelist(relPath);

        const content = fs.readFileSync(rulePath, 'utf8');
        const result  = injectPerlLine(content, '_rule_trace', value);

        if (!result.updated) {
          return { content: [{ type: 'text', text: JSON.stringify({
            ok: true, updated: false, skipped_reason: result.skipped_reason, file_path: relPath,
          }) }] };
        }

        atomicWrite(rulePath, result.content);
        return { content: [{ type: 'text', text: JSON.stringify({
          ok: true, updated: true, file_path: relPath,
        }) }] };

      } catch (err) {
        ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_rule_trace_add', args: { sandbox, agent, rule_id, value },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_non_conformity_motif_add ─────────────────────────────────

function registerNonConformityMotifAddTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_non_conformity_motif_add',
    'Ajoute `$f->set(\'non_conformity_motif\', motif)` dans le bloc EFFET/ACTION d\'une règle YAML si absent. Atomique + WIP guard. Idempotent.',
    {
      sandbox: z.string().describe('Nom du sandbox'),
      agent:   z.string().describe('Slug de l\'agent'),
      rule_id: z.string().describe('ID de règle : "R01", "R01-slug" ou "R01-slug.yml"'),
      motif:   z.string().describe('Texte du motif, ex: "Largeur passage insuffisante"'),
    },
    async ({ sandbox, agent, rule_id, motif }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        checkWipLock(sandbox);
        const sbDir    = path.join(SANDBOXES_DIR(), sandbox);
        const rulePath = findRuleFile(sbDir, agent, rule_id);
        if (!rulePath) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            ok: false, error: 'NOT_FOUND',
            message: `Règle "${rule_id}" non trouvée pour agent "${agent}" dans sandbox "${sandbox}"`,
          }) }] };
        }

        const relPath = path.relative(sbDir, rulePath);
        checkWhitelist(relPath);

        const content = fs.readFileSync(rulePath, 'utf8');
        const result  = injectPerlLine(content, 'non_conformity_motif', motif);

        if (!result.updated) {
          return { content: [{ type: 'text', text: JSON.stringify({
            ok: true, updated: false, skipped_reason: result.skipped_reason, file_path: relPath,
          }) }] };
        }

        atomicWrite(rulePath, result.content);
        return { content: [{ type: 'text', text: JSON.stringify({
          ok: true, updated: true, file_path: relPath,
        }) }] };

      } catch (err) {
        ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_non_conformity_motif_add', args: { sandbox, agent, rule_id, motif },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_audit_block_write ────────────────────────────────────────

function registerAuditBlockWriteTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_audit_block_write',
    'Écrit le bloc `_audit` à la racine d\'un project-import-*.json (écriture atomique). Remplace eca__edit_file sur le JSON de fin de chorus-audit-import.',
    {
      sandbox:      z.string().describe('Nom du sandbox'),
      entity:       z.string().describe('Nom de l\'entité (ex: KERNEACH)'),
      project_slug: z.string().describe('Slug du projet (ex: "1796666115873" ou "project-import-001")'),
      audit_block:  z.record(z.unknown()).describe('Bloc _audit à écrire (objet JSON)'),
    },
    async ({ sandbox, entity, project_slug, audit_block }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        checkWipLock(sandbox);
        const sbDir = path.join(SANDBOXES_DIR(), sandbox);

        // Résoudre le chemin JSON
        const workspaceDir = path.join(sbDir, 'workspace', entity);
        let jsonPath = null;
        if (fs.existsSync(path.join(workspaceDir, project_slug + '.json'))) {
          jsonPath = path.join(workspaceDir, project_slug + '.json');
        } else if (fs.existsSync(path.join(workspaceDir, 'project-import-' + project_slug + '.json'))) {
          jsonPath = path.join(workspaceDir, 'project-import-' + project_slug + '.json');
        } else {
          // Chercher dans workspace/<entity>/
          const files = fs.existsSync(workspaceDir)
            ? fs.readdirSync(workspaceDir).filter(f => f.startsWith('project-import-') && f.endsWith('.json'))
            : [];
          const match = files.find(f => f.includes(project_slug));
          if (match) jsonPath = path.join(workspaceDir, match);
        }

        if (!jsonPath || !fs.existsSync(jsonPath)) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            ok: false, error: 'NOT_FOUND',
            message: `project-import JSON introuvable pour "${project_slug}" dans workspace/${entity}`,
          }) }] };
        }

        const relPath = path.relative(sbDir, jsonPath);
        checkWhitelist(relPath);

        const data     = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        data['_audit'] = audit_block;
        atomicWrite(jsonPath, JSON.stringify(data, null, 2));

        return { content: [{ type: 'text', text: JSON.stringify({
          ok: true, updated: true, file_path: relPath,
        }) }] };

      } catch (err) {
        ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_audit_block_write',
          args: { sandbox, entity, project_slug },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

// ── Tool : chorus_readme_counters_update ───────────────────────────────────

function registerReadmeCountersUpdateTool(srv) {
  const { z } = require('zod');

  srv.tool(
    'chorus_readme_counters_update',
    'Met à jour les lignes compteurs de couverture dans README.org (# Deferred-C/S, # Coverage estimée, # Passe N SP). Écriture atomique, regex ciblés — jamais réécriture complète du fichier.',
    {
      sandbox:      z.string().describe('Nom du sandbox'),
      deferred_c:   z.number().int().describe('Nouveau Deferred-C'),
      deferred_s:   z.number().int().describe('Nouveau Deferred-S'),
      coverage_pct: z.number().describe('Nouveau pourcentage couverture'),
      passe_n:      z.number().int().optional().describe('Numéro de passe (optionnel)'),
      sp_status:    z.string().optional().describe('Statut SP : "Non atteint" | "SP1 ATTEINT" | "SP2 ATTEINT"'),
      coverage_detail: z.string().optional().describe('Détail optionnel, ex: "(48/95 familles)"'),
    },
    async ({ sandbox, deferred_c, deferred_s, coverage_pct, passe_n, sp_status, coverage_detail }) => {
      const start = Date.now();
      let ok = true; let errorCode = null;
      try {
        checkWipLock(sandbox);
        const sbDir     = path.join(SANDBOXES_DIR(), sandbox);
        const readmePath = path.join(sbDir, 'README.org');

        if (!fs.existsSync(readmePath)) {
          ok = false; errorCode = 'NOT_FOUND';
          return { content: [{ type: 'text', text: JSON.stringify({
            ok: false, error: 'NOT_FOUND', message: `README.org absent dans sandbox "${sandbox}"`,
          }) }] };
        }

        checkWhitelist('README.org');

        const lines   = fs.readFileSync(readmePath, 'utf8').split('\n');
        const updated = [];
        let   nPatched = 0;

        const coverageStr = coverage_detail
          ? `~${coverage_pct}% ${coverage_detail}`
          : `~${coverage_pct}%`;

        for (const line of lines) {
          if (/^\s*#\s*Deferred-C\s*:/i.test(line)) {
            updated.push(`   # Deferred-C : ${deferred_c}`);
            nPatched++;
          } else if (/^\s*#\s*Deferred-S\s*:/i.test(line)) {
            const rest = line.replace(/^(\s*#\s*Deferred-S\s*:\s*)\d+/, '');
            const comment = rest.replace(/^\s*—.*$/, '');
            updated.push(`   # Deferred-S : ${deferred_s}${comment.trim() ? ' ' + comment.trim() : ''}`);
            nPatched++;
          } else if (/^\s*#\s*Coverage\s+estim[eé]e\s*:/i.test(line)) {
            updated.push(`   # Coverage estimée : ${coverageStr}`);
            nPatched++;
          } else if (passe_n && /^\s*#\s*Passe\s+\d+\s+SP\s*:/i.test(line)) {
            const statusText = sp_status || 'Non atteint';
            updated.push(`   # Passe ${passe_n} SP : ${statusText}`);
            nPatched++;
          } else {
            updated.push(line);
          }
        }

        atomicWrite(readmePath, updated.join('\n'));

        return { content: [{ type: 'text', text: JSON.stringify({
          ok: true, updated: nPatched > 0, counters_updated: nPatched,
          values: { deferred_c, deferred_s, coverage_pct },
        }) }] };

      } catch (err) {
        ok = false; errorCode = err.code || 'ERROR';
        return errorResponse(err);
      } finally {
        logToolCall({ tool: 'chorus_readme_counters_update',
          args: { sandbox, deferred_c, deferred_s, coverage_pct },
          ok, error_code: errorCode, duration_ms: Date.now() - start });
      }
    }
  );
}

module.exports = {
  registerRuleTraceAddTool,
  registerNonConformityMotifAddTool,
  registerAuditBlockWriteTool,
  registerReadmeCountersUpdateTool,
};
