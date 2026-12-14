'use strict';
// test/WEB-062-html-corpus-tools.e2e.js — Tests E2E WEB-062
// Usage : node test/WEB-062-html-corpus-tools.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
// Données simulées via mock fetch (payload avec source .html status=raw).
const { chromium } = require('playwright');
const assert       = require('assert');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = process.argv.includes('--headless');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';

const MOCK_HTML_SOURCE = {
  ok: true, wipPresent: false, kbModeled: false,
  corpusAddBranches: [], hasImpactReport: false,
  sources: [{
    filename: 'ias26.html', slug: 'ias26',
    ext: '.html', status: 'raw', mdFile: null,
    addedAt: '2026-12-14T10:00:00.000Z',
    split_count: 0, split_converted: 0,
  }],
};

let passed = 0, failed = 0;
async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function withMockedSources(browser, mockPayload, fn) {
  const page = await browser.newPage();
  try {
    await page.goto(WEBAPP, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForFunction(() => typeof renderSbcSources === 'function', { timeout: 10000 });
    await page.evaluate(() => {
      if (!document.getElementById('sbc-sources-list')) {
        const el = document.createElement('div');
        el.id = 'sbc-sources-list';
        document.body.appendChild(el);
      }
    });
    await page.evaluate((payload) => {
      const orig = window.fetch;
      window._mockOrigFetch = orig;
      window.fetch = async (url, ...args) => {
        if (typeof url === 'string' && url.includes('/corpus/sources')
            && !url.includes('passthrough') && !url.includes('branches')) {
          return new Response(JSON.stringify(payload),
            { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(url, ...args);
      };
    }, mockPayload);
    await page.evaluate(async () => { await renderSbcSources('sb-test-wip'); });
    await page.waitForTimeout(400);
    await fn(page);
  } finally {
    await page.evaluate(() => { if (window._mockOrigFetch) window.fetch = window._mockOrigFetch; }).catch(() => {});
    await page.close();
  }
}

async function run() {
  const browser = await chromium.launch({ executablePath: BRAVE, headless: HEADLESS,
                                           args: ['--no-sandbox'] });
  try {
    console.log('\n── WEB-062 E2E : Support .html/.htm dans CORPUS_TOOLS ──────');
    try {
      const p = await browser.newPage();
      await p.goto(WEBAPP, { waitUntil: 'domcontentloaded', timeout: 8000 });
      await p.close();
    } catch {
      console.log('  ⏭ webapp inaccessible — tests E2E ignorés');
      return;
    }

    // T03 — source ias26.html status=raw → bouton "Convertir ▶" visible (pas "dépôt brut")
    await test('T03 — ias26.html status=raw → bouton "Convertir ▶" visible', async () => {
      await withMockedSources(browser, MOCK_HTML_SOURCE, async (page) => {
        const content = await page.evaluate(() =>
          document.getElementById('sbc-sources-list')?.textContent || ''
        );
        assert.ok(
          content.includes('Convertir'),
          `Bouton "Convertir" attendu, non trouvé. Contenu : "${content.slice(0, 300)}"`
        );
        assert.ok(
          !content.includes('dépôt brut'),
          `"dépôt brut" ne devrait plus apparaître pour un .html convertible. Contenu : "${content.slice(0, 300)}"`
        );
      });
    });

    // T04 — sbcSourceConvert() sur .html → openLevelTerminal appelé avec chorus-xml
    // Stratégie : intercepter openLevelTerminal avant l'appel pour capturer l'autoCmd.
    await test('T04 — sbcSourceConvert() sur .html → openLevelTerminal(chorus-xml) appelé', async () => {
      await withMockedSources(browser, MOCK_HTML_SOURCE, async (page) => {
        // Capturer l'autoCmd passé à openLevelTerminal
        await page.evaluate(() => {
          const orig = window.openLevelTerminal;
          window._lastLevelTermCmd = null;
          window.openLevelTerminal = function(level, ctx, autoCmd) {
            window._lastLevelTermCmd = autoCmd || null;
            if (orig) return orig.apply(this, arguments);
          };
        });
        await page.evaluate(() => {
          if (typeof sbcSourceConvert === 'function') {
            sbcSourceConvert('sb-test-wip', 'ias26.html', 'chorus-xml');
          }
        });
        await page.waitForTimeout(200);
        const cmd = await page.evaluate(() => window._lastLevelTermCmd || '');
        assert.ok(
          cmd.includes('chorus-xml'),
          `openLevelTerminal appelé avec "${cmd}" — "chorus-xml" attendu`
        );
        assert.ok(
          cmd.includes('ias26.html'),
          `openLevelTerminal appelé avec "${cmd}" — "ias26.html" attendu`
        );
      });
    });

    // T05 — sbcSourceConvert() positionne _pendingCorpusAddDone (refresh après DONE)
    // Régression : avant le fix, le panneau Sources ne se rafraîchissait pas après conversion.
    await test('T05 — sbcSourceConvert() positionne _pendingCorpusAddDone (refresh post-DONE)', async () => {
      await withMockedSources(browser, MOCK_HTML_SOURCE, async (page) => {
        const hasCallback = await page.evaluate(() => {
          // _pendingCorpusAddDone est un `let` dans thesaurus-panel.js —
          // accessible comme variable (pas via window.) dans les scripts non-module.
          _pendingCorpusAddDone = null;
          if (typeof sbcSourceConvert === 'function') {
            sbcSourceConvert('sb-test-wip', 'ias26.html', 'chorus-xml');
          }
          return typeof _pendingCorpusAddDone === 'function';
        });
        assert.ok(hasCallback,
          '_pendingCorpusAddDone doit être une fonction après sbcSourceConvert() (refresh post-DONE absent avant fix)');
      });
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
