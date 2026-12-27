/**
 * chorus/scanner.js — Scanners sandbox, entity, projets et corpus KB
 *
 * - readAgentOrgFile  : lecture brute d'un fichier agent/chorus/<slug>.org
 * - scanSandboxCorpus : pipeline + corpus + agents d'un sandbox
 * - scanFlatProject   : projet convention workspace/<entity>/<slug>.json
 * - scanNestedProject : projet convention workspace/<entity>/sources/<id>/
 * - scanEntity        : toutes les entities d'un workspace
 * - scanSandbox       : un sandbox complet (entities + testing + kbModeled)
 * - scanAll           : tous les sandboxes
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { SANDBOXES_DIR, readFileSafe, listDirs, fileExists } = require('./fs');
const {
  parseSandboxReadme,
  parseCorpusDirectivesVersions,
  extractOrgSection,
  extractFrameCatalogue,
  extractRuleCatalogue,
  collectImportHistory,
} = require('./parser');
const { scanSandboxThesaurus } = require('./thesaurus');
const { parseReport, buildRunReportIndex, computeConvergenceFromRunReport } = require('./reports');

// Extensions non-documentaires à ignorer dans le listing corpus.
const NON_DOC_EXT_RE = /\.(log|pyc|pyo|tmp|bak|swp)$/i;

// ── Lecture brute d'un fichier agent/chorus/<slug>.org ────────────────────

function readAgentOrgFile(sbId, slug) {
  if (!/^[\w-]+$/.test(slug)) return null;
  const sbPath = path.join(SANDBOXES_DIR(), sbId);
  return readFileSafe(path.join(sbPath, 'agent', 'chorus', `${slug}.org`));
}

// ── Lecture brute d'un fichier rules/<slug>/<filename>.yml ────────────────
// Utilisée par le viewer "Rule catalog" (chorus-web.js openRuleView) pour
// basculer entre la définition .org et le YAML exécuté correspondant d'une
// même règle — toujours lecture seule, jamais d'écriture depuis cette route.
// `filename` validé séparément de `slug` (même pattern + extension .yml
// imposée) pour éviter tout path traversal (../, chemins absolus, etc.).

function readRuleYamlFile(sbId, slug, filename) {
  if (!/^[\w-]+$/.test(slug)) return null;
  if (!/^[\w-]+\.yml$/.test(filename)) return null;
  const sbPath = path.join(SANDBOXES_DIR(), sbId);
  return readFileSafe(path.join(sbPath, 'rules', slug, filename));
}

// ── scanSandboxCorpus ─────────────────────────────────────────────────────
//
// Source : agent/chorus/index.org (pipeline + Integrated corpus) et
// chaque agent/chorus/<slug>.org (domain, Frame/Rule catalogue, yaml count).

function scanSandboxCorpus(sbId) {
  const sbPath = path.join(SANDBOXES_DIR(), sbId);

  let corpusFiles = [];
  const corpusDir = path.join(sbPath, 'corpus');
  try {
    // Top-level files
    const topEntries = fs.readdirSync(corpusDir, { withFileTypes: true });
    for (const e of topEntries) {
      if (e.isFile() && !NON_DOC_EXT_RE.test(e.name) && !e.name.startsWith('.')) {
        let size = null;
        try { size = fs.statSync(path.join(corpusDir, e.name)).size; } catch {}
        corpusFiles.push({ name: e.name, size });
      } else if (e.isDirectory() && !e.name.startsWith('.')) {
        // One level deep — corpus/sources/, corpus/NNN-*.md split dirs, etc.
        const subDir = path.join(corpusDir, e.name);
        try {
          for (const se of fs.readdirSync(subDir, { withFileTypes: true })) {
            if (se.isFile() && !NON_DOC_EXT_RE.test(se.name) && !se.name.startsWith('.')) {
              let size = null;
              try { size = fs.statSync(path.join(subDir, se.name)).size; } catch {}
              corpusFiles.push({ name: `${e.name}/${se.name}`, size });
            }
          }
        } catch {}
      }
    }
  } catch {}

  const readme   = parseSandboxReadme(sbPath);
  const versions = parseCorpusDirectivesVersions(sbPath);
  const readmeByFile = {};
  if (readme) readme.corpusTable.forEach(r => { readmeByFile[r.file] = r; });

  corpusFiles = corpusFiles.map(f => {
    const r = readmeByFile[f.name];
    return {
      ...f,
      source:     r ? r.source : null,
      date:       r ? r.date : null,
      isPreSplit: r ? r.isPreSplit : false,
      version:    versions[f.name] || null,
    };
  });

  const thesaurus = scanSandboxThesaurus(sbPath);

  const indexContent = readFileSafe(path.join(sbPath, 'agent', 'chorus', 'index.org'));
  if (!indexContent) {
    return { title: null, pipeline: [], integratedCorpus: [], corpusFiles, readme, thesaurus };
  }

  const title = (indexContent.match(/#\+TITLE:\s*(.+)/) || [])[1] || sbId;

  // Helpers locaux pour extraire les tables de index.org
  const { extractOrgTable } = require('./parser');

  // Accepte quatre formats de heading :
  //   Ancien  : "* Pipeline global" — colonnes: pos | module | slug | kb | status         (5 col min)
  //   Nouveau : "* Agents"          — colonnes: #   | Slug   | KB org | Rules | …         (8 col)
  //   Minimal : "* Pipeline"        — colonnes: #   | Slug   | Intent | Frames            (4 col)
  //             → sandbox 03-style : l'agent crée un index.org enrichi hors-template
  //               avec seulement 4 colonnes. La détection isNewAgentFormat (Slug en col 1)
  //               s'applique — il suffit de pos + slug (2 col min) pour alimenter l'onglet.
  //   Alias   : "* Agents"          — colonnes: #   | Agent  | KB file | YAML dir | Status (5 col)
  //             → même mapping que "Slug" (r[1] = slug) ; status en r[4] (fallback r[5] vide).
  const pipelineRows = extractOrgTable(indexContent, /^\*\s+(Pipeline\b|Agents)\b/i);
  const pipelineHeader = pipelineRows[0] || [];
  // Détection du format par la position de 'Slug' (ou alias 'Agent') dans l'en-tête.
  // Alias 'Agent' : certains index.org générés utilisent "Agent" en col 1 au lieu de
  // "Slug" — le mapping reste identique (r[1] = slug), seul le libellé diffère.
  const isNewAgentFormat = /^(slug|agent)$/i.test((pipelineHeader[1] || '').trim());
  // Seuil minimum : nouveau format (Slug/Agent en col 1) → 2 col ; ancien format → 5 col
  const pipelineMinCols = isNewAgentFormat ? 2 : 5;
  const pipeline = pipelineRows.slice(1)
    .filter(r => r.length >= pipelineMinCols && /^\d+$/.test((r[0] || '').trim()))
    .map(r => isNewAgentFormat
      ? { pos: r[0], slug: r[1], module: r[2] || '', kb: r[2] || '', status: r[5] || r[4] || '', deferred: parseInt(r[6]) || 0 }
      : { pos: r[0], module: r[1], slug: r[2], kb: r[3], status: r[4], deferred: 0 }
    );

  // "* Integrated corpus" (ancien) ou "* Session log" (nouveau) — corpus de référence
  const corpusRows = extractOrgTable(indexContent, /^\*\s+(Integrated corpus|Session log)\b/i);
  const integratedCorpus = corpusRows.slice(1)
    .filter(r => r.length >= 3)
    .map(r => ({ num: r[0], file: r[1], agents: r[2] }));

  for (const ag of pipeline) {
    const agentContent = readFileSafe(path.join(sbPath, 'agent', 'chorus', `${ag.slug}.org`));
    ag.corpusFile    = null;
    ag.pipelinePos   = null;
    ag.domain        = '';
    ag.frames        = [];
    ag.rules         = [];
    ag.ruleFileCount = 0;
    try {
      ag.ruleFileCount = fs.readdirSync(path.join(sbPath, 'rules', ag.slug))
        .filter(f => f.endsWith('.yml')).length;
    } catch {}
    if (agentContent) {
      ag.corpusFile  = (agentContent.match(/#\+CORPUS_FILE:\s*(.+)/) || [])[1] || null;
      ag.pipelinePos = (agentContent.match(/#\+PIPELINE_POS:\s*(.+)/) || [])[1] || null;
      ag.domain      = extractOrgSection(agentContent, /^\*\s+Domain/i, 900);
      ag.frames      = extractFrameCatalogue(agentContent);
      ag.rules       = extractRuleCatalogue(agentContent);
    }

    // Fallback YAML — si extractRuleCatalogue n'a rien retourné (format KB
    // incompatible : ancien format "Fichier YAML | Description" sandbox 01,
    // ou format narratif "* Règles (Session …) ** R01 —" sandbox 03), lire
    // directement les fichiers .yml dans rules/<slug>/ pour construire la liste.
    // Les YAML portent obligatoirement RULE:/REGLE: en tête (convention Chorus).
    if (!ag.rules.length && ag.ruleFileCount > 0) {
      const rulesDir = path.join(sbPath, 'rules', ag.slug);
      try {
        ag.rules = fs.readdirSync(rulesDir)
          .filter(f => f.endsWith('.yml'))
          .sort()
          .map(fname => {
            const yamlContent = readFileSafe(path.join(rulesDir, fname));
            // Lire RULE:/REGLE: pour l'intent (première ligne non commentaire)
            const ruleMatch   = (yamlContent || '').match(/^(?:RULE|REGLE):\s*(.+)/m);
            const intentMatch = (yamlContent || '').match(/^#\s*PURPOSE[^\n]*\n#\s*(.+)/m)
                             || (yamlContent || '').match(/^#\s*OBJECTIF[^\n]*\n#\s*(.+)/m);
            const id = fname.replace(/\.yml$/, '');     // ex: "R01-sf-porteurs-verticaux"
            const intent = intentMatch ? intentMatch[1].trim() : (ruleMatch ? ruleMatch[1].trim() : '');
            return { id, intent, corpus: '' };
          });
      } catch { /* rules/ absent — rester vide */ }
    }
  }

  return { title, pipeline, integratedCorpus, corpusFiles, readme, thesaurus };
}

