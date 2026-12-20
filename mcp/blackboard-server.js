'use strict';
/**
 * mcp/blackboard-server.js — Serveur MCP blackboard autonome (WEB-074 / S-013)
 *
 * Container dédié mcp-blackboard exposé sur BB_PORT (défaut: 3006).
 * Accessible depuis :
 *   - Le host Emacs-ECA via http://localhost:3006/mcp
 *   - Le réseau Docker interne via http://mcp-blackboard:3006/mcp
 *
 * Tools exposés : bb_set · bb_get · bb_query · bb_delete
 *                 bb_lock · bb_unlock · bb_snapshot · bb_clear
 *
 * Variables d'environnement :
 *   BB_ROOT            (défaut: /chorus/eca/bb)
 *   BB_DEFAULT_PROJECT (défaut: chorus)
 *   BB_PORT            (défaut: 3006)
 */

const express = require('express');
const { McpServer }                     = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { registerBlackboardTools }       = require('./lib/bb-tools');
const { logToolCall, logEvent, runWithConsumer } = require('./logger');

const PORT = parseInt(process.env.BB_PORT || '3006', 10);

const BB_TOOLS = [
  'bb_set', 'bb_get', 'bb_query', 'bb_delete',
  'bb_lock', 'bb_unlock', 'bb_snapshot', 'bb_clear',
];

function _consumer(req) {
  return req.headers['x-chorus-client']
    || (req.headers['user-agent'] || '').split(/\s/)[0]
    || 'unknown';
}

function createServer() {
  const srv = new McpServer({ name: 'mcp-blackboard', version: '1.0.0' });
  registerBlackboardTools(srv);
  return srv;
}

const app = express();
app.use(express.json());

app.post('/mcp', async (req, res) => {
  const start    = Date.now();
  const consumer = _consumer(req);
  const body     = req.body || {};
  const isTool   = body.method === 'tools/call';
  const toolName = isTool ? (body.params?.name || null) : null;

  await runWithConsumer(consumer, async () => {
    const mcpServer = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

    res.on('close', () => {
      if (!isTool && body.method === 'tools/list')
        logEvent({ event: 'tools/list', consumer, duration_ms: Date.now() - start });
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
      if (!res.headersSent)
        res.status(500).json({ jsonrpc: '2.0',
          error: { code: -32603, message: err.message }, id: body?.id ?? null });
    }
  });
});

app.get('/health', (_, res) => res.json({
  ok:      true,
  service: 'mcp-blackboard',
  version: '1.0.0',
  tools:   BB_TOOLS,
  bb_root: process.env.BB_ROOT || '/chorus/eca/bb',
  project: process.env.BB_DEFAULT_PROJECT || 'chorus',
}));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[mcp-blackboard] Service démarré sur le port ${PORT}`);
  console.log(`[mcp-blackboard] BB_ROOT    = ${process.env.BB_ROOT    || '/chorus/eca/bb'}`);
  console.log(`[mcp-blackboard] BB_PROJECT = ${process.env.BB_DEFAULT_PROJECT || 'chorus'}`);
  console.log(`[mcp-blackboard] Tools (${BB_TOOLS.length}) : ${BB_TOOLS.join(' · ')}`);
});
