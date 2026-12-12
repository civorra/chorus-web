/**
 * server/routes/mcp-proxy.js — WEB-042 : proxy Express → MCP
 *
 *   GET  /api/mcp/:tool   → query string params → MCP port 3002
 *
 * Rôle : permettre au browser d'appeler les tools MCP sans CORS
 * (port 3002 inaccessible directement depuis le browser).
 *
 * Sécurité :
 *   - Whitelist lecture-seule uniquement (outils write refusés → 400)
 *   - Validation alphanumérique du paramètre `sandbox`
 *   - Header X-Chorus-Client: chorus-web (ENG-097)
 *   - Timeout 10 s, fallback 503 { ok: false, error: 'MCP_UNAVAILABLE' }
 *   - 400 si tool non whitelisté, 400 si sandbox manquant/invalide
 */

'use strict';

const { Router } = require('express');
const http       = require('http');

const router = Router();

// ── Whitelist lecture-seule ───────────────────────────────────────────────
const ALLOWED_TOOLS = new Set([
  // WEB-039
  'chorus_sandbox_index',
  'chorus_coverage_report',
  'chorus_run_report',
  'chorus_rule_content',
  'chorus_kb_diff',
  'chorus_thesaurus_stats',
  // WEB-042
  'chorus_scan_all',
  'chorus_sandbox_detail',
  'chorus_entity_list',
  'chorus_project_list',
  'chorus_project_detail',
  'chorus_testing_status',
  'chorus_feed_status',
  'chorus_corpus_sources',
  'chorus_agent_org',
  'chorus_rule_list',
  'chorus_run_report_detail',
  // ENG-088/090/093/095/096 (read-only KB tools)
  'chorus_kb_agent_slots',
  'chorus_kb_aliases',
  'chorus_kb_all_agents',
  'chorus_kb_rule_catalog',
  'chorus_kb_helpers',
  'chorus_kb_pitfalls_index',
  // ENG-087
  'chorus_thesaurus_lookup',
  'chorus_slot_registry',
]);

// Paramètres obligatoires par tool (si sandbox requis)
const REQUIRES_SANDBOX = new Set([
  'chorus_sandbox_index',
  'chorus_coverage_report',
  'chorus_run_report',
  'chorus_rule_content',
  'chorus_kb_diff',
  'chorus_thesaurus_stats',
  'chorus_sandbox_detail',
  'chorus_entity_list',
  'chorus_project_list',
  'chorus_project_detail',
  'chorus_testing_status',
  'chorus_feed_status',
  'chorus_corpus_sources',
  'chorus_agent_org',
  'chorus_rule_list',
  'chorus_run_report_detail',
  'chorus_kb_agent_slots',
  'chorus_kb_aliases',
  'chorus_kb_rule_catalog',
  'chorus_kb_helpers',
  'chorus_kb_pitfalls_index',
]);

// Validation alphanumérique + tirets (ex: 03-contruction-bois-HABITATION)
const SAFE_SANDBOX_RE = /^[a-zA-Z0-9]([a-zA-Z0-9_-]{0,63}[a-zA-Z0-9])?$/;

// ── Appel MCP via HTTP (port 3002) ────────────────────────────────────────

function callMcp(toolName, args, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id:      1,
      method:  'tools/call',
      params:  { name: toolName, arguments: args },
    });

    const mcpHost = process.env.MCP_HOST || 'localhost';
    const mcpPort = parseInt(process.env.MCP_PORT || '3002', 10);

    const req = http.request({
      hostname: mcpHost,
      port:     mcpPort,
      path:     '/mcp',
      method:   'POST',
      headers:  {
        'Content-Type':     'application/json',
        'Content-Length':   Buffer.byteLength(body),
        'Accept':           'application/json, text/event-stream',
        'X-Chorus-Client':  'chorus-web',
      },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          // Streamable HTTP peut retourner text/event-stream ou application/json
          // On tente JSON direct ; si c'est du SSE on parse le premier event data:
          const trimmed = data.trim();
          let json;
          // Streamable HTTP peut retourner SSE ("event: ...\ndata: ...") ou JSON pur.
          // On détecte SSE si la réponse commence par "event:" ou "data:" ou ": ping"
          const isSSE = /^(event:|data:|: )/.test(trimmed);
          if (isSSE) {
            // Extraire toutes les lignes "data: <json>" (peut être multi-event)
            const dataLines = trimmed.split('\n').filter(l => l.startsWith('data: '));
            const merged = {};
            for (const line of dataLines) {
              try { Object.assign(merged, JSON.parse(line.slice(6))); } catch {}
            }
            json = merged;
          } else {
            json = JSON.parse(trimmed);
          }
          if (json.error) return reject(new Error(json.error.message || 'MCP error'));
          // Extraire le texte du résultat MCP (content[0].text)
          const text = json.result?.content?.[0]?.text;
          if (text) {
            try { return resolve(JSON.parse(text)); } catch { return resolve({ raw: text }); }
          }
          resolve(json.result || json);
        } catch (e) {
          reject(new Error('MCP response parse error: ' + e.message + ' — data: ' + data.slice(0, 200)));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(Object.assign(new Error('MCP_UNAVAILABLE'), { isMcpDown: true }));
    });
    req.on('error', (err) => {
      reject(Object.assign(err, { isMcpDown: true }));
    });

    req.write(body);
    req.end();
  });
}

// ── Route principale ──────────────────────────────────────────────────────

router.get('/mcp/:tool', async (req, res) => {
  const tool = req.params.tool;

  // 1. Whitelist
  if (!ALLOWED_TOOLS.has(tool)) {
    return res.status(400).json({ ok: false, error: 'TOOL_NOT_ALLOWED',
      message: `Tool "${tool}" non disponible via ce proxy (write-only ou inconnu)` });
  }

  // 2. Validation sandbox si requis
  if (REQUIRES_SANDBOX.has(tool)) {
    const sb = req.query.sandbox;
    if (!sb) {
      return res.status(400).json({ ok: false, error: 'MISSING_PARAM',
        message: `Paramètre "sandbox" obligatoire pour le tool "${tool}"` });
    }
    if (!SAFE_SANDBOX_RE.test(sb)) {
      return res.status(400).json({ ok: false, error: 'INVALID_PARAM',
        message: `Paramètre "sandbox" invalide : caractères non autorisés` });
    }
  }

  // 3. Construire les args depuis la query string (tout passer tel quel)
  const args = {};
  for (const [k, v] of Object.entries(req.query)) {
    if (v !== undefined && v !== '') args[k] = v;
  }

  // 4. Appel MCP
  try {
    const result = await callMcp(tool, args);
    return res.json(result);
  } catch (err) {
    if (err.isMcpDown) {
      return res.status(503).json({ ok: false, error: 'MCP_UNAVAILABLE',
        message: 'Le service MCP est temporairement indisponible' });
    }
    return res.status(500).json({ ok: false, error: 'MCP_ERROR', message: err.message });
  }
});

module.exports = router;
