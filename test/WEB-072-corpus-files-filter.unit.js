'use strict';
// test/WEB-072-corpus-files-filter.unit.js — Tests unitaires WEB-072
// Usage : node test/WEB-072-corpus-files-filter.unit.js
// Vérifie que GET /api/sandboxes/:sbId/corpus-files ne retourne que .md et .txt,
// et n'explore pas corpus/img/ ni corpus/sources/.

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');
const http   = require('http');

// ── Fixtures ──────────────────────────────────────────────────────────────
const TMP = '/tmp/chorus-test-WEB-072';

function setup() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
}
function teardown() {
  fs.rmSync(TMP, { recursive: true, force: true });
}

/** Crée la structure corpus d'un sandbox de test. */
function createFixtureSandbox(sbId, structure) {
  const sbPath = path.join(TMP, sbId);
  for (const [rel, content] of Object.entries(structure)) {
    const full = path.join(sbPath, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content || '');
  }
  return sbPath;
}

/** GET http sur le serveur de test, retourne l'objet JSON parsé. */
function get(server, urlPath) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.get(`http://127.0.0.1:${addr.port}${urlPath}`, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end',  () => {
        try { resolve(JSON.parse(body)); }
        catch (e) { reject(new Error(`JSON parse error: ${e.message} — body: ${body}`)); }
      });
    });
    req.on('error', reject);
  });
}

/** Lance un mini-serveur Express pointant sur TMP comme SANDBOXES. */
function startServer() {
  process.env.SANDBOXES = TMP;
  // Vider le cache require pour que fs.js relise SANDBOXES
  const scanPath = require.resolve('../server/routes/scan');
  delete require.cache[scanPath];
  const fsPath = require.resolve('../chorus/fs');
  delete require.cache[fsPath];

  const express = require('express');
  const app     = express();
  const scan    = require('../server/routes/scan');
  app.use('/api', scan);

  return new Promise((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;

async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  setup();
  console.log('\n── WEB-072 : corpus-files whitelist .md/.txt, exclusion img/ ───');

  let server;
  try {
    server = await startServer();

    // T01 — les .png dans corpus/img/ ne doivent PAS apparaître
    await test('T01 — .png dans corpus/img/ absent de la réponse', async () => {
      createFixtureSandbox('sb-t01', {
        'corpus/001-doc-eca-vision.md':              '# corpus md',
        'corpus/img/001-doc-eca-vision/page_01.png': '',
        'corpus/img/001-doc-eca-vision/page_02.png': '',
        'corpus/img/001-doc-eca-vision/manifest.json': '{}',
      });
      const d = await get(server, '/api/sandboxes/sb-t01/corpus-files');
      assert.strictEqual(d.ok, true);
      const names = d.files.map(f => f.name);
      assert.ok(!names.includes('page_01.png'), 'page_01.png ne doit pas être retourné');
      assert.ok(!names.includes('manifest.json'), 'manifest.json ne doit pas être retourné');
      assert.ok(names.includes('001-doc-eca-vision.md'), '001-doc-eca-vision.md doit être retourné');
    });

    // T02 — .md et .txt à la racine de corpus/ sont retournés
    await test('T02 — .md et .txt retournés', async () => {
      createFixtureSandbox('sb-t02', {
        'corpus/001-foo.md':  '# foo',
        'corpus/002-bar.txt': 'bar content',
      });
      const d = await get(server, '/api/sandboxes/sb-t02/corpus-files');
      assert.strictEqual(d.ok, true);
      const names = d.files.map(f => f.name);
      assert.ok(names.includes('001-foo.md'),  '001-foo.md manquant');
      assert.ok(names.includes('002-bar.txt'), '002-bar.txt manquant');
      assert.strictEqual(d.files.length, 2, `Attendu 2 fichiers, reçu ${d.files.length}`);
    });

    // T03 — corpus/sources/ (PDFs bruts) doit être exclu
    await test('T03 — corpus/sources/ exclu', async () => {
      createFixtureSandbox('sb-t03', {
        'corpus/001-spec.md':              '# spec',
        'corpus/sources/original.pdf':    '',
        'corpus/sources/another.docx':    '',
      });
      const d = await get(server, '/api/sandboxes/sb-t03/corpus-files');
      assert.strictEqual(d.ok, true);
      const names = d.files.map(f => f.name);
      assert.ok(!names.includes('original.pdf'),  'original.pdf ne doit pas être retourné');
      assert.ok(!names.includes('another.docx'),  'another.docx ne doit pas être retourné');
      assert.ok(names.includes('001-spec.md'),     '001-spec.md doit être retourné');
      assert.strictEqual(d.files.length, 1);
    });

    // T04 — corpus/ absent → { ok: true, files: [] }
    await test('T04 — sandbox sans corpus/ → files vide', async () => {
      createFixtureSandbox('sb-t04', {
        'agent/chorus/index.org': '# index',
      });
      const d = await get(server, '/api/sandboxes/sb-t04/corpus-files');
      assert.strictEqual(d.ok, true);
      assert.deepStrictEqual(d.files, [], `Attendu [], reçu ${JSON.stringify(d.files)}`);
    });

    // T05 (bonus) — .pdf directement dans corpus/ (pas dans sources/) aussi exclu
    await test('T05 — .pdf directement dans corpus/ exclu', async () => {
      createFixtureSandbox('sb-t05', {
        'corpus/001-spec.md': '# spec',
        'corpus/raw.pdf':     '',
      });
      const d = await get(server, '/api/sandboxes/sb-t05/corpus-files');
      assert.strictEqual(d.ok, true);
      const names = d.files.map(f => f.name);
      assert.ok(!names.includes('raw.pdf'), 'raw.pdf ne doit pas être retourné');
      assert.ok(names.includes('001-spec.md'));
      assert.strictEqual(d.files.length, 1);
    });

  } finally {
    if (server) await new Promise(r => server.close(r));
    teardown();
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
