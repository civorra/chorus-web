/**
 * mcp/index.js — Serveur MCP chorus-kb
 *
 * 40 tools exposés sur le port 3002 :
 *   chorus_thesaurus_resolve       — Pending → Confirmed / Out-of-scope
 *   chorus_thesaurus_add           — alias direct en Confirmed
 *   chorus_audit_patch             — patch gap comblable dans project-import JSON
 *   chorus_thesaurus_lookup        — lookup ponctuel (read-only, ENG-087)
 *   chorus_slot_registry           — registre type_elements + slots KB (read-only, ENG-087)
 *   chorus_kb_agent_slots          — slot dict + frame catalogue d'un agent (ENG-088)
 *   chorus_kb_aliases              — lookup terme → type_element dans les aliases (ENG-088)
 *   chorus_kb_all_agents           — batch tous agents en 1 appel (ENG-090)
 *   chorus_kb_rule_catalog         — Catalogue de règles d'un agent (ENG-093)
 *   chorus_kb_helpers              — Helpers.pm structuré (hash_lookup/calc/check) (ENG-095)
 *   chorus_kb_pitfalls_index       — index additif Contraintes & Pitfalls (ENG-096)
 *   chorus_sandbox_index           — pipeline + agents + namespaces depuis index.org (WEB-039, fix WEB-042)
 *   chorus_coverage_report         — Deferred/Coverage/SP depuis README.org (WEB-039)
 *   chorus_run_report              — .last-check-results.json structuré (WEB-039)
 *   chorus_rule_content            — contenu YAML ciblé par rule_id (WEB-039)
 *   chorus_kb_diff                 — git diff .org/.yml depuis un sha (WEB-039)
 *   chorus_thesaurus_stats         — compteurs thésaurus confirmed/pending/OOS (WEB-039)
 *   chorus_rule_trace_add          — ajoute _rule_trace dans EFFET/ACTION (WEB-040)
 *   chorus_non_conformity_motif_add — ajoute non_conformity_motif dans EFFET/ACTION (WEB-040)
 *   chorus_audit_block_write       — écrit le bloc _audit dans project-import JSON (WEB-040)
 *   chorus_readme_counters_update  — met à jour les compteurs dans README.org (WEB-040)
 *   chorus_scan_all                — scan léger tous sandboxes (WEB-042)
 *   chorus_sandbox_detail          — scan complet d'un sandbox (WEB-042)
 *   chorus_entity_list             — liste des entities d'un sandbox (WEB-042)
 *   chorus_project_list            — liste des projets d'une entity (WEB-042)
 *   chorus_project_detail          — détail complet d'un projet (WEB-042)
 *   chorus_testing_status          — testing iso/edges/cross/scale (WEB-042)
 *   chorus_feed_status             — état feed-unattended (WEB-042)
 *   chorus_corpus_sources          — liste corpus/sources/ avec statut (WEB-042)
 *   chorus_agent_org               — contenu brut agent/<slug>.org (WEB-042)
 *   chorus_rule_list               — liste des règles YAML d'un agent (WEB-042)
 *   chorus_run_report_detail       — run-report complet + explain/synthese links (WEB-042)
 *   chorus_bb_set                  — écrire/mettre à jour un slot blackboard (WEB-069)
 *   chorus_bb_get                  — lire un slot blackboard par clé exacte (WEB-069)
 *   chorus_bb_query                — recherche filtrée dans le blackboard (WEB-069)
 *   chorus_bb_delete               — supprimer un slot blackboard (WEB-069)
 *   chorus_bb_lock                 — acquérir un verrou de ressource (WEB-069)
 *   chorus_bb_unlock               — libérer un verrou de ressource (WEB-069)
 *   chorus_bb_snapshot             — vue d'ensemble du blackboard (WEB-069)
 *   chorus_bb_clear                — purge sélective des slots (WEB-069)
 *
 * Transport : Streamable HTTP (MCP SDK v1.x), stateless — un McpServer par requête.
 * Logging   : chaque appel outil loggué via mcp/logger.js (stdout + fichier rotatif).
 * Consumer  : identifié via header X-Chorus-Client (eca-skill, chorus-web, eca-emacs).
 */

