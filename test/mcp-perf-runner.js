/**
 * test/mcp-perf-runner.js — Runner de benchmark MCP (WEB-039 / ENG-101)
 *
 * Exécute chaque scénario 2× via Playwright (webapp terminal ECA) :
 *   1. MCP activé  — chorus-mcp container running
 *   2. MCP désactivé — chorus-mcp stoppé (fallback eca__read_file)
 *
 * Usage :
 *   node test/mcp-perf-runner.js [options]
 *
 * Options :
 *   --sandbox <id>      sandbox cible (défaut: 03-contruction-bois-HABITATION)
 *   --mcp-only          n'exécuter qu'avec MCP activé
 *   --no-mcp-only       n'exécuter qu'avec MCP désactivé
 *   --headless          lancer Playwright en headless (défaut: visible)
 *   --scenario <id>     n'exécuter qu'un scénario (S1/S2/S3/S4)
 *   --out <file>        chemin du rapport Markdown (défaut: auto-nommé)
 *
 * Prérequis :
 *   - webapp Chorus accessible sur http://localhost:3000
 *   - Docker Compose disponible (pour stop/start chorus-mcp)
 *   - sandbox '03-contruction-bois-HABITATION' présent dans SANDBOXES
 *   - chorus-check --all déjà exécuté (pour chorus-strengthen cache hit)
 */

'use strict';

const { chromium }   = require('playwright');
const fs             = require('fs');
const path           = require('path');
const { execSync }   = require('child_process');
const { SCENARIOS, SANDBOX, estimateTokensSaved, estimateFilesReadsSaved } = require('./mcp-perf-scenarios');
const { generateReport } = require('./mcp-perf-report');

// ── Config ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
};
const hasFlag = (flag) => args.includes(flag);

const WEBAPP_URL   = process.env.WEBAPP_URL || 'http://localhost:3000';
const MCP_LOG_DIR  = process.env.MCP_LOG_DIR
  || path.join(__dirname, '..', 'mcp', 'logs');
const COMPOSE_DIR  = path.join(__dirname, '..');
const SANDBOX_ID   = getArg('--sandbox', SANDBOX);
const HEADLESS     = hasFlag('--headless');
const MCP_ONLY     = hasFlag('--mcp-only');
const NO_MCP_ONLY  = hasFlag('--no-mcp-only');
const SCEN_FILTER  = getArg('--scenario', null);
const OUT_FILE     = getArg('--out', null);

const scenarios = SCEN_FILTER
  ? SCENARIOS.filter(s => s.id === SCEN_FILTER)
  : SCENARIOS;

// ── MCP log parsing ───────────────────────────────────────────────────────

function parseMcpLogsInWindow(startMs, endMs) {
  const today = new Date().toISOString().slice(0, 10);
  const logFile = path.join(MCP_LOG_DIR, `mcp-${today}.ndjson`);
  if (!fs.existsSync(logFile)) return [];

  const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
  return lines
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(e => e && e.ts && e.tool)
    .filter(e => {
      const ts = new Date(e.ts).getTime();
      return ts >= (startMs - 2000) && ts <= (endMs + 2000);
    });
}

// ── Docker helpers ────────────────────────────────────────────────────────

function dockerCmd(cmd) {
  try {
    execSync(cmd, { cwd: COMPOSE_DIR, stdio: 'pipe' });
    return true;
  } catch (err) {
    console.warn(`  ⚠️  Docker cmd failed: ${cmd}\n     ${err.message}`);
    return false;
  }
}

function stopMcp() {
  console.log('  ⏹  Arrêt de chorus-mcp...');
  const ok = dockerCmd('docker compose stop chorus-mcp');
  if (ok) {
    // Attendre que le service soit bien arrêté
    execSync('sleep 2');
    console.log('  ✅ chorus-mcp stoppé');
  }
  return ok;
}

function startMcp() {
  console.log('  ▶  Redémarrage de chorus-mcp...');
  const ok = dockerCmd('docker compose start chorus-mcp');
  if (ok) {
    execSync('sleep 3'); // laisser le temps au service de démarrer
    console.log('  ✅ chorus-mcp redémarré');
  }
  return ok;
}

// ── Terminal Playwright helpers ───────────────────────────────────────────

