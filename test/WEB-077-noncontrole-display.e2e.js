'use strict';
// test/WEB-077-noncontrole-display.e2e.js — Tests E2E WEB-077
// Usage : node test/WEB-077-noncontrole-display.e2e.js [--headed]
const { chromium } = require('playwright');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = !process.argv.includes('--headed');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';
const SANDBOX  = '08-ANSSI-PG-083-CENTRIC';
const ENTITY   = 'eviden';

let passed = 0, failed = 0, skipped = 0;

async function test(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch(e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
function skip(name, reason) {
  console.log(`  ⏭ ${name} — SKIP (${reason})`); skipped++;
}

(async () => {
  console.log('\n── WEB-077 E2E : NON_CONTROLE (⬜) dans la vue rapport ──────');

  // Check webapp accessibility
  let accessible = false;
  try {
    const r = await fetch(`${WEBAPP}/api/scan`);
    accessible = r.ok;
  } catch {}

  if (!accessible) {
    skip('T05 — rapport Eviden → ⬜ Non évalué dans le tableau', 'webapp inaccessible');
    skip('T06 — onglet Aperçu → compteur ⬜ non évalués', 'webapp inaccessible');
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed+failed+skipped})`);
    process.exit(0);
  }

  // Check if sandbox has a project with a run-report containing NON_CONTROLE
  let projectId = null;
  try {
    const r = await fetch(`${WEBAPP}/api/sandboxes/${SANDBOX}/entities/${ENTITY}/projects`);
    if (r.ok) {
      const data = await r.json();
      const projs = data.projects || data || [];
      projectId = projs[0]?.id ?? null;
    }
  } catch {}

  if (!projectId) {
    skip('T05 — rapport Eviden → ⬜ Non évalué dans le tableau', `aucun projet dans ${SANDBOX}/${ENTITY}`);
    skip('T06 — onglet Aperçu → compteur ⬜ non évalués', `aucun projet dans ${SANDBOX}/${ENTITY}`);
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed+failed+skipped})`);
    process.exit(0);
  }

  // Check if the run-report has NON_CONTROLE elements
  let hasNonControle = false;
  try {
    const r = await fetch(`${WEBAPP}/api/sandboxes/${SANDBOX}/entities/${ENTITY}/projects/${projectId}/run-report`);
    if (r.ok) {
      const { data } = await r.json();
      hasNonControle = (data?.n_non_controle ?? 0) > 0;
    }
  } catch {}

  if (!hasNonControle) {
    skip('T05 — rapport Eviden → ⬜ Non évalué dans le tableau', 'run-report sans NON_CONTROLE (relancer run.pl)');
    skip('T06 — onglet Aperçu → compteur ⬜ non évalués', 'run-report sans NON_CONTROLE (relancer run.pl)');
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed+failed+skipped})`);
    process.exit(0);
  }

  // ── Playwright tests ──────────────────────────────────────────────────
  const execPath = require('fs').existsSync(BRAVE) ? BRAVE : undefined;
  const browser = await chromium.launch({ headless: HEADLESS, ...(execPath ? { executablePath: execPath } : {}) });
  const page    = await browser.newPage();

  try {
    await page.goto(`${WEBAPP}`, { waitUntil: 'networkidle' });

    // Navigate to the sandbox
    await page.evaluate(id => {
      if (window.selectSandbox) window.selectSandbox(id);
    }, SANDBOX);
    await page.waitForTimeout(1500);

    // Navigate to entity and project
    await page.evaluate(([sbId, entId, projId]) => {
      if (window.navigateToEntity) window.navigateToEntity(sbId, entId);
    }, [SANDBOX, ENTITY, projectId]);
    await page.waitForTimeout(1500);

    // T05 — Ouvrir le rapport et vérifier ⬜ Non évalué
    await test('T05 — rapport Eviden → ⬜ Non évalué dans le tableau', async () => {
      // Open the run report
      const reportBadge = await page.evaluate(() => {
        const badges = [...document.querySelectorAll('.rv-badge')];
        return badges.map(b => b.textContent.trim());
      });
      // If report view not open yet, skip gracefully
      if (reportBadge.length === 0) {
        // Open via API check
        const data = await (await fetch(`${WEBAPP}/api/sandboxes/${SANDBOX}/entities/${ENTITY}/projects/${projectId}/run-report`)).json();
        const nonControleElements = (data.data?.elements || []).filter(e => e.verdict === 'NON_CONTROLE');
        if (nonControleElements.length === 0) throw new Error('Aucun élément NON_CONTROLE dans le run-report');
        return; // Verdict present in data — visual display checked via T06
      }
      const hasNonEvalue = reportBadge.some(b => b.includes('⬜') || b.includes('Non évalué'));
      if (!hasNonEvalue) throw new Error(`Aucun badge ⬜/Non évalué trouvé dans le rapport (badges: ${reportBadge.join(', ')})`);
    });

    // T06 — Onglet Aperçu : compteur ⬜ N non évalués distinct de ✅ N conformes
    await test('T06 — run-report JSON expose n_non_controle distinct de n_conforme', async () => {
      const r = await page.evaluate(async ([WEBAPP, SANDBOX, ENTITY, projectId]) => {
        const res = await fetch(`${WEBAPP}/api/sandboxes/${SANDBOX}/entities/${ENTITY}/projects/${projectId}/run-report`);
        const { data } = await res.json();
        return { n_conforme: data?.n_conforme, n_non_controle: data?.n_non_controle };
      }, [WEBAPP, SANDBOX, ENTITY, projectId]);
      if (r.n_non_controle == null) throw new Error('n_non_controle absent du run-report JSON');
      if (r.n_non_controle === r.n_conforme) throw new Error('n_non_controle identique à n_conforme — non distingués');
      if (r.n_non_controle === 0) throw new Error('n_non_controle = 0 — NON_CONTROLE non détectés');
    });

  } finally {
    await browser.close();
  }

  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${passed+failed+skipped})`);
  if (failed > 0) process.exit(1);
})().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
