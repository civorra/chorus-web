'use strict';
// test/WEB-048-responsive.e2e.js — Tests E2E Playwright WEB-048
// Usage : node test/WEB-048-responsive.e2e.js [--headless]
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
  try {
    console.log('\n── WEB-048 E2E : Responsive mobile ────────────────────────');

    // ── MOBILE 390×844 ───────────────────────────────────────────
    const mobile = await browser.newPage();
    await mobile.setViewportSize({ width: 390, height: 844 });
    await mobile.goto(WEBAPP, { waitUntil: 'load', timeout: 15000 });
    await mobile.waitForTimeout(500);

    // T01 — hamburger visible
    await test('T01 — 390×844 : bouton hamburger visible', async () => {
      const display = await mobile.evaluate(() =>
        getComputedStyle(document.getElementById('menu-hamburger')).display
      );
      assert.notStrictEqual(display, 'none', `hamburger display:${display} (attendu visible)`);
    });

    // T02 — clic hamburger → tiroir ouvert
    await test('T02 — clic hamburger → tiroir sidebar ouvert', async () => {
      await mobile.click('#menu-hamburger');
      await mobile.waitForTimeout(300);
      const open = await mobile.evaluate(() =>
        document.getElementById('sidebar')?.classList.contains('sidebar-open')
      );
      assert.ok(open, 'sidebar-open absent après clic hamburger');
      const ariaExp = await mobile.evaluate(() =>
        document.getElementById('menu-hamburger')?.getAttribute('aria-expanded')
      );
      assert.strictEqual(ariaExp, 'true', `aria-expanded devrait être "true" : "${ariaExp}"`);
      // Fermer
      await mobile.evaluate(() => window.closeSidebarDrawer());
      await mobile.waitForTimeout(200);
    });

    // T03 — 0 overflow horizontal
    await test('T03 — 390×844 : aucun débordement horizontal', async () => {
      const result = await mobile.evaluate(() => ({
        ok: document.body.scrollWidth <= window.innerWidth,
        scrollWidth: document.body.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      assert.ok(result.ok, `Débordement horizontal : scrollWidth=${result.scrollWidth} > innerWidth=${result.innerWidth}`);
    });

    // T04 — fil d'Ariane tronqué (height < 40)
    await test('T04 — 390×844 : fil d\'Ariane sur une ligne (height < 40px)', async () => {
      const h = await mobile.evaluate(() => {
        const bc = document.getElementById('breadcrumb');
        return bc ? bc.getBoundingClientRect().height : 0;
      });
      assert.ok(h < 40, `Fil d'Ariane sur ${h}px de hauteur (attendu < 40)`);
    });

    await mobile.close();

    // ── DESKTOP 1440×900 ─────────────────────────────────────────
    const desk = await browser.newPage();
    await desk.setViewportSize({ width: 1440, height: 900 });
    await desk.goto(WEBAPP, { waitUntil: 'load', timeout: 15000 });
    await desk.waitForTimeout(500);

    // T05 — sidebar visible, hamburger caché
    await test('T05 — 1440×900 : sidebar visible, hamburger caché', async () => {
      const sbDisplay = await desk.evaluate(() =>
        getComputedStyle(document.getElementById('sidebar')).display
      );
      assert.notStrictEqual(sbDisplay, 'none', `sidebar display:${sbDisplay} (attendu visible)`);
      const hbDisplay = await desk.evaluate(() =>
        getComputedStyle(document.getElementById('menu-hamburger')).display
      );
      assert.strictEqual(hbDisplay, 'none', `hamburger display:${hbDisplay} (attendu none)`);
    });

    await desk.close();

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
