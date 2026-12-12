/**
 * test/mcp-write-runner.js — Runner Playwright WEB-040
 *
 * Valide les 4 tools MCP écriture métadonnées en passant par le terminal
 * ECA de la webapp Chorus (http://localhost:3000) — même pattern que
 * mcp-perf-runner.js (WEB-039).
 *
 * Chaque scénario :
 *   1. Prend un snapshot disque avant l'exécution
 *   2. Ouvre le terminal ECA de la webapp
 *   3. Exécute la commande et attend le DONE
 *   4. Parse les logs MCP dans la fenêtre temporelle
 *   5. Vérifie que les tools write attendus ont été appelés
 *   6. Vérifie les modifications disque effectives
 *
 * Usage :
 *   node test/mcp-write-runner.js [options]
 *
 * Options :
 *   --scenario <id>   n'exécuter qu'un scénario : W1, W2 ou W3
 *   --sandbox <id>    sandbox cible (défaut: 03-contruction-bois-HABITATION)
 *   --headless        lancer Playwright en headless (défaut: visible)
 *   --out <file>      chemin du rapport Markdown (défaut: auto-nommé)
 *
 * Prérequis :
 *   - Webapp Chorus accessible sur http://localhost:3000
 *   - Container chorus-mcp actif sur http://localhost:3002
 *   - Sandbox 03-contruction-bois-HABITATION présent dans SANDBOXES
 *   - chorus-audit-rules --fix doit trouver des MISSING-MOTIF (W1 : 30 règles)
 */

'use strict';

const { chromium } = require('playwright');
const fs           = require('fs');
const path         = require('path');
const { SCENARIOS, SANDBOX } = require('./mcp-write-scenarios');

// ── Config ────────────────────────────────────────────────────────────────

const args      = process.argv.slice(2);
const getArg    = (flag, def) => { const i = args.indexOf(flag); return i !== -1 && args[i+1] ? args[i+1] : def; };
const hasFlag   = (f) => args.includes(f);

const WEBAPP_URL  = process.env.WEBAPP_URL || 'http://localhost:3000';
const MCP_LOG_DIR = process.env.MCP_LOG_DIR || path.join(__dirname, '..', 'mcp', 'logs');
const SANDBOX_ID  = getArg('--sandbox', SANDBOX);
const HEADLESS    = hasFlag('--headless');
const SCEN_FILTER = getArg('--scenario', null);
const OUT_FILE    = getArg('--out', null);

const scenarios = SCEN_FILTER ? SCENARIOS.filter(s => s.id === SCEN_FILTER) : SCENARIOS;

// ── MCP log parsing ───────────────────────────────────────────────────────

function parseMcpWriteLogsInWindow(startMs, endMs) {
  const today   = new Date().toISOString().slice(0, 10);
  const logFile = path.join(MCP_LOG_DIR, `mcp-${today}.ndjson`);
  if (!fs.existsSync(logFile)) return [];

  return fs.readFileSync(logFile, 'utf8').split('\n')
    .filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(e => e && e.ts && e.tool)
    .filter(e => {
      const ts = new Date(e.ts).getTime();
      return ts >= (startMs - 2000) && ts <= (endMs + 5000);
    });
}

/** Ne retenir que les 4 tools écriture WEB-040. */
const WRITE_TOOLS = new Set([
  'chorus_rule_trace_add',
  'chorus_non_conformity_motif_add',
  'chorus_audit_block_write',
  'chorus_readme_counters_update',
]);

function filterWriteCalls(calls) {
  return calls.filter(c => WRITE_TOOLS.has(c.tool));
}

// ── Playwright helpers ────────────────────────────────────────────────────

async function openTerminalForSandbox(page, sbId) {
  console.log('  [TERM] openLevelTerminal...');
  await page.evaluate((id) => {
    openLevelTerminal('sandbox', { sbId: id });
  }, sbId);

  console.log('  [TERM] wait input active...');
  await page.waitForFunction(
    () => {
      const input = document.getElementById('lvl-term-input');
      return input && !input.disabled && !input.closest('[hidden]');
    },
    { timeout: 30_000 }
  );
  console.log('  [TERM] input active ✅');

  console.log('  [TERM] wait ECA context...');
  await page.waitForFunction(
    () => {
      const out = document.getElementById('level-terminal-overlay');
      const text = out?.innerText || '';
      return text.includes('[ECA]') || text.includes('Exemples');
    },
    { timeout: 60_000 }
  );
  console.log('  [TERM] ECA context loaded ✅');
}

