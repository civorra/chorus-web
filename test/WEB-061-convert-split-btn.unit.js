'use strict';
// test/WEB-061-convert-split-btn.unit.js — Tests unitaires WEB-061
// Usage : node test/WEB-061-convert-split-btn.unit.js
const fs     = require('fs');
const path   = require('path');
const assert = require('assert');
const http   = require('http');

// ── Fixtures ──────────────────────────────────────────────────────────────
const TMP     = '/tmp/chorus-test-WEB-061';
const SB_ID   = 'sb-test-061';
const SB_PATH = path.join(TMP, SB_ID);
const SRC_DIR = path.join(SB_PATH, 'corpus', 'sources');
const SPL_DIR = path.join(SRC_DIR, 'split');

function setup() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(SRC_DIR, { recursive: true });
  // Source PDF dans corpus/sources/
  fs.writeFileSync(path.join(SRC_DIR, '2026-ipsasb-hb.pdf'), 'fake-pdf');
  // 51 sous-PDFs dans split/
  fs.mkdirSync(SPL_DIR, { recursive: true });
  for (let i = 1; i <= 51; i++) {
    fs.writeFileSync(path.join(SPL_DIR, `${String(i).padStart(3,'0')}-section-${i}.pdf`), 'fake');
  }
}
function teardown() { fs.rmSync(TMP, { recursive: true, force: true }); }

// ── Import helpers via router ─────────────────────────────────────────────
process.env.SANDBOXES = TMP;
const scanRouter = require('../server/routes/scan');
const computeSplitCount  = scanRouter.computeSplitCount;
const readSplitConverted = scanRouter.readSplitConverted;

// ── Helpers de test ───────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
async function testAsync(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Express + supertest-like helper ──────────────────────────────────────
const express = require('express');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', scanRouter);
  return app;
}

function getJson(app, url) {
  return new Promise((resolve, reject) => {
    const srv = app.listen(0, () => {
      const port = srv.address().port;
      http.get(`http://localhost:${port}${url}`, res => {
        let body = '';
        res.on('data', d => body += d);
        res.on('end', () => {
          srv.close();
          try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
          catch (e) { reject(e); }
        });
      }).on('error', err => { srv.close(); reject(err); });
    });
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  setup();
  console.log('\n── WEB-061 : Bouton ⚡ Convertir le split ───────────────────');

  // T01 — computeSplitCount : répertoire split/ avec 51 .pdf → 51
  test('T01 — computeSplitCount() split/ avec 51 PDFs → 51', () => {
    const count = computeSplitCount(SRC_DIR, '2026-ipsasb-hb.pdf');
    assert.strictEqual(count, 51, `Attendu 51, obtenu ${count}`);
  });

  // T02 — computeSplitCount : sans split/ → 0
  test('T02 — computeSplitCount() sans split/ → 0', () => {
    const count = computeSplitCount(path.join(TMP, 'other-sb', 'corpus', 'sources'), 'test.pdf');
    assert.strictEqual(count, 0, `Attendu 0, obtenu ${count}`);
  });

  // T03 — readSplitConverted : state file avec 5 sections done → 5
  test('T03 — readSplitConverted() state file (5 done) → 5', () => {
    const slug = '2026-ipsasb-hb';
    const stateFile = path.join(SB_PATH, `.chorus-split-state-${slug}.json`);
    const state = {
      source_pdf: 'corpus/sources/2026-ipsasb-hb.pdf',
      split_dir: 'corpus/sources/split',
      created: '2026-12-14',
      sections: [
        ...Array.from({ length: 5 },  (_, i) => ({ file: `${String(i+1).padStart(3,'0')}-s.pdf`, status: 'done' })),
        ...Array.from({ length: 46 }, (_, i) => ({ file: `${String(i+6).padStart(3,'0')}-s.pdf`, status: 'pending' })),
      ],
      summary: { total: 51, done: 5, pending: 46, total_cost_est: 24.91, cost_done: 2.45 },
    };
    fs.writeFileSync(stateFile, JSON.stringify(state));
    const converted = readSplitConverted(SB_PATH, slug);
    assert.strictEqual(converted, 5, `Attendu 5, obtenu ${converted}`);
  });

  // T04 — readSplitConverted : fichier absent → 0
  test('T04 — readSplitConverted() fichier absent → 0', () => {
    const converted = readSplitConverted(SB_PATH, 'fichier-inexistant');
    assert.strictEqual(converted, 0, `Attendu 0, obtenu ${converted}`);
  });

  // T05 — GET /corpus/sources : fixture split_count=51 présent dans la réponse
  await testAsync('T05 — GET /corpus/sources → split_count=51 dans la réponse', async () => {
    const app = makeApp();
    const { body } = await getJson(app, `/api/sandboxes/${SB_ID}/corpus/sources`);
    assert.ok(body.ok, `Réponse non ok : ${JSON.stringify(body)}`);
    const src = (body.sources || []).find(s => s.filename === '2026-ipsasb-hb.pdf');
    assert.ok(src, 'Source 2026-ipsasb-hb.pdf introuvable dans la réponse');
    assert.strictEqual(src.split_count, 51, `split_count attendu 51, obtenu ${src.split_count}`);
  });

  // T06 — GET /corpus/sources : sandbox sans split/ → pas de split_count > 0
  await testAsync('T06 — GET /corpus/sources sans split/ → split_count=0', async () => {
    // Sandbox de référence sans split/
    const SB2 = 'sb-no-split-061';
    const src2Dir = path.join(TMP, SB2, 'corpus', 'sources');
    fs.mkdirSync(src2Dir, { recursive: true });
    fs.writeFileSync(path.join(src2Dir, 'doc.pdf'), 'fake');

    const app = makeApp();
    const { body } = await getJson(app, `/api/sandboxes/${SB2}/corpus/sources`);
    assert.ok(body.ok, `Réponse non ok : ${JSON.stringify(body)}`);
    const hasSplit = (body.sources || []).some(s => (s.split_count || 0) > 0);
    assert.ok(!hasSplit, 'split_count > 0 trouvé alors qu\'aucun split/ n\'existe');
  });

  // ── Résumé ───────────────────────────────────────────────────────────
  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