// ── scanFlatProject ───────────────────────────────────────────────────────
//
// Convention réelle : workspace/<entity>/<slug>.json (un fichier = un projet).

function scanFlatProject(entityPath, slug, jsonFile, runReportIndex) {
  const reportsDir = path.join(entityPath, 'reports');
  const reportSlug = slug.replace(/^(projet|project)[-_]/i, '');
  let reportFiles = [];
  try {
    reportFiles = fs.readdirSync(reportsDir).filter(f =>
      f.includes(slug) || (reportSlug !== slug && f.includes(reportSlug))
    );
  } catch {}

  const pickLatest = (prefixes, ext) => reportFiles
    .filter(f => prefixes.some(p => f.startsWith(p)) && f.endsWith(ext))
    .sort()
    .pop() || null;

  const checkReports = reportFiles.filter(f =>
    (f.startsWith('synthese-') || f.startsWith('explain-')) && f.endsWith('.md')
  );

  // Journal de décisions terminologiques (écrit par chorus-web lors des résolutions)
  const thesaurusLog = reportFiles.find(f =>
    f === `thesaurus-log-${slug}.md` ||
    f === `thesaurus-log-${reportSlug}.md`
  ) || null;

  const runEntries = (runReportIndex && runReportIndex.get(`${slug}.json`)) || [];

  for (const entry of runEntries) {
    // Extract YYYYMMDD-HHMMSS timestamp from the run-report filename.
    // Two formats coexist (ENG-039):
    //   New (post-fix) : run-report-YYYYMMDD-HHMMSS.json  → matched directly
    //   Legacy         : run-report-YYYYMMDDHHMMSS.json   → compact, no hyphen
    // Both are normalised to YYYYMMDD-HHMMSS for the f.includes(ts) lookup
    // against explain-*-YYYYMMDD-HHMMSS.md / synthese-*-YYYYMMDD-HHMMSS.md.
    const fname = entry.file || '';
    let ts = fname.match(/run-report-(\d{8}-\d{6})\.json/)?.[1] ?? null;
    if (!ts) {
      const compact = fname.match(/run-report-(\d{14})\.json/)?.[1];
      if (compact) ts = compact.slice(0, 8) + '-' + compact.slice(8);
    }
    entry.explain_file  = ts ? (checkReports.find(f => f.startsWith('explain-')  && f.includes(ts)) ?? null) : null;
    entry.synthese_file = ts ? (checkReports.find(f => f.startsWith('synthese-') && f.includes(ts)) ?? null) : null;
  }

  const runEntry = runEntries[runEntries.length - 1] || null;

  let reportFile = null;
  let reportData = null;

  if (runEntry) {
    const j = runEntry.data;
    reportFile = runEntry.dir === reportsDir
      ? `reports/${runEntry.file}`
      : path.relative(entityPath, path.join(runEntry.dir, runEntry.file));
    // aConfirmer : recomputed from elements[] to match the report view definition
    // (rowsFromRunReport in chorus-web.js). run.pl's n_incertain only counts
    // explicit _a_confirmer:1 flags; elements with unrecognised verdicts
    // (UNKNOWN, null, etc.) are not included → KPI would under-count vs report.
    const _CONF_VALS    = new Set(['CONFORME','YES','SOLVED',1,true]);
    const _NONCONF_VALS = new Set(['NON_CONFORME','NO','FAILED',0]);
    const _aConfirmer   = (j.elements || []).filter(e =>
      e.a_confirmer ||
      // Unrecognised verdicts (UNKNOWN, null…) → uncertain
      // ENG-119: exclude NON_CONTROLE — it has its own counter
      (!_CONF_VALS.has(e.verdict) && !_NONCONF_VALS.has(e.verdict) && e.verdict !== 'NON_CONTROLE')
    ).length;
    reportData = {
      verdict:      j.pipeline_solved ? 'SOLVED' : 'FAILED',
      totalFrames:  j.n_total ?? 0,
      conformes:    j.n_conforme ?? 0,
      nonConformes: j.n_non_conforme ?? 0,
      nonControle:  j.n_non_controle ?? 0,   // ENG-119 / WEB-077
      nEvaluated:   j.n_evaluated ?? null,    // ENG-120 — corrigé dénominateur
      aConfirmer:   _aConfirmer,
      avgConf:      null,
      norm:         null,
      // Fix (2026-11-04): keep full date+time (not just the 10-char date
      // portion) — a sandbox can accumulate several runs the same day
      // (cf. incident 2026-10-14, same root cause already fixed for the
      // `testing[slug].lastRun.date` field further below in this file,
      // which this "Last run" sandbox-list/KPI path had NOT been aligned
      // with). Consumers (chorus-web.js) already slice(0,10) where only
      // the date is needed (date:) and keep the full string where the
      // time matters (dateTime:) — see chorus-web.js lines ~201-202.
      date:         (j.generated_at || '').replace('T', ' ') || null,
      rows:         [],
    };
  } else {
    const mdFile = pickLatest(['compliance-report-', 'pipeline-out-'], '.md');
    if (mdFile) {
      reportFile = mdFile;
      reportData = parseReport(readFileSafe(path.join(reportsDir, mdFile)));
    }
  }

  // WEB-026 — lire le sidecar .label.json en priorité (nom saisi dans le formulaire)
  // Fallback : dériver depuis le slug (comportement historique).
  const labelSidecar = path.join(path.dirname(jsonFile), `${slug}.label.json`);
  let name;
  try {
    const lbl = JSON.parse(fs.readFileSync(labelSidecar, 'utf8') || '{}');
    name = (lbl.label || '').trim() || null;
  } catch { name = null; }
  if (!name) name = slug.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  let sourceFile          = null;
  let auditData           = null;
  let importedElementsCount = 0;   // elements[] du JSON importé (avant chorus-check)
  let imports             = collectImportHistory(reportsDir, slug);
  try {
    const projJson = JSON.parse(readFileSafe(jsonFile) || '{}');
    const imp = projJson._import || {};
    // `source_file` (underscore, no leading `_`) is the key actually and
    // consistently produced by chorus-import-project in every real JSON
    // observed (confirmed across 3 independent imports: the original
    // eviden/projet-import-cbom-001-Cosmian-KMS.json, the test/ import, and
    // a later eviden re-import — all three use `source_file`, none ever
    // used the other candidate keys below). It is tried FIRST; the other
    // candidates are kept only as a defensive fallback for any older/other
    // JSON shape not yet seen. Before this fix, `source_file` was absent
    // from the candidate list entirely, so sourceFile silently resolved to
    // null for every real import — the concrete, observed consequence: the
    // re-import command built from this value (chorus-web.js § startImport
    // reimportId branch) was generated with an EMPTY source argument
    // (`chorus-import-project <sbId>  --context ...`, double space, no
    // path), forcing the ECA agent to guess/reconstruct the source path on
    // its own rather than being told it explicitly — a real incident
    // encountered when re-importing workspace/eviden/projet-import-cbom-001-
    // Cosmian-KMS.json, 2026-10-16.
    sourceFile = imp.source_file || imp._source_fichier || imp.source || imp._source
      || (Array.isArray(imp.sources)  ? imp.sources[0]  : null)
      || (Array.isArray(imp._sources) ? imp._sources[0] : null)
      || null;
    if (!imports.length && imp && Object.keys(imp).length) {
      imports = [{
        date:    imp.import_date || null,
        version: imp.mode || null,
        frames:  imp.total_elements_resolved ?? imp.total_direct ?? null,
        model:   imp.extension_used || null,
        note:    imp.note || imp._duplicate_warning || null,
      }];
    }
    // Lecture du bloc _audit (écrit par chorus-audit-import via chorus-import-project
    // § "Post-import — audit qualité (automatic)"). Absent = audit jamais exécuté.
    // Aliases : le skill peut produire des noms longs (gaps_extraction_partielle,
    // gaps_structurellement_absents, gaps_mapping_a_confirmer, gaps_frame_manquante)
    // ou courts (gaps_partiels, gaps_absents, gaps_mapping, frames_manquantes) —
    // les deux sont acceptés. patch_applied peut être booléen (spec) ou déduit
    // de patches_applied (entier produit par le skill).
    const aud = projJson._audit;
    if (aud && aud.run) {
      const totalComblables = aud.gaps_comblables ?? 0;
      const patchesApplied  = aud.patches_applied ?? 0;
      // patch_applied = true si booléen explicite OU si toutes les corrections
      // comblables ont été appliquées (patches_applied >= gaps_comblables > 0)
      const patchApplied = aud.patch_applied === true
        || (totalComblables > 0 && patchesApplied >= totalComblables);
      // gapsComblables = résidu actif (non encore patchés)
      const gapsComblables = Math.max(0, totalComblables - patchesApplied);
      // gaps_comblables_detail : array d'objets {element, slot, valeur, justification}
      // écrit par chorus-audit-import (Phase 3.5) pour que la webapp affiche un texte
      // explicatif par élément plutôt qu'un simple compteur. Optionnel pour compat
      // ascendante avec un _audit plus ancien n'ayant pas encore ce champ — fallback []
      // (le bouton retombe alors sur le texte générique côté chorus-web.js).
      // Défensif : si tous les comblables ont déjà été patchés (résidu=0), ne pas
      // exposer un detail résiduel même si le skill a oublié de le vider (Phase 4.3
      // est censée faire gaps_comblables_detail=[] après --patch, mais on ne fait
      // pas confiance aveuglément à un JSON produit par une invocation plus ancienne).
      const gapsComblablesDetail = (gapsComblables > 0 && Array.isArray(aud.gaps_comblables_detail))
        ? aud.gaps_comblables_detail
        : [];
      auditData = {
        run:              true,
        date:             aud.patch_date || aud.date || null,
        report:           aud.report     || null,
        gapsComblables,
        gapsComblablesDetail,
        gapsPartiels:     aud.gaps_partiels     ?? aud.gaps_extraction_partielle     ?? 0,
        gapsAbsents:      aud.gaps_absents      ?? aud.gaps_structurellement_absents ?? 0,
        gapsMapping:      aud.gaps_mapping      ?? aud.gaps_mapping_a_confirmer      ?? 0,
        framesManquantes: aud.frames_manquantes ?? aud.gaps_frame_manquante          ?? 0,
        patchApplied,
        patchesApplied,
      };
    }
    // Nombre d'éléments importés — fallback pour frames avant chorus-check.
    importedElementsCount = (projJson.elements || []).length;
  } catch { /* JSON invalide ou _import absent */ }

  // ── hasUnintegratedThesaurus ───────────────────────────────────────────
  // true si des confirmations manuelles du thésaurus (Niveau 2 ou 3) ont été
  // enregistrées APRÈS le dernier chorus-import-project sur ce projet.
  // Utilisé par chorus-web.js pour n'afficher "🔄 Ré-importer après thésaurus"
  // que lorsqu'il y a effectivement de nouvelles décisions à intégrer.
  let hasUnintegratedThesaurus = false;
  try {
    const projMtime = fs.statSync(jsonFile).mtimeMs;
    // Niveau 2 — workspace/<entity>/<projId>.thesaurus.json (confirmations projet-scoped)
    try {
      if (fs.statSync(path.join(entityPath, `${slug}.thesaurus.json`)).mtimeMs > projMtime)
        hasUnintegratedThesaurus = true;
    } catch { /* fichier absent — pas de confirmations Niv.2 */ }
    // Niveau 3 — workspace/<entity>/thesaurus.org (confirmations entity-scoped)
    if (!hasUnintegratedThesaurus) {
      try {
        if (fs.statSync(path.join(entityPath, 'thesaurus.org')).mtimeMs > projMtime)
          hasUnintegratedThesaurus = true;
      } catch { /* fichier absent — pas de thésaurus Niv.3 */ }
    }
  } catch { /* impossible de stat le JSON — garder false */ }

  const sourceBasename = sourceFile
    ? path.basename(sourceFile).replace(/\.[^.]+$/, '')
    : null;

  return {
    id:          slug,
    name,
    sourcePath:  jsonFile,
    sourceFile,
    sourceBasename,
    reportPath:  reportsDir,
    state:       'imported',
    // Avant chorus-check : reportData est null → fallback sur elements[].length
    // (éléments extraits à l'import). Après chorus-check : totalFrames prend
    // le dessus (frames passées par le pipeline de conformité).
    frames:      reportData?.totalFrames || importedElementsCount || 0,
    compliance:  reportData ? (() => {
      // ENG-120 : taux corrigé — utiliser n_evaluated (exclut NON_CONTROLE)
      const denom = reportData.nEvaluated
        ?? ((reportData.conformes || 0) + (reportData.nonConformes || 0) + (reportData.aConfirmer || 0));
      return denom > 0 ? Math.round(100 * (reportData.conformes || 0) / denom) : 0;
    })() : null,
    verdict:     reportData?.verdict || null,
    reportFile,
    reportData,
    checkReports,
    thesaurusLog,
    runEntries,
    imports,
    norm:        reportData?.norm || null,
    audit:                    auditData,
    hasUnintegratedThesaurus,
  };
}