async function runCommandInTerminal(page, cmd, timeoutMs) {
  console.log('  [CMD] waitFor visible...');
  const input = page.locator('#lvl-term-input');
  await input.waitFor({ state: 'visible', timeout: 30_000 });
  console.log('  [CMD] visible ✅, click+fill...');
  await input.click();
  await input.fill(cmd);
  // Courte pause pour que le fill soit bien pris en compte
  await page.waitForTimeout(300);

  const startMs = Date.now();
  // Soumettre via l'élément input pour Brave
  await input.press('Enter');

  // Stratégie robuste : attendre que la session se termine (input re-enabled)
  // en gérant le cas où la commande est TRÈS rapide (avant ou après le submit).
  //
  // Phase 1 : laisser ECA démarrer (500ms)
  await page.waitForTimeout(500);

  // Phase 2 : attendre le retour de l'input actif = session terminée
  // Playwright 1.x : le 2e arg de waitForFunction est l'arg pageFunction,
  // pas les options — utiliser page.setDefaultTimeout pour le timeout long.
  console.log(`  [CMD] waitForFunction completion (timeoutMs=${timeoutMs})...`);
  page.setDefaultTimeout(timeoutMs);
  await page.waitForFunction(() => {
    const el = document.getElementById('lvl-term-input');
    return el && !el.disabled;
  });
  page.setDefaultTimeout(30_000);
  console.log('  [CMD] completion ✅');

  const endMs = Date.now();

  const outputText = await page.evaluate(() => {
    const out = document.getElementById('lvl-term-output');
    return out ? out.innerText.slice(-3000) : '';
  });

  return { startMs, endMs, outputText };
}

async function closeTerminalIfOpen(page) {
  const isOpen = await page.evaluate(() => {
    const overlay = document.getElementById('level-terminal-overlay');
    return overlay && !overlay.hidden;
  });
  if (isOpen) {
    await page.evaluate(() => {
      if (typeof levelTerminalStop === 'function') levelTerminalStop();
    });
    await page.waitForTimeout(500);
  }
}

// ── Exécution d'un scénario ───────────────────────────────────────────────

