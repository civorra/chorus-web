'use strict';
// test/WEB-067-playwright-mcp.unit.js — Tests unitaires WEB-067
// Usage : node test/WEB-067-playwright-mcp.unit.js
const fs     = require('fs');
const path   = require('path');
const assert = require('assert');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
async function testAsync(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Fixtures ──────────────────────────────────────────────────────────────
const ecaConfig = (() => {
  // Supprimer les commentaires JS-style avant parse JSON
  const raw = fs.readFileSync(path.join(ROOT, 'eca-config.json'), 'utf8');
  // Ne strip que les // en début de ligne (après espaces) — pas les // dans les URLs
  const stripped = raw.replace(/^\s*\/\/[^\n]*/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return JSON.parse(stripped);
})();

const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n── WEB-067 : Playwright MCP Docker ─────────────────────────────');

  // T01 — eca-config.json contient mcpServers.playwright
  test('T01 — eca-config.json : mcpServers.playwright.url présent', () => {
    const url = ecaConfig?.mcpServers?.playwright?.url;
    assert.ok(url, 'mcpServers.playwright.url absent de eca-config.json');
    assert.match(url, /playwright-mcp:3004\/mcp$/, `URL inattendue : ${url}`);
  });

  // T02 — docker-compose.yml : service playwright-mcp avec image et --headless
  test('T02 — docker-compose.yml : service playwright-mcp défini', () => {
    assert.ok(compose.includes('playwright-mcp:'), 'service playwright-mcp absent');
    assert.ok(compose.includes('mcr.microsoft.com/playwright:'), 'image playwright absente');
    assert.ok(compose.includes('--headless'), 'flag --headless absent');
    assert.ok(compose.includes('--port 3004'), 'flag --port 3004 absent');
    assert.ok(compose.includes('--allow-unrestricted-file-access'),
      '--allow-unrestricted-file-access absent (requis pour file://)');
  });

  // T03 — volume sandboxes :ro — PAS CHORUS_HOME entier
  test('T03 — docker-compose.yml : volume sandboxes :ro (moindre privilège)', () => {
    assert.ok(compose.includes('/chorus/engine/sandboxes:ro'),
      'volume /chorus/engine/sandboxes:ro absent');
    // Extraire uniquement le bloc playwright-mcp (jusqu'au prochain service de même indentation)
    const pmcMatch = compose.match(/  playwright-mcp:[\s\S]*?(?=\n  \S|\nvolumes:)/);
    const serviceBlock = pmcMatch ? pmcMatch[0] : '';
    assert.ok(serviceBlock, 'Bloc playwright-mcp introuvable dans docker-compose.yml');
    // Le service ne doit PAS monter CHORUS_HOME entier (ex: ${CHORUS_HOME}:/chorus)
    assert.ok(!serviceBlock.includes('${CHORUS_HOME}:/chorus\n') &&
              !serviceBlock.match(/\$\{CHORUS_HOME\}:\/chorus[^/]/),
      'CHORUS_HOME monté en entier sur playwright-mcp (violation moindre privilège)');
  });

  // T04 — eca-server depends_on playwright-mcp
  test('T04 — docker-compose.yml : chorus depends_on playwright-mcp', () => {
    // Le service chorus doit dépendre de playwright-mcp
    const chorusBlock = compose.split('  chorus:')[1]?.split(/^  \S/m)[0] || '';
    assert.ok(chorusBlock.includes('playwright-mcp'),
      'chorus.depends_on ne contient pas playwright-mcp');
  });

  // T05 — MCP endpoint répond (Docker actif requis)
  await testAsync('T05 — endpoint /mcp répond avec serverInfo.name=Playwright', async () => {
    let body;
    try {
      const out = execSync(
        `curl -s -X POST http://localhost:3004/mcp ` +
        `-H "Content-Type: application/json" ` +
        `-H "Accept: application/json, text/event-stream" ` +
        `-d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}'`,
        { timeout: 8000 }
      ).toString();
      body = out;
    } catch (e) {
      throw new Error('Curl vers localhost:3004 échoué — Docker actif ? ' + e.message);
    }
    assert.ok(body.includes('"name":"Playwright"'),
      'serverInfo.name !== "Playwright" dans la réponse : ' + body.slice(0, 200));
  });

  // T08 — pas de Xvfb/DISPLAY dans les logs (headless confirmé)
  test('T08 — logs playwright-mcp : pas de dépendance display server', () => {
    let logs;
    try {
      logs = execSync('docker logs web-playwright-mcp-1 2>&1', { timeout: 5000 }).toString();
    } catch (e) {
      throw new Error('docker logs échoué — container running ? ' + e.message);
    }
    assert.ok(!logs.includes('Xvfb'), `"Xvfb" trouvé dans les logs`);
    assert.ok(!logs.includes('cannot open display'), '"cannot open display" trouvé dans les logs');
    assert.ok(logs.includes('Listening on'), 'Service ne semble pas démarré (pas de "Listening on")');
  });

  // ── Résumé ───────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
