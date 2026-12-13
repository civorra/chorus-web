'use strict';
// test/WEB-045-no-alerts.e2e.js — Tests E2E Playwright WEB-045
// Usage : node test/WEB-045-no-alerts.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
//
// Tests :
//   T03 — action destructive → <dialog> de confirmation (pas de native confirm)
//   T04 — erreur réseau/MCP → toast de notification visible
//   T05 — message d'erreur lisible (pas de stack trace brute)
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
    console.log('\n── WEB-045 E2E : No alerts ─────────────────────────────────');

    // ── T03 — action destructive → <dialog>, pas de native confirm ──
    await test('T03 — confirmDialog() ouvre un <dialog> (pas un native confirm)', async () => {
      // Intercepter window.confirm pour vérifier qu'il n'est jamais appelé
      await page.evaluate(() => {
        window.__nativeConfirmCalled = 0;
        const orig = window.confirm;
        window.confirm = function() { window.__nativeConfirmCalled++; return orig.apply(this, arguments); };
      });

      // Déclencher une action qui utilise confirmDialog (ex: clearTermHistory via JS direct)
      await page.evaluate(() => {
        // Simuler l'appel de confirmDialog directement
        if (typeof confirmDialog === 'function') {
          const p = confirmDialog({ title: 'Test WEB-045', consequence: 'Test E2E' });
          // Fermer immédiatement via Echap
          p.catch(() => {});
        }
      });

      await page.waitForTimeout(400); // laisser showModal() s'exécuter
      // waitForFunction fallback : vérification immédiate

      const dialogVisible = await page.evaluate(() =>
        !!document.querySelector('.confirm-dialog[open]')
      );
      assert.ok(dialogVisible, 'confirmDialog() n\'a pas ouvert de <dialog>');

      // Fermer
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);

      // Vérifier que native confirm n'a pas été appelé
      const nativeCalls = await page.evaluate(() => window.__nativeConfirmCalled || 0);
      assert.strictEqual(nativeCalls, 0, `window.confirm natif appelé ${nativeCalls} fois`);
    });

    // ── T04 — showNotification → toast visible ───────────────────
    await test('T04 — showNotification() crée un toast visible', async () => {
      // Inject a notification
      await page.evaluate(() => {
        if (typeof showNotification === 'function') {
          showNotification({ type: 'error', message: 'Test WEB-045 erreur', duration: 5000 });
        }
      });

      await page.waitForTimeout(300);

      const toastVisible = await page.evaluate(() =>
        !!document.querySelector('.notification-error')
      );
      assert.ok(toastVisible, 'Toast .notification-error non visible après showNotification()');

      // Vérifier le contenu (pas d'alert natif)
      const toastText = await page.evaluate(() =>
        document.querySelector('.notification-error')?.textContent
      );
      assert.ok(toastText?.includes('Test WEB-045'), `Toast sans le message attendu : "${toastText}"`);
    });

    // ── T05 — message lisible sans stack trace brute ─────────────
    await test('T05 — message d\'erreur lisible (pas de "Error:" visible)', async () => {
      // Inject a notification with a friendly message (no raw stack)
      await page.evaluate(() => {
        if (typeof showNotification === 'function') {
          showNotification({
            type: 'error',
            message: 'Échec de l\'opération',
            detail: 'TypeError: Cannot read properties of null',
            duration: 5000,
          });
        }
      });

      await page.waitForTimeout(200);

      const errorTexts = await page.evaluate(() =>
        [...document.querySelectorAll('.notification-error')]
          .map(el => el.querySelector('.notif-message')?.textContent || '')
      );

      for (const text of errorTexts) {
        if (text.includes('Error:') || text.includes('TypeError:') || text.includes('Cannot read')) {
          throw new Error(`Message d\'erreur contient du stack trace brut : "${text}"`);
        }
      }
      assert.ok(errorTexts.length > 0, 'Aucun toast .notification-error trouvé');
    });

    // cleanup toasts
    await page.evaluate(() =>
      document.querySelectorAll('.notification').forEach(el => el.remove())
    );

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
