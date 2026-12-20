'use strict';
/**
 * test/WEB-074-mcp-blackboard-container.unit.js — Tests WEB-074 (T01–T05)
 *
 * T01 — bb-tools.js : 8 tools bb_* enregistrés (sans préfixe chorus_)
 * T02 — Dockerfile.blackboard : CMD pointe sur blackboard-server.js
 * T03 — docker-compose.yml : service mcp-blackboard port 3006 + BB_ROOT
 * T04 — eca-config.json : entrée mcp-blackboard url :3006
 * T05 — [E2E] skippé (docker build requis)
 */

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const Module = require('module');

// ── Mock zod + SDK (hors Docker) ─────────────────────────────────────────────

const zodStub = { z: new Proxy({}, { get() { const f=()=>f; f.optional=()=>f; f.describe=()=>f; return f; } }) };
try { require.resolve('zod'); } catch (_) {
  Module._resolveFilename = ((o) => function(r,p,m,x) { return r==='zod'?'__zod__':o.call(this,r,p,m,x); })(Module._resolveFilename);
  require.cache['__zod__'] = { id:'__zod__', filename:'__zod__', loaded:true, exports:zodStub };
}

const ROOT = path.join(__dirname, '..');
let passed = 0, failed = 0, skipped = 0;

async function test(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch(e) { console.log(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
function skip(name, reason) { console.log(`  ⏭  ${name} — ${reason}`); skipped++; }

console.log('\n[WEB-074] Container mcp-blackboard autonome\n');

(async () => {

  // T01 — bb-tools.js : 8 tools bb_* (sans chorus_)
  await test('T01 — bb-tools.js : 8 tools bb_* enregistrés (sans préfixe chorus_)', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'mcp/lib/bb-tools.js'), 'utf8');
    const BB_TOOLS = ['bb_set','bb_get','bb_query','bb_delete',
                      'bb_lock','bb_unlock','bb_snapshot','bb_clear'];
    for (const t of BB_TOOLS) {
      assert.ok(src.includes(`'${t}'`), `Tool '${t}' absent de bb-tools.js`);
      assert.ok(!src.includes(`'chorus_${t}'`), `Préfixe chorus_ trouvé sur ${t}`);
    }
    // Vérifier que registerBlackboardTools est exporté
    assert.ok(src.includes('registerBlackboardTools'), 'registerBlackboardTools non exporté');
  });

  // T02 — Dockerfile.blackboard : CMD blackboard-server.js
  await test('T02 — Dockerfile.blackboard : CMD pointe sur blackboard-server.js', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'mcp/Dockerfile.blackboard'), 'utf8');
    assert.ok(src.includes('blackboard-server.js'),
      'CMD ne pointe pas sur blackboard-server.js dans Dockerfile.blackboard');
    assert.ok(src.includes('EXPOSE 3006'),
      'EXPOSE 3006 absent de Dockerfile.blackboard');
  });

  // T03 — docker-compose.yml : service mcp-blackboard port 3006 + BB_ROOT
  await test('T03 — docker-compose.yml : service mcp-blackboard + port 3006 + BB_ROOT', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
    assert.ok(src.includes('mcp-blackboard:'), 'Service mcp-blackboard absent de docker-compose.yml');
    assert.ok(src.includes('3006:3006'), 'Port 3006:3006 absent de docker-compose.yml');
    assert.ok(src.includes('BB_ROOT=/chorus/eca/bb'), 'BB_ROOT absent du service mcp-blackboard');
    assert.ok(src.includes('Dockerfile.blackboard'), 'Dockerfile.blackboard non référencé');
  });

  // T04 — eca-config.json Docker : entrée mcp-blackboard url :3006
  await test('T04 — eca-config.json Docker : mcp-blackboard url :3006', async () => {
    // eca-config.json contient des commentaires JS — lire comme texte brut
    const src = fs.readFileSync(path.join(ROOT, 'eca-config.json'), 'utf8');
    assert.ok(src.includes('mcp-blackboard'), 'mcp-blackboard absent de eca-config.json');
    assert.ok(src.includes('mcp-blackboard:3006'), 'URL mcp-blackboard:3006 absente de eca-config.json');
  });

  // T05 — E2E
  await test('T05 — E2E curl localhost:3006/health → 8 tools bb_*', async () => {
    const { execSync } = require('child_process');
    const out = execSync('curl -sf --max-time 5 http://localhost:3006/health',
      { encoding: 'utf8' });
    const data = JSON.parse(out);
    assert.ok(data.ok === true, `ok attendu true, reçu: ${JSON.stringify(data)}`);
    assert.strictEqual(data.service, 'mcp-blackboard', `service attendu mcp-blackboard`);
    assert.ok(Array.isArray(data.tools) && data.tools.length === 8,
      `8 tools attendus, reçu: ${data.tools?.length}`);
    for (const t of ['bb_set','bb_get','bb_query','bb_delete','bb_lock','bb_unlock','bb_snapshot','bb_clear'])
      assert.ok(data.tools.includes(t), `tool ${t} absent`);
    for (const t of data.tools)
      assert.ok(!t.startsWith('chorus_'), `tool ${t} ne devrait pas avoir le préfixe chorus_`);
  });

  console.log(`\n[WEB-074] Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭`);
  if (failed > 0) process.exit(1);
})();
