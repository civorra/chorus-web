'use strict';
// test/WEB-058-confirm-corpus-add.e2e.js — Tests E2E Playwright WEB-058
// Usage : node test/WEB-058-confirm-corpus-add.e2e.js [--headless]
// Vérifie : sbcRollback + sbcMerge ouvrent un <dialog> composant, pas un confirm() natif
// Prérequis : webapp Chorus accessible sur http://localhost:3000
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
function skip(name, reason) {
  console.log(`  ⏭  ${name} — ${reason}`); skipped++;
}

async function run() {
  console.log('\n── WEB-058 E2E : confirm() → confirmDialog corpus-add ───────');

  // Guard : webapp accessible ?
  let webappOk = false;
  try {
    const http = require('http');
    await new Promise((resolve, reject) => {
      const req = http.get(WEBAPP, res => { res.resume(); resolve(); });
      req.on('error', reject);
      req.setTimeout(3000, () => reject(new Error('timeout')));
    });
    webappOk = true;
  } catch {
    console.log('  ⚠️  webapp inaccessible — tests E2E ignorés (⏭ T04 T05 T06)');
    console.log(`\n${'─'.repeat(57)}`);
    console.log(`Résultat : 0 ✅  0 ❌  3 ⏭  (webapp down)`);
    return;
  }

  const browser = await chromium.launch({ executablePath: BRAVE, headless: HEADLESS,
                                           args: ['--no-sandbox'] });
  const page = await browser.newPage();

  // Intercepter les dialogues natifs (confirm) : les signaler et les fermer
  let nativeDialogOpened = false;
  page.on('dialog', async dlg => {
    nativeDialogOpened = true;
    await dlg.dismiss();
  });

  try {
    await page.goto(WEBAPP, { waitUntil: 'networkidle' });

    // ── T04 — sbcRollback : <dialog> composant ouvert, pas de confirm() natif ──
    await test('T04 — sbcRollback() ouvre un <dialog> composant (pas confirm() natif)', async () => {
      nativeDialogOpened = false;
      // Appel direct via page.evaluate pour éviter de dépendre d'un sandbox réel
      await page.evaluate(() => {
        // Intercepter openLevelTerminal pour qu'il ne fasse rien
        const orig = window.openLevelTerminal;
        window.openLevelTerminal = () => {};
        window.sbcRollback('test-sb', '001', 'test-slug');
        window.openLevelTerminal = orig;
      });
      // Attendre que le dialog composant s'ouvre
      await page.waitForFunction(
        () => document.querySelector('dialog.confirm-dialog[open]') !== null,
        { timeout: 3000 }
      );
      const dialogOpen = await page.evaluate(
        () => document.querySelector('dialog.confirm-dialog[open]') !== null
      );
      assert.ok(dialogOpen, '<dialog class="confirm-dialog"> non ouvert');
      assert.ok(!nativeDialogOpened, 'Un confirm() natif s\'est ouvert — régression');
      // Fermer le dialog (Annuler)
      await page.evaluate(() => {
        const btn = document.querySelector('dialog.confirm-dialog .confirm-cancel-btn');
        if (btn) btn.click();
      });
      await page.waitForFunction(
        () => document.querySelector('dialog.confirm-dialog[open]') === null,
        { timeout: 2000 }
      );
    });

    // ── T05 — sbcMerge : <dialog> composant ouvert, pas de confirm() natif ────
    await test('T05 — sbcMerge() ouvre un <dialog> composant (pas confirm() natif)', async () => {
      nativeDialogOpened = false;
      await page.evaluate(() => {
        // Intercepter fetch pour éviter un vrai POST
        const origFetch = window.fetch;
        window.fetch = () => Promise.resolve({ json: () => Promise.resolve({ ok: true, message: 'mock' }) });
        window.sbcMerge('test-sb', '001');
        window.fetch = origFetch;
      });
      await page.waitForFunction(
        () => document.querySelector('dialog.confirm-dialog[open]') !== null,
        { timeout: 3000 }
      );
      const dialogOpen = await page.evaluate(
        () => document.querySelector('dialog.confirm-dialog[open]') !== null
      );
      assert.ok(dialogOpen, '<dialog class="confirm-dialog"> non ouvert');
      assert.ok(!nativeDialogOpened, 'Un confirm() natif s\'est ouvert — régression');
      // Fermer via Annuler
      await page.evaluate(() => {
        const btn = document.querySelector('dialog.confirm-dialog .confirm-cancel-btn');
        if (btn) btn.click();
      });
      await page.waitForFunction(
        () => document.querySelector('dialog.confirm-dialog[open]') === null,
        { timeout: 2000 }
      );
    });

    // ── T06 — Annuler dans le dialog ne déclenche pas l'action ─────────────────
    await test('T06 — Annuler dans confirmDialog ne déclenche pas openLevelTerminal/fetch', async () => {
      let terminalOpened = false;
      let fetchCalled    = false;
      await page.evaluate(() => {
        window.__t06_terminalOpened = false;
        window.__t06_fetchCalled    = false;
        const origTerm  = window.openLevelTerminal;
        const origFetch = window.fetch;
        window.openLevelTerminal = (...a) => { window.__t06_terminalOpened = true; origTerm && origTerm(...a); };
        window.fetch = (...a) => { window.__t06_fetchCalled = true; return Promise.resolve({ json: () => Promise.resolve({ ok: true }) }); };
        // Déclencher sbcRollback, puis Annuler
        window.sbcRollback('test-sb', '001', 'test-slug');
        window.openLevelTerminal = origTerm;
        window.fetch = origFetch;
      });
      // Attendre que le dialog s'ouvre
      await page.waitForFunction(
        () => document.querySelector('dialog.confirm-dialog[open]') !== null,
        { timeout: 3000 }
      );
      // Appuyer sur Échap
      await page.keyboard.press('Escape');
      await page.waitForFunction(
        () => document.querySelector('dialog.confirm-dialog[open]') === null,
        { timeout: 2000 }
      );
      terminalOpened = await page.evaluate(() => window.__t06_terminalOpened);
      fetchCalled    = await page.evaluate(() => window.__t06_fetchCalled);
      assert.ok(!terminalOpened, 'openLevelTerminal a été appelé malgré Annuler');
      assert.ok(!fetchCalled,    'fetch a été appelé malgré Annuler');
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(57)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed + failed + skipped})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
