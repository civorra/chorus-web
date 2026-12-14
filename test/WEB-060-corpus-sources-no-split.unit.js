'use strict';
// test/WEB-060-corpus-sources-no-split.unit.js — Tests unitaires WEB-060
// Usage : node test/WEB-060-corpus-sources-no-split.unit.js

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

// ── Fixtures ──────────────────────────────────────────────────────────────────
const TMP = '/tmp/chorus-test-WEB-060';
const SB  = path.join(TMP, 'sb-test');

function setup() {
  fs.mkdirSync(path.join(SB, 'corpus', 'sources', 'split'), { recursive: true });
  // Fichiers sources légitimes
  fs.writeFileSync(path.join(SB, 'corpus', 'sources', '2026-IPSASB-HB.pdf'), 'dummy');
  fs.writeFileSync(path.join(SB, 'corpus', 'sources', 'ias26.html'), 'dummy');
  // Fichier caché (doit être filtré)
  fs.writeFileSync(path.join(SB, 'corpus', 'sources', '.DS_Store'), 'dummy');
  // Sous-PDFs dans split/ (ne doivent PAS apparaître)
  fs.writeFileSync(path.join(SB, 'corpus', 'sources', 'split', '001-ipsas-1.pdf'), 'dummy');
  fs.writeFileSync(path.join(SB, 'corpus', 'sources', 'split', '002-ipsas-2.pdf'), 'dummy');
}

function teardown() {
  fs.rmSync(TMP, { recursive: true, force: true });
}

// ── Reproduire la logique de chorus_corpus_sources ────────────────────────────
function listCorpusSources(sbPath) {
  const sourcesDir = path.join(sbPath, 'corpus', 'sources');
  if (!fs.existsSync(sourcesDir)) return [];
  return fs.readdirSync(sourcesDir)
    .filter(f => {
      if (f.startsWith('.')) return false;
      try { return fs.statSync(path.join(sourcesDir, f)).isFile(); } catch { return false; }
    })
    .map(filename => ({ filename }));
}

// ── Helpers ───────────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Tests ─────────────────────────────────────────────────────────────────────
function run() {
  setup();
  console.log('\n── WEB-060 : corpus sources — exclure split/ ───────────────');

  test('T01 — split/ absent des sources retournées', () => {
    const sources = listCorpusSources(SB);
    const names = sources.map(s => s.filename);
    assert.ok(!names.includes('split'), `'split' ne doit pas apparaître, got: ${names}`);
  });

  test('T01b — aucun sous-PDF de split/ dans les sources', () => {
    const sources = listCorpusSources(SB);
    const names = sources.map(s => s.filename);
    assert.ok(!names.includes('001-ipsas-1.pdf'), 'sous-PDF split ne doit pas apparaître');
    assert.ok(!names.includes('002-ipsas-2.pdf'), 'sous-PDF split ne doit pas apparaître');
  });

  test('T01c — le PDF source original est toujours présent', () => {
    const sources = listCorpusSources(SB);
    const names = sources.map(s => s.filename);
    assert.ok(names.includes('2026-IPSASB-HB.pdf'), `PDF d'origine doit apparaître, got: ${names}`);
  });

  test('T02 — ias26.html toujours présent (sandbox sans split/)', () => {
    const sources = listCorpusSources(SB);
    const names = sources.map(s => s.filename);
    assert.ok(names.includes('ias26.html'), `ias26.html doit apparaître, got: ${names}`);
  });

  test('T03 — .DS_Store toujours filtré', () => {
    const sources = listCorpusSources(SB);
    const names = sources.map(s => s.filename);
    assert.ok(!names.includes('.DS_Store'), '.DS_Store ne doit pas apparaître');
  });

  test('T03b — exactement 2 sources retournées (pdf + html)', () => {
    const sources = listCorpusSources(SB);
    assert.strictEqual(sources.length, 2, `attendu 2 sources, got ${sources.length}: ${sources.map(s=>s.filename)}`);
  });

  // ── Résumé ────────────────────────────────────────────────────────────────
  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run();