// ── scanNestedProject ─────────────────────────────────────────────────────
//
// Convention alternative : workspace/<entity>/sources/<projId>/.

function scanNestedProject(entityPath, projId) {
  const srcDir = path.join(entityPath, 'sources', projId);
  const repDir = path.join(entityPath, 'reports', projId);

  const framesFile  = path.join(srcDir, 'frames.pl');
  const reportFiles = fs.existsSync(repDir)
    ? fs.readdirSync(repDir).filter(f => f.startsWith('compliance-report-') && f.endsWith('.md'))
    : [];

  const hasFrames = fileExists(framesFile);
  const hasReport = reportFiles.length > 0;

  let frames = 0;
  if (hasFrames) {
    const content = readFileSafe(framesFile) || '';
    frames = (content.match(/^frame\s*\(/gm) || []).length || 0;
  }

  let reportData = null;
  let reportFile = null;
  if (hasReport) {
    reportFile = reportFiles.sort().pop();
    reportData = parseReport(readFileSafe(path.join(repDir, reportFile)));
  }

  const checkReports = fs.existsSync(repDir)
    ? fs.readdirSync(repDir).filter(f =>
        (f.startsWith('synthese-') || f.startsWith('explain-')) && f.endsWith('.md')
      )
    : [];

  // Journal terminologique — convention flat (workspace/<entity>/reports/)
  const flatReportsDir = path.join(entityPath, 'reports');
  const thesaurusLog = (() => {
    try {
      return fs.readdirSync(flatReportsDir)
        .find(f => f === `thesaurus-log-${projId}.md`) || null;
    } catch { return null; }
  })();

  const name = projId.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  return {
    id:         projId,
    name,
    sourcePath: srcDir,
    reportPath: repDir,
    state:      hasFrames ? 'imported' : 'available',
    frames:     reportData?.totalFrames || frames || 0,
    compliance: reportData ? (() => {
      // ENG-120 : taux corrigé — utiliser n_evaluated (exclut NON_CONTROLE)
      const denom = reportData.nEvaluated
        ?? ((reportData.conformes || 0) + (reportData.nonConformes || 0) + (reportData.aConfirmer || 0));
      return denom > 0 ? Math.round(100 * (reportData.conformes || 0) / denom) : 0;
    })() : null,
    verdict:    reportData?.verdict || null,
    reportFile: reportFile || null,
    reportData: reportData || null,
    checkReports,
    thesaurusLog,
    norm:       reportData?.norm || null,
  };
}

// Alias rétro-compat (server.js, scripts)
const scanProject = scanNestedProject;

// ── scanEntity ────────────────────────────────────────────────────────────

function scanEntity(sbPath, entityId, runReportIndex) {
  const entityPath  = path.join(sbPath, 'workspace', entityId);
  const sourcesPath = path.join(entityPath, 'sources');

  let label = entityId.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const cfgE = readFileSafe(path.join(entityPath, 'config.json'));
  if (cfgE) { try { label = JSON.parse(cfgE).label || label; } catch {} }

  let rootFiles = [];
  try {
    rootFiles = fs.readdirSync(entityPath, { withFileTypes: true })
      .filter(e => e.isFile())
      .map(e => e.name);
  } catch {}

  // Exclure les sidecars connus : *.label.json (WEB-026) et *.thesaurus.json (WEB-027 Niveau 2)
  // qui finissent aussi en .json mais ne sont pas des projets.
  const projectJsonFiles = rootFiles.filter(f =>
    /^(projet|project)[-_].*\.json$/i.test(f) &&
    !f.endsWith('.label.json') &&
    !f.endsWith('.thesaurus.json')
  );
  const flatSlugs = new Set(projectJsonFiles.map(f => f.replace(/\.json$/i, '')));

  const flatProjects = [...flatSlugs].map(slug =>
    scanFlatProject(entityPath, slug, path.join(entityPath, `${slug}.json`), runReportIndex)
  );

  // A `sources/<id>/` directory is excluded from the "nested legacy project"
  // scan below not only when `<id>` itself is a flat slug, but also when
  // `project-<id>`/`projet-<id>` is — i.e. when this source folder is simply
  // the upload staging directory of a project that was later written under
  // the "flat" naming convention (cf. server/routes/projects.js § POST
  // .../projects/import: `srcDir = sources/<projId>`, `destFile` is later
  // written as the flat `project-<projId>.json`, never as `<projId>.json`).
  // Without this check, every project imported through the real import
  // route re-appeared as a second, phantom "available (not imported)" entry
  // — its source folder id (`import-<ts>`) never equals the flat slug
  // (`project-import-<ts>`), so a plain `flatSlugs.has(id)` check always
  // missed it. Confirmed in practice: sandbox 08-ANSSI-PG-083-CENTRIC,
  // entity test, project "Import 1792076770305" (2026-10-16).
  const isCoveredByFlatProject = (id) =>
    flatSlugs.has(id) || flatSlugs.has(`project-${id}`) || flatSlugs.has(`projet-${id}`);
  const nestedIds = listDirs(sourcesPath).filter(id => !isCoveredByFlatProject(id));
  const nestedProjects = nestedIds.map(id => scanNestedProject(entityPath, id));

  return { id: entityId, label, path: entityPath, projects: [...flatProjects, ...nestedProjects] };
}

// ── readLastCheckResults ──────────────────────────────────────────────────
//
// Lit $SANDBOX/.last-check-results.json, écrit par `chorus-check --all`
// (cf. Engine/agent/skills/chorus-check.md § 6-all.6 Persist results cache).
// Contient, par fichier projet, le statut réel de convergence au sens
// "CONFORME/NON_CONFORME attendus == obtenus" (discordances), distinct du
// simple statut SOLVED/FAILED (qui ne dit rien sur l'exactitude des verdicts
// individuels — un test `iso` attend volontairement des NON_CONFORME).
//
// Ce fichier est invalidé (supprimé) par `chorus-feed` à chaque run — son
// absence est donc un état normal ("jamais lancé" ou "KB modifiée depuis"),
// pas une erreur. On distingue les deux en comparant `kb_hash` au contenu
// courant de agent/.kb-hash quand les deux existent.
function readLastCheckResults(sbPath) {
  const raw = readFileSafe(path.join(sbPath, '.last-check-results.json'));
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }

  // Normalisation : agent/.kb-hash est au format sha256sum
  // ("<hash>  <chemin>"), où <chemin> peut être un chemin absolu ou relatif
  // selon la machine/sandbox qui a produit le fichier (ex: sandbox cloné ou
  // renommé après coup — le hash stocké dans .last-check-results.json peut
  // alors référencer l'ancien chemin, ex. .../05-CC-3.1.4/... au lieu de
  // .../05b-CC-3.1.4-NEW/...). Seul le hash sha256 (premier token, avant les
  // espaces) est significatif pour détecter une KB réellement modifiée — le
  // chemin qui suit est ignoré afin d'éviter un faux "stale" quand seul le
  // chemin diffère mais que le contenu de la KB est identique (incident
  // observé sur 05b-CC-3.1.4-NEW, 2026-10).
  const normalizeHash = (s) => (s || '').trim().split(/\s+/)[0] || '';
  const currentKbHash = readFileSafe(path.join(sbPath, 'agent', '.kb-hash'));
  const stale = !!(currentKbHash && data.kb_hash && normalizeHash(currentKbHash) !== normalizeHash(data.kb_hash));

  const byFile = {};
  for (const f of (data.files || [])) {
    byFile[f.file] = {
      status:        f.status || null,
      conforme:      f.conforme ?? 0,
      nonConforme:   f.non_conforme ?? 0,
      unprocessed:   f.unprocessed ?? 0,
      discordances:  f.discordances ?? 0,
      discDetail:    f.disc_detail || [],
      unprocDetail:  f.unproc_detail || [],
      converged:     f.status === 'SOLVED' && (f.discordances ?? 0) === 0 && (f.unprocessed ?? 0) === 0,
    };
  }

  return {
    timestamp:      data.timestamp || null,
    kbHash:         data.kb_hash || null,
    converged:      !!data.converged,
    stale,
    byFile,
    ruleTraceGaps:  data.rule_trace_gaps ?? null,  // null = not yet computed (chorus-check --all pre-ENG-037)
  };
}

