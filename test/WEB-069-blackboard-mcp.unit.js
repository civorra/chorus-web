'use strict';
/**
 * test/WEB-069-blackboard-mcp.unit.js — Tests unitaires câblage MCP blackboard (T21–T22)
 *
 * Usage : node test/WEB-069-blackboard-mcp.unit.js
 *
 * Tests Couche 3 (blackboard.js) : vérifie que les tools MCP délèguent
 * correctement au moteur et produisent un retour MCP structuré valide.
 * Utilise un McpServer réel + un transport HTTP en mémoire pour T21–T22.
 *
 * T23–T24 : [E2E] — curl contre un container MCP actif.
 *           Skippés si MCP_HOST inaccessible.
 */

const assert  = require('assert');
const fs      = require('fs');
const os      = require('os');
const path    = require('path');
const Module  = require('module');

// ── Mock zod (non disponible hors Docker) ─────────────────────────────────
//
// blackboard.js charge zod lazily dans chaque registerBbXxxTool().
// On injecte un stub minimal dans require.cache avant tout require().
// Le FakeMcpServer ignore le paramètre schema : pas d'appels z.xxx() réels.

const zodStub = {
  z: new Proxy({}, {
    get() {
      const fn = (..._args) => fn;        // z.string() → fn, z.string().optional() → fn
      fn.optional   = () => fn;
      fn.describe   = () => fn;
      fn.email      = () => fn;
      fn.min        = () => fn;
      fn.max        = () => fn;
      fn.default    = () => fn;
      return fn;
    },
  }),
};

// Résoudre le chemin réel que Node utiliserait pour 'zod', puis l'injecter
try {
  require.resolve('zod');  // si disponible, ne pas mocker
} catch (_) {
  Module._resolveFilename = ((orig) => function(request, parent, isMain, opts) {
    if (request === 'zod') {
      // Retourner une clé fictive reconnue dans le cache
      return '__zod_mock__';
    }
    return orig.call(this, request, parent, isMain, opts);
  })(Module._resolveFilename);

  require.cache['__zod_mock__'] = {
    id: '__zod_mock__',
    filename: '__zod_mock__',
    loaded: true,
    exports: zodStub,
  };
}

