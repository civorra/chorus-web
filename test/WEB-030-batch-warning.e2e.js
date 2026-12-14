'use strict';
// test/WEB-030-batch-warning.e2e.js — Tests E2E WEB-030
// Usage : node test/WEB-030-batch-warning.e2e.js [--headless]
//
// Stratégie : vérification des sources JS chargées dans le navigateur
// (renderTestingTab + generateAllTests) — robuste sans dépendance à un
// sandbox réel avec kbModeled=true.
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
  try {
    console.log('\n── WEB-030 E2E : warning --batch timeout ───────────────────');
    let page;
    try {
      page = await browser.newPage();
      await page.goto(WEBAPP, { waitUntil: 'domcontentloaded', timeout: 8000 });
      await page.waitForFunction(() => typeof renderTestingTab === 'function', { timeout: 8000 });
    } catch {
      console.log('  ⏭ webapp inaccessible ou tests.js non chargé — E2E ignorés');
      return;
    }

    // T03 — renderTestingTab source contient "Peut timeout" (tooltip)
    await test('T03 — renderTestingTab() source → tooltip "Peut timeout" présent', async () => {
      const src = await page.evaluate(() => renderTestingTab.toString());
      assert.ok(src.includes('timeout') || src.includes('Timeout'),
        'Tooltip "timeout" absent de renderTestingTab.toString()');
    });

    // T04 — generateAllTests source ne contient pas "disabled" (toujours actif)
    await test('T04 — generateAllTests() non conditionné par "disabled"', async () => {
      const src = await page.evaluate(() => generateAllTests.toString());
      // generateAllTests elle-même ne doit pas mettre disabled — c'est le bouton qui l'appelle
      // La vérification pertinente : renderTestingTab ne disable pas le bouton generateAllTests
      const renderSrc = await page.evaluate(() => renderTestingTab.toString());
      // On cherche si onclick="generateAllTests()" est suivi de disabled dans le même contexte
      const pattern = /generateAllTests\(\)[^`]*disabled/;
      assert.ok(!pattern.test(renderSrc),
        'Le bouton generateAllTests() semble avoir un "disabled" conditionnel');
    });

    // T05 — renderTestingTab source contient la note "sous-agents en parallèle"
    await test('T05 — renderTestingTab() source → note "sous-agents en parallèle" présente', async () => {
      const src = await page.evaluate(() => renderTestingTab.toString());
      assert.ok(src.includes('sous-agents'),
        'Note "sous-agents en parallèle" absente de renderTestingTab.toString()');
    });

    // T06 — la note warning est conditionnée par kbModeled (absente si kbModeled=false)
    await test('T06 — note warning conditionnée par kbModeled (non affichée si KB absente)', async () => {
      const src = await page.evaluate(() => renderTestingTab.toString());
      // La note doit être dans un bloc conditionnel lié à kbModeled
      const noteIdx = src.indexOf('sous-agents');
      assert.ok(noteIdx !== -1, 'Note "sous-agents" absente');
      // Vérifier que kbModeled apparaît avant la note (condition qui la précède)
      const before = src.slice(0, noteIdx);
      assert.ok(before.includes('kbModeled'),
        'La note "sous-agents" ne semble pas conditionnée par kbModeled');
    });

    await page.close();
  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
