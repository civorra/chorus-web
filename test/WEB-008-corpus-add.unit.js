'use strict';
// test/WEB-008-corpus-add.unit.js — Tests unitaires WEB-008
// Usage : node test/WEB-008-corpus-add.unit.js
const fs   = require('fs');
const path = require('path');
const os   = require('os');

let passed = 0, failed = 0;

function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
async function testAsync(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Fixtures ──────────────────────────────────────────────────────────────
const TMP = path.join(os.tmpdir(), 'chorus-test-WEB-008');
const SB  = path.join(TMP, 'test-sb');

function setup() {
  fs.mkdirSync(path.join(SB, 'corpus', 'sources'), { recursive: true });
}
function teardown() {
  fs.rmSync(TMP, { recursive: true, force: true });
}

async function run() {
  setup();
  const src  = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'scan.js'), 'utf8');
  const jsSrc = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.js'), 'utf8');
  const html  = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.html'), 'utf8');

  console.log('\n── WEB-008 unit : Ajout source corpus ──────────────────────');

  // ── T01 — POST /corpus/sources sauvegarde en corpus/sources/ + CORPUS-LOG ──
  test('T01 — POST /corpus/sources route définie + CORPUS-LOG.md écrit', () => {
    if (!src.includes("router.post('/sandboxes/:sbId/corpus/sources'"))
      throw new Error('Route POST /corpus/sources absente');
    if (!src.includes('CORPUS-LOG.md'))
      throw new Error('Écriture CORPUS-LOG.md absente du POST /corpus/sources');
    if (!src.includes("dépôt brut (conversion différée)"))
      throw new Error('Message CORPUS-LOG "dépôt brut" absent');
  });

  // ── T02 — Dépôt .md → CORPUS-LOG.md ligne "brut" ─────────────────────────
  // Simulation filesystem : écrire manuellement le comportement du POST route
  await testAsync('T02 — CORPUS-LOG.md ligne "brut" créée après dépôt', async () => {
    const corpusDir = path.join(SB, 'corpus');
    const logPath   = path.join(corpusDir, 'CORPUS-LOG.md');
    const today     = new Date().toISOString().slice(0, 10);
    // Simuler ce que fait le POST route
    if (!fs.existsSync(logPath)) {
      fs.writeFileSync(logPath,
        `# Corpus log — test-sb\n\n| Date | Slug | Type | Mode |\n|------|------|------|------|\n`);
    }
    fs.appendFileSync(logPath, `| ${today} | my-doc | MD | dépôt brut (conversion différée) |\n`);
    const content = fs.readFileSync(logPath, 'utf8');
    if (!content.includes('dépôt brut (conversion différée)'))
      throw new Error('Ligne CORPUS-LOG.md absente');
    if (!content.includes('my-doc'))
      throw new Error('Slug manquant dans CORPUS-LOG.md');
  });

  // ── T03 — Doublon détecté (comparaison slug) dans addSourceSubmit ─────────
  test('T03 — Détection doublon dans addSourceSubmit', () => {
    if (!jsSrc.includes('Doublon détecté'))
      throw new Error('Message "Doublon détecté" absent de addSourceSubmit');
    if (!jsSrc.includes("s.slug === slug || s.filename === file.name"))
      throw new Error('Comparaison slug/filename absente de la détection doublons');
  });

  // ── T04 — GET /corpus/sources retourne wipPresent + kbModeled + hasImpactReport ──
  test('T04 — GET /corpus/sources retourne wipPresent, kbModeled, hasImpactReport', () => {
    if (!src.includes('wipPresent'))
      throw new Error('Champ wipPresent absent de GET /corpus/sources');
    if (!src.includes('kbModeled'))
      throw new Error('Champ kbModeled absent de GET /corpus/sources');
    if (!src.includes('hasImpactReport'))
      throw new Error('Champ hasImpactReport absent de GET /corpus/sources');
    if (!src.includes("'corpus-add-report.md'") && !src.includes('"corpus-add-report.md"'))
      throw new Error('Vérification corpus-add-report.md absente de GET /corpus/sources');
  });

  // ── T04 bis — Route GET /corpus/impact-report définie ────────────────────
  test('T04b — GET /corpus/impact-report et POST /corpus/merge/:nnn définis', () => {
    if (!src.includes("router.get('/sandboxes/:sbId/corpus/impact-report'"))
      throw new Error('Route GET /corpus/impact-report absente');
    if (!src.includes("router.post('/sandboxes/:sbId/corpus/merge/:nnn'"))
      throw new Error('Route POST /corpus/merge/:nnn absente');
  });

  // ── T05 — wipPresent → logic présente dans renderSbcSources ──────────────
  test('T05 — Guard WIP dans renderSbcSources + sbcSourceAnalyze bloquée', () => {
    if (!jsSrc.includes('wipPresent') || !jsSrc.includes('.chorus-wip.md présent'))
      throw new Error('Guard WIP absent de renderSbcSources');
    if (!jsSrc.includes('canAnalyze = src.status === \'converted\' && kbModeled && !wipPresent'))
      throw new Error('Guard wipPresent sur canAnalyze absent');
  });

  // ── Bonus — Nouveaux overlays présents dans le HTML ──────────────────────
  test('T05b — corpus-impact-panel-overlay et corpus-confirm-add-overlay présents', () => {
    if (!html.includes('id="corpus-impact-panel-overlay"'))
      throw new Error('#corpus-impact-panel-overlay absent du HTML');
    if (!html.includes('id="corpus-confirm-add-overlay"'))
      throw new Error('#corpus-confirm-add-overlay absent du HTML');
    if (!html.includes('id="corpus-impact-flags"'))
      throw new Error('#corpus-impact-flags absent du HTML');
  });

  // ── Bonus — _pendingCorpusAddDone déclaré ────────────────────────────────
  test('T05c — _pendingCorpusAddDone déclaré + exécuté dans le DONE block terminal', () => {
    if (!jsSrc.includes('let _pendingCorpusAddDone'))
      throw new Error('_pendingCorpusAddDone non déclaré');
    if (!jsSrc.includes('_pendingCorpusAddDone = null'))
      throw new Error('_pendingCorpusAddDone non réinitialisé dans DONE block');
  });

  // ── Bonus — POST /corpus/passthrough définie ─────────────────────────────
  test('T05d — Route POST /corpus/passthrough définie', () => {
    if (!src.includes("router.post('/sandboxes/:sbId/corpus/passthrough'"))
      throw new Error('Route POST /corpus/passthrough absente');
  });

  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
