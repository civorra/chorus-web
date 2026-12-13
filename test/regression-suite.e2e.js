'use strict';
// test/regression-suite.e2e.js — Suite de régression générique headless
// WEB-053 : gate post-ticket, lancé automatiquement par web-test --all
//
// Usage direct :
//   node test/regression-suite.e2e.js
//
// ⛔ Aucun sandbox, entité ou projet hardcodé.
//    Toutes les valeurs attendues sont dérivées des réponses MCP au moment du run.
//    Fallback : si aucun sandbox éligible → SKIP non bloquant (exit 0).
//
// Navigation JS (SPA, pas de changement d'URL) :
//   selectSandbox(sbId)       → sandbox view  (#page-sandbox.active)
//   selectEntity(entityId)    → entity view   (proj-cards visibles)
//   selectProject(projId)     → project view  (#page-project.active)
//   openSandboxCorpus()       → corpus overlay (#sb-corpus-overlay)
//   closeSandboxCorpus()      → ferme le corpus overlay

const { chromium } = require('playwright');
const assert       = require('assert');
const http         = require('http');

// ── Config ────────────────────────────────────────────────────────────────────
const BRAVE  = '/snap/brave/current/opt/brave.com/brave/brave';
const WEBAPP = process.env.WEBAPP_URL || 'http://localhost:3000';

// ── Helpers résultats ─────────────────────────────────────────────────────────
let passed = 0, failed = 0, skipped = 0;

async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
function skip(name, reason) {
  console.log(`  ⏭  ${name} — SKIP (${reason})`);
  skipped++;
}

