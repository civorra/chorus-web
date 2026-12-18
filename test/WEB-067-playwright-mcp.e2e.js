'use strict';
// test/WEB-067-playwright-mcp.e2e.js — Tests E2E WEB-067
// Usage : node test/WEB-067-playwright-mcp.e2e.js [--headed]
// Prérequis : service playwright-mcp actif sur localhost:3004
const http   = require('http');
const fs     = require('fs');
const assert = require('assert');

const MCP_HOST = 'localhost';
const MCP_PORT = 3004;

// ── Helper MCP Streamable HTTP ────────────────────────────────────────────
function mcpRequest(sessionId, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const opts = {
      hostname: MCP_HOST, port: MCP_PORT, path: '/mcp', method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'Content-Length': Buffer.byteLength(payload),
        ...(sessionId ? { 'mcp-session-id': sessionId } : {})
      }
    };
    const req = http.request(opts, res => {
      let data = '';
      const sid = res.headers['mcp-session-id'] || sessionId;
      res.on('data', c => data += c);
      res.on('end', () => {
        const match = data.match(/^data:\s*(.+)$/m);
        if (match) {
          try { resolve({ sessionId: sid, result: JSON.parse(match[1]) }); }
          catch (e) { reject(new Error('JSON parse: ' + data.slice(0, 200))); }
        } else {
          resolve({ sessionId: sid, result: { raw: data } });
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => { req.destroy(); reject(new Error('MCP timeout')); });
    req.write(payload);
    req.end();
  });
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-067 E2E : Playwright MCP — service Docker ───────────────');

  // Initialiser session MCP
  let sessionId;
  try {
    const init = await mcpRequest(null, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {},
                clientInfo: { name: 'web-test-WEB-067', version: '1.0' } }
    });
    sessionId = init.sessionId;
    assert.ok(sessionId, 'Pas de mcp-session-id dans la réponse initialize');
    console.log(`  ℹ️  Session MCP : ${sessionId}`);
  } catch (e) {
    console.error(`  ❌ Session MCP impossible : ${e.message}`);
    process.exit(1);
  }

  // T06 — tools/list → browser_navigate disponible
  await test('T06 — tools/list : browser_navigate disponible', async () => {
    const r = await mcpRequest(sessionId, {
      jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}
    });
    const tools = r.result?.result?.tools || [];
    const names = tools.map(t => t.name);
    assert.ok(names.includes('browser_navigate'),
      `browser_navigate absent. Tools : ${names.slice(0,10).join(', ')}`);
    console.log(`     (${names.length} tools exposés)`);
  });

  // T07 — Accès file:// au volume /chorus/engine/sandboxes
  await test('T07 — file:// /chorus/engine/sandboxes accessible', async () => {
    const sandboxesHost = process.env.SANDBOXES_HOST ||
      '/home/civ/Documents/DEV/Chorus/engine/sandboxes';
    const testFile = sandboxesHost + '/.test-eca-vision.html';
    // Fichier HTML minimal — pas de dépendance zlib/PNG
    fs.writeFileSync(testFile, '<html><body>eca-vision test</body></html>', 'utf8');
    try {
      const r = await mcpRequest(sessionId, {
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: {
          name: 'browser_navigate',
          arguments: { url: 'file:///chorus/engine/sandboxes/.test-eca-vision.html' }
        }
      });
      const raw = JSON.stringify(r.result);
      assert.ok(!raw.includes('ERR_ACCESS_DENIED'),
        'Accès file:// refusé — --allow-unrestricted-file-access manquant ?');
      assert.ok(!raw.includes('ERR_FILE_NOT_FOUND'),
        'Fichier non trouvé — volume /chorus/engine/sandboxes:ro mal monté ?');
      assert.ok(!raw.toLowerCase().includes('blocked'),
        'Navigation bloquée : ' + raw.slice(0, 300));
    } finally {
      fs.rmSync(testFile, { force: true });
    }
  });

  // ── Résumé ───────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