// ── readLastStrengthenReport ───────────────────────────────────────────────
//
// Lit $SANDBOX/.last-strengthen-report.json, écrit par `chorus-strengthen`
// en Phase 4.5 (cf. Engine/agent/skills/chorus-strengthen.md § Phase 4.5).
// Contient la liste classifiée des gaps B/C/A détectés sur la suite de tests.
//
// Absent = strengthen jamais lancé (ou sandbox sans tests).
// Stale = kb_hash diverge de agent/.kb-hash (KB modifiée depuis le dernier strengthen).
function readLastStrengthenReport(sbPath) {
  const raw = readFileSafe(path.join(sbPath, '.last-strengthen-report.json'));
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }

  const normalizeHash = (s) => (s || '').trim().split(/\s+/)[0] || '';
  const currentKbHash = readFileSafe(path.join(sbPath, 'agent', '.kb-hash'));
  const stale = !!(currentKbHash && data.kb_hash &&
    normalizeHash(currentKbHash) !== normalizeHash(data.kb_hash));

  // ⚠️ Lecture défensive (ENG-037-bis) : accepter snake_case ET camelCase pour chaque champ.
  // chorus-strengthen.md Phase 4.5 impose snake_case, mais un LLM peut dériver vers camelCase.
  // La source de vérité reste le schéma dans chorus-strengthen.md — le fallback ici est
  // un filet de sécurité, pas une invitation à générer du camelCase.
  const totalGaps     = data.total_gaps     ?? data.totalGaps     ?? 0;
  const projectBugsRaw= data.project_bugs   ?? data.projectBugs   ?? [];
  const summaryRaw    = data.summary        ?? {};

  return {
    timestamp:  data.timestamp  || null,
    kbHash:     data.kb_hash    || null,
    sandbox:    data.sandbox    || null,
    totalGaps,
    summary: {
      bucket_b: summaryRaw.bucket_b ?? summaryRaw.bucketB ?? 0,
      bucket_c: summaryRaw.bucket_c ?? summaryRaw.bucketC ?? 0,
      bucket_a: summaryRaw.bucket_a ?? summaryRaw.bucketA ?? 0,
    },
    gaps:        Array.isArray(data.gaps)      ? data.gaps      : [],
    // project_bugs: éléments exclus de la classification KB (bugs C2–C5 dans le JSON projet)
    // Produit par chorus-strengthen Phase 2.0-bis. Absent = [] (aucun bug fichier détecté).
    projectBugs: Array.isArray(projectBugsRaw) ? projectBugsRaw : [],
    stale,
  };
}

