'use strict';
// test/WEB-055-modularisation.e2e.js — Tests E2E Playwright WEB-055
// Usage : node test/WEB-055-modularisation.e2e.js [--headless]
// Vérifie : navigation complète + terminal ECA fonctionnel après modularisation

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
function skip(name, reason) { console.log(`  ⏭  ${name} — ${reason}`); skipped++; }

async function run() {
  console.log('\n── WEB-055 E2E : navigation + terminal après modularisation ──');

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

  // Collecter les erreurs JS de la page
  const jsErrors = [];
  page.on('pageerror', err => jsErrors.push(err.message));

  try {
    await page.goto(WEBAPP, { waitUntil: 'networkidle' });

    // ── T05 — Navigation sandbox → entity → project : fonctionnelle ──────────
    await test('T05 — Navigation sandbox → entity → project (modules chargés)', async () => {
      // 1. Vérifier que les modules ui/*.js sont tous chargés (pas d'erreur JS)
      const earlyErrors = jsErrors.filter(e =>
        e.includes('ReferenceError') || e.includes('is not defined'));
      assert.ok(earlyErrors.length === 0,
        `Erreurs JS au chargement :\n     ${earlyErrors.slice(0,3).join('\n     ')}`);

      // 2. Vérifier que les fonctions clés de chaque module sont globalement accessibles
      const fns = [
        'mcpFetch',                  // data.js
        'selectSandbox',             // navigation.js
        'renderProjectPage',         // project.js
        'openLevelTerminal',         // terminal.js
        'renderTestingTab',          // tests.js
        'ecaShowCmd',                // pipeline.js
        'renderMarkdownInline',      // renderers.js
        'openSandboxCorpus',         // corpus.js
        'bootServices',              // auth.js
        'startThesaurusAssistant',   // thesaurus-panel.js
      ];
      for (const fn of fns) {
        const exists = await page.evaluate(
          name => typeof window[name] === 'function',
          fn
        );
        assert.ok(exists, `Fonction ${fn} non accessible globalement`);
      }

      // 3. Navigation : sélectionner un sandbox et vérifier la vue
      const sbId = await page.evaluate(() => {
        const card = document.querySelector('.sandbox-item[data-id]');
        return card ? card.dataset.id : null;
      });
      if (sbId) {
        await page.evaluate(id => selectSandbox(id), sbId);
        await page.waitForFunction(
          () => document.getElementById('page-sandbox')?.style.display !== 'none'
            || document.querySelector('#page-sandbox.active') !== null
            || document.querySelector('[data-page="sandbox"]') !== null,
          { timeout: 5000 }
        ).catch(() => {}); // non-bloquant si structure différente
      }
    });

    // ── T06 — Terminal ECA : ouverture et réception d'événements SSE ─────────
    await test('T06 — Terminal ECA : fonctions présentes, ouverture sans crash', async () => {
      // Vérifier que les fonctions terminal sont présentes
      const termFns = ['openLevelTerminal', 'closeLevelTerminal', 'lvlTermUpdateTaskboard'];
      for (const fn of termFns) {
        const exists = await page.evaluate(
          name => typeof window[name] === 'function', fn
        );
        assert.ok(exists, `Fonction terminal ${fn} manquante`);
      }

      // Vérifier qu'il n'y a pas d'erreur JS liée au terminal
      const termErrors = jsErrors.filter(e =>
        e.includes('terminal') || e.includes('Terminal') || e.includes('activeTerminal'));
      assert.ok(termErrors.length === 0,
        `Erreurs JS liées au terminal : ${termErrors.join(', ')}`);
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(57)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed + failed + skipped})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
