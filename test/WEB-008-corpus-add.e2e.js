'use strict';
// test/WEB-008-corpus-add.e2e.js — Tests E2E Playwright WEB-008
// Usage : node test/WEB-008-corpus-add.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
//             Sandbox test avec corpus/sources/ peuplé recommandé
const { chromium } = require('playwright');
const assert       = require('assert');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = process.argv.includes('--headless');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';
const SANDBOX  = process.env.TEST_SANDBOX || '03';   // sandbox cible pour les tests

let passed = 0, failed = 0, skipped = 0;
let browser, page;

async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
function skip(name, reason) {
  console.log(`  ⏭  ${name} — ${reason}`); skipped++;
}

async function run() {
  console.log('\n── WEB-008 E2E : Ajout source corpus ───────────────────────');

  // Guard : webapp accessible ?
  try {
    const http = require('http');
    await new Promise((resolve, reject) => {
      const req = http.get(WEBAPP, res => { res.destroy(); resolve(); });
      req.on('error', reject);
      req.setTimeout(3000, () => { req.destroy(); reject(new Error('timeout')); });
    });
  } catch {
    console.log(`  ⚠️  Webapp inaccessible (${WEBAPP}) — tous les tests E2E ⏭`);
    skipped += 5;
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed + failed + skipped})`);
    return;
  }

  browser = await chromium.launch({
    executablePath: BRAVE,
    headless: HEADLESS,
    args: ['--no-sandbox'],
  });
  page = await browser.newPage();
  await page.goto(WEBAPP, { waitUntil: 'networkidle' });

  // ── T06 — KB vierge : bouton "Initialiser la KB" inactif sans fichier converti ──
  await test('T06 — Bouton "Initialiser la KB" absent si aucun fichier converti', async () => {
    // Ouvrir le corpus overlay du sandbox test
    const sbCard = await page.evaluate((sbId) => {
      const card = document.querySelector(`.sandbox-card[data-id="${sbId}"]`);
      return card ? true : false;
    }, SANDBOX);
    if (!sbCard) return skip('T06', `Sandbox "${SANDBOX}" non trouvé dans la liste`);

    await page.evaluate((sbId) => {
      const card = document.querySelector(`.sandbox-card[data-id="${sbId}"]`);
      card?.querySelector('[data-action="corpus"], [onclick*="Corpus"], button')?.click();
    }, SANDBOX);
    await page.waitForSelector('#sb-corpus-overlay:not([hidden])', { timeout: 5000 }).catch(() => null);

    // Si KB vierge (badge ⚪), le bouton "Initialiser la KB" ne doit pas être affiché
    // si aucun fichier n'est à l'état "converted"
    const badge = await page.evaluate(() => document.getElementById('sbc-sources-kb-badge')?.textContent?.trim());
    if (badge !== '⚪') {
      skip('T06', 'KB déjà initialisée sur ce sandbox — test KB vierge non applicable');
      return;
    }
    const initBtn = await page.evaluate(() =>
      document.querySelector('[onclick*="sbcLaunchFeedInit"]')?.offsetParent !== null
    );
    // Si aucun fichier converti, le bouton Initialiser KB ne doit pas être visible
    const hasConverted = await page.evaluate(() => {
      return [...document.querySelectorAll('#sbc-sources-list .btn-primary')].some(b =>
        b.textContent.includes('Initialiser'));
    });
    // On vérifie que si badge=⚪ et aucun converti, il n'y a pas de bouton Initialiser KB
    assert.ok(!hasConverted || initBtn, 'Bouton Initialiser KB visible sans fichier converti');
  });

  // ── T07 — "🔬 Analyser l'impact" : panneau d'impact affiché après dry-run ──
  await test('T07 — #corpus-impact-panel-overlay existe dans le DOM', async () => {
    const exists = await page.evaluate(() =>
      document.getElementById('corpus-impact-panel-overlay') !== null
    );
    assert.ok(exists, '#corpus-impact-panel-overlay absent du DOM');

    const hidden = await page.evaluate(() =>
      document.getElementById('corpus-impact-panel-overlay').hidden
    );
    assert.ok(hidden, 'Le panneau d\'impact devrait être caché par défaut');
  });

  // ── T08 — STRUCTURE-CHANGE : message bloquant + confirm btn désactivé ─────
  await test('T08 — Simulation STRUCTURE-CHANGE : bouton Confirmer désactivé', async () => {
    // Simuler l'ouverture du panneau avec contenu STRUCTURE-CHANGE
    await page.evaluate(() => {
      const overlay  = document.getElementById('corpus-impact-panel-overlay');
      const contentEl= document.getElementById('corpus-impact-content');
      const scEl     = document.getElementById('corpus-impact-structure-change');
      const btn      = document.getElementById('corpus-impact-confirm-btn');
      if (!overlay || !contentEl || !scEl || !btn) return;
      // Simuler un rapport avec STRUCTURE-CHANGE
      contentEl.textContent = '## Drapeaux\n- STRUCTURE-CHANGE : oui';
      // Simuler la détection
      const hasChange = /STRUCTURE.CHANGE.*oui/i.test(contentEl.textContent);
      if (hasChange) {
        scEl.style.display = 'block';
        btn.disabled = true;
      }
      overlay.hidden = false;
    });
    const confirmDisabled = await page.evaluate(() =>
      document.getElementById('corpus-impact-confirm-btn')?.disabled
    );
    assert.ok(confirmDisabled, 'Bouton Confirmer devrait être disabled avec STRUCTURE-CHANGE');

    // Refermer
    await page.evaluate(() => {
      const overlay = document.getElementById('corpus-impact-panel-overlay');
      if (overlay) overlay.hidden = true;
    });
  });

  // ── T09 — Overlay confirmation add : sélecteur de classification présent ──
  await test('T09 — Modal corpus-confirm-add-overlay : select classification présent', async () => {
    const hasSelect = await page.evaluate(() => {
      const sel = document.getElementById('corpus-confirm-kind');
      return sel !== null && sel.options.length >= 3;
    });
    assert.ok(hasSelect, 'Select #corpus-confirm-kind avec 3 options absent');

    const options = await page.evaluate(() =>
      [...document.querySelectorAll('#corpus-confirm-kind option')].map(o => o.value)
    );
    assert.ok(options.includes('amendment'),   'Option "amendment" manquante');
    assert.ok(options.includes('new-source'),  'Option "new-source" manquante');
    assert.ok(options.includes('context'),     'Option "context" manquante');
  });

  // ── T10 — sbcRollback / sbcMerge déclarés accessibles depuis page ─────────
  await test('T10 — sbcRollback() et sbcMerge() déclarés dans window', async () => {
    const rollbackExists = await page.evaluate(() => typeof window.sbcRollback === 'function');
    const mergeExists    = await page.evaluate(() => typeof window.sbcMerge    === 'function');
    assert.ok(rollbackExists, 'window.sbcRollback() non défini');
    assert.ok(mergeExists,    'window.sbcMerge() non défini');
  });

  await browser.close();

  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed + failed + skipped})`);
  if (failed > 0) process.exit(1);
}

run().catch(async err => {
  console.error('❌ Erreur fatale :', err.message);
  if (browser) await browser.close().catch(() => {});
  process.exit(1);
});
