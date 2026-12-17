'use strict';
// test/WEB-065-audit-rules-btn.e2e.js — Tests E2E Playwright WEB-065
// Usage : node test/WEB-065-audit-rules-btn.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
//
// Stratégie : injection directe de renderKbConvergenceWorkflow() via page.evaluate()
// pour vérifier le rendu HTML sans dépendre de la navigation sidebar.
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
  console.log('\n── WEB-065 E2E : boutons Audit règles / --fix ───────────────');

  let browser, page;
  try {
    browser = await chromium.launch({
      executablePath: BRAVE,
      headless: HEADLESS,
      args: ['--no-sandbox'],
    });
    page = await browser.newPage();
    await page.goto(WEBAPP, { waitUntil: 'domcontentloaded', timeout: 15000 });

    // Attendre que les fonctions du SPA soient disponibles
    await page.waitForFunction(
      () => typeof renderKbConvergenceWorkflow === 'function',
      { timeout: 10000 }
    );

    // T03 — renderKbConvergenceWorkflow(kbModeled=true) génère data-action="audit-rules"
    await test('T03 — renderKbConvergenceWorkflow(kbModeled=true) génère bouton [data-action="audit-rules"]', async () => {
      // Mock minimal : testing={iso: { convergence: null }}, strengthenReport=null, kbModeled=true
      const html = await page.evaluate(() => {
        const mockTesting = { iso: { convergence: null } };
        return renderKbConvergenceWorkflow(mockTesting, null, 'test-sandbox', true, null);
      });
      assert.ok(html.includes('data-action="audit-rules"'),
        `data-action="audit-rules" absent du HTML rendu.\nHTML (100 chars): ${html.slice(0, 100)}`);
    });

    // T04 — clic via page.evaluate → runAuditRules disponible comme fonction globale
    await test('T04 — runAuditRules est une fonction globale accessible', async () => {
      const isFunction = await page.evaluate(
        () => typeof runAuditRules === 'function'
      );
      assert.ok(isFunction, 'runAuditRules n\'est pas une fonction globale dans le SPA');
    });

  } finally {
    if (browser) await browser.close();
  }

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
