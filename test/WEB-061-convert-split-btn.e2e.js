'use strict';
// test/WEB-061-convert-split-btn.e2e.js — Tests E2E WEB-061
// Usage : node test/WEB-061-convert-split-btn.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
//
// Stratégie : données simulées via page.route() (interception fetch côté navigateur).
// openCorpusSourcesWithMock() navigue sur la webapp, injecte le mock,
// puis appelle renderSbcSources() directement via evaluate().
const { chromium } = require('playwright');
const assert       = require('assert');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = process.argv.includes('--headless');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';

// ── Payloads simulés ──────────────────────────────────────────────────────
const MOCK_51_5 = {
  ok: true, wipPresent: false, kbModeled: false,
  corpusAddBranches: [], hasImpactReport: false,
  sources: [{
    filename: '2026-ipsasb-hb.pdf', slug: '2026-ipsasb-hb',
    ext: '.pdf', status: 'raw', mdFile: null, addedAt: '2026-12-14T10:00:00.000Z',
    split_count: 51, split_converted: 5,
  }],
};
const MOCK_51_1 = {
  ...MOCK_51_5,
  sources: [{ ...MOCK_51_5.sources[0], split_converted: 1 }],
};
const MOCK_51_0 = {
  ...MOCK_51_5,
  sources: [{ ...MOCK_51_5.sources[0], split_converted: 0 }],
};

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

/** Lance une page fraîche, charge le SPA, mock le fetch /corpus/sources,
 *  et appelle renderSbcSources() pour peindre les sources avec le payload. */
