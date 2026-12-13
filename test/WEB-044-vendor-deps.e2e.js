'use strict';
// test/WEB-044-vendor-deps.e2e.js — Tests E2E Playwright WEB-044
// Usage : node test/WEB-044-vendor-deps.e2e.js [--headless]
//
// Tests :
//   T05 — 0 requête vers fonts.googleapis.com ou cdn.jsdelivr.net
//   T06 — marked disponible localement (window.marked.parse)
//   T07 — highlight.js disponible localement (window.hljs)
const { chromium } = require('playwright');
const assert       = require('assert');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = process.argv.includes('--headless');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';

let passed = 0, failed = 0;

async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  const browser = await chromium.launch({
    executablePath: BRAVE, headless: HEADLESS, args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  try {
    await page.goto(WEBAPP, { waitUntil: 'load', timeout: 15000 });
    console.log('\n── WEB-044 E2E : Vendor deps ───────────────────────────────');

    // ── T05 — 0 requête CDN externe ──────────────────────────────
    await test('T05 — 0 requête vers fonts.googleapis.com ou cdn.jsdelivr.net', async () => {
      // Naviguer pour déclencher toutes les ressources
      const requests = await page.evaluate(() =>
        performance.getEntriesByType('resource').map(r => r.name)
      );
      const cdnHits = requests.filter(url =>
        url.includes('fonts.googleapis.com') ||
        url.includes('cdn.jsdelivr.net') ||
        url.includes('cdnjs.cloudflare.com')
      );
      assert.strictEqual(cdnHits.length, 0,
        `Requêtes CDN externes détectées : ${cdnHits.join(', ')}`);
    });

    // ── T06 — marked disponible (window.marked.parse) ────────────
    await test('T06 — marked disponible localement (window.marked)', async () => {
      const markedType = await page.evaluate(() => {
        // marked v5+ : objet avec .parse() ; marked v4- : fonction directement
        if (typeof window.marked === 'function') return 'function';
        if (typeof window.marked === 'object' && typeof window.marked.parse === 'function') return 'object-with-parse';
        return typeof window.marked;
      });
      assert.ok(
        markedType === 'function' || markedType === 'object-with-parse',
        `marked n'est pas utilisable : typeof marked = "${markedType}" (attendu function ou object avec .parse)`
      );

      // Vérifier que parse() fonctionne
      const html = await page.evaluate(() => {
        const fn = typeof window.marked === 'function' ? window.marked : window.marked.parse;
        return fn('**test**');
      });
      assert.ok(html.includes('<strong>') || html.includes('**'), `marked.parse() ne produit pas de HTML : "${html}"`);
    });

    // ── T07 — highlight.js disponible ────────────────────────────
    await test('T07 — highlight.js disponible localement (window.hljs)', async () => {
      const hljsType = await page.evaluate(() => typeof window.hljs);
      assert.strictEqual(hljsType, 'object', `window.hljs est ${hljsType} (attendu object)`);

      // Vérifier que highlight() fonctionne
      const result = await page.evaluate(() => {
        try {
          const r = window.hljs.highlight('const x = 1;', { language: 'javascript' });
          return r.value ? 'ok' : 'empty';
        } catch(e) { return 'error: ' + e.message; }
      });
      assert.strictEqual(result, 'ok', `hljs.highlight() échoue : ${result}`);
    });

    // ── T05b — Source Map Network ─────────────────────────────────
    await test('T05b — /vendor/ sert marked et highlight.js (200 dans les resources)', async () => {
      const resources = await page.evaluate(() =>
        performance.getEntriesByType('resource').map(r => r.name)
      );
      const markedLocal = resources.some(r => r.includes('/vendor/marked'));
      const hlLocal     = resources.some(r => r.includes('/vendor/highlight'));
      assert.ok(markedLocal, '/vendor/marked.min.js non chargé (manquant dans performance.getEntriesByType)');
      assert.ok(hlLocal, '/vendor/highlight.min.js non chargé');
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
