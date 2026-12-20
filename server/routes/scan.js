/**
 * server/routes/scan.js — Scan sandboxes + corpus KB
 *
 *   GET  /api/scan                                    → scan global
 *   POST /api/sandboxes                               → crée un nouveau sandbox
 *   GET  /api/sandboxes/:sbId                         → scan sandbox individuel
 *   GET  /api/sandboxes/:sbId/corpus                  → corpus + modélisation KB
 *   GET  /api/sandboxes/:sbId/agents/:slug/org        → contenu brut agent/<slug>.org
 *   GET  /api/sandboxes/:sbId/rules/:slug/:filename   → contenu brut rules/<slug>/<filename>.yml
 *   GET  /api/sandboxes/:sbId/corpus/sources          → liste corpus/sources/ avec statut conversion
 *   POST /api/sandboxes/:sbId/corpus/sources          → dépôt brut d'un fichier dans corpus/sources/
 *   POST /api/sandboxes/:sbId/entities                → crée une nouvelle entity
 *                                                        (workspace/<entity>/{sources,reports})
 */
'use strict';

const fs      = require('fs');
const path    = require('path');
const os      = require('os');
const multer  = require('multer');
const { execSync } = require('child_process');
const express = require('express');
const { Router } = express;
const chorus  = require('../../chorus');

// Multer pour l'upload brut dans corpus/sources/
const corpusUpload = multer({
  dest: path.join(os.tmpdir(), 'chorus-corpus-uploads'),
  limits: { fileSize: 200 * 1024 * 1024 },  // 200 MB max
});

const router = Router();

