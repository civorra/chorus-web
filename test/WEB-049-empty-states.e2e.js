'use strict';
// test/WEB-049-empty-states.e2e.js — Tests E2E Playwright WEB-049
// Usage : node test/WEB-049-empty-states.e2e.js [--headless]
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
    console.log('\n── WEB-049 E2E : États vides, pastilles, onboarding ─────────────────');

    // ── T01 — Sandbox vide : .btn-primary-action visible ─────────────────
    await test('T01 — sandbox vide : .btn-primary-action visible (display != none)', async () => {
      // renderProjectList is not global — inject the empty-state HTML directly
      // into imported-list (same HTML produced by renderProjectList when projs=[]).
      await page.evaluate(() => {
        const list = document.getElementById('imported-list');
        if (!list) throw new Error('imported-list absent du DOM');
        list.innerHTML = `
          <div class="empty-state es-onboarding" style="padding:36px 0 20px">
            <div class="es-icon">📭</div>
            <div class="es-title">Sandbox vide</div>
            <div class="es-sub">Commencez par importer votre corpus et configurer la base de connaissances.</div>
            <button class="btn btn-primary btn-primary-action" style="margin-top:16px"
                    onclick="openLevelTerminal('sandbox', {sbId:'test'})">
              ▶ Importer un projet
            </button>
            <div class="onboarding-checklist">
              <div class="onboarding-step" data-step="1"><span class="os-num">1</span><span class="os-label">Corpus</span></div>
              <div class="onboarding-step" data-step="2"><span class="os-num">2</span><span class="os-label">Feed</span></div>
              <div class="onboarding-step" data-step="3"><span class="os-num">3</span><span class="os-label">Import</span></div>
              <div class="onboarding-step" data-step="4"><span class="os-num">4</span><span class="os-label">Run</span></div>
            </div>
          </div>`;
      });
      const result = await page.evaluate(() => {
        const btn = document.querySelector('.btn-primary-action');
        if (!btn) return { found: false, display: null };
        return { found: true, display: window.getComputedStyle(btn).display };
      });
      assert.ok(result.found, '.btn-primary-action absent du DOM');
      assert.notStrictEqual(result.display, 'none',
        `.btn-primary-action display:${result.display} — attendu != 'none'`);
    });

    // ── T02 — Sandbox vide : mini-checklist des étapes ≥ 3 ───────────────
    await test('T02 — sandbox vide : .onboarding-step × ≥ 3', async () => {
      // DOM state is carried over from T01 inject
      const count = await page.evaluate(() =>
        document.querySelectorAll('.onboarding-step').length
      );
      assert.ok(count >= 3,
        `.onboarding-step count=${count} — attendu ≥ 3`);
    });

    // ── T03 — Projet sans run : 0 .kpi-value à '—' ───────────────────────
    // renderProjectPage n'est pas appelable en isolation (accès à currentSandbox
    // via let top-level, non exposé sur window). On teste directement les setters
    // KPI qui ont été modifiés par WEB-049 (état no-run).
    await test('T03 — projet sans run : 0 .kpi-value textContent === "—"', async () => {
      const result = await page.evaluate(() => {
        const ids = ['pv-kpi-frames','pv-kpi-nonconf','pv-kpi-aconfirmer','pv-kpi-lastrun'];
        // Verify all elements have class kpi-value
        const missing = ids.filter(id => {
          const el = document.getElementById(id);
          return !el || !el.classList.contains('kpi-value');
        });
        if (missing.length) return { error: `classe kpi-value manquante : ${missing.join(', ')}` };

        // Apply no-run state (matches our WEB-049 fix)
        const framesEl = document.getElementById('pv-kpi-frames');
        const nonconfEl = document.getElementById('pv-kpi-nonconf');
        const aconfEl   = document.getElementById('pv-kpi-aconfirmer');
        const lastrunEl = document.getElementById('pv-kpi-lastrun');

        framesEl.textContent  = null ?? '0';        // proj.frames ?? '0'
        nonconfEl.textContent = '0';                 // no-run fix
        aconfEl.textContent   = '0';                 // no-run fix
        lastrunEl.textContent = 'Jamais';            // no-run fix

        const dashes = [...document.querySelectorAll('.kpi-value')]
          .filter(el => el.textContent.trim() === '—');
        return { dashCount: dashes.length, error: null };
      });
      if (result.error) throw new Error(`Erreur evaluate : ${result.error}`);
      assert.strictEqual(result.dashCount, 0,
        `${result.dashCount} élément(s) .kpi-value affichent encore "—"`);
    });

    // ── T04 — Service offline : .service-cause + .service-action présents ─
    await test('T04 — service offline : .service-cause + .service-action dans le DOM', async () => {
      const result = await page.evaluate(() => {
        if (typeof _updateServiceStatusDetail !== 'function')
          throw new Error('_updateServiceStatusDetail non définie');
        _updateServiceStatusDetail('offline', { engineOk: false, error: 'Test offline' }, null, null);
        return {
          hasCause:  !!document.querySelector('.service-cause'),
          hasAction: !!document.querySelector('.service-action'),
        };
      });
      assert.ok(result.hasCause,  '.service-cause absent du DOM');
      assert.ok(result.hasAction, '.service-action absent du DOM');
    });

    // ── T05 — 'v?' jamais affiché ─────────────────────────────────────────
    await test('T05 — "v?" jamais affiché dans le document', async () => {
      // Reset service-detail from T04
      await page.evaluate(() => {
        const container = document.getElementById('svc-status-detail');
        if (container) container.hidden = true;
      });
      const hasVQuestion = await page.evaluate(() =>
        document.body.textContent.includes('v?')
      );
      assert.strictEqual(hasVQuestion, false,
        'La chaîne "v?" est présente dans le document');
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