// ── readLastFixHistory ─────────────────────────────────────────────────────
//
// Lit $SANDBOX/.last-fix-history.json, écrit par `chorus-fix` en Phase 4.1
// (cf. Engine/agent/skills/chorus-fix.md § Phase 4.1).
// Contient l'historique d'une exécution chorus-fix : patches appliqués/bloqués,
// gaps_before/gaps_after, corpus-correctif généré.
//
// Absent = chorus-fix jamais lancé sur ce sandbox.
// Stale = kb_hash absent (fix antérieur à la convention) ou fichier corrompu.
function readLastFixHistory(sbPath) {
  const raw = readFileSafe(path.join(sbPath, '.last-fix-history.json'));
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }

  return {
    timestamp:       data.timestamp       || null,
    sandbox:         data.sandbox         || null,
    dryRun:          !!data.dry_run,
    gapsBefore:      data.gaps_before     ?? null,
    gapsAfter:       data.gaps_after      ?? null,
    gapsResolved:    data.gaps_resolved   ?? null,
    patches:         Array.isArray(data.patches)         ? data.patches         : [],
    corpusCorrectif: data.corpus_correctif               || null,
    bucketACount:    data.bucket_a_count  ?? 0,
    bucketAItems:    Array.isArray(data.bucket_a_items)  ? data.bucket_a_items  : [],
    previousRuns:    Array.isArray(data.previous_runs)   ? data.previous_runs   : [],
  };
}