'use strict';

const express = require('express');
const { McpServer }                     = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { registerThesaurusTools }        = require('./tools/thesaurus');
const { registerAuditTools }            = require('./tools/audit');
const { registerRegistryTools }         = require('./tools/registry');
const { registerKbAgentTools,
        registerKbAllAgentsTool,
        registerKbRuleCatalogTool,
        registerKbHelpersTool,
        registerKbPitfallsIndexTool }     = require('./tools/kb-agent');  // ENG-088/090/093/095/096
const { registerSandboxIndexTool,
        registerCoverageReportTool,
        registerRunReportTool,
        registerRuleContentTool,
        registerKbDiffTool,
        registerThesaurusStatsTool,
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
        registerRunReportDetailTool }     = require('./tools/sandbox');   // WEB-039/WEB-042
const { registerRuleTraceAddTool,
        registerNonConformityMotifAddTool,
        registerAuditBlockWriteTool,
        registerReadmeCountersUpdateTool } = require('./tools/yaml-meta'); // WEB-040
const { registerBlackboardTools }          = require('./tools/blackboard'); // WEB-069
const { logToolCall, logEvent, runWithConsumer } = require('./logger');

const PORT = parseInt(process.env.MCP_PORT || '3002', 10);

const ALL_TOOLS = [
  'chorus_thesaurus_resolve',
  'chorus_thesaurus_add',
  'chorus_audit_patch',
  'chorus_thesaurus_lookup',
  'chorus_slot_registry',
  'chorus_kb_agent_slots',              // ENG-088
  'chorus_kb_aliases',                  // ENG-088
  'chorus_kb_all_agents',               // ENG-090
  'chorus_kb_rule_catalog',             // ENG-093
  'chorus_kb_helpers',                  // ENG-095
  'chorus_kb_pitfalls_index',           // ENG-096
  'chorus_sandbox_index',               // WEB-039 (fix * Agents WEB-042)
  'chorus_coverage_report',             // WEB-039
  'chorus_run_report',                  // WEB-039
  'chorus_rule_content',                // WEB-039
  'chorus_kb_diff',                     // WEB-039
  'chorus_thesaurus_stats',             // WEB-039
  'chorus_rule_trace_add',              // WEB-040
  'chorus_non_conformity_motif_add',    // WEB-040
  'chorus_audit_block_write',           // WEB-040
  'chorus_readme_counters_update',      // WEB-040
  'chorus_scan_all',                    // WEB-042
  'chorus_sandbox_detail',              // WEB-042
  'chorus_entity_list',                 // WEB-042
  'chorus_project_list',                // WEB-042
  'chorus_project_detail',              // WEB-042
  'chorus_testing_status',              // WEB-042
  'chorus_feed_status',                 // WEB-042
  'chorus_corpus_sources',              // WEB-042
  'chorus_agent_org',                   // WEB-042
  'chorus_rule_list',                   // WEB-042
  'chorus_run_report_detail',           // WEB-042
  'chorus_bb_set',                      // WEB-069
  'chorus_bb_get',                      // WEB-069
  'chorus_bb_query',                    // WEB-069
  'chorus_bb_delete',                   // WEB-069
  'chorus_bb_lock',                     // WEB-069
  'chorus_bb_unlock',                   // WEB-069
  'chorus_bb_snapshot',                 // WEB-069
  'chorus_bb_clear',                    // WEB-069
];

// ── Factory McpServer ─────────────────────────────────────────────────────

