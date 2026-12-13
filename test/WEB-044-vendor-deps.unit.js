'use strict';
// test/WEB-044-vendor-deps.unit.js — Tests unitaires WEB-044
// Usage : node test/WEB-044-vendor-deps.unit.js

const fs   = require('fs');
const path = require('path');
const http = require('http');

let passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

function get(url) {
  return new Promise((resolve) => {
    http.get(url, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
    }).on('error', e => resolve({ status: 0, error: e.message }));
  });
}

async function run() {
  const BASE = 'http://localhost:3000';
  console.log('\n── WEB-044 unit : Vendor deps ──────────────────────────────');

  // ── T01 — /vendor/marked.min.js → 200 JS ─────────────────────
  test('T01 — /vendor/marked.min.js : fichier local existe', () => {
    const p = path.join(__dirname, '..', 'vendor', 'marked.min.js');
    if (!fs.existsSync(p)) throw new Error('vendor/marked.min.js introuvable');
    const size = fs.statSync(p).size;
    if (size < 10000) throw new Error(`marked.min.js trop petit : ${size} bytes (attendu ≥ 10 Ko)`);
  });

  // ── T02 — /vendor/highlight.min.js ───────────────────────────
  test('T02 — /vendor/highlight.min.js : fichier local existe', () => {
    const p = path.join(__dirname, '..', 'vendor', 'highlight.min.js');
    if (!fs.existsSync(p)) throw new Error('vendor/highlight.min.js introuvable');
    const size = fs.statSync(p).size;
    if (size < 50000) throw new Error(`highlight.min.js trop petit : ${size} bytes (attendu ≥ 50 Ko)`);
  });

  // ── T03 — /vendor/fonts/inter-variable.woff2 ─────────────────
  test('T03 — /vendor/fonts/inter-variable.woff2 : fichier local existe', () => {
    const p = path.join(__dirname, '..', 'vendor', 'fonts', 'inter-variable.woff2');
    if (!fs.existsSync(p)) throw new Error('vendor/fonts/inter-variable.woff2 introuvable');
    const buf = fs.readFileSync(p);
    // woff2 magic bytes: 0x774F4632
    if (buf.slice(0, 4).toString('hex') !== '774f4632') throw new Error('Pas un fichier woff2 valide');
  });

  // ── T04 — /vendor/fonts/jetbrains-mono.woff2 ─────────────────
  test('T04 — /vendor/fonts/jetbrains-mono.woff2 : fichier local existe', () => {
    const p = path.join(__dirname, '..', 'vendor', 'fonts', 'jetbrains-mono.woff2');
    if (!fs.existsSync(p)) throw new Error('vendor/fonts/jetbrains-mono.woff2 introuvable');
    const buf = fs.readFileSync(p);
    if (buf.slice(0, 4).toString('hex') !== '774f4632') throw new Error('Pas un fichier woff2 valide');
  });

  // ── T01b — routes HTTP ───────────────────────────────────────
  const r1 = await get(`${BASE}/vendor/marked.min.js`);
  test('T01b — GET /vendor/marked.min.js → 200', () => {
    if (r1.status !== 200) throw new Error(`HTTP ${r1.status} (attendu 200)`);
    if (!r1.type?.includes('javascript')) throw new Error(`Content-Type: ${r1.type} (attendu javascript)`);
  });

  const r2 = await get(`${BASE}/vendor/highlight.min.js`);
  test('T02b — GET /vendor/highlight.min.js → 200', () => {
    if (r2.status !== 200) throw new Error(`HTTP ${r2.status}`);
  });

  const r3 = await get(`${BASE}/vendor/fonts/inter-variable.woff2`);
  test('T03b — GET /vendor/fonts/inter-variable.woff2 → 200 + font/woff2', () => {
    if (r3.status !== 200) throw new Error(`HTTP ${r3.status}`);
    if (!r3.type?.includes('woff2') && !r3.type?.includes('octet-stream') && !r3.type?.includes('font')) {
      throw new Error(`Content-Type inattendu: ${r3.type}`);
    }
  });

  const r4 = await get(`${BASE}/vendor/fonts/jetbrains-mono.woff2`);
  test('T04b — GET /vendor/fonts/jetbrains-mono.woff2 → 200', () => {
    if (r4.status !== 200) throw new Error(`HTTP ${r4.status}`);
  });

  // ── T05a — plus de CDN dans le HTML ──────────────────────────
  test('T05a — chorus-web.html : 0 référence fonts.googleapis.com', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.html'), 'utf8');
    if (html.includes('fonts.googleapis.com')) throw new Error('fonts.googleapis.com encore présent dans le HTML');
  });
  test('T05b — chorus-web.html : 0 référence cdn.jsdelivr.net', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.html'), 'utf8');
    if (html.includes('cdn.jsdelivr.net')) throw new Error('cdn.jsdelivr.net encore présent dans le HTML');
  });
  test('T05c — chorus-web.html : polices servies depuis /vendor/', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.html'), 'utf8');
    if (!html.includes('/vendor/fonts/inter-variable.woff2')) throw new Error('@font-face inter-variable.woff2 absent');
    if (!html.includes('/vendor/fonts/jetbrains-mono.woff2')) throw new Error('@font-face jetbrains-mono.woff2 absent');
    if (!html.includes('/vendor/marked.min.js')) throw new Error('marked servi depuis /vendor/ absent');
    if (!html.includes('/vendor/highlight.min.js')) throw new Error('highlight.js servi depuis /vendor/ absent');
  });

  // ── Résumé ────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
