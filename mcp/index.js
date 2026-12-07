/**
 * mcp/index.js — Serveur MCP chorus-kb (Phase MVP)
 *
 * Expose 3 write tools post-chorus-import-project sur le port 3002 :
 *   chorus_thesaurus_resolve  — Pending → Confirmed / Out-of-scope
 *   chorus_thesaurus_add      — alias direct en Confirmed
 *   chorus_audit_patch        — patch gap comblable dans project-import JSON
 *
 * Transport : Streamable HTTP (MCP SDK v1.x), stateless — un McpServer par requête.
 * Endpoint  : POST /mcp
 * Health    : GET  /health
 */

'use strict';

const express = require('express');
const { McpServer }                    = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { registerThesaurusTools }        = require('./tools/thesaurus');
const { registerAuditTools }            = require('./tools/audit');

const PORT = parseInt(process.env.MCP_PORT || '3002', 10);

// ── Factory : crée un McpServer neuf (stateless — une instance par requête) ─

function createMcpServer() {
  const srv = new McpServer({ name: 'chorus-kb', version: '1.0.0' });
  registerThesaurusTools(srv);
  registerAuditTools(srv);
  return srv;
}

// ── Express ───────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());

// MCP endpoint principal — stateless (nouveau McpServer à chaque requête)
app.post('/mcp', async (req, res) => {
  const mcpServer = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => transport.close().catch(() => {}));
  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error:   { code: -32603, message: err.message },
        id:      req.body?.id ?? null,
      });
    }
  }
});

// Health check — utile pour docker healthcheck et monitoring
app.get('/health', (_, res) => res.json({
  ok:        true,
  service:   'chorus-mcp',
  version:   '1.0.0',
  tools:     ['chorus_thesaurus_resolve', 'chorus_thesaurus_add', 'chorus_audit_patch'],
  sandboxes: process.env.SANDBOXES || '/chorus/engine/sandboxes',
}));

// ── Démarrage ─────────────────────────────────────────────────────────────

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[chorus-mcp] Service MCP démarré sur le port ${PORT}`);
  console.log(`[chorus-mcp] SANDBOXES = ${process.env.SANDBOXES || '/chorus/engine/sandboxes'}`);
  console.log('[chorus-mcp] Tools : chorus_thesaurus_resolve · chorus_thesaurus_add · chorus_audit_patch');
});