function createMcpServer() {
  const srv = new McpServer({ name: 'chorus-kb', version: '1.0.0' });
  registerThesaurusTools(srv);
  registerAuditTools(srv);
  registerRegistryTools(srv);
  registerKbAgentTools(srv);          // ENG-088
  registerKbAllAgentsTool(srv);       // ENG-090
  registerKbRuleCatalogTool(srv);     // ENG-093
  registerKbHelpersTool(srv);         // ENG-095
  registerKbPitfallsIndexTool(srv);   // ENG-096
  registerSandboxIndexTool(srv);             // WEB-039 (fix * Agents WEB-042)
  registerCoverageReportTool(srv);           // WEB-039
  registerRunReportTool(srv);                // WEB-039
  registerRuleContentTool(srv);              // WEB-039
  registerKbDiffTool(srv);                   // WEB-039
  registerThesaurusStatsTool(srv);           // WEB-039
  registerRuleTraceAddTool(srv);             // WEB-040
  registerNonConformityMotifAddTool(srv);    // WEB-040
  registerAuditBlockWriteTool(srv);          // WEB-040
  registerReadmeCountersUpdateTool(srv);     // WEB-040
  registerScanAllTool(srv);                  // WEB-042
  registerSandboxDetailTool(srv);            // WEB-042
  registerEntityListTool(srv);               // WEB-042
  registerProjectListTool(srv);              // WEB-042
  registerProjectDetailTool(srv);            // WEB-042
  registerTestingStatusTool(srv);            // WEB-042
  registerFeedStatusTool(srv);               // WEB-042
  registerCorpusSourcesTool(srv);            // WEB-042
  registerAgentOrgTool(srv);                 // WEB-042
  registerRuleListTool(srv);                 // WEB-042
  registerRunReportDetailTool(srv);          // WEB-042
  registerBlackboardTools(srv);              // WEB-069
  return srv;
}

// ── Consumer identification ───────────────────────────────────────────────
//
// Header X-Chorus-Client à ajouter côté appelant :
//   chorus-web   — webapp Express (routes WEB-033/035, futures routes)
//   eca-skill    — ECA invoquant chorus-import-project (ou tout autre skill)
//   eca-emacs    — session ECA Emacs directe
//   (absent)     — fallback : premier mot du User-Agent

function _consumer(req) {
  return req.headers['x-chorus-client']
    || (req.headers['user-agent'] || '').split(/\s/)[0]
    || 'unknown';
}

// ── Express ───────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());

// MCP endpoint principal — stateless (nouveau McpServer par requête)
// runWithConsumer propage le consumer à tous les tool handlers via AsyncLocalStorage
app.post('/mcp', async (req, res) => {
  const start    = Date.now();
  const consumer = _consumer(req);
  const body     = req.body || {};
  const isTool   = body.method === 'tools/call';
  const toolName = isTool ? (body.params?.name   || null) : null;

  await runWithConsumer(consumer, async () => {
    const mcpServer = createMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

    res.on('close', () => {
      const ms = Date.now() - start;
      if (!isTool && body.method === 'tools/list') {
        logEvent({ event: 'tools/list', consumer, duration_ms: ms });
      }
      transport.close().catch(() => {});
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      if (isTool) {
        logToolCall({ tool: toolName, args: body.params?.arguments || {},
          ok: false, error_code: 'SERVER_ERROR', duration_ms: Date.now() - start });
      }
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error:   { code: -32603, message: err.message },
          id:      body?.id ?? null,
        });
      }
    }
  });
});

// Health check
app.get('/health', (_, res) => res.json({
  ok:        true,
  service:   'chorus-mcp',
  version:   '1.0.0',
  tools:     ALL_TOOLS,
  sandboxes: process.env.SANDBOXES || '/chorus/engine/sandboxes',
}));

// ── Démarrage ─────────────────────────────────────────────────────────────

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[chorus-mcp] Service MCP démarré sur le port ${PORT}`);
  console.log(`[chorus-mcp] SANDBOXES = ${process.env.SANDBOXES || '/chorus/engine/sandboxes'}`);
  console.log(`[chorus-mcp] Tools (${ALL_TOOLS.length}) : ${ALL_TOOLS.join(' · ')}`);
  console.log(`[chorus-mcp] Logs   : stdout (docker logs) + ${process.env.MCP_LOG_DIR || '/chorus/web/mcp/logs/'}`);
});
