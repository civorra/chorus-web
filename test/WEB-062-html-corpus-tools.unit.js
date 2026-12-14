'use strict';
// test/WEB-062-html-corpus-tools.unit.js — Tests unitaires WEB-062
// Usage : node test/WEB-062-html-corpus-tools.unit.js
const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Parsing statique de CORPUS_TOOLS dans ui/corpus.js ───────────────────
// (CORPUS_TOOLS n'est pas exporté — on lit le fichier source)
const corpusJsPath = path.join(__dirname, '..', 'ui', 'corpus.js');
const corpusJs     = fs.readFileSync(corpusJsPath, 'utf8');

// Extrait la valeur associée à une clé dans CORPUS_TOOLS via regex
function getCorpusTool(ext) {
  // ex: "'.html': 'chorus-xml'," ou "'.html': null,"
  const re = new RegExp(`['"]\\${ext}['"]\\s*:\\s*([^,\\n}]+)`);
  const m  = corpusJs.match(re);
  if (!m) return undefined;
  const val = m[1].trim().replace(/,$/, '').trim();
  if (val === 'null') return null;
  return val.replace(/['"]/g, '');
}

async function run() {
  console.log('\n── WEB-062 : Support .html/.htm dans CORPUS_TOOLS ──────────');

  // T01 — CORPUS_TOOLS['.html'] === 'chorus-xml'
  test("T01 — CORPUS_TOOLS['.html'] === 'chorus-xml'", () => {
    const tool = getCorpusTool('.html');
    assert.strictEqual(tool, 'chorus-xml',
      `'.html' → '${tool}' (attendu 'chorus-xml')`);
  });

  // T02 — CORPUS_TOOLS['.htm'] === 'chorus-xml'
  test("T02 — CORPUS_TOOLS['.htm'] === 'chorus-xml'", () => {
    const tool = getCorpusTool('.htm');
    assert.strictEqual(tool, 'chorus-xml',
      `'.htm' → '${tool}' (attendu 'chorus-xml')`);
  });

  // Vérification de non-régression — extensions existantes intactes
  test("T00a — non-régression .pdf → 'chorus-pdf'", () => {
    assert.strictEqual(getCorpusTool('.pdf'), 'chorus-pdf');
  });
  test("T00b — non-régression .xml → 'chorus-xml'", () => {
    assert.strictEqual(getCorpusTool('.xml'), 'chorus-xml');
  });

  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
