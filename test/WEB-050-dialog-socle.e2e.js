'use strict';
// test/WEB-050-dialog-socle.e2e.js — Tests E2E Playwright WEB-050
// Usage : node test/WEB-050-dialog-socle.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
//
// Tests :
//   T04 — Échap ferme la modale la plus haute dans une pile de 2
//   T05 — focus retourné au déclencheur après fermeture
//   T06 — au moins 3 overlays existants migrés sur <dialog>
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
    console.log('\n── WEB-050 E2E : Dialog socle ──────────────────────────────');

    // ── T06 — au moins 3 <dialog> éléments migrés ────────────────
    await test('T06 — ≥ 3 overlays migrés sur <dialog> (éléments présents dans le DOM)', async () => {
      const count = await page.evaluate(() =>
        document.querySelectorAll('dialog').length
      );
      assert.ok(count >= 3, `Seulement ${count} <dialog> trouvés (attendu ≥ 3)`);
    });

    // ── T04 — Échap ferme la modale la plus haute dans une pile ──
    await test('T04 — Échap ferme la modale du haut d\'une pile (openDialog)', async () => {
      // Ouvrir la modale history via le DOM (pas de bouton direct sur homepage)
      // Vérifier que openDialog fonctionne en JS puis Échap ferme le top
      await page.evaluate(() => {
        // Ouvrir le premier dialog disponible (history)
        if (typeof openDialog === 'function') {
          openDialog('history-modal-overlay');
        }
      });
      await page.waitForFunction(() => {
        const d = document.getElementById('history-modal-overlay');
        return d instanceof HTMLDialogElement && d.open;
      }, { timeout: 3000 });

      // Vérifier qu'il est bien ouvert
      const openBefore = await page.evaluate(() =>
        document.getElementById('history-modal-overlay')?.open
      );
      assert.ok(openBefore, 'history-modal-overlay non ouvert après openDialog()');

      // Échap
      await page.keyboard.press('Escape');
      // Wait for dialog to close AND close event to fire + update stack
      await page.waitForFunction(() =>
        !document.getElementById('history-modal-overlay')?.open &&
        (typeof getDialogStack === 'function' ? getDialogStack().length === 0 : true),
        { timeout: 3000 }
      );

      const openAfter = await page.evaluate(() =>
        document.getElementById('history-modal-overlay')?.open
      );
      assert.ok(!openAfter, 'dialog toujours ouvert après Échap');

      // Stack doit être vide
      const stack = await page.evaluate(() =>
        typeof getDialogStack === 'function' ? getDialogStack() : null
      );
      if (stack !== null) {
        assert.strictEqual(stack.length, 0, `Stack non vidée après fermeture : ${JSON.stringify(stack)}`);
      }
    });

    // ── T05 — focus retourné au déclencheur après fermeture ──────
    await test('T05 — focus retourné au déclencheur après fermeture', async () => {
      // Utiliser la référence triggerEl explicitement passée à openDialog
      await page.evaluate(() => {
        // Créer un bouton temporaire focusable comme déclencheur
        const btn = document.createElement('button');
        btn.id = '__test_trigger__';
        btn.textContent = 'trigger';
        btn.style.cssText = 'position:fixed;top:0;left:0;z-index:1;opacity:0;pointer-events:all';
        document.body.appendChild(btn);
        btn.focus();
        // Ouvrir le dialog avec ce bouton comme trigger
        openDialog('corpus-modal-overlay', { triggerEl: btn });
      });

      await page.waitForFunction(() =>
        document.getElementById('corpus-modal-overlay')?.open,
        { timeout: 3000 }
      );

      // Fermer
      await page.evaluate(() => {
        if (typeof closeDialog === 'function') closeDialog('corpus-modal-overlay');
      });

      // Attendre que focus soit restauré sur le trigger (requestAnimationFrame)
      await page.waitForFunction(() => {
        const btn = document.getElementById('__test_trigger__');
        return btn && document.activeElement === btn;
      }, { timeout: 2000 });

      const focusRestored = await page.evaluate(() => {
        const btn = document.getElementById('__test_trigger__');
        const ok = btn && document.activeElement === btn;
        btn?.remove(); // cleanup
        return ok;
      });
      assert.ok(focusRestored, 'focus non restauré sur le déclencheur après fermeture');
    });

    // ── Pile de 2 dialogs : Échap ne ferme que le top ────────────
    await test('T04b — pile de 2 dialogs : Échap ferme seulement le top', async () => {
      // Nettoyer la stack avant (sécurité — fermer tout dialog résiduel)
      await page.evaluate(() => {
        const stack = typeof getDialogStack === 'function' ? getDialogStack() : [];
        for (const id of [...stack]) closeDialog(id);
      });
      await page.waitForTimeout(100);

      await page.evaluate(() => {
        if (typeof openDialog !== 'function') return;
        openDialog('history-modal-overlay');
        openDialog('corpus-modal-overlay');
      });

      const stackBefore = await page.evaluate(() =>
        typeof getDialogStack === 'function' ? getDialogStack() : []
      );
      assert.strictEqual(stackBefore.length, 2, `Stack attendue de 2, obtenu ${stackBefore.length} (stack: ${JSON.stringify(stackBefore)})`);

      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);

      const countOpen = await page.evaluate(() =>
        [...document.querySelectorAll('dialog[open]')].length
      );
      assert.strictEqual(countOpen, 1, `Après 1 Échap, 1 dialog doit rester ouvert (obtenu ${countOpen})`);

      // Fermer le dernier
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
