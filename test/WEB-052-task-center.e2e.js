'use strict';
// test/WEB-052-task-center.e2e.js — Tests E2E Playwright WEB-052
// Usage : node test/WEB-052-task-center.e2e.js [--headless]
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
    await page.goto(WEBAPP, { waitUntil: 'load' });
    console.log('\n── WEB-052 E2E : Centre de tâches + notifications ───────────────────');

    // ── T01 — Opération > 10s : .task-center-item visible ────────────────
    await test('T01 — opération > 10 s : .task-center-item visible', async () => {
      const result = await page.evaluate(() => {
        if (typeof TaskCenter === 'undefined')
          throw new Error('TaskCenter non défini dans le scope global');
        const id = 'test-task-01-' + Date.now();
        TaskCenter.register(id, 'chorus-feed sandbox test-corpus.md');
        // Bypass the 10s timer via forceShow
        TaskCenter.forceShow(id);
        // Open panel to make it visible
        const panel = document.getElementById('task-center-panel');
        if (panel) panel.hidden = false;
        const item = document.querySelector('.task-center-item');
        if (!item) return { found: false };
        return { found: true, id: item.dataset.taskId };
      });
      assert.ok(result.found, '.task-center-item absent après register + forceShow');
    });

    // ── T02 — Opération terminée : titre onglet mis à jour ────────────────
    await test('T02 — opération terminée : document.title mis à jour', async () => {
      const result = await page.evaluate(() => {
        const titleBefore = document.title;
        const id = 'test-task-02-' + Date.now();
        TaskCenter.register(id, 'chorus-check sandbox test');
        TaskCenter.forceShow(id);
        TaskCenter.complete(id, 42);
        const titleAfter = document.title;
        return { titleBefore, titleAfter };
      });
      assert.notStrictEqual(result.titleAfter, result.titleBefore,
        `document.title inchangé après complete() — before="${result.titleBefore}" after="${result.titleAfter}"`);
    });

    // ── T03 — Opération bloquée : .task-waiting-input visible ─────────────
    await test('T03 — tâche bloquée (eca__ask_user) : .task-waiting-input visible', async () => {
      const result = await page.evaluate(() => {
        const id = 'test-task-03-' + Date.now();
        TaskCenter.register(id, 'chorus-feed sandbox test');
        TaskCenter.setWaiting(id, 'Quelle langue pour la KB ?');
        const panel = document.getElementById('task-center-panel');
        if (panel) panel.hidden = false;
        const waitEl = document.querySelector('.task-waiting-input');
        return { found: !!waitEl, text: waitEl ? waitEl.textContent.trim() : null };
      });
      assert.ok(result.found, '.task-waiting-input absent après setWaiting()');
    });

    // ── T04 — Durée affichée : .task-duration ─────────────────────────────
    await test('T04 — durée de l\'opération affichée (.task-duration)', async () => {
      // task-center-panel should still be open from T03
      const result = await page.evaluate(() => {
        const panel = document.getElementById('task-center-panel');
        if (panel) panel.hidden = false;
        const durEl = document.querySelector('.task-duration');
        return { found: !!durEl, text: durEl ? durEl.textContent.trim() : null };
      });
      assert.ok(result.found, '.task-duration absent du panel');
      // Should contain a number followed by 's'
      assert.match(result.text, /\d+s/,
        `.task-duration text="${result.text}" — attendu format NNs`);
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