async function runScenario(page, scenario) {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`  ${scenario.id} — ${scenario.name}`);
  console.log(`  Cmd : ${scenario.cmd}`);

  await closeTerminalIfOpen(page);

  // Snapshot pre-exécution
  const pre = scenario.pre_snapshot ? scenario.pre_snapshot() : {};
  console.log(`  Pre-snapshot : ${JSON.stringify(pre)}`);

  await openTerminalForSandbox(page, SANDBOX_ID);

  let result;
  try {
    const { startMs, endMs, outputText } =
      await runCommandInTerminal(page, scenario.cmd, scenario.timeout_ms);

    const wallTime = endMs - startMs;

    // Parse logs MCP — tous les appels dans la fenêtre
    const allCalls   = parseMcpWriteLogsInWindow(startMs, endMs);
    const writeCalls = filterWriteCalls(allCalls);

    // Comptage par tool
    const toolCounts = {};
    for (const c of writeCalls) {
      toolCounts[c.tool] = (toolCounts[c.tool] || 0) + 1;
    }

    // Résultats MCP (ok / skipped)
    const updated = writeCalls.filter(c => {
      try { return JSON.parse(c.result || '{}').updated !== false; } catch { return true; }
    }).length;
    const skipped = writeCalls.filter(c => {
      try { return JSON.parse(c.result || '{}').skipped_reason === 'already_present'; } catch { return false; }
    }).length;

    // Vérification disque
    const diskCheck = scenario.verify_disk ? scenario.verify_disk(pre) : { ok: true, detail: 'n/a' };

    // Détection erreur terminale
    const hasError = /✖|⛔|Error:|HARD STOP|ERREUR FATALE/i.test(outputText);

    // Assertion : tools write attendus appelés ≥ min_write_calls
    const writeToolsOk = (scenario.expected_write_tools || []).every(t =>
      (toolCounts[t] || 0) >= 1
    ) && writeCalls.length >= (scenario.min_write_calls || 0);

    // Assertion : tools READ attendus appelés (W1)
    const readToolCounts = {};
    const readCalls = allCalls.filter(c => !WRITE_TOOLS.has(c.tool));
    for (const c of readCalls) readToolCounts[c.tool] = (readToolCounts[c.tool] || 0) + 1;
    const readToolsOk = (scenario.expected_read_tools || []).every(t =>
      (readToolCounts[t] || 0) >= 1
    ) && readCalls.length >= (scenario.min_read_calls || 0);

    const success = !hasError && writeToolsOk && readToolsOk && diskCheck.ok;

    result = {
      scenario_id:        scenario.id,
      scenario_name:      scenario.name,
      cmd:                scenario.cmd,
      success,
      wall_time_ms:       wallTime,
      write_calls_total:  writeCalls.length,
      write_calls_updated: updated,
      write_calls_skipped: skipped,
      write_tool_counts:  toolCounts,
      read_calls_total:   readCalls.length,
      read_tool_counts:   readToolCounts,
      has_terminal_error: hasError,
      write_tools_ok:     writeToolsOk,
      read_tools_ok:      readToolsOk,
      disk_check:         diskCheck,
      error:              hasError ? (outputText.match(/[✖⛔][^\n]*/)?.[0] || 'error') : null,
    };

    const icon = success ? '✅' : '❌';
    console.log(`  ${icon} ${(wallTime / 1000).toFixed(1)}s` +
      ` · ${writeCalls.length} appels write MCP` +
      ` (${updated} updated, ${skipped} skipped)`);
    console.log(`  Disk: ${diskCheck.detail}`);
    if (!writeToolsOk) {
      console.warn(`  ⚠️  Tools write attendus non appelés : ${scenario.expected_write_tools?.join(', ')}`);
      console.warn(`       Appelés : ${Object.keys(toolCounts).join(', ') || '(aucun)'}`);
    }
    if (hasError) {
      console.error(`  ⛔ Erreur terminal : ${result.error}`);
    }

  } catch (err) {
    console.error(`  ❌ Erreur Playwright : ${err.message}`);
    result = {
      scenario_id: scenario.id,
      scenario_name: scenario.name,
      success: false,
      wall_time_ms: null,
      write_calls_total: 0,
      error: err.message,
      disk_check: { ok: false, detail: 'non vérifié (erreur runner)' },
    };
  }

  // Cleanup optionnel
  if (scenario.cleanup) scenario.cleanup(SANDBOX_ID);

  return result;
}

// ── Génération du rapport Markdown ───────────────────────────────────────

function generateReport(results) {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const passed = results.filter(r => r.success).length;
  const total  = results.length;

  const lines = [
    `# Rapport validation WEB-040 — MCP write tools`,
    ``,
    `**Date :** ${now}  `,
    `**Sandbox :** ${SANDBOX_ID}  `,
    `**Résultat :** ${passed}/${total} scénarios ✅`,
    ``,
    `## Résultats par scénario`,
    ``,
    `| # | Scénario | Statut | Durée | Appels write | Updated | Skipped | Disque |`,
    `|---|---|---|---|---|---|---|---|`,
  ];

  for (const r of results) {
    lines.push(
      `| ${r.scenario_id} | ${r.scenario_name} ` +
      `| ${r.success ? '✅' : '❌'} ` +
      `| ${r.wall_time_ms ? (r.wall_time_ms/1000).toFixed(1)+'s' : 'n/a'} ` +
      `| ${r.write_calls_total ?? 0} ` +
      `| ${r.write_calls_updated ?? 0} ` +
      `| ${r.write_calls_skipped ?? 0} ` +
      `| ${r.disk_check?.ok ? '✅' : '❌'} |`
    );
  }

  lines.push('', '## Détail par scénario', '');

  for (const r of results) {
    lines.push(`### ${r.scenario_id} — ${r.scenario_name}`);
    lines.push('');
    lines.push(`- **Statut :** ${r.success ? '✅ succès' : '❌ échec'}`);
    if (r.wall_time_ms) lines.push(`- **Durée :** ${(r.wall_time_ms/1000).toFixed(1)}s`);
    if (r.write_tool_counts && Object.keys(r.write_tool_counts).length > 0) {
      lines.push(`- **Tools write appelés :**`);
      for (const [t, n] of Object.entries(r.write_tool_counts)) {
        lines.push(`  - \`${t}\` × ${n}`);
      }
    }
    lines.push(`- **Vérification disque :** ${r.disk_check?.detail || 'n/a'}`);
    if (r.error) lines.push(`- **Erreur :** ${r.error}`);
    lines.push('');
  }

  return lines.join('\n');
}

// ── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  chorus-mcp Write Tools Validation — WEB-040');
  console.log(`  Sandbox : ${SANDBOX_ID}`);
  console.log(`  Webapp  : ${WEBAPP_URL}`);
  console.log(`  Scénarios : ${scenarios.map(s => s.id).join(', ')}`);
  console.log('═══════════════════════════════════════════════════════════');

  // Vérification préalable MCP /health
  try {
    const http = require('http');
    await new Promise((resolve, reject) => {
      http.get('http://localhost:3002/health', res => {
        let data = '';
        res.on('data', d => { data += d; });
        res.on('end', () => {
          const json = JSON.parse(data);
          const writeTools = ['chorus_rule_trace_add', 'chorus_non_conformity_motif_add',
                              'chorus_audit_block_write', 'chorus_readme_counters_update'];
          const missing = writeTools.filter(t => !json.tools?.includes(t));
          if (missing.length > 0) {
            reject(new Error(`⛔ Tools WEB-040 absents du MCP /health : ${missing.join(', ')}`));
          } else {
            console.log(`✅ MCP /health : ${json.tools.length} tools dont les 4 tools write WEB-040`);
            resolve();
          }
        });
      }).on('error', reject);
    });
  } catch (err) {
    console.error(`❌ MCP inaccessible : ${err.message}`);
    process.exit(1);
  }

  // Résolution du binaire Chromium — ordre de priorité :
  //   1. Variable d'environnement explicite
  //   2. Brave snap (Chromium-based, compatible Playwright)
  //   3. Playwright Chromium (si installé via npx playwright install)
  //   4. Chromium système (fallback, peut échouer avec snap GPU wrapper)
  const chromiumExec = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    || (() => {
      const { execSync } = require('child_process');
      const candidates = [
        '/snap/brave/current/opt/brave.com/brave/brave',   // Brave snap ✅
        '/snap/chromium/current/usr/lib/chromium-browser/chromium-browser',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
      ];
      for (const c of candidates) {
        try { execSync(`test -x "${c}"`, { stdio: 'pipe' }); return c; } catch {}
      }
      return undefined; // Playwright bundle Chromium
    })();

  const launchOpts = {
    headless: HEADLESS,
    slowMo: HEADLESS ? 0 : 50,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  };
  if (chromiumExec) {
    launchOpts.executablePath = chromiumExec;
    console.log(`  Chromium : ${chromiumExec}`);
  }
  const browser = await chromium.launch(launchOpts);
  const page    = await browser.newPage();
  page.setDefaultTimeout(30_000);

  // Ouvrir la webapp
  try {
    await page.goto(WEBAPP_URL, { waitUntil: 'networkidle', timeout: 15_000 });
    console.log('✅ Webapp accessible\n');
  } catch {
    console.error('❌ Webapp inaccessible — vérifier docker compose up -d');
    await browser.close();
    process.exit(1);
  }

  const results = [];
  for (const scenario of scenarios) {
    const result = await runScenario(page, scenario);
    results.push(result);
  }

  await browser.close();

  // Résumé console
  console.log('\n' + '═'.repeat(60));
  const passed = results.filter(r => r.success).length;
  console.log(`  Résultat final : ${passed}/${results.length} scénarios ✅`);
  if (passed < results.length) {
    console.error(`  ❌ ${results.length - passed} scénario(s) en échec`);
  }

  // Rapport Markdown
  const report  = generateReport(results);
  const ts      = new Date().toISOString().slice(0, 10);
  const outPath = OUT_FILE || path.join(__dirname, `mcp-write-results-${ts}.md`);
  fs.writeFileSync(outPath, report);
  console.log(`\n  📄 Rapport : ${outPath}`);

  if (passed < results.length) process.exit(1);
}

main().catch(err => {
  console.error('❌ Erreur fatale :', err.message);
  process.exit(1);
});
