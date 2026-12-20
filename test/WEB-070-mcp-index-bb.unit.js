'use strict';
/**
 * test/WEB-070-mcp-index-bb.unit.js — Tests unitaires intégration index.js (T01–T04)
 *
 * Usage : node test/WEB-070-mcp-index-bb.unit.js
 *
 * Vérifie sans démarrer aucun service :
 *   T01 — ALL_TOOLS contient 40 entrées dont les 8 chorus_bb_*
 *   T02 — registerBlackboardTools appelé dans createMcpServer()
 *   T03 — BB_ROOT() lit process.env.BB_ROOT
 *   T04 — BB_ROOT() et BB_DEFAULT_PROJECT() retournent les fallbacks corrects
 */

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const Module = require('module');

// ── Mock zod (hors Docker) ────────────────────────────────────────────────

const zodStub = {
  z: new Proxy({}, {
    get() {
      const fn = (..._) => fn;
      fn.optional = () => fn; fn.describe = () => fn;
      fn.email = () => fn; fn.min = () => fn; fn.max = () => fn;
      return fn;
    },
  }),
};
try { require.resolve('zod'); } catch (_) {
  Module._resolveFilename = ((orig) => function(req, p, m, o) {
    return req === 'zod' ? '__zod_mock__' : orig.call(this, req, p, m, o);
  })(Module._resolveFilename);
  require.cache['__zod_mock__'] = {
    id: '__zod_mock__', filename: '__zod_mock__', loaded: true, exports: zodStub,
  };
}

// ── Mock McpServer (hors Docker — @modelcontextprotocol/sdk absent) ───────

