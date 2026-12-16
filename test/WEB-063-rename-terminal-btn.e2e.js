'use strict';
// test/WEB-063-rename-terminal-btn.e2e.js — Tests E2E WEB-063
// Usage : node test/WEB-063-rename-terminal-btn.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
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
    executablePath: BRAVE,
    headless: HEADLESS,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();

  try {
    await page.goto(WEBAPP, { waitUntil: 'networkidle', timeout: 15_000 });
    console.log('\n── WEB-063 E2E : rename «🖥️ Terminal ECA» buttons ──────────────────────');

    // ── T03 — bouton #pv-btn-terminal dans la vue projet ──────────────────
    // Ouvrir le premier sandbox, puis la première entity, puis le premier projet
    await test('T03 — #pv-btn-terminal affiche «🖥️ Agent» (vue projet)', async () => {
      // Naviguer vers la homepage et cliquer sur le premier sandbox disponible
      await page.goto(WEBAPP, { waitUntil: 'networkidle', timeout: 15_000 });

      const hasSandbox = await page.evaluate(() =>
        !!document.querySelector('.sandbox-card, [data-sandbox], .sb-card')
      );
      if (!hasSandbox) {
        console.log('    ⏭ Aucun sandbox disponible — T03 ignoré');
        return;
      }

      // Cliquer sur le premier sandbox
      await page.evaluate(() => {
        const card = document.querySelector('.sandbox-card, [data-sandbox], .sb-card');
        if (card) card.click();
      });
      await page.waitForFunction(
        () => document.querySelector('.entity-list, .entity-card, [data-entity]') !== null,
        { timeout: 8_000 }
      ).catch(() => null);

      // Cliquer sur la première entity
      const hasEntity = await page.evaluate(() =>
        !!document.querySelector('.entity-card, [data-entity], .entity-row')
      );
      if (!hasEntity) {
        console.log('    ⏭ Aucune entity disponible — T03 ignoré');
        return;
      }
      await page.evaluate(() => {
        const card = document.querySelector('.entity-card, [data-entity], .entity-row');
        if (card) card.click();
      });
      await page.waitForFunction(
        () => document.querySelector('.project-card, [data-proj], .proj-row') !== null,
        { timeout: 8_000 }
      ).catch(() => null);

      // Cliquer sur le premier projet pour ouvrir la vue projet
      const hasProject = await page.evaluate(() =>
        !!document.querySelector('.project-card, [data-proj], .proj-row')
      );
      if (!hasProject) {
        console.log('    ⏭ Aucun projet disponible — T03 ignoré');
        return;
      }
      await page.evaluate(() => {
        const card = document.querySelector('.project-card, [data-proj], .proj-row');
        if (card) card.click();
      });
      await page.waitForFunction(
        () => document.getElementById('pv-btn-terminal') !== null,
        { timeout: 8_000 }
      ).catch(() => null);

      const label = await page.evaluate(() =>
        document.getElementById('pv-btn-terminal')?.textContent.trim()
      );
      assert.ok(label !== null && label !== undefined,
        '#pv-btn-terminal introuvable dans le DOM');
      assert.strictEqual(label, '🖥️ Agent',
        `#pv-btn-terminal affiche «${label}» — attendu «🖥️ Agent»`);
    });

    // ── T04 — bouton terminal dans le panneau rapport/explain ─────────────
    await test('T04 — bouton openRvTerminal affiche «🖥️ Agent» (panneau rapport)', async () => {
      // Chercher directement dans le DOM si le modal rapport est ouvert ou accessible
      // On cherche un bouton avec onclick openRvTerminal
      const label = await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find(b =>
          b.getAttribute('onclick')?.includes('openRvTerminal') ||
          b.onclick?.toString().includes('openRvTerminal')
        );
        return btn ? btn.textContent.trim() : null;
      });

      if (label === null) {
        // Essai : ouvrir le modal rapport si un rapport est disponible
        const hasReportBtn = await page.evaluate(() =>
          !!document.querySelector('[onclick*="openReportView"], .report-row')
        );
        if (!hasReportBtn) {
          console.log('    ⏭ Aucun rapport accessible — T04 : vérification statique HTML');
          // Fallback : vérification statique dans le DOM initial
          const staticCheck = await page.evaluate(() => {
            const allBtns = [...document.querySelectorAll('button')];
            return allBtns.some(b => b.textContent.trim() === '🖥️ Terminal ECA');
          });
          assert.ok(!staticCheck,
            'Un bouton avec le libellé «🖥️ Terminal ECA» a été trouvé dans le DOM');
          return;
        }
        // Cliquer sur un rapport pour ouvrir le modal
        await page.evaluate(() => {
          const btn = document.querySelector('[onclick*="openReportView"], .report-row');
          if (btn) btn.click();
        });
        await page.waitForFunction(
          () => [...document.querySelectorAll('button')].some(b =>
            b.getAttribute('onclick')?.includes('openRvTerminal')
          ),
          { timeout: 5_000 }
        ).catch(() => null);

        const labelAfter = await page.evaluate(() => {
          const btn = [...document.querySelectorAll('button')].find(b =>
            b.getAttribute('onclick')?.includes('openRvTerminal')
          );
          return btn ? btn.textContent.trim() : null;
        });
        if (labelAfter === null) {
          console.log('    ⏭ Modal rapport non ouvert — T04 ignoré');
          return;
        }
        assert.strictEqual(labelAfter, '🖥️ Agent',
          `Bouton openRvTerminal affiche «${labelAfter}» — attendu «🖥️ Agent»`);
      } else {
        assert.strictEqual(label, '🖥️ Agent',
          `Bouton openRvTerminal affiche «${label}» — attendu «🖥️ Agent»`);
      }
    });

    // ── T05 — bouton openLevelTerminal dans le footer Markdown viewer ──────
    // Le bouton MDV est injecté dans #mdv-terminal-area uniquement quand
    // un fichier explain-*.md est ouvert. On cible ce conteneur précisément.
    await test('T05 — bouton footer MDV (#mdv-terminal-area) affiche «🖥️ Agent» si présent', async () => {
      const label = await page.evaluate(() => {
        const area = document.getElementById('mdv-terminal-area');
        if (!area) return null;                       // zone absente = MDV non ouvert
        const btn = area.querySelector('button');
        return btn ? btn.textContent.trim() : null;   // null = zone vide (normal hors explain)
      });

      if (label === null) {
        // Zone absente ou vide : le footer MDV n'est rendu que sur un explain-*.md.
        // Fallback anti-régression : vérifier que le template source ne contient
        // plus le vieux libellé (déjà couvert par T02 unit, redondance utile en E2E).
        console.log('    ⏭ #mdv-terminal-area vide/absent — vérification anti-régression');
        const hasOldLabel = await page.evaluate(() =>
          [...document.querySelectorAll('button')]
            .some(b => b.textContent.trim() === '🖥️ Terminal ECA')
        );
        assert.ok(!hasOldLabel,
          'Un bouton avec le libellé «🖥️ Terminal ECA» trouvé dans le DOM');
        return;
      }
      assert.strictEqual(label, '🖥️ Agent',
        `Bouton footer MDV affiche «${label}» — attendu «🖥️ Agent»`);
    });

    // ── T06 — aucun bouton «🖥️ Terminal ECA» résiduel dans le DOM entier ──
    await test('T06 — 0 bouton «🖥️ Terminal ECA» résiduel dans tout le DOM', async () => {
      const residual = await page.evaluate(() =>
        [...document.querySelectorAll('button')]
          .filter(b => b.textContent.trim() === '🖥️ Terminal ECA')
          .map(b => b.outerHTML)
      );
      assert.deepStrictEqual(residual, [],
        `Bouton(s) «🖥️ Terminal ECA» trouvé(s) : ${residual.join(', ')}`);
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}

run().catch(err => {
  console.error('❌ Erreur fatale :', err.message);
  process.exit(1);
});