async function waitForWebapp(page) {
  try {
    await page.goto(WEBAPP_URL, { waitUntil: 'networkidle', timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

async function openTerminalForSandbox(page, sbId) {
  // Appel direct à openLevelTerminal — fonctionne depuis n'importe où dans la webapp
  await page.evaluate((id) => {
    // eslint-disable-next-line no-undef
    openLevelTerminal('sandbox', { sbId: id });
  }, sbId);

  // Attendre que l'input terminal soit visible et activé
  await page.waitForFunction(
    () => {
      const input = document.getElementById('lvl-term-input');
      return input && !input.disabled && !input.closest('[hidden]');
    },
    { timeout: 8000 }
  );
}

async function runCommandInTerminal(page, cmd, timeoutMs) {
  const input = page.locator('#lvl-term-input');

  // Effacer l'input et taper la commande
  await input.click();
  await input.fill(cmd);

  // Timestamp avant envoi
  const cmdStartMs = Date.now();

  // Enter → soumettre (sans Shift = soumission, avec Shift = saut de ligne)
  await page.keyboard.press('Enter');

  // Attendre que l'input soit désactivé (commande en cours)
  await page.waitForFunction(
    () => document.getElementById('lvl-term-input')?.disabled,
    { timeout: 5000 }
  );

  // Attendre la fin (input re-activé = DONE ou erreur)
  await page.waitForFunction(
    () => !document.getElementById('lvl-term-input')?.disabled,
    { timeout: timeoutMs }
  );

  const cmdEndMs = Date.now();

  // Extraire le texte de sortie (dernier bloc du terminal)
  const outputText = await page.evaluate(() => {
    const out = document.getElementById('lvl-term-output');
    return out ? out.innerText.slice(-2000) : ''; // derniers 2000 chars
  });

  return { cmdStartMs, cmdEndMs, outputText };
}

// ── Analyse qualitative du résultat ──────────────────────────────────────

function analyseOutput(outputText, scenario) {
  const hasError   = /✖|⛔|Error:|HARD STOP|ERREUR FATALE/i.test(outputText);
  const hasDone    = /✅|DONE|termine|terminé/i.test(outputText);
  const hasMcpCall = /X-Chorus-Client|chorus_/i.test(outputText);

  // Vérification spécifique par scénario
  let scenarioOk = !hasError;
  if (scenario.id === 'S2') {
    scenarioOk = /project-mcp-perf-test\.json/i.test(outputText) && !hasError;
  }

  return {
    success: scenarioOk,
    has_done_marker: hasDone,
    has_mcp_calls_in_output: hasMcpCall,
    errors_detected: hasError ? (outputText.match(/✖[^\n]*/)?.[0] || 'error') : null,
  };
}

// ── Exécution d'un scénario ───────────────────────────────────────────────

async function runScenario(page, scenario, mcpEnabled) {
  console.log(`\n  ▶ ${scenario.id}: ${scenario.name}`);
  console.log(`     Cmd : ${scenario.cmd}`);
  console.log(`     MCP : ${mcpEnabled ? '✅ activé' : '⛔ désactivé (fallback)'}`);

  // Fermer tout terminal ouvert précédemment
  const overlayHidden = await page.evaluate(() => {
    const overlay = document.getElementById('level-terminal-overlay');
    return overlay?.hidden;
  });
  if (!overlayHidden) {
    await page.evaluate(() => {
      // eslint-disable-next-line no-undef
      if (typeof levelTerminalStop === 'function') levelTerminalStop();
    });
    await page.waitForTimeout(500);
  }

  // Ouvrir le terminal sandbox
  await openTerminalForSandbox(page, SANDBOX_ID);

  let result;
  try {
    const { cmdStartMs, cmdEndMs, outputText } =
      await runCommandInTerminal(page, scenario.cmd, scenario.timeout_ms);

    // Parse les logs MCP dans la fenêtre temporelle
    const mcpCalls = mcpEnabled
      ? parseMcpLogsInWindow(cmdStartMs, cmdEndMs)
      : [];

    const quality = analyseOutput(outputText, scenario);
    const tokensSaved  = estimateTokensSaved(mcpCalls);
    const filesSaved   = estimateFilesReadsSaved(mcpCalls);

    const toolCounts = {};
    for (const c of mcpCalls) {
      toolCounts[c.tool] = (toolCounts[c.tool] || 0) + 1;
    }

    result = {
      scenario_id:        scenario.id,
      scenario_name:      scenario.name,
      mcp_enabled:        mcpEnabled,
      wall_time_ms:       cmdEndMs - cmdStartMs,
      mcp_calls:          mcpCalls,
      mcp_tools_count:    mcpCalls.length,
      mcp_total_ms:       mcpCalls.reduce((s, c) => s + (c.duration_ms || 0), 0),
      mcp_tools_used:     Object.keys(toolCounts),
      mcp_tool_counts:    toolCounts,
      tokens_saved_est:   tokensSaved,
      files_reads_saved:  filesSaved,
      quality,
      error:              quality.errors_detected,
    };

    const status = result.quality.success ? '✅' : '⚠️ ';
    console.log(`     ${status} ${(result.wall_time_ms / 1000).toFixed(1)}s` +
      (mcpEnabled ? ` · ${result.mcp_tools_count} appels MCP` +
                    ` · ~${result.tokens_saved_est.toLocaleString()} tokens économisés` : ''));

    // Cleanup scénario si nécessaire
    if (scenario.cleanup) scenario.cleanup(SANDBOX_ID);

  } catch (err) {
    console.error(`     ❌ Erreur: ${err.message}`);
    result = {
      scenario_id: scenario.id,
      scenario_name: scenario.name,
      mcp_enabled: mcpEnabled,
      wall_time_ms: null,
      mcp_calls: [],
      mcp_tools_count: 0,
      error: err.message,
      quality: { success: false },
    };
  }

  return result;
}

// ── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  chorus-mcp Performance Suite — WEB-039 / ENG-101');
  console.log(`  Sandbox : ${SANDBOX_ID}`);
  console.log(`  Webapp  : ${WEBAPP_URL}`);
  console.log('═══════════════════════════════════════════════════════════');

  // ── Vérification webapp ────────────────────────────────────────────────
  const browser = await chromium.launch({ headless: HEADLESS, slowMo: HEADLESS ? 0 : 50 });
  const page    = await browser.newPage();
  page.setDefaultTimeout(15000);

  const accessible = await waitForWebapp(page);
  if (!accessible) {
    console.error('⚠️  Webapp inaccessible — vérifier que Docker est démarré');
    console.error(`   docker compose up -d  (depuis ${COMPOSE_DIR})`);
    await browser.close();
    process.exit(1);
  }
  console.log('✅ Webapp accessible\n');

  const allResults = [];

  // ── Run 1 : MCP activé ────────────────────────────────────────────────
  if (!NO_MCP_ONLY) {
    console.log('═══ Exécution 1/2 — MCP ACTIVÉ ═══════════════════════════');
    for (const scenario of scenarios) {
      const result = await runScenario(page, scenario, true);
      allResults.push(result);
    }
  }

  // ── Désactivation MCP ────────────────────────────────────────────────
  if (!MCP_ONLY && !NO_MCP_ONLY) {
    console.log('\n─── Basculement MCP ────────────────────────────────────────');
    stopMcp();
  }

  // ── Run 2 : MCP désactivé ────────────────────────────────────────────
  if (!MCP_ONLY) {
    console.log('\n═══ Exécution 2/2 — MCP DÉSACTIVÉ (fallback) ══════════════');
    for (const scenario of scenarios) {
      const result = await runScenario(page, scenario, false);
      allResults.push(result);
    }
  }

  // ── Réactivation MCP ────────────────────────────────────────────────
  if (!MCP_ONLY && !NO_MCP_ONLY) {
    console.log('\n─── Réactivation MCP ───────────────────────────────────────');
    startMcp();
  }

  await browser.close();

  // ── Génération du rapport ────────────────────────────────────────────
  console.log('\n═══ Génération du rapport ══════════════════════════════════');
  const report = generateReport(allResults, { scenarios, sandboxId: SANDBOX_ID });

  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportPath = OUT_FILE || path.join(__dirname, `mcp-perf-results-${ts}.md`);
  fs.writeFileSync(reportPath, report);
  console.log(`✅ Rapport : ${reportPath}`);

  // Affichage résumé
  if (allResults.some(r => r.mcp_enabled) && allResults.some(r => !r.mcp_enabled)) {
    console.log('\n─── Résumé rapide ──────────────────────────────────────────');
    for (const scenario of scenarios) {
      const withMcp   = allResults.find(r => r.scenario_id === scenario.id && r.mcp_enabled);
      const withoutMcp = allResults.find(r => r.scenario_id === scenario.id && !r.mcp_enabled);
      if (!withMcp?.wall_time_ms || !withoutMcp?.wall_time_ms) continue;
      const gain = ((withoutMcp.wall_time_ms - withMcp.wall_time_ms) / withoutMcp.wall_time_ms * 100);
      console.log(`  ${scenario.id} ${scenario.name.padEnd(30)}` +
        ` MCP:${(withMcp.wall_time_ms/1000).toFixed(1)}s` +
        ` NoMCP:${(withoutMcp.wall_time_ms/1000).toFixed(1)}s` +
        ` Gain:${gain >= 0 ? '+' : ''}${gain.toFixed(1)}%`);
    }
  }
}

main().catch(err => {
  console.error('❌ Erreur fatale :', err.message);
  process.exit(1);
});