// ── readFeedStatus ─────────────────────────────────────────────────────────
//
// Lit .chorus-unattended-state.json dans le sandbox et retourne un objet
// normalisé utilisé par le bouton "Confirmer → Feed" pour afficher l'état
// en temps réel (polling côté client via GET /api/sandboxes/:sbId/feed-status).

function readFeedStatus(sbPath) {
  const p = path.join(sbPath, '.chorus-unattended-state.json');
  if (!fileExists(p)) return null;
  try {
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      status:      d.status                            || 'waiting',
      converged:   !!d.converged,
      passesDone:  d.passes_done                       || 0,
      maxPasses:   d.max_passes                        || 0,
      coveragePct: d.coverage_pct                      || 0,
      pendingA:    (d.files_mode_a_pending  || []).length,
      pendingB:    (d.files_mode_b_pending  || []).length,
      nextAction:  d.next_action                       || null,
      // Structured counterparts to next_action's free text (chorus-feed.md
      // § Step 4) — consumed directly by the UI without regex-parsing the
      // free-text next_action, which would be fragile against LLM phrasing
      // drift across sessions. See chorus-feed.md § Webapp integration.
      newRulesThisPass:        d.new_rules_this_pass           || 0,
      suggestedNextFile:       d.suggested_next_file           || null,
      deferredUnchangedPasses: d.deferred_unchanged_passes     || 0,
      unresolvedDeferredNotes: d.unresolved_deferred_notes     || [],
      // Exposed so the webapp can detect a "stale running" checkpoint —
      // a session that crashed (container restart, process killed) mid-pass
      // without ever rewriting status away from "running", which would
      // otherwise leave the Feed button permanently disabled/stuck on
      // "⏳ Feed en cours…" with no way to recover short of manually editing
      // the JSON file. See chorus-web.js § FEED_RUNNING_STALE_MS.
      lastUpdate:    d.last_update                       || null,
      ruleTraceGaps: d.rule_trace_gaps ?? null,  // null = unattended pre-ENG-037 or still running
    };
  } catch { return null; }
}