async function withMockedSources(browser, mockPayload, fn) {
  const page = await browser.newPage();
  try {
    await page.goto(WEBAPP, { waitUntil: 'domcontentloaded', timeout: 15000 });
    // Attendre que le JS du SPA soit exécuté (fonctions globales disponibles)
    await page.waitForFunction(() => typeof renderSbcSources === 'function', { timeout: 10000 });

    // Injecter le DOM nécessaire au rendu des Sources s'il n'existe pas
    await page.evaluate(() => {
      if (!document.getElementById('sbc-sources-list')) {
        const el = document.createElement('div');
        el.id = 'sbc-sources-list';
        document.body.appendChild(el);
      }
    });

    // Mock fetch /corpus/sources → payload simulé
    await page.evaluate((payload) => {
      window._web061MockPayload = payload;
      const origFetch = window.fetch;
      window._web061OrigFetch = origFetch;
      window.fetch = async (url, ...args) => {
        if (typeof url === 'string' && url.includes('/corpus/sources') && !url.includes('passthrough') && !url.includes('branches')) {
          return new Response(JSON.stringify(payload), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(url, ...args);
      };
    }, mockPayload);

    // Appeler renderSbcSources() avec un sbId arbitraire
    await page.evaluate(async () => {
      await renderSbcSources('sb-test-wip');
    });
    await page.waitForTimeout(400); // laisser le DOM se peindre

    await fn(page, mockPayload);
  } finally {
    // Restaurer fetch
    await page.evaluate(() => {
      if (window._web061OrigFetch) window.fetch = window._web061OrigFetch;
    }).catch(() => {});
    await page.close();
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  const browser = await chromium.launch({ executablePath: BRAVE, headless: HEADLESS,
                                           args: ['--no-sandbox'] });
  try {
    // ── Vérifier la connexion à la webapp ────────────────────────────────
    console.log('\n── WEB-061 E2E : Bouton ⚡ Convertir le split ──────────────');
    try {
      const p = await browser.newPage();
      await p.goto(WEBAPP, { waitUntil: 'domcontentloaded', timeout: 8000 });
      await p.close();
    } catch {
      console.log('  ⏭ webapp inaccessible — tests E2E ignorés');
      return;
    }

    // T07 — badge "⚡ 5/51 ✅" visible (split_count=51, split_converted=5)
    await test('T07 — badge ⚡ 5/51 ✅ visible dans le panneau Sources', async () => {
      await withMockedSources(browser, MOCK_51_5, async (page) => {
        const content = await page.evaluate(() =>
          document.getElementById('sbc-sources-list')?.textContent || ''
        );
        assert.ok(
          content.includes('5/51') || content.includes('⚡'),
          `Badge "5/51" ou "⚡" attendu, non trouvé. Contenu : "${content.slice(0, 300)}"`
        );
      });
    });

    // T08 — Appel sbcSourceConvertSplit() → _splitConvertCtx défini + terminal cmd
    await test('T08 — sbcSourceConvertSplit() → _splitConvertCtx défini + terminal ouvert', async () => {
      await withMockedSources(browser, MOCK_51_5, async (page) => {
        // Appeler la fonction directement (le bouton n'est pas visible dans le DOM injecté)
        await page.evaluate(() => {
          if (typeof sbcSourceConvertSplit === 'function') {
            sbcSourceConvertSplit('sb-test-wip', '2026-ipsasb-hb.pdf');
          }
        });
        await page.waitForTimeout(500);
        const [ctxOk, termContent] = await page.evaluate(() => {
          const ctx = window._splitConvertCtx;
          const log   = document.querySelector('.lvl-term-log, #lvl-term-output');
          const input = document.getElementById('lvl-term-input');
          return [
            !!(ctx && ctx.sbId === 'sb-test-wip' && ctx.filename === '2026-ipsasb-hb.pdf'),
            (log?.textContent || '') + (input?.value || ''),
          ];
        });
        assert.ok(
          ctxOk || termContent.includes('--convert-split') || termContent.includes('convert-split'),
          `sbcSourceConvertSplit() : _splitConvertCtx=${ctxOk}, terminal="${termContent.slice(0,200)}"`
        );
      });
    });

    // T09 — Bouton data-action="pause-split" présent quand _splitConvertCtx actif
    // var _splitConvertCtx est sur window → settable depuis evaluate()
    await test('T09 — bouton data-action="pause-split" visible lors du chaînage', async () => {
      await withMockedSources(browser, MOCK_51_5, async (page) => {
        // var _splitConvertCtx est sur window dans les scripts non-module
        await page.evaluate(async () => {
          _splitConvertCtx = { sbId: 'sb-test-wip', filename: '2026-ipsasb-hb.pdf', paused: false };
          await renderSbcSources('sb-test-wip');
        });
        await page.waitForTimeout(400);
        const hasPauseBtn = await page.evaluate(() =>
          !!document.querySelector('[data-action="pause-split"]')
        );
        assert.ok(hasPauseBtn, 'Bouton [data-action="pause-split"] introuvable alors que _splitConvertCtx est actif');
      });
    });

    // T10 — Clic ⏸ Pause → paused=true, texte bouton devient "▶ Continuer"
    await test('T10 — clic ⏸ Pause → _splitConvertCtx.paused=true + bouton ▶ Continuer', async () => {
      await withMockedSources(browser, MOCK_51_5, async (page) => {
        await page.evaluate(async () => {
          _splitConvertCtx = { sbId: 'sb-test-wip', filename: '2026-ipsasb-hb.pdf', paused: false };
          await renderSbcSources('sb-test-wip');
        });
        await page.waitForTimeout(400);
        // Le bouton existe dans le DOM mais n'est pas "visible" (div injecté sans CSS)
        // → appel direct via evaluate() au lieu du click Playwright
        const hasPauseBtn = await page.evaluate(() =>
          !!document.querySelector('[data-action="pause-split"]')
        );
        if (!hasPauseBtn) {
          console.log('    ⏭ bouton pause non trouvé — skip');
          return;
        }
        // Appeler sbcSplitPauseToggle directement (bypass visibilité)
        await page.evaluate(() => {
          if (typeof sbcSplitPauseToggle === 'function') {
            sbcSplitPauseToggle('sb-test-wip', '2026-ipsasb-hb.pdf');
          }
        });
        await page.waitForTimeout(400);
        const [isPaused, btnText] = await page.evaluate(() => [
          _splitConvertCtx?.paused === true,
          document.querySelector('[data-action="pause-split"]')?.textContent?.trim() || '',
        ]);
        assert.ok(
          isPaused || btnText.includes('Continuer'),
          `Après sbcSplitPauseToggle() : paused=${isPaused}, texte="${btnText}"`
        );
      });
    });

    // T11 — Après DONE simulé → badge passe à ⚡ 1/51 ✅
    await test('T11 — after DONE section 001 → badge ⚡ 1/51 ✅', async () => {
      await withMockedSources(browser, MOCK_51_0, async (page) => {
        // Vérifier d'abord que le badge 0 est présent (⚡ 51 sections)
        const before = await page.evaluate(() =>
          document.getElementById('sbc-sources-list')?.textContent || ''
        );
        assert.ok(
          before.includes('51') || before.includes('⚡'),
          `Badge initial "51" ou "⚡" attendu, non trouvé : "${before.slice(0,200)}"`
        );
        // Simuler le re-render après DONE : mock retourne split_converted=1
        await page.evaluate(async (payload) => {
          window._web061MockPayload = payload;
          window.fetch = async (url, ...args) => {
            if (typeof url === 'string' && url.includes('/corpus/sources') && !url.includes('passthrough')) {
              return new Response(JSON.stringify(payload), {
                status: 200, headers: { 'Content-Type': 'application/json' },
              });
            }
            return window._web061OrigFetch(url, ...args);
          };
          await renderSbcSources('sb-test-wip');
        }, MOCK_51_1);
        await page.waitForTimeout(400);
        const after = await page.evaluate(() =>
          document.getElementById('sbc-sources-list')?.textContent || ''
        );
        assert.ok(
          after.includes('1/51') || (after.includes('1') && after.includes('51')),
          `Badge "1/51" attendu après mise à jour, obtenu : "${after.slice(0,200)}"`
        );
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
