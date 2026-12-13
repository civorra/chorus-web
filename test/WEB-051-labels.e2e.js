'use strict';
// test/WEB-051-labels.e2e.js — Tests E2E Playwright WEB-051
// Usage : node test/WEB-051-labels.e2e.js [--headless]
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
    console.log('\n── WEB-051 E2E : Cohérence linguistique + glossaire + icônes ─────────');

    // Known mixed EN strings that must NOT appear in the visible interface
    const forbiddenEN = [
      'Sandboxes overview',
      'New sandbox',
      'Available (not imported)',
      'Not imported',
      '✓ Imported',
    ];

    // ── T03 — Aucun libellé EN mixte visible dans l'interface ─────────────
    await test('T03 — aucun libellé EN mixte visible dans l\'interface', async () => {
      const result = await page.evaluate((forbidden) => {
        const bodyText = document.body.textContent;
        const found = forbidden.filter(s => bodyText.includes(s));
        return { found };
      }, forbiddenEN);
      assert.strictEqual(result.found.length, 0,
        `Libellés EN trouvés dans le DOM : ${result.found.join(', ')}`);
    });

    // ── T04 — Termes métier ont un [data-glossary-term] ───────────────────
    await test('T04 — au moins un élément [data-glossary-term] dans le DOM', async () => {
      const result = await page.evaluate(() => {
        const els = [...document.querySelectorAll('[data-glossary-term]')];
        return {
          count: els.length,
          terms: els.map(el => el.dataset.glossaryTerm),
        };
      });
      assert.ok(result.count >= 1,
        `Aucun élément [data-glossary-term] trouvé dans le DOM`);
      // Check that at least sandbox, entity, or feed is covered
      const covered = result.terms.filter(t => ['sandbox','entity','feed'].includes(t));
      assert.ok(covered.length >= 1,
        `Aucun des termes sandbox/entity/feed n'a de [data-glossary-term] — trouvé : ${result.terms.join(', ')}`);
    });

    // ── T05 — 0 emoji icône fonctionnelle sans aria-label ─────────────────
    // Reuses same logic as WEB-047 T03
    await test('T05 — 0 emoji fonctionnel sans aria-label', async () => {
      const result = await page.evaluate(() => {
        const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
        const violations = [];
        document.querySelectorAll('button, [role="button"]').forEach(el => {
          const text = el.textContent.trim();
          const hasOnlyEmoji = emojiRe.test(text) && text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\s]/gu, '').length === 0;
          if (hasOnlyEmoji && !el.getAttribute('aria-label') && !el.getAttribute('title')) {
            violations.push({ tag: el.tagName, text, id: el.id || '', cls: el.className.slice(0, 40) });
          }
        });
        return { count: violations.length, violations: violations.slice(0, 5) };
      });
      assert.strictEqual(result.count, 0,
        `${result.count} bouton(s) emoji sans aria-label : ${JSON.stringify(result.violations)}`);
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