// ── scanSandbox ────────────────────────────────────────────────────────────

function scanSandbox(sbId) {
  const sbPath = path.join(SANDBOXES_DIR(), sbId);

  let name = sbId, norm = '', desc = '', standard = '';

  const configJson = readFileSafe(path.join(sbPath, 'config.json'));
  if (configJson) {
    try {
      const cfg = JSON.parse(configJson);
      name     = cfg.name     || name;
      norm     = cfg.norm     || norm;
      desc     = cfg.desc     || cfg.description || desc;
      standard = cfg.standard || norm;
    } catch {}
  }

  if (!configJson) {
    const configPl = readFileSafe(path.join(sbPath, 'config.pl'));
    if (configPl) {
      const mName = configPl.match(/name\s*=>\s*['"]([^'"]+)['"]/);
      const mNorm = configPl.match(/norm\s*=>\s*['"]([^'"]+)['"]/);
      const mDesc = configPl.match(/desc\s*=>\s*['"]([^'"]+)['"]/);
      if (mName) name = mName[1];
      if (mNorm) { norm = mNorm[1]; standard = mNorm[1]; }
      if (mDesc) desc = mDesc[1];
    }
  }

  if (!standard) {
    const readme = parseSandboxReadme(sbPath);
    if (readme && readme.corpusTable.length) {
      const sources = [...new Set(
        readme.corpusTable
          .filter(r => !r.isPreSplit && r.source && r.source.trim())
          .map(r => r.source.trim())
      )];
      if (sources.length) standard = sources.join(' · ');
    }
  }

  const runReportIndex = buildRunReportIndex(sbPath);

  const workspacePath = path.join(sbPath, 'workspace');
  const entityIds     = listDirs(workspacePath);
  const entities      = entityIds.map(eId => scanEntity(sbPath, eId, runReportIndex));

  // Onglet "Tests" — fichiers project-*.json générés par chorus-create-project.
  // Nom bilingue : certains sandboxes francophones (ex. corpus CC/ANSSI en
  // français) utilisent le préfixe `projet-` plutôt que `project-` — Chorus
  // supporte nativement le français (YAML RULE/REGLE, cf. AGENTS.md § Language
  // & conventions), donc le scanner doit tolérer les deux plutôt que de
  // forcer une convention anglaise stricte. `project-` reste essayé en
  // premier (défaut historique) ; `projet-` en repli si le fichier anglais
  // est absent du disque.
  const TESTING_STRATEGIES = {
    iso:   ['project-rules-iso.json', 'projet-rules-iso.json'],
    edges: ['project-edges.json',     'projet-edges.json'],
    cross: ['project-cross.json',     'projet-cross.json'],
    scale: ['project-scale.json',     'projet-scale.json'],
  };
  const lastCheckResults = readLastCheckResults(sbPath);
  const testing = {};
  for (const [slug, candidates] of Object.entries(TESTING_STRATEGIES)) {
    const filename = candidates.find(f => fileExists(path.join(sbPath, f)));
    if (!filename) { testing[slug] = null; continue; }
    const entries = runReportIndex.get(filename) || [];
    let latest = entries[entries.length - 1] || null;
    // Date de création/dernière modification du fichier projet lui-même
    // (affichée sous son nom côté UI, distincte de la date du dernier
    // rapport ci-dessous) — calculée une seule fois, réutilisée aussi par
    // l'invalidation par mtime juste en dessous.
    let fileMtime = null;
    try { fileMtime = fs.statSync(path.join(sbPath, filename)).mtime; } catch { /* ignore */ }
    // Invalidation par régénération — un run-report reste indexé par NOM de
    // fichier (ex. "projet-cross.json"), mais si ce fichier a été régénéré
    // depuis (⟲, cf. regenerateTestingStrategy côté frontend) son contenu a
    // changé — le run-report précédent décrit alors un jeu de données qui
    // n'existe plus sur le disque. Sans ce garde-fou, l'onglet Tests
    // affichait "SOLVED · Converge" (données de l'ancien fichier) juste
    // après une régénération, avant toute ré-exécution du test.
    if (latest && fileMtime && fileMtime.getTime() > new Date(latest.data.generated_at).getTime()) {
      latest = null;
    }
    // Convergence réelle (discordances attendu/obtenu == 0) — préférence
    // .last-check-results.json (Phase 6-all.6, calculé par l'agent ECA avec
    // le rule_id responsable via _rule_trace), sinon repli sur un calcul
    // direct depuis le dernier run-report-*.json de CE fichier (couvre le
    // cas --all jamais lancé / invalidé par chorus-feed depuis — voir
    // computeConvergenceFromRunReport dans reports.js).
    // ⚠️ checkEntry (.last-check-results.json) n'est PAS soumis à la même
    // invalidation par mtime ci-dessus : il porte son propre kb_hash comparé
    // à agent/.kb-hash (stale déjà calculé dans readLastCheckResults) — un
    // mécanisme distinct, orthogonal à la régénération d'un fichier projet
    // individuel (qui n'affecte pas forcément la KB elle-même).
    const checkEntry = lastCheckResults && lastCheckResults.byFile[filename] || null;
    const fallbackConvergence = !checkEntry && latest
      ? computeConvergenceFromRunReport(latest.data)
      : null;
    testing[slug] = {
      file: filename,
      // Date+heure de création/dernière modification du fichier projet lui-même
      // (ex. régénéré via ⟲) — affichée sous son nom côté UI, format ISO complet
      // (secondes incluses) pour distinguer plusieurs régénérations le même jour.
      fileDate: fileMtime ? fileMtime.toISOString().slice(0, 19).replace('T', ' ') : null,
      lastRun: latest ? {
        verdict:     latest.data.pipeline_solved ? 'SOLVED' : 'FAILED',
        totalFrames: latest.data.n_total ?? 0,
        conformes:   latest.data.n_conforme ?? 0,
        // Date+heure complète du rapport (plus seulement la date — un
        // sandbox peut accumuler plusieurs runs le même jour, cf. incident
        // 2026-10-14 où 2 runs successifs sur `cross` le même jour ont
        // généré une confusion temporaire côté opérateur, faute d'heure
        // affichée pour les distinguer).
        date:        (latest.data.generated_at || '').replace('T', ' ') || null,
      } : null,
      convergence: checkEntry ? {
        converged:    checkEntry.converged,
        discordances: checkEntry.discordances,
        unprocessed:  checkEntry.unprocessed,
        discDetail:   checkEntry.discDetail,
        unprocDetail: checkEntry.unprocDetail,
        stale:        lastCheckResults.stale,
        source:       'check-all',
        timestamp:    lastCheckResults.timestamp,
      } : (fallbackConvergence && latest) ? {
        ...fallbackConvergence,
        stale:     false,
        source:    'run-report',
        timestamp: latest.data.generated_at || null,
      } : null, // null = ni .last-check-results.json ni run-report exploitable (jamais lancé, ou invalidé par régénération)
    };
  }

  const kbModeled   = fileExists(path.join(sbPath, 'agent', 'chorus', 'index.org'));
  const hasScoping  = fileExists(path.join(sbPath, 'SCOPING.md'));
  const hasCorpusDirectives     = fileExists(path.join(sbPath, 'CORPUS-DIRECTIVES.md'));
  const hasInstructionsDirectives = fileExists(path.join(sbPath, 'instructions-directives.md'));
  const hasInstructionsScoping    = fileExists(path.join(sbPath, 'instructions-scoping.md'));

  const strengthenReport = readLastStrengthenReport(sbPath);
  const fixHistory       = readLastFixHistory(sbPath);
  const feedStatus       = readFeedStatus(sbPath);

  // Merge rule_trace_gaps from the two possible sources:
  // 1. .last-check-results.json (chorus-check --all Phase 6-all.6)
  // 2. .chorus-unattended-state.json (chorus-feed-unattended Step 5.5)
  // Prefer lastCheckResults (more authoritative); fall back to feedStatus.
  const ruleTraceGaps = lastCheckResults?.ruleTraceGaps ?? feedStatus?.ruleTraceGaps ?? null;

  return { id: sbId, name, norm, standard, desc, path: sbPath, entities, testing, kbModeled, hasScoping, hasCorpusDirectives, hasInstructionsDirectives, hasInstructionsScoping, strengthenReport, fixHistory, feedStatus, ruleTraceGaps };
}

// ── scanAll ───────────────────────────────────────────────────────────────

function scanAll() {
  const sbIds = listDirs(SANDBOXES_DIR());
  return sbIds.map(scanSandbox);
}

module.exports = {
  readAgentOrgFile,
  readRuleYamlFile,
  readLastCheckResults,
  readLastStrengthenReport,
  readLastFixHistory,
  scanSandboxCorpus,
  scanFlatProject,
  scanNestedProject,
  scanProject,
  scanEntity,
  scanSandbox,
  scanAll,
};
