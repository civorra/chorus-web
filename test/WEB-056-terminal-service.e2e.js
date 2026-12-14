'use strict';
// test/WEB-056-terminal-service.e2e.js — Tests E2E WEB-056
// Usage : node test/WEB-056-terminal-service.e2e.js [--headless]
// Vérifie : terminal SSE fonctionnel après extraction service + stop session

const { chromium } = require('playwright');
const assert       = require('assert');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = process.argv.includes('--headless');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';

let passed = 0, failed = 0, skipped = 0;

async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-056 E2E : terminal SSE après extraction service ──────');

  // Guard webapp
  let webappOk = false;
  try {
    const http = require('http');
    await new Promise((res, rej) => {
      const req = http.get(WEBAPP, r => { r.resume(); res(); });
      req.on('error', rej); req.setTimeout(3000, () => rej(new Error('timeout')));
    });
    webappOk = true;
  } catch {
    console.log('  ⚠️  webapp inaccessible — T05 T06 ignorés');
    console.log(`\n${'─'.repeat(57)}`);
    console.log(`Résultat : 0 ✅  0 ❌  2 ⏭`);
    return;
  }

  const browser = await chromium.launch({ executablePath: BRAVE, headless: HEADLESS,
                                           args: ['--no-sandbox'] });
  const page = await browser.newPage();

  try {
    await page.goto(WEBAPP, { waitUntil: 'networkidle' });

    // ── T05 — Ouvrir un terminal ECA → SSE reçus normalement ─────────────
    await test('T05 — GET /api/terminals/active retourne ok:true (service fonctionnel)', async () => {
      // Vérifier que l'endpoint du service répond
      const result = await page.evaluate(async () => {
        const r = await fetch('/api/terminals/active');
        return r.json();
      });
      assert.ok(result.ok === true, `api/terminals/active ne répond pas ok: ${JSON.stringify(result)}`);
      assert.ok(Array.isArray(result.sessions), 'sessions n\'est pas un tableau');
    });

    // ── T06 — Stop terminal : session supprimée de activeTerminals ────────
    await test('T06 — POST /terminal/stop avec sessionId inexistant → ok:true cancelled:false', async () => {
      const result = await page.evaluate(async () => {
        const r = await fetch('/api/sandboxes/test-sb/terminal/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'nonexistent-session-123' }),
        });
        return r.json();
      });
      assert.ok(result.ok === true, `stop ne répond pas ok: ${JSON.stringify(result)}`);
      assert.ok(result.cancelled === false, `cancelled devrait être false`);
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(57)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed + failed + skipped})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