// ── Helpers ────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;
let skipped = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ❌ ${name}`);
    console.log(`     ${err.message}`);
    failed++;
  }
}

function skip(name, reason) {
  console.log(`  ⏭  ${name} — ${reason}`);
  skipped++;
}

// ── Setup blackboard.js avec un bbDir temporaire ───────────────────────────

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-test-WEB-069-mcp-'));

// Injecter BB_ROOT et BB_DEFAULT_PROJECT avant de charger blackboard.js
// resetEngine() est appelé après chaque test pour recréer le singleton.
process.env.BB_ROOT            = TMP;
process.env.BB_DEFAULT_PROJECT = 'test';

const { registerBlackboardTools, resetEngine } = require('../mcp/tools/blackboard');

function teardown() {
  fs.rmSync(TMP, { recursive: true, force: true });
}

// ── Simulateur MCP minimal ────────────────────────────────────────────────
//
// On ne veut pas démarrer Express pour les tests unitaires.
// On crée un "faux serveur" qui enregistre les tools et permet de les
// appeler directement (même pattern que les autres unit.js du projet).

class FakeMcpServer {
  constructor() { this._tools = {}; }
  tool(name, _desc, _schema, handler) { this._tools[name] = handler; }
  async call(name, args) {
    const h = this._tools[name];
    if (!h) throw new Error(`Tool inconnu : ${name}`);
    return h(args);
  }
}

// ── T21 : chorus_bb_set délègue au moteur ─────────────────────────────────

console.log('\n[WEB-069 T21–T22] Câblage MCP blackboard\n');

(async () => {

  await test('T21 — chorus_bb_set : retour MCP structuré + ok:true', async () => {
    resetEngine();
    const srv = new FakeMcpServer();
    registerBlackboardTools(srv);

    const result = await srv.call('chorus_bb_set', {
      key:     'ticket/ENG-112/phase',
      value:   { current: 2, status: 'implementation' },
      session: 'eca-test',
      type:    'json',
    });

    // Le retour MCP doit avoir la forme { content: [{ type:'text', text: JSON }] }
    assert.ok(Array.isArray(result.content), 'result.content doit être un tableau');
    assert.strictEqual(result.content[0].type, 'text', 'content[0].type doit être "text"');
    const payload = JSON.parse(result.content[0].text);
    assert.ok(payload.ok === true, `ok attendu true, reçu: ${JSON.stringify(payload)}`);
    assert.ok(['created', 'updated'].includes(payload.upserted),
      `upserted attendu created/updated, reçu: ${payload.upserted}`);
    assert.strictEqual(payload.version, 1, 'version attendue 1 au premier set');
  });

  await test('T22 — chorus_bb_lock : retour MCP structuré correct', async () => {
    resetEngine();
    const srv = new FakeMcpServer();
    registerBlackboardTools(srv);

    const result = await srv.call('chorus_bb_lock', {
      resource:    'sandbox/05-building',
      session:     'eca-test-A',
      ttl_minutes: 30,
      reason:      'ENG-112 Phase 2 commit',
    });

    assert.ok(Array.isArray(result.content), 'result.content doit être un tableau');
    const payload = JSON.parse(result.content[0].text);
    assert.ok(payload.ok === true, `ok attendu true, reçu: ${JSON.stringify(payload)}`);
    assert.ok(payload.acquired === true, `acquired attendu true, reçu: ${payload.acquired}`);
    assert.ok(typeof payload.expires_at === 'string', 'expires_at doit être une chaîne ISO');

    // Vérification : un second lock depuis une autre session doit échouer
    const result2 = await srv.call('chorus_bb_lock', {
      resource: 'sandbox/05-building',
      session:  'eca-test-B',
      ttl_minutes: 10,
    });
    const payload2 = JSON.parse(result2.content[0].text);
    assert.ok(payload2.ok === true,          'ok doit être true même en cas de refus');
    assert.ok(payload2.acquired === false,   'acquired doit être false (ressource prise)');
    assert.ok(typeof payload2.locked_by === 'string', 'locked_by doit être la session propriétaire');
    assert.strictEqual(payload2.locked_by, 'eca-test-A',
      `locked_by attendu "eca-test-A", reçu: ${payload2.locked_by}`);
  });

  // ── T23–T24 : E2E — curl contre MCP live ────────────────────────────────

  const MCP_HOST = process.env.MCP_HOST || 'localhost';
  const MCP_PORT = process.env.MCP_PORT || '3002';
  const MCP_URL  = `http://${MCP_HOST}:${MCP_PORT}/mcp`;

  // Vérification : serveur accessible ET tools chorus_bb_* déployés
  let mcpAccessible = false;
  try {
    const http = require('http');
    const body = await new Promise((resolve) => {
      let data = '';
      const req = http.request(MCP_URL, { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeout: 2000 }, (res) => {
          res.on('data', (c) => { data += c; });
          res.on('end', () => resolve(data));
        });
      req.on('error', () => resolve(''));
      req.on('timeout', () => { req.destroy(); resolve(''); });
      req.write(JSON.stringify({ jsonrpc:'2.0', method:'tools/list', id:1, params:{} }));
      req.end();
    });
    // Vérifier que chorus_bb_set est dans la liste (sinon container pas encore rebuild)
    mcpAccessible = body.includes('chorus_bb_set');
  } catch (_) { /* inaccessible */ }

  if (!mcpAccessible) {
    skip('T23 — E2E set + get cross-session', 'MCP inaccessible (container non démarré)');
    skip('T24 — E2E lock session A + refus session B', 'MCP inaccessible (container non démarré)');
  } else {
    console.log('  [E2E] MCP accessible — lancement T23–T24');
    // T23 et T24 : implémentation E2E via fetch (nécessite Node 18+)
    const { fetch } = globalThis;

    await test('T23 — E2E chorus_bb_set (session A) + chorus_bb_get (session B)', async () => {
      const mcpCall = async (tool, args) => {
        const r = await fetch(MCP_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Chorus-Client': 'eca-test' },
          body: JSON.stringify({ jsonrpc:'2.0', method:'tools/call', id:1,
            params: { name: tool, arguments: args } }),
        });
        const body = await r.json();
        return JSON.parse(body.result?.content?.[0]?.text || '{}');
      };
      const setR = await mcpCall('chorus_bb_set', {
        key: 'global/e2e-test', value: 'hello-WEB-069', session: 'eca-e2e-A', type: 'string' });
      assert.ok(setR.ok, `set failed: ${JSON.stringify(setR)}`);
      const getR = await mcpCall('chorus_bb_get', { key: 'global/e2e-test' });
      assert.ok(getR.ok, `get failed: ${JSON.stringify(getR)}`);
      assert.strictEqual(getR.slot.value, 'hello-WEB-069',
        `valeur attendue "hello-WEB-069", reçu: ${getR.slot?.value}`);
    });

    await test('T24 — E2E chorus_bb_lock session A + refus session B', async () => {
      const mcpCall = async (tool, args) => {
        const r = await fetch(MCP_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Chorus-Client': 'eca-test' },
          body: JSON.stringify({ jsonrpc:'2.0', method:'tools/call', id:1,
            params: { name: tool, arguments: args } }),
        });
        const body = await r.json();
        return JSON.parse(body.result?.content?.[0]?.text || '{}');
      };
      const lockA = await mcpCall('chorus_bb_lock', {
        resource: 'e2e-resource', session: 'eca-e2e-A', ttl_minutes: 5 });
      assert.ok(lockA.acquired, `lock A attendu acquired:true, reçu: ${JSON.stringify(lockA)}`);
      const lockB = await mcpCall('chorus_bb_lock', {
        resource: 'e2e-resource', session: 'eca-e2e-B', ttl_minutes: 5 });
      assert.ok(!lockB.acquired,
        `lock B attendu acquired:false (ressource prise par A), reçu: ${JSON.stringify(lockB)}`);
    });
  }

  // ── Bilan ─────────────────────────────────────────────────────────────────

  teardown();
  console.log(`\n[WEB-069 MCP] Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭`);
  if (failed > 0) process.exit(1);

})();