router.get('/scan', (req, res) => {
  try {
    const sandboxes = chorus.scanAll();
    res.json({ ok: true, sandboxes });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Débloque un checkpoint resté en status "running" sans mise à jour depuis
// longtemps (session chorus-feed --unattended crashée — conteneur
// redémarré, process tué — avant d'avoir pu réécrire "waiting"/
// "stopped_max_passes"/"converged"). Déclenché par le bouton webapp
// "⚠️ Feed bloqué" (cf. chorus-web.js § isFeedStatusStaleRunning /
// FEED_RUNNING_STALE_MS) — jamais automatique, toujours un clic explicite.
//
// Sécurité serveur (ne pas se fier uniquement au client) : refuse si le
// fichier n'existe pas, si status n'est pas "running", ou si last_update
// est trop récent (< STALE_MS) — un vrai "running" en cours ne doit jamais
// être débloqué silencieusement.
const FEED_UNSTICK_STALE_MS = 10 * 60 * 1000; // garder en phase avec chorus-web.js
router.post('/sandboxes/:sbId/feed-status/unstick', (req, res) => {
  try {
    const { SANDBOXES_DIR } = require('../../chorus/fs');
    const sbPath = path.join(SANDBOXES_DIR(), req.params.sbId);
    const p = path.join(sbPath, '.chorus-unattended-state.json');
    if (!fs.existsSync(p)) {
      return res.status(404).json({ ok: false, error: 'Checkpoint introuvable' });
    }
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (d.status !== 'running') {
      return res.status(409).json({ ok: false, error: `status actuel = "${d.status}", pas "running" — rien à débloquer` });
    }
    const lastUpdateMs = d.last_update ? new Date(d.last_update).getTime() : NaN;
    if (Number.isNaN(lastUpdateMs) || (Date.now() - lastUpdateMs) <= FEED_UNSTICK_STALE_MS) {
      return res.status(409).json({ ok: false, error: 'last_update trop récent — une session est probablement réellement en cours' });
    }
    d.status = 'waiting';
    d.current_file = null;
    d.current_mode = null;
    fs.writeFileSync(p, JSON.stringify(d, null, 2), 'utf8');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.get('/sandboxes/:sbId', (req, res) => {
  try {
    const sb = chorus.scanSandbox(req.params.sbId);
    res.json({ ok: true, sandbox: sb });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.get('/sandboxes/:sbId/corpus', (req, res) => {
  try {
    const corpus = chorus.scanSandboxCorpus(req.params.sbId);
    res.json({ ok: true, corpus });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /sandboxes/:sbId/corpus-files ────────────────────────────────────
// Liste récursive des fichiers corpus exploitables par chorus-feed (.md, .txt)
// dans corpus/ et ses sous-dossiers, en excluant :
//   - corpus/img/   : images extraites par chorus-pdf --eca-vision (WEB-072)
//   - corpus/sources/ : fichiers sources originaux (PDFs, DOCX, XLSX, …)
// Utilisé par le pré-vol Pipeline Feed pour présenter la liste à l'utilisateur
// avant d'ouvrir le terminal ECA.
router.get('/sandboxes/:sbId/corpus-files', (req, res) => {
  const { SANDBOXES_DIR } = require('../../chorus/fs');
  try {
    const corpusRoot = path.join(SANDBOXES_DIR(), req.params.sbId, 'corpus');
    // Whitelist : seules les extensions lisibles par chorus-feed
    const CORPUS_EXT  = /\.(md|txt)$/i;
    // Répertoires à ne pas explorer (images eca-vision, sources originaux)
    const SKIP_DIRS   = /^(img|sources)$/i;
    const files = [];
    function scan(dir, relBase) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const relPath = relBase ? `${relBase}/${e.name}` : e.name;
        const full    = path.join(dir, e.name);
        if (e.isDirectory()) {
          // Ne pas descendre dans img/ ni sources/
          if (!SKIP_DIRS.test(e.name)) scan(full, relPath);
        } else if (CORPUS_EXT.test(e.name)) {
          let size = null;
          try { size = fs.statSync(full).size; } catch {}
          files.push({ name: e.name, relPath, size });
        }
      }
    }
    scan(corpusRoot, '');
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /sandboxes/:sbId/corpus-instructions ─────────────────────────────
// Lit instructions-directives.md à la racine du sandbox et parse la section
// "## Corpus files — ordre d'ingestion" pour retourner la liste ordonnée
// des fichiers corpus déclarés par l'opérateur.
// Utilisé par launchPipelineFeed() pour pré-sélectionner les fichiers sans
// demander à l'utilisateur de cocher manuellement.
router.get('/sandboxes/:sbId/corpus-instructions', (req, res) => {
  const { SANDBOXES_DIR } = require('../../chorus/fs');
  try {
    const sbPath   = path.join(SANDBOXES_DIR(), req.params.sbId);
    const instrFile = path.join(sbPath, 'instructions-directives.md');
    if (!fs.existsSync(instrFile)) {
      return res.json({ ok: true, files: null }); // absent → fallback côté client
    }

    const content = fs.readFileSync(instrFile, 'utf8');

    // Extraire la section ## Corpus files — ordre d'ingestion
    const sectionMatch = content.match(
      /##\s+Corpus files[^\n]*\n([\s\S]*?)(?=\n##\s|\n---\s*\n##\s|$)/
    );
    if (!sectionMatch) return res.json({ ok: true, files: null });

    const section = sectionMatch[1];
    const files   = [];

    // Parser les lignes de tableau Markdown (ignorer header + séparateur)
    for (const line of section.split('\n')) {
      const cells = line.split('|').map(c => c.trim()).filter(Boolean);
      // Ignorer header (Ordre/Fichier/Passe/Mode) et séparateur (---)
      if (!cells.length || cells[0] === 'Ordre' || /^-+$/.test(cells[0])) continue;
      const [ordre, fichier, passe, mode] = cells;
      if (!fichier || fichier.startsWith('corpus/') === false && !fichier.includes('/')) continue;
      const num = parseInt(ordre, 10);
      if (isNaN(num)) continue;
      files.push({
        ordre:  num,
        relPath: fichier,
        name:   path.basename(fichier),
        passe:  parseInt(passe, 10) || 1,
        mode:   (mode || 'feed').trim(),
      });
    }

    files.sort((a, b) => a.ordre - b.ordre);
    res.json({ ok: true, files: files.length ? files : null });

  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /sandboxes/:sbId/feed-status ─────────────────────────────────────
// Lit .chorus-unattended-state.json du sandbox et retourne l'état normalisé.
// Appelé par le polling client toutes les N secondes pour mettre à jour le
// bouton "Confirmer → Feed" sans rechargement de page.
router.get('/sandboxes/:sbId/feed-status', (req, res) => {
  try {
    const { SANDBOXES_DIR } = require('../../chorus/fs');
    const sbPath = path.join(SANDBOXES_DIR(), req.params.sbId);
    const p = path.join(sbPath, '.chorus-unattended-state.json');
    if (!fs.existsSync(p)) return res.json({ ok: true, feedStatus: null });
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    res.json({ ok: true, feedStatus: {
      status:      d.status                           || 'waiting',
      converged:   !!d.converged,
      passesDone:  d.passes_done                      || 0,
      maxPasses:   d.max_passes                       || 0,
      coveragePct: d.coverage_pct                     || 0,
      pendingA:    (d.files_mode_a_pending || []).length,
      pendingB:    (d.files_mode_b_pending || []).length,
      nextAction:  d.next_action                      || null,
      // Structured counterparts to next_action's free text — see
      // chorus-feed.md § Step 4 / § Webapp integration. Kept in sync with
      // chorus/scanner.js's readFeedStatus() (two separate consumers of the
      // same checkpoint file, for the scan cache and the live polling route).
      newRulesThisPass:        d.new_rules_this_pass          || 0,
      suggestedNextFile:       d.suggested_next_file          || null,
      deferredC:               d.deferred_c                   || 0,
      deferredS:               d.deferred_s                   || 0,
      deferredUnchangedPasses: d.deferred_unchanged_passes    || 0,
      unresolvedDeferredNotes: d.unresolved_deferred_notes    || [],
      lastUpdate:  d.last_update                      || null,
    }});
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.get('/sandboxes/:sbId/agents/:slug/org', (req, res) => {
  try {
    const content = chorus.readAgentOrgFile(req.params.sbId, req.params.slug);
    if (!content) return res.status(404).json({ ok: false, error: 'Fichier KB agent introuvable' });
    res.type('text/plain').send(content);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Lecture brute d'un fichier YAML de règle (rules/<slug>/<filename>.yml) —
// utilisé par le viewer "Rule catalog" pour basculer entre la définition
// .org d'une règle et son YAML exécuté. Toujours lecture seule.
router.get('/sandboxes/:sbId/rules/:slug/:filename', (req, res) => {
  try {
    const content = chorus.readRuleYamlFile(req.params.sbId, req.params.slug, req.params.filename);
    if (!content) return res.status(404).json({ ok: false, error: 'Fichier YAML de règle introuvable' });
    res.type('text/plain').send(content);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /sandboxes/:sbId/entities ────────────────────────────────────────
//
// Crée une nouvelle entity dans le sandbox : simple matérialisation du
// dossier `workspace/<entityId>/` avec ses deux sous-dossiers vides
// `sources/` et `reports/` — aucun fichier de config n'est requis, le
// scanner (`chorus/scanner.js § scanSandbox`) détecte toute entity par
// simple listage de répertoire (`listDirs(workspacePath)`), donc la
// créer sur disque suffit à la faire apparaître au prochain scan.
router.post('/sandboxes/:sbId/entities', (req, res) => {
  try {
    const { sbId } = req.params;
    const label = (req.body && req.body.label || '').trim();
    if (!label) return res.status(400).json({ ok: false, error: 'Nom d\'entity manquant' });

    // Slugification identique à celle utilisée côté frontend pour les
    // sandboxes/contextes (cf. chorus-web.js § createSandbox) — minuscules,
    // alphanumérique, tirets, pas de tiret en tête/fin.
    const entityId = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!entityId) {
      return res.status(400).json({ ok: false, error: 'Ce nom ne produit aucun identifiant de dossier valide — utilisez au moins une lettre ou un chiffre.' });
    }

    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    if (!fs.existsSync(sbPath)) {
      return res.status(404).json({ ok: false, error: `Sandbox introuvable : ${sbId}` });
    }

    const entityPath = path.join(sbPath, 'workspace', entityId);
    if (fs.existsSync(entityPath)) {
      return res.status(409).json({ ok: false, error: `Une entity nommée "${entityId}" existe déjà dans ce sandbox.` });
    }

    fs.mkdirSync(path.join(entityPath, 'sources'), { recursive: true });
    fs.mkdirSync(path.join(entityPath, 'reports'), { recursive: true });

    res.json({ ok: true, entity: { id: entityId, label, path: `workspace/${entityId}` } });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /sandboxes ───────────────────────────────────────────────────────
//
// Crée un nouveau sandbox sur le filesystem :
//   <sbId>/
//     corpus/sources/   ← documents sources bruts (PDF, DOCX, XLSX…)
//     reports/          ← rapports globaux (run-reports, explain, synthese)
//     workspace/        ← entities (chacune avec sources/ + reports/)
//     config.json       ← métadonnées (name, standard, icon, model, created)
// Puis crée la première entity obligatoire (via la même logique que POST /entities).
//
// Body : { name, standard, icon, model, entityName }
// Returns : { ok, sandbox: { id, name, … }, entity: { id, label, path } }
router.post('/sandboxes', (req, res) => {
  try {
    const { name, standard, icon, model, entityName } = req.body || {};
    if (!name || !name.trim())
      return res.status(400).json({ ok: false, error: 'Nom du sandbox manquant' });
    if (!entityName || !entityName.trim())
      return res.status(400).json({ ok: false, error: 'Nom de la première entity manquant' });

    // ID stable et déterministe — slug du nom, sans suffixe aléatoire
    const sbId = name.trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    if (!sbId)
      return res.status(400).json({ ok: false, error: 'Ce nom ne produit aucun identifiant valide.' });

    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    if (fs.existsSync(sbPath))
      return res.status(409).json({ ok: false, error: `Un sandbox nommé "${sbId}" existe déjà.` });

    // Créer la structure de dossiers du sandbox
    fs.mkdirSync(path.join(sbPath, 'corpus', 'sources'), { recursive: true });
    fs.mkdirSync(path.join(sbPath, 'reports'),            { recursive: true });
    fs.mkdirSync(path.join(sbPath, 'workspace'),          { recursive: true });

    // Écrire config.json
    const cfg = {
      name:     name.trim(),
      standard: (standard || '').trim(),
      icon:     icon || '📋',
      model:    model || 'opus',
      created:  new Date().toISOString(),
    };
    fs.writeFileSync(path.join(sbPath, 'config.json'), JSON.stringify(cfg, null, 2));

    // Créer la première entity
    const entityId = entityName.trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!entityId)
      return res.status(400).json({ ok: false, error: 'Ce nom d\'entity ne produit aucun identifiant valide.' });

    const entityPath = path.join(sbPath, 'workspace', entityId);
    fs.mkdirSync(path.join(entityPath, 'sources'), { recursive: true });
    fs.mkdirSync(path.join(entityPath, 'reports'), { recursive: true });

    res.json({
      ok: true,
      sandbox: { id: sbId, name: cfg.name, standard: cfg.standard, icon: cfg.icon, model: cfg.model, path: sbPath },
      entity:  { id: entityId, label: entityName.trim(), path: `workspace/${entityId}` },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Helpers split (WEB-061) ───────────────────────────────────────────────

/**
 * Compte les sous-PDFs dans corpus/sources/split/ (produits par ENG-104).
 * Retourne 0 si le répertoire n'existe pas ou si la source n'est pas un PDF.
 */
function computeSplitCount(sourcesDir, filename) {
  if (!/\.pdf$/i.test(filename)) return 0;
  const splitDir = path.join(sourcesDir, 'split');
  if (!fs.existsSync(splitDir)) return 0;
  try {
    return fs.readdirSync(splitDir).filter(f => {
      if (!/\.pdf$/i.test(f)) return false;
      try { return fs.statSync(path.join(splitDir, f)).isFile(); } catch { return false; }
    }).length;
  } catch { return 0; }
}

/**
 * Lit le nombre de sections déjà converties depuis .chorus-split-state-<slug>.json.
 * Retourne 0 si le fichier d'état n'existe pas encore.
 */
function readSplitConverted(sbPath, slug) {
  const stateFile = path.join(sbPath, `.chorus-split-state-${slug}.json`);
  if (!fs.existsSync(stateFile)) return 0;
  try {
    const d = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return (d.sections || []).filter(s => s.status === 'done').length;
  } catch { return 0; }
}

// ── GET /sandboxes/:sbId/corpus/sources ──────────────────────────────────
//
// Liste les fichiers de corpus/sources/ avec leur statut de conversion :
//   ✅ intégré  — un .md correspondant existe dans corpus/ ET est dans CORPUS-LOG.md avec mode 'converti'
//   ✅ converti — un .md correspondant existe dans corpus/ (converti mais pas encore enrichi dans KB)
//   ⏳ brut     — aucun .md correspondant dans corpus/
//
// Returns : { ok, sources: [{ filename, slug, ext, status, mdFile, addedAt }] }
router.get('/sandboxes/:sbId/corpus/sources', (req, res) => {
  try {
    const { sbId } = req.params;
    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    if (!fs.existsSync(sbPath))
      return res.status(404).json({ ok: false, error: `Sandbox introuvable : ${sbId}` });

    const sourcesDir = path.join(sbPath, 'corpus', 'sources');
    const corpusDir  = path.join(sbPath, 'corpus');

    if (!fs.existsSync(sourcesDir))
      return res.json({ ok: true, sources: [] });

    // Lire CORPUS-LOG.md pour connaître les fichiers déjà intégrés via chorus-feed
    const logPath = path.join(sbPath, 'corpus', 'CORPUS-LOG.md');
    const integratedSlugs = new Set();
    if (fs.existsSync(logPath)) {
      const lines = fs.readFileSync(logPath, 'utf8').split('\n');
      for (const line of lines) {
        // Lignes de tableau : | date | slug | type | mode |
        const m = line.match(/^\|\s*[\d-]+\s*\|\s*([^|]+?)\s*\|\s*[^|]+\s*\|\s*([^|]+?)\s*\|/);
        if (m && m[2] && /enrich|intégr/i.test(m[2])) integratedSlugs.add(m[1].trim());
      }
    }

    // Lister les .md dans corpus/ (hors sources/)
    const corpusMds = new Set();
    if (fs.existsSync(corpusDir)) {
      for (const f of fs.readdirSync(corpusDir)) {
        if (f.endsWith('.md')) corpusMds.add(f);
      }
    }

    const rawFiles = fs.readdirSync(sourcesDir)
      .filter(f => {
        if (f.startsWith('.')) return false;
        // Exclude subdirectories (e.g. split/ created by ENG-104 large-PDF split)
        try { return fs.statSync(path.join(sourcesDir, f)).isFile(); } catch { return false; }
      });

    const sources = rawFiles.map(filename => {
      const ext  = path.extname(filename).toLowerCase();
      const base = path.basename(filename, ext);
      const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

      // Chercher un .md correspondant dans corpus/ (préfixe NNN- et suffixe
      // de mode ignorés : -text, -vision, -content ajoutés par chorus-pdf/xml/word)
      const mdFile = [...corpusMds].find(m => {
        const mBase = path.basename(m, '.md')
          .replace(/^\d+-/, '')
          .replace(/-(text|vision|content)$/, '');
        return mBase === slug || mBase === base.toLowerCase();
      }) || null;

      let status = 'raw';          // ⏳ brut
      if (mdFile && integratedSlugs.has(slug)) status = 'integrated';  // ✅ intégré
      else if (mdFile)                          status = 'converted';   // ✅ converti

      let addedAt = null;
      try { addedAt = fs.statSync(path.join(sourcesDir, filename)).mtime.toISOString(); } catch {}

      const split_count     = computeSplitCount(sourcesDir, filename);
      const split_converted = split_count > 0 ? readSplitConverted(sbPath, slug) : 0;
      return { filename, slug, ext, status, mdFile, addedAt, split_count, split_converted };
    });

    // Tri : intégrés en premier, puis convertis, puis bruts, par date desc
    const order = { integrated: 0, converted: 1, raw: 2 };
    sources.sort((a, b) => order[a.status] - order[b.status] || (b.addedAt || '').localeCompare(a.addedAt || ''));

    // Flags supplémentaires (WEB-008 Phase 1 + 2)
    const wipPresent = fs.existsSync(path.join(sbPath, '.chorus-wip.md'));

    // KB amorcée : au moins un .org dans agent/chorus/
    let kbModeled = false;
    const agentChorusDir = path.join(sbPath, 'agent', 'chorus');
    if (fs.existsSync(agentChorusDir)) {
      kbModeled = fs.readdirSync(agentChorusDir).some(f => f.endsWith('.org'));
    }

    // Branches corpus-add/* actives (Phase 2 — rollback/merge)
    let corpusAddBranches = [];
    try {
      const branchOut = execSync('git branch --list "corpus-add/*"', { cwd: sbPath, encoding: 'utf8' });
      corpusAddBranches = branchOut.split('\n')
        .map(l => l.replace(/^\*?\s+/, '').trim())
        .filter(Boolean)
        .map(branch => {
          // Extraire NNN et slug depuis le nom de branche "corpus-add/NNN-slug"
          const m = branch.match(/^corpus-add\/(\d+)-(.+)$/);
          return m ? { branch, nnn: m[1], slug: m[2] } : { branch, nnn: null, slug: null };
        });
    } catch {}

    // Rapport d'impact existant ? (produit par chorus-corpus-add --dry-run)
    const hasImpactReport = fs.existsSync(path.join(sbPath, 'corpus-add-report.md'));

    // ENG-076 P2/P3 — flags scoping + directives pour les boutons corpus
    const hasScoping = fs.existsSync(path.join(sbPath, 'SCOPING.md'));
    let scopingConfirmed = false;
    if (hasScoping) {
      try {
        const scopingContent = fs.readFileSync(path.join(sbPath, 'SCOPING.md'), 'utf8');
        scopingConfirmed = /^#?\s*CONFIRMED/m.test(scopingContent) ||
                           /status:\s*CONFIRMED/i.test(scopingContent) ||
                           /^## Status\s*\n\s*CONFIRMED/m.test(scopingContent);
      } catch {}
    }
    const hasCorpusDirectives = fs.existsSync(path.join(sbPath, 'CORPUS-DIRECTIVES.md'));

    res.json({ ok: true, sources, wipPresent, kbModeled, corpusAddBranches, hasImpactReport,
               hasScoping, scopingConfirmed, hasCorpusDirectives });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /sandboxes/:sbId/corpus/sources ─────────────────────────────────
//
// Dépôt brut d'un ou plusieurs fichiers dans corpus/sources/.
// Pas de conversion — l'opérateur déclenche la conversion explicitement
// depuis la section Sources (via terminal ECA) ou lors de l'ajout (toggle Oui).
//
// Body : multipart/form-data, champ 'files' (N fichiers)
// Returns : { ok, files: [{ filename, size, path }] }
router.post('/sandboxes/:sbId/corpus/sources', corpusUpload.array('files', 20), (req, res) => {
  try {
    const { sbId } = req.params;
    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    if (!fs.existsSync(sbPath))
      return res.status(404).json({ ok: false, error: `Sandbox introuvable : ${sbId}` });

    const sourcesDir = path.join(sbPath, 'corpus', 'sources');
    fs.mkdirSync(sourcesDir, { recursive: true });

    if (!req.files || req.files.length === 0)
      return res.status(400).json({ ok: false, error: 'Aucun fichier reçu.' });

    const saved = [];
    for (const file of req.files) {
      // Conserver le nom original (sanitisé) — pas de renommage NNN- ici,
      // la numérotation se fait lors de la conversion dans corpus/
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._\-()[\] ]/g, '_');
      const dest = path.join(sourcesDir, safeName);
      fs.copyFileSync(file.path, dest);
      try { fs.unlinkSync(file.path); } catch {}
      const ext = path.extname(safeName).toUpperCase().slice(1) || 'FILE';
      saved.push({ filename: safeName, size: file.size, path: `corpus/sources/${safeName}`, ext });
    }

    // Écrire une entrée dans CORPUS-LOG.md (WEB-008 Phase 1)
    const logPath = path.join(sbPath, 'corpus', 'CORPUS-LOG.md');
    const today = new Date().toISOString().slice(0, 10);
    if (!fs.existsSync(logPath)) {
      fs.mkdirSync(path.join(sbPath, 'corpus'), { recursive: true });
      fs.writeFileSync(logPath,
        `# Corpus log — ${sbId}\n\n` +
        `| Date | Slug | Type | Mode |\n` +
        `|------|------|------|------|\n`
      );
    }
    for (const f of saved) {
      const slugLine = path.basename(f.filename, path.extname(f.filename))
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      fs.appendFileSync(logPath,
        `| ${today} | ${slugLine} | ${f.ext} | dépôt brut (conversion différée) |\n`
      );
    }

    res.json({ ok: true, files: saved });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /sandboxes/:sbId/corpus/passthrough ──────────────────────────────
//
// Copie un fichier .md/.txt depuis corpus/sources/ vers corpus/NNN-<slug>.md.
// (passthrough : fichiers déjà en Markdown, pas de conversion ECA nécessaire)
// Returns : { ok, mdFile } ou { ok: false, error }
router.post('/sandboxes/:sbId/corpus/passthrough', express.json(), (req, res) => {
  try {
    const { sbId } = req.params;
    const { filename } = req.body || {};
    if (!filename) return res.status(400).json({ ok: false, error: 'Paramètre filename manquant.' });

    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    const srcPath    = path.join(sbPath, 'corpus', 'sources', filename);
    const corpusDir  = path.join(sbPath, 'corpus');
    if (!fs.existsSync(srcPath))
      return res.status(404).json({ ok: false, error: `Fichier introuvable : corpus/sources/${filename}` });

    // Déterminer NNN suivant
    let maxNnn = 0;
    if (fs.existsSync(corpusDir)) {
      for (const f of fs.readdirSync(corpusDir)) {
        const m = f.match(/^(\d+)-/);
        if (m) maxNnn = Math.max(maxNnn, parseInt(m[1], 10));
      }
    }
    const nnn   = String(maxNnn + 1).padStart(3, '0');
    const ext   = path.extname(filename);
    const base  = path.basename(filename, ext);
    const slug  = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const mdFile = `${nnn}-${slug}.md`;
    const dest   = path.join(corpusDir, mdFile);

    fs.mkdirSync(corpusDir, { recursive: true });
    fs.copyFileSync(srcPath, dest);

    // CORPUS-LOG.md
    const logPath = path.join(corpusDir, 'CORPUS-LOG.md');
    const today   = new Date().toISOString().slice(0, 10);
    if (!fs.existsSync(logPath)) {
      fs.writeFileSync(logPath,
        `# Corpus log — ${sbId}\n\n| Date | Slug | Type | Mode |\n|------|------|------|------|\n`);
    }
    fs.appendFileSync(logPath, `| ${today} | ${slug} | MD | passthrough (copie directe) |\n`);

    res.json({ ok: true, mdFile });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /sandboxes/:sbId/corpus/impact-report ─────────────────────────────
//
// Lit le fichier corpus-add-report.md produit par chorus-corpus-add --dry-run.
// Returns : { ok, content: string } ou { ok: false, error }
router.get('/sandboxes/:sbId/corpus/impact-report', (req, res) => {
  try {
    const { sbId } = req.params;
    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    const reportPath = path.join(sbPath, 'corpus-add-report.md');
    if (!fs.existsSync(reportPath))
      return res.json({ ok: false, error: 'corpus-add-report.md introuvable — lancez --dry-run d\'abord.' });

    const content = fs.readFileSync(reportPath, 'utf8');
    res.json({ ok: true, content });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /sandboxes/:sbId/corpus/branches ──────────────────────────────────
//
// Liste les branches corpus-add/* actives dans le sandbox git.
// Returns : { ok, branches: [{ branch, nnn, slug }] }
router.get('/sandboxes/:sbId/corpus/branches', (req, res) => {
  try {
    const { sbId } = req.params;
    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    if (!fs.existsSync(sbPath))
      return res.status(404).json({ ok: false, error: `Sandbox introuvable : ${sbId}` });

    let branches = [];
    try {
      const out = execSync('git branch --list "corpus-add/*"', { cwd: sbPath, encoding: 'utf8' });
      branches = out.split('\n')
        .map(l => l.replace(/^\*?\s+/, '').trim())
        .filter(Boolean)
        .map(branch => {
          const m = branch.match(/^corpus-add\/(\d+)-(.+)$/);
          return m ? { branch, nnn: m[1], slug: m[2] } : { branch, nnn: null, slug: null };
        });
    } catch {}

    res.json({ ok: true, branches });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /sandboxes/:sbId/corpus/merge/:nnn ───────────────────────────────
//
// Merge la branche corpus-add/<NNN>-<slug> dans la branche courante (--no-ff).
// Returns : { ok, message }
router.post('/sandboxes/:sbId/corpus/merge/:nnn', (req, res) => {
  try {
    const { sbId, nnn } = req.params;
    let sbPath;
    try { sbPath = path.join(chorus.SANDBOXES_DIR(), sbId); }
    catch (e) { return res.status(500).json({ ok: false, error: e.message }); }

    if (!fs.existsSync(sbPath))
      return res.status(404).json({ ok: false, error: `Sandbox introuvable : ${sbId}` });

    // Trouver la branche corpus-add/<NNN>-*
    let targetBranch;
    try {
      const out = execSync(`git branch --list "corpus-add/${nnn}-*"`, { cwd: sbPath, encoding: 'utf8' });
      targetBranch = out.split('\n').map(l => l.replace(/^\*?\s+/, '').trim()).filter(Boolean)[0];
    } catch (e) {
      return res.status(400).json({ ok: false, error: `Branche corpus-add/${nnn}-* introuvable` });
    }

    if (!targetBranch)
      return res.status(400).json({ ok: false, error: `Aucune branche corpus-add/${nnn}-* trouvée` });

    // Vérifier qu'on n'est pas déjà sur la branche à merger
    const currentBranch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: sbPath, encoding: 'utf8' }).trim();
    if (currentBranch === targetBranch)
      return res.status(400).json({ ok: false, error: 'Déjà sur la branche cible — impossible de self-merger.' });

    execSync(
      `git merge --no-ff "${targetBranch}" -m "corpus-add: integrate ${targetBranch} [WEB-008]"`,
      { cwd: sbPath, encoding: 'utf8' }
    );

    // Mettre à jour CORPUS-LOG.md avec statut intégré
    const logPath = path.join(sbPath, 'corpus', 'CORPUS-LOG.md');
    if (fs.existsSync(logPath)) {
      const today = new Date().toISOString().slice(0, 10);
      const slugFromBranch = targetBranch.replace(/^corpus-add\/\d+-/, '');
      fs.appendFileSync(logPath,
        `| ${today} | ${slugFromBranch} | — | intégré via chorus-corpus-add (WEB-008 merge) |\n`
      );
    }

    res.json({ ok: true, message: `Branche ${targetBranch} mergée avec succès.` });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Helpers exportés pour les tests unitaires (WEB-061)
router.computeSplitCount   = computeSplitCount;
router.readSplitConverted  = readSplitConverted;

module.exports = router;