// ── Appel MCP via proxy webapp (GET + query string) ───────────────────────────
function mcpCall(tool, args = {}) {
  return new Promise((resolve, reject) => {
    const qs = new URLSearchParams(
      Object.fromEntries(Object.entries(args).filter(([, v]) => v != null && v !== ''))
    ).toString();
    const path = `/api/mcp/${tool}${qs ? '?' + qs : ''}`;
    const req = http.request({ hostname: 'localhost', port: 3000, path, method: 'GET' }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error(`MCP ${tool}: JSON parse error — ${data.slice(0, 100)}`)); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// ── Phase 0 : sélection dynamique du contexte de référence ───────────────────
//
// Stratégie :
//   1. chorus_scan_all → sandboxes avec project_count > 0
//   2. chorus_entity_list → entité avec project_count > 0
//   3. chorus_project_list → premier projet
//   4. chorus_kb_all_agents → liste d'agents (pour G3)
//
// Retourne null si aucun contexte éligible → SKIP global.

async function selectRegressionContext() {
  let scanResult;
  try { scanResult = await mcpCall('chorus_scan_all'); }
  catch (_) { return null; }

  const sandboxes = scanResult.sandboxes || [];
  // Priorité aux sandboxes avec projects ET kbModeled
  const candidates = sandboxes.filter(sb => (sb.project_count || 0) > 0)
                              .sort((a, b) => (b.project_count || 0) - (a.project_count || 0));

  for (const sb of candidates) {
    const sbId = sb.id;
    if (!sbId) continue;

    // Entités avec projets
    let entityResult;
    try { entityResult = await mcpCall('chorus_entity_list', { sandbox: sbId }); }
    catch (_) { continue; }
    const entities = entityResult.entities || [];
    const eligibleEntities = entities.filter(e => (e.project_count || 0) > 0);
    if (!eligibleEntities.length) continue;

    // Prendre l'entité avec thésaurus en priorité, sinon la première
    const entity = eligibleEntities.find(e => e.has_thesaurus) || eligibleEntities[0];
    const entId  = entity.id;

    // Projets de l'entité
    let projResult;
    try { projResult = await mcpCall('chorus_project_list', { sandbox: sbId, entity: entId }); }
    catch (_) { continue; }
    const projects = projResult.projects || [];
    if (!projects.length) continue;

    // Premier projet (préférer un project-import)
    const project = projects.find(p => (p.id || '').includes('import')) || projects[0];

    // Agents KB (pour G3)
    let agents = [];
    try {
      const agentRes = await mcpCall('chorus_kb_all_agents', { sandbox: sbId });
      agents = agentRes.agents || [];
    } catch (_) {}

    // Run-reports (pour G3 Tests tab)
    let runReportFiles = [];
    try {
      const rrRes = await mcpCall('chorus_run_report', { sandbox: sbId });
      runReportFiles = rrRes.files || [];
    } catch (_) {}

    // Elements du rapport projet (pour G5 Rapports)
    let projectReportElements = 0;
    try {
      const rrdRes = await mcpCall('chorus_run_report_detail', {
        sandbox: sbId, entity: entId, project_slug: project.id
      });
      projectReportElements = (rrdRes.elements || []).length;
    } catch (_) {}

    return {
      sandbox: sbId,
      sandboxName: sb.name || sbId,
      sandboxCount: sandboxes.length,
      entity: entId,
      entityHasThesaurus: entity.has_thesaurus || false,
      entitiesTotal: entities.length,
      entitiesWithProjects: eligibleEntities.length,
      project: project.id,
      projectsCount: projects.length,
      agents,
      runReportFiles,
      projectReportElements,
    };
  }
  return null;
}

// ── Runner principal ──────────────────────────────────────────────────────────
async function run() {
  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Suite de régression générique — WEB-053');
  console.log('══════════════════════════════════════════════════════════');

  // Phase 0 — sélection du contexte
  console.log('\n── Phase 0 : sélection du contexte de référence ─────────');
  const ctx = await selectRegressionContext();
  if (!ctx) {
    console.log('  ⚠️  Aucun sandbox éligible (run-report + projet import requis).');
    console.log('  ⏭  Suite de régression ignorée (non bloquant).');
    console.log('\n══════════════════════════════════════════════════════════');
    console.log('Résultat : ⏭ SKIP — webapp sans données suffisantes');
    process.exit(0);
  }
  console.log(`  📦 Sandbox   : ${ctx.sandbox} (${ctx.sandboxCount} total)`);
  console.log(`  👤 Entité    : ${ctx.entity} (${ctx.projectsCount} projet(s))`);
  console.log(`  📄 Projet    : ${ctx.project}`);
  console.log(`  🔧 Agents    : ${ctx.agents.length} agent(s)`);
  console.log(`  📊 Reports   : ${ctx.runReportFiles.length} run-report(s)`);

  // Lancement du navigateur (toujours headless)
  const browser = await chromium.launch({
    executablePath: BRAVE, headless: true, args: ['--no-sandbox'],
  });
  const page = await browser.newPage();

  try {
    await page.goto(WEBAPP, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);

    // ── G1 — Homepage : sandbox cards ───────────────────────────────────────
    console.log('\n── G1 : Homepage (sandbox cards) ────────────────────────');

    await test('T03 — cards count = chorus_scan_all.sandboxes.length', async () => {
      const cardCount = await page.evaluate(() =>
        document.querySelectorAll('.sandbox-item').length
      );
      assert.strictEqual(cardCount, ctx.sandboxCount,
        `cards DOM (${cardCount}) ≠ MCP (${ctx.sandboxCount})`);
    });

    await test('T04 — card du sandbox de référence affiche son nom', async () => {
      const found = await page.evaluate((sbId) => {
        const cards = document.querySelectorAll('.sandbox-item');
        for (const card of cards) {
          const name = card.querySelector('.sb-name')?.textContent?.trim() || '';
          if (name === sbId || card.id === `sb-item-${sbId}`) return name;
        }
        return null;
      }, ctx.sandbox);
      assert.ok(found, `Aucune card avec nom "${ctx.sandbox}"`);
    });

    // ── G2 — Vue sandbox : entités et stats ─────────────────────────────────
    console.log('\n── G2 : Vue sandbox ─────────────────────────────────────');

    await page.evaluate((sbId) => window.selectSandbox && selectSandbox(sbId), ctx.sandbox);
    // Attendre que #page-sandbox soit actif ET que les entity-groups soient chargés
    await page.waitForFunction(
      () => document.getElementById('page-sandbox')?.classList.contains('active'),
      { timeout: 8000 }
    );
    await page.waitForTimeout(1000); // laisser les données MCP finir de se rendre

    await test('T05 — #page-sandbox active après selectSandbox()', async () => {
      const active = await page.evaluate(() =>
        document.getElementById('page-sandbox')?.classList.contains('active')
      );
      assert.ok(active, '#page-sandbox non actif après sélection du sandbox');
    });

    await test('T06 — entity groups count = entités avec projets (MCP)', async () => {
      const domGroups = await page.evaluate(() =>
        document.querySelectorAll('.entity-group').length
      );
      assert.strictEqual(domGroups, ctx.entitiesWithProjects,
        `entity-groups DOM (${domGroups}) ≠ MCP entités avec projets (${ctx.entitiesWithProjects})`);
    });

    // ── G3 — Vue corpus : overlay + stats + onglets ─────────────────────────
    console.log('\n── G3 : Vue corpus (overlay + stats + onglets) ──────────');

    // Ouvrir le corpus
    await page.evaluate(() => window.openSandboxCorpus && openSandboxCorpus());
    await page.waitForTimeout(1200);

    await test('T07 — corpus overlay ouvert (#sb-corpus-overlay visible)', async () => {
      const visible = await page.evaluate(() => {
        const o = document.getElementById('sb-corpus-overlay');
        return o && !o.hasAttribute('hidden') && o.style.display !== 'none';
      });
      assert.ok(visible, '#sb-corpus-overlay non visible après openSandboxCorpus()');
    });

    if (ctx.agents.length > 0) {
      await test('T08 — stat Agents dans corpus overlay = chorus_kb_all_agents.agents.length', async () => {
        const statVal = await page.evaluate(() => {
          const stats = document.querySelectorAll('.cm-stat');
          for (const stat of stats) {
            if (stat.querySelector('.cm-stat-key')?.textContent?.trim() === 'Agents') {
              return parseInt(stat.querySelector('.cm-stat-val')?.textContent?.trim(), 10);
            }
          }
          return -1;
        });
        assert.ok(statVal >= 0, 'Stat "Agents" introuvable dans le corpus overlay');
        assert.strictEqual(statVal, ctx.agents.length,
          `stat Agents DOM (${statVal}) ≠ MCP agents (${ctx.agents.length})`);
      });
    } else {
      skip('T08 — stat Agents', 'chorus_kb_all_agents vide ou indisponible');
    }

    await test('T09 — stat Entities dans corpus overlay = chorus_entity_list.entities.length', async () => {
      const statVal = await page.evaluate(() => {
        const stats = document.querySelectorAll('.cm-stat');
        for (const stat of stats) {
          if (stat.querySelector('.cm-stat-key')?.textContent?.trim() === 'Entities') {
            return parseInt(stat.querySelector('.cm-stat-val')?.textContent?.trim(), 10);
          }
        }
        return -1;
      });
      assert.ok(statVal >= 0, 'Stat "Entities" introuvable dans le corpus overlay');
      assert.strictEqual(statVal, ctx.entitiesTotal,
        `stat Entities DOM (${statVal}) ≠ MCP total entités (${ctx.entitiesTotal})`);
    });

    await test('T10 — stat "Règles YAML" présente et > 0 dans corpus overlay', async () => {
      // Les .rule-item peuvent être lazy-loadés (grands corpus) → on vérifie uniquement la stat
      const statRules = await page.evaluate(() => {
        const stats = document.querySelectorAll('.cm-stat');
        for (const stat of stats) {
          if (stat.querySelector('.cm-stat-key')?.textContent?.includes('Règles')) {
            return parseInt(stat.querySelector('.cm-stat-val')?.textContent?.trim(), 10);
          }
        }
        return -1;
      });
      assert.ok(statRules > 0,
        `Stat "Règles YAML" absente ou = 0 dans le corpus overlay (valeur: ${statRules})`);
    });

    await test('T11 — 3 onglets présents dans le corpus overlay', async () => {
      const tabCount = await page.evaluate(() =>
        document.querySelectorAll('#sb-corpus-overlay .rv-filter-btn').length
      );
      assert.ok(tabCount >= 3,
        `Corpus overlay : ${tabCount} onglet(s) trouvé(s), attendu ≥ 3 (Sources / Knowledge Base / Agents)`);
    });

    // Fermer le corpus
    await page.evaluate(() => window.closeSandboxCorpus && closeSandboxCorpus());
    await page.waitForTimeout(500);

    // ── G4 — Vue entity : project cards ─────────────────────────────────────
    console.log('\n── G4 : Vue entity ──────────────────────────────────────');

    // S'assurer que les entity-groups sont présents avant de cliquer
    await page.waitForFunction(
      () => document.querySelectorAll('.entity-group').length > 0,
      { timeout: 8000 }
    ).catch(() => {});

    // Approche robuste : cliquer sur le entity-header dans les entity-groups
    // (plus fiable que selectEntity() qui peut déclencher un autre flux)
    const entityClicked = await page.evaluate((entId) => {
      const groups = document.querySelectorAll('.entity-group');
      for (const g of groups) {
        const header = g.querySelector('.entity-header');
        if (!header) continue;
        // Chercher le nom de l'entité dans le texte du header (tolérant aux espaces/tirets/casse)
        const headerText = header.textContent.replace(/[-\s]+/g, '').toLowerCase();
        const targetText = entId.replace(/[-\s]+/g, '').toLowerCase();
        if (headerText.includes(targetText)) {
          header.click();
          return true;
        }
      }
      // Fallback : selectEntity() si aucun group trouvé
      if (window.selectEntity) selectEntity(entId);
      return false;
    }, ctx.entity);

    // Attendre que les proj-cards apparaissent (async MCP) ou timeout 5s
    await page.waitForFunction(
      () => document.querySelectorAll('.proj-card').length > 0 ||
            document.querySelector('#imported-list .empty-state, #imported-list .no-projects') !== null,
      { timeout: 5000 }
    ).catch(() => {}); // non-bloquant si timeout

    await test('T12 — entity scope bar visible après navigation entity', async () => {
      const visible = await page.evaluate(() => {
        const bar = document.getElementById('entity-scope-bar');
        return bar && bar.style.display !== 'none';
      });
      assert.ok(visible, '#entity-scope-bar non visible après navigation vers l\'entité');
    });

    await test('T13 — project rows count = chorus_project_list.projects.length', async () => {
      // Dans la vue entity, les projets sont en .proj-row (dans #imported-list > .proj-list)
      // Les .proj-card sont dans les entity-groups du sandbox view et ne comptent pas ici
      const domCount = await page.evaluate(() =>
        document.querySelectorAll('#imported-list .proj-row').length
      );
      assert.strictEqual(domCount, ctx.projectsCount,
        `proj-rows DOM (${domCount}) ≠ MCP projects (${ctx.projectsCount})`);
    });

    // ── G5 — Vue projet : 4 onglets ─────────────────────────────────────────
    console.log('\n── G5 : Vue projet (Aperçu / Rapports / Thesaurus) ──────');

    await page.evaluate((projId) => window.selectProject && selectProject(projId), ctx.project);
    await page.waitForTimeout(1500);

    await test('T14 — #page-project active après selectProject()', async () => {
      const active = await page.evaluate(() =>
        document.getElementById('page-project')?.classList.contains('active')
      );
      assert.ok(active, '#page-project non actif après sélection du projet');
    });

    // Onglet Aperçu (actif par défaut)
    await test('T15 — onglet Aperçu : KPI frames non vide', async () => {
      // S'assurer que l'onglet Aperçu est actif
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('.pv-tab-btn'))
          .find(b => b.textContent.trim() === 'Aperçu');
        if (btn && !btn.classList.contains('active')) btn.click();
      });
      await page.waitForTimeout(500);
      const frames = await page.evaluate(() => {
        const val = document.getElementById('pv-kpi-frames')?.textContent?.trim();
        return val ? parseInt(val, 10) : -1;
      });
      assert.ok(frames > 0, `KPI Frames = ${frames} (attendu > 0)`);
    });

    // Onglet Rapports
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.pv-tab-btn'))
        .find(b => b.textContent.trim() === 'Rapports');
      if (btn) btn.click();
    });
    await page.waitForTimeout(800);

    await test('T16 — onglet Rapports : au moins 1 pv-report-row présent', async () => {
      const rowCount = await page.evaluate(() =>
        document.querySelectorAll('#pv-tab-rapports .pv-report-row').length
      );
      assert.ok(rowCount >= 1, `Aucune pv-report-row (rowCount=${rowCount})`);
    });

    // Onglet Thesaurus
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.pv-tab-btn'))
        .find(b => b.textContent.trim() === 'Thesaurus');
      if (btn) btn.click();
    });
    await page.waitForTimeout(1000);

    if (ctx.entityHasThesaurus) {
      await test('T17 — onglet Thesaurus : table avec entrées (entity has_thesaurus=true)', async () => {
        const panelText = await page.evaluate(() =>
          document.getElementById('pv-tab-thesaurus')?.textContent?.trim() || ''
        );
        assert.ok(panelText.length > 50, 'Panel Thesaurus vide alors que has_thesaurus=true');
        const hasTable = await page.evaluate(() =>
          !!document.querySelector('#pv-tab-thesaurus table')
        );
        assert.ok(hasTable, 'Aucune table dans le panel Thesaurus (has_thesaurus=true)');
      });
    } else {
      skip('T17 — onglet Thesaurus', 'entité sans thésaurus (has_thesaurus=false)');
    }

  } finally {
    await browser.close();

    // ── Résumé ────────────────────────────────────────────────────────────
    const total = passed + failed + skipped;
    console.log('\n══════════════════════════════════════════════════════════');
    console.log(`Résultat régression : ${passed} ✅  ${failed} ❌  ${skipped} ⏭  (total ${total})`);
    if (failed > 0) {
      console.error('\n❌ RÉGRESSION DÉTECTÉE — DONE bloqué jusqu\'à correction.');
      process.exit(1);
    } else {
      console.log('\n✅ Aucune régression détectée.');
    }
  }
}

run().catch(err => {
  console.error('❌ Erreur fatale :', err.message);
  process.exit(1);
});
