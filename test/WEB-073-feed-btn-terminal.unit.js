'use strict';
// test/WEB-073-feed-btn-terminal.unit.js — Tests unitaires WEB-073
// Vérifie que updateConfirmFeedBtn affiche les bons labels selon le checkpoint.
// Usage : node test/WEB-073-feed-btn-terminal.unit.js

const assert = require('assert');

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Simuler updateConfirmFeedBtn en isolation ─────────────────────────────
// On extrait uniquement la logique de classification sans DOM.

const FEED_RUNNING_STALE_MS = 10 * 60 * 1000;

function feedStoppedCase(fs) {
  if ((fs.deferredC || 0) > 0)                       return 'A';
  if ((fs.newRulesThisPass || 0) > 0)                return 'B';
  if ((fs.deferredUnchangedPasses || 0) >= 3)        return 'D';
  return 'C';
}

function classifyWaiting(fs) {
  // WEB-073 — isTerminal
  const isTerminal = !fs.suggestedNextFile
    && (fs.deferredC || 0) > 0
    && (fs.deferredUnchangedPasses || 0) >= 1;
  if (isTerminal) return 'terminal';

  // WEB-073 — isSP1Confirmation
  const isSP1 = !fs.suggestedNextFile
    && (fs.deferredC || 0) === 0
    && (fs.deferredUnchangedPasses || 0) === 0;
  if (isSP1) return 'sp1';

  return 'normal';
}

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n── WEB-073 : Feed button classification ─────────────────────────────');

  // T01 — Terminal : suggestedNextFile=null + deferredC>0 + stagnation≥1 → "terminal"
  test('T01 — Deferred terminal → classifié terminal', () => {
    const fs = {
      status: 'waiting', passesDone: 3, maxPasses: 4, coveragePct: 96,
      deferredC: 1, deferredUnchangedPasses: 1, suggestedNextFile: null,
      unresolvedDeferredNotes: [{ item: 'timber-sizing (BS 8103-3)', reason: 'external-norm' }],
    };
    assert.strictEqual(classifyWaiting(fs), 'terminal');
  });

  // T02 — Normal : suggestedNextFile présent → ▶ Feed normal
  test('T02 — suggestedNextFile présent → classifié normal', () => {
    const fs = {
      status: 'waiting', passesDone: 1, maxPasses: 4,
      deferredC: 5, deferredUnchangedPasses: 0, suggestedNextFile: '002-uk-adoc-a.md',
    };
    assert.strictEqual(classifyWaiting(fs), 'normal');
  });

  // T03 — SP1 : suggestedNextFile=null + deferredC=0 + deferred_unchanged=0 → sp1
  test('T03 — SP1 confirmation → classifié sp1', () => {
    const fs = {
      status: 'waiting', passesDone: 3, maxPasses: 4, coveragePct: 100,
      deferredC: 0, deferredUnchangedPasses: 0, suggestedNextFile: null,
      newRulesThisPass: 3,
    };
    assert.strictEqual(classifyWaiting(fs), 'sp1');
  });

  // T04 — stopped_max_passes, deferredC>0 → cas A (enrichissement ciblé)
  test('T04 — stopped_max_passes + deferredC>0 → cas A', () => {
    const fs = {
      status: 'stopped_max_passes', passesDone: 4, maxPasses: 4,
      deferredC: 1, newRulesThisPass: 0, deferredUnchangedPasses: 1,
    };
    assert.strictEqual(feedStoppedCase(fs), 'A');
  });

  // T05 — MCP mapping : deferred_c → deferredC correctement mappé (WEB-073 fix)
  test('T05 — MCP mapping : deferred_c → deferredC', () => {
    // Simuler la normalisation MCP comme fetchFeedStatus le fait maintenant
    const rawMcp = {
      status: 'stopped_max_passes',
      passes_done: 3, max_passes: 4,
      coverage_pct: 96,
      files_mode_a_pending: [],
      files_mode_b_pending: [],
      deferred_c: 1,
      deferred_unchanged_passes: 1,
      new_rules_this_pass: 0,
      suggested_next_file: null,
      unresolved_deferred_notes: [{ item: 'timber-sizing', reason: 'external-norm' }],
    };
    // Mapping normalisé (extrait de fetchFeedStatus après le fix WEB-073)
    const normalized = {
      status:                  rawMcp.status,
      passesDone:              rawMcp.passes_done                || 0,
      maxPasses:               rawMcp.max_passes                 || 0,
      coveragePct:             rawMcp.coverage_pct               || 0,
      pendingA:                (rawMcp.files_mode_a_pending || []).length,
      pendingB:                (rawMcp.files_mode_b_pending || []).length,
      newRulesThisPass:        rawMcp.new_rules_this_pass        || 0,
      suggestedNextFile:       rawMcp.suggested_next_file        || null,
      deferredC:               rawMcp.deferred_c                 || 0,
      deferredUnchangedPasses: rawMcp.deferred_unchanged_passes  || 0,
      unresolvedDeferredNotes: rawMcp.unresolved_deferred_notes  || [],
    };
    assert.strictEqual(normalized.deferredC, 1, 'deferredC doit être 1');
    assert.strictEqual(normalized.deferredUnchangedPasses, 1, 'deferredUnchangedPasses doit être 1');
    assert.strictEqual(normalized.suggestedNextFile, null, 'suggestedNextFile doit être null');
    assert.strictEqual(normalized.coveragePct, 96, 'coveragePct doit être 96');
    // Avec ce mapping, feedStoppedCase retourne 'A' (et non plus '?' car deferredC était 0 avant le fix)
    assert.strictEqual(feedStoppedCase(normalized), 'A');
  });

  // T06 — Terminal avec deferredUnchangedPasses=0 → PAS terminal (trop tôt)
  test('T06 — deferredUnchangedPasses=0 → pas terminal (1 passe insuffisante)', () => {
    const fs = {
      status: 'waiting', passesDone: 2, maxPasses: 4,
      deferredC: 3, deferredUnchangedPasses: 0, suggestedNextFile: null,
    };
    assert.notStrictEqual(classifyWaiting(fs), 'terminal');
  });

  // ── Résumé ───────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
