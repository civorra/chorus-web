#!/usr/bin/env node
// feed-conductor.js — Orchestre le chorus-feed --unattended de bout en bout.
// Surveille le checkpoint + la webapp, clique ▶ Feed à chaque passe, gère les ⚠️ bloqué.
// Usage : node feed-conductor.js
'use strict';

const fs      = require('fs');
const path    = require('path');
const http    = require('http');
const { chromium } = require('playwright');

const SANDBOX    = '02-construction-en-inter-frames-relations';
const SANDBOXES  = process.env.SANDBOXES || '/home/civ/Chorus/sandboxes/current';
const STATE_FILE = path.join(SANDBOXES, SANDBOX, '.chorus-unattended-state.json');
const RULES_DIR  = path.join(SANDBOXES, SANDBOX, 'rules');
const BRAVE      = '/snap/brave/current/opt/brave.com/brave/brave';
const WEBAPP     = process.env.WEBAPP_URL || 'http://localhost:3000';

const POLL_MS    = 15_000;   // vérification état toutes les 15s
const MAX_WAIT_IDLE_MS = 300_000; // 5 min sans changement → alerte

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return null; }
}

function countYaml() {
  try { return fs.readdirSync(RULES_DIR, { recursive: true }).filter(f => f.endsWith('.yml')).length; }
  catch { return 0; }
}

function ts() { return new Date().toISOString().slice(11,19); }
function log(...a) { console.log(`[${ts()}]`, ...a); }

async function run() {
  const browser = await chromium.launch({ executablePath: BRAVE, headless: true, args: ['--no-sandbox'] });
  const page    = await browser.newPage();
  await page.goto(WEBAPP, { waitUntil: 'networkidle' });

  // Naviguer vers sandbox 02
  await page.getByRole('button', { name: new RegExp(SANDBOX.slice(0,20)) }).first().click();
  await page.waitForTimeout(2000);

  log('🚀 Conductor démarré — surveillance en cours...');

  let lastYamlCount = countYaml();
  let lastStatus    = null;
  let lastChange    = Date.now();
  let pass          = 0;
  let done          = false;

  while (!done) {
    await page.waitForTimeout(POLL_MS);

    const state     = readState();
    const yamlCount = countYaml();
    const status    = state?.status ?? 'unknown';
    const passes    = state?.passes_done ?? 0;
    const cov       = state?.coverage_pct ?? 0;
    const defC      = state?.deferred_c ?? 0;
    const intTotal  = state?.families_integrated_total ?? 0;
    const converged = state?.converged ?? false;

    if (yamlCount !== lastYamlCount) {
      log(`📄 YAML : ${lastYamlCount} → ${yamlCount} règles`);
      lastYamlCount = yamlCount;
      lastChange    = Date.now();
    }

    if (status !== lastStatus) {
      log(`🔄 Status : ${lastStatus} → ${status} | passes=${passes}/${state?.max_passes} cov=${cov}% int=${intTotal} def=${defC}`);
      lastStatus = status;
      lastChange = Date.now();
    }

    // ── Convergence ───────────────────────────────────────────────────────────
    if (converged || status === 'converged') {
      log(`✅ CONVERGENCE ATTEINTE — passes=${passes} cov=${cov}% rules=${yamlCount}`);
      done = true; break;
    }

    if (status === 'stopped_max_passes') {
      log(`⚠️  stopped_max_passes — cov=${cov}% def=${defC} — pas de convergence automatique.`);
      done = true; break;
    }

    // ── Chercher le bouton ▶ Feed ou ⚠️ bloqué ──────────────────────────────
    try {
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForTimeout(1500);

      // Re-sélectionner le sandbox après reload
      const sbBtn = page.getByRole('button', { name: new RegExp(SANDBOX.slice(0,20)) }).first();
      if (await sbBtn.isVisible()) await sbBtn.click();
      await page.waitForTimeout(1500);

      // Bouton ▶ Feed (N/4) → nouvelle passe
      const feedBtn = page.getByRole('button', { name: /▶ Feed \(\d+\/\d+\)/ });
      if (await feedBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        const label = await feedBtn.textContent();
        log(`▶ Clic "${label.trim()}" — lancement passe sur corpus 002`);
        await feedBtn.click();
        pass++;
        lastChange = Date.now();
        await page.waitForTimeout(3000);

        // Réduire le terminal s'il s'ouvre
        const reduireBtn = page.getByRole('button', { name: /Réduire/ });
        if (await reduireBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          await reduireBtn.click();
          log('➖ Terminal réduit');
        }
        continue;
      }

      // Bouton ⚠️ bloqué → rechargement + retry
      const bloquéBtn = page.getByRole('button', { name: /Feed bloqué/ });
      if (await bloquéBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        log('⚠️  Bouton "bloqué" détecté — attente 20s puis vérification état réel...');
        await page.waitForTimeout(20000);
        const freshState = readState();
        if (freshState?.status === 'running') {
          log('ℹ️  Faux positif P-01 — ECA tourne encore côté serveur. Attente...');
        } else if (freshState?.status === 'waiting') {
          // Clicker le bouton bloqué qui re-lance le feed depuis le checkpoint
          log('▶ Clic "⚠️ bloqué" pour relancer depuis le checkpoint...');
          await bloquéBtn.click();
          lastChange = Date.now();
          await page.waitForTimeout(5000);
        }
        continue;
      }

      // ⏳ Feed en cours → rien à faire
      const enCoursBtn = page.getByRole('button', { name: /Feed en cours/ });
      if (await enCoursBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        process.stdout.write('.');
        continue;
      }

      // Confirmer → Feed (ne devrait plus apparaître mais au cas où)
      const confirmBtn = page.getByRole('button', { name: /Confirmer → Feed/ });
      if (await confirmBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        log('✅ Clic "Confirmer → Feed"');
        await confirmBtn.click();
        lastChange = Date.now();
        await page.waitForTimeout(5000);
        continue;
      }

    } catch (e) {
      log(`⚠️  Playwright err: ${e.message.slice(0,80)}`);
    }

    // Idle trop long ?
    if (Date.now() - lastChange > MAX_WAIT_IDLE_MS) {
      log(`⏰ ALERTE : aucun changement depuis ${MAX_WAIT_IDLE_MS/60000} min — vérifier manuellement.`);
      lastChange = Date.now(); // reset pour ne pas spammer
    }
  }

  await browser.close();
  log('🏁 Conductor terminé.');

  // Rapport final
  const final = readState();
  const rules = countYaml();
  console.log('\n══════════════════════════════════════════════');
  console.log(`Sandbox  : ${SANDBOX}`);
  console.log(`Status   : ${final?.status ?? 'unknown'}`);
  console.log(`Passes   : ${final?.passes_done ?? '?'}/${final?.max_passes ?? '?'}`);
  console.log(`Coverage : ${final?.coverage_pct ?? '?'}%`);
  console.log(`Intégré  : ${final?.families_integrated_total ?? '?'} familles`);
  console.log(`Deferred : ${final?.deferred_c ?? '?'} Deferred-C`);
  console.log(`YAML     : ${rules} règles`);
  console.log('══════════════════════════════════════════════');
}

run().catch(e => { console.error('❌ Fatal:', e.message); process.exit(1); });