try { require.resolve('@modelcontextprotocol/sdk/server/mcp.js'); } catch (_) {
  const mockMcpModule = {
    id: '__mcp_mock__', filename: '__mcp_mock__', loaded: true,
    exports: {
      McpServer: class McpServer {
        constructor() { this._registered = []; }
        tool(name) { this._registered.push(name); }
      },
    },
  };
  ['@modelcontextprotocol/sdk/server/mcp.js',
   '@modelcontextprotocol/sdk/server/streamableHttp.js',
  ].forEach(id => {
    Module._resolveFilename = ((orig) => function(req, p, m, o) {
      if (req === id) return `__mcp_mock_${id}__`;
      return orig.call(this, req, p, m, o);
    })(Module._resolveFilename);
    require.cache[`__mcp_mock_${id}__`] = id.includes('streamableHttp')
      ? { id: `__mcp_mock_${id}__`, filename: `__mcp_mock_${id}__`, loaded: true,
          exports: { StreamableHTTPServerTransport: class {} } }
      : mockMcpModule;
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (err) { console.log(`  ❌ ${name}\n     ${err.message}`); failed++; }
}

// ── T01 — ALL_TOOLS contient 40 entrées dont les 8 chorus_bb_* ───────────

console.log('\n[WEB-070] Intégration index.js + BB_ROOT env\n');

(async () => {

  await test('T01 — ALL_TOOLS : 40 entrées et 8 chorus_bb_* présents', async () => {
    // Lecture statique du fichier index.js — pas d'exécution du serveur
    const src = fs.readFileSync(
      path.join(__dirname, '../mcp/index.js'), 'utf8');

    // Extraire le tableau ALL_TOOLS par regex
    const match = src.match(/const ALL_TOOLS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, 'ALL_TOOLS introuvable dans mcp/index.js');
    const toolNames = [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]);

    assert.strictEqual(toolNames.length, 40,
      `ALL_TOOLS.length attendu 40, reçu ${toolNames.length}`);

    const BB_TOOLS = [
      'chorus_bb_set', 'chorus_bb_get', 'chorus_bb_query', 'chorus_bb_delete',
      'chorus_bb_lock', 'chorus_bb_unlock', 'chorus_bb_snapshot', 'chorus_bb_clear',
    ];
    for (const t of BB_TOOLS) {
      assert.ok(toolNames.includes(t),
        `Tool manquant dans ALL_TOOLS : ${t}`);
    }
  });

  // ── T02 — registerBlackboardTools appelé dans createMcpServer() ─────────

  await test('T02 — registerBlackboardTools appelé dans createMcpServer()', async () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../mcp/index.js'), 'utf8');

    // Vérifier l'import
    assert.ok(src.includes("require('./tools/blackboard')"),
      "Import require('./tools/blackboard') absent de mcp/index.js");

    // Vérifier l'appel dans createMcpServer
    const fnMatch = src.match(/function createMcpServer\(\)([\s\S]*?)^\}/m);
    assert.ok(fnMatch, 'createMcpServer() introuvable');
    assert.ok(fnMatch[1].includes('registerBlackboardTools(srv)'),
      'registerBlackboardTools(srv) non appelé dans createMcpServer()');
  });

  // ── T03 — BB_ROOT() lit process.env.BB_ROOT ─────────────────────────────

  await test('T03 — BB_ROOT() retourne process.env.BB_ROOT quand défini', async () => {
    // Réinitialiser le cache pour recharger avec le bon env
    Object.keys(require.cache)
      .filter(k => k.includes('blackboard') && !k.includes('test'))
      .forEach(k => delete require.cache[k]);

    const savedRoot    = process.env.BB_ROOT;
    const savedProject = process.env.BB_DEFAULT_PROJECT;

    process.env.BB_ROOT            = '/tmp/test-bb-root';
    process.env.BB_DEFAULT_PROJECT = 'test-project';

    try {
      const { resetEngine } = require('../mcp/tools/blackboard');
      resetEngine();

      // Lire les fonctions BB_ROOT / BB_PROJECT directement depuis le source
      const src = fs.readFileSync(
        path.join(__dirname, '../mcp/tools/blackboard.js'), 'utf8');
      const rootMatch    = src.match(/const BB_ROOT\s*=\s*\(\)\s*=>\s*process\.env\.BB_ROOT\s*\|\|\s*'([^']+)'/);
      const projectMatch = src.match(/const BB_PROJECT\s*=\s*\(\)\s*=>\s*process\.env\.BB_DEFAULT_PROJECT\s*\|\|\s*'([^']+)'/);

      assert.ok(rootMatch,    'BB_ROOT() pattern non trouvé dans blackboard.js');
      assert.ok(projectMatch, 'BB_PROJECT() pattern non trouvé dans blackboard.js');

      // Vérifier les valeurs de fallback
      assert.strictEqual(rootMatch[1],    '/chorus/eca/bb',
        `Fallback BB_ROOT attendu '/chorus/eca/bb', reçu '${rootMatch[1]}'`);
      assert.strictEqual(projectMatch[1], 'chorus',
        `Fallback BB_PROJECT attendu 'chorus', reçu '${projectMatch[1]}'`);

      // Vérifier que process.env est bien lu (évaluation dynamique)
      // eslint-disable-next-line no-new-func
      const BB_ROOT_fn    = new Function(`return (${src.match(/const BB_ROOT\s*=\s*(\(\)[^;]+)/)[1]})`);
      const BB_PROJECT_fn = new Function(`return (${src.match(/const BB_PROJECT\s*=\s*(\(\)[^;]+)/)[1]})`);
      assert.strictEqual(BB_ROOT_fn()(),    '/tmp/test-bb-root',
        `BB_ROOT() devrait lire process.env.BB_ROOT='/tmp/test-bb-root'`);
      assert.strictEqual(BB_PROJECT_fn()(), 'test-project',
        `BB_PROJECT() devrait lire process.env.BB_DEFAULT_PROJECT='test-project'`);
    } finally {
      if (savedRoot    !== undefined) process.env.BB_ROOT            = savedRoot;
      else delete process.env.BB_ROOT;
      if (savedProject !== undefined) process.env.BB_DEFAULT_PROJECT = savedProject;
      else delete process.env.BB_DEFAULT_PROJECT;
    }
  });

  // ── T04 — Fallback quand BB_ROOT / BB_DEFAULT_PROJECT absents ───────────

  await test('T04 — BB_ROOT() et BB_DEFAULT_PROJECT() : fallbacks corrects si env absent', async () => {
    const savedRoot    = process.env.BB_ROOT;
    const savedProject = process.env.BB_DEFAULT_PROJECT;
    delete process.env.BB_ROOT;
    delete process.env.BB_DEFAULT_PROJECT;

    try {
      const src = fs.readFileSync(
        path.join(__dirname, '../mcp/tools/blackboard.js'), 'utf8');

      // eslint-disable-next-line no-new-func
      const BB_ROOT_fn    = new Function(`return (${src.match(/const BB_ROOT\s*=\s*(\(\)[^;]+)/)[1]})`);
      const BB_PROJECT_fn = new Function(`return (${src.match(/const BB_PROJECT\s*=\s*(\(\)[^;]+)/)[1]})`);

      assert.strictEqual(BB_ROOT_fn()(),    '/chorus/eca/bb',
        `Fallback BB_ROOT attendu '/chorus/eca/bb'`);
      assert.strictEqual(BB_PROJECT_fn()(), 'chorus',
        `Fallback BB_DEFAULT_PROJECT attendu 'chorus'`);
    } finally {
      if (savedRoot    !== undefined) process.env.BB_ROOT            = savedRoot;
      if (savedProject !== undefined) process.env.BB_DEFAULT_PROJECT = savedProject;
    }
  });

  // ── Bilan ─────────────────────────────────────────────────────────────────

  console.log(`\n[WEB-070] Résultat : ${passed} ✅  ${failed} ❌`);
  if (failed > 0) process.exit(1);

})();
