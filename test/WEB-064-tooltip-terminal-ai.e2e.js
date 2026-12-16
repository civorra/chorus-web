'use strict';
// test/WEB-064-tooltip-terminal-ai.e2e.js — Tests E2E WEB-064
// Usage : node test/WEB-064-tooltip-terminal-ai.e2e.js [--headless]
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
  const browser = await chromium.launch({ executablePath: BRAVE, headless: HEADLESS,
                                           args: ['--no-sandbox'] });
  const page = await browser.newPage();
  try {
    await page.goto(WEBAPP, { waitUntil: 'networkidle', timeout: 15_000 });
    console.log('\n── WEB-064 E2E : tooltips «Terminal ECA» → «Terminal AI» ───────────────');

    // T06 — au moins un bouton avec title="Terminal AI" dans le DOM initial
    await test('T06 — ≥1 élément [title^="Terminal AI"] dans le DOM initial', async () => {
      const count = await page.evaluate(() =>
        document.querySelectorAll('[title^="Terminal AI"]').length
      );
      assert.ok(count >= 1,
        `Attendu ≥1 élément [title^="Terminal AI"], trouvé ${count}`);
    });

    // T07 — 0 élément avec title contenant "Terminal ECA" dans tout le DOM
    await test('T07 — 0 élément [title*="Terminal ECA"] dans tout le DOM', async () => {
      const residual = await page.evaluate(() =>
        [...document.querySelectorAll('[title*="Terminal ECA"]')]
          .map(el => `${el.tagName} title="${el.title}"`)
      );
      assert.deepStrictEqual(residual, [],
        `Éléments résiduels : ${residual.join(', ')}`);
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
