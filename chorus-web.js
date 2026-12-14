// Version 17
// ─── STATE ────────────────────────────────────────────────────
let db = null;
let currentSandbox = null;
let currentEntityId = null;
let currentProject = null;
let pipelineRunning = false;

const SETTINGS = {
  // workspace / eca / models / pipeline : read-only, real values
  // loaded dynamically from /api/eca/info (cf. refreshModelsReadonly,
  // refreshServicesModalData) — no longer editable or persisted here.
  // Exception : eca.terminalTimeoutMinutes (configurable, voir panneau
  // Config § ECA Server) — contrôle la durée max d'attente d'une
  // session terminal (POST /terminal) avant abandon côté webapp. Le
  // skill ECA peut continuer de tourner après ce délai (ce réglage ne
  // pilote que l'écoute SSE webapp, pas le serveur eca-server) — voir
  // server/routes/terminal.js § timeoutHandle.
  eca: {
    terminalTimeoutMinutes: 60,
  },
  ui: {
    theme: 'dark', // 'dark' | 'light' | 'system'
    language: 'fr', // 'fr' | 'en'
    density: 'normal', // 'compact' | 'normal'
    notifications: true,
  },
};

// ─── DATA STORES (populated at runtime by initFromServer → GET /api/scan) ─────
const SANDBOXES  = [];   // filled by initFromServer()
const ENTITIES   = {};   // filled by initFromServer()
const PROJECTS   = {};   // filled by initFromServer()
const CORPUS_DATA = {};  // filled by initFromServer() / per-sandbox API calls

// ─── INIT ─────────────────────────────────────────────────────
function init() {
  renderGlobalDashboard();
  renderSidebar();
}

// ─── SERVER INTEGRATION MVP0 ──────────────────────────────────
// Replaces simulated data (SANDBOXES/ENTITIES/PROJECTS) with real
// data scanned from $CHORUS_HOME via GET /api/scan.
// If the server does not respond, the PoC continues in simulation mode.
const API = (location.origin && location.origin !== 'null') ? location.origin : 'http://localhost:3000';

// ─── MCP FETCH HELPER (WEB-043) ────────────────────────────────────────────
// Proxy vers GET /api/mcp/:tool avec gestion transparente du fallback.
// Lance une erreur avec isMcpDown=true si 503 (MCP indisponible).
async function mcpFetch(tool, params = {}) {
  const qs = Object.keys(params).length
    ? '?' + new URLSearchParams(params).toString() : '';
  const r = await fetch(`${API}/api/mcp/${tool}${qs}`);
  const d = await r.json().catch(() => ({}));
  if (r.status === 503) throw Object.assign(new Error('MCP_UNAVAILABLE'), { isMcpDown: true });
  if (!r.ok) throw new Error(d.error || d.message || `HTTP ${r.status}`);
  return d;
}

// ─── LIGHTWEIGHT SANDBOX ENTRY FROM MCP SCAN_ALL (WEB-043) ────────────────
// Construit un entry SANDBOXES minimal depuis les données légères de
// chorus_scan_all (pas de entities/projects — peuplés à la demande via
// chorus_sandbox_detail quand l'utilisateur clique sur le sandbox).
function buildSandboxEntryFromMcpLight(mcp, iconIndex) {
  return {
    sandbox: {
      id:               mcp.id,
      name:             mcp.name,
      icon:             mcp.icon || SANDBOX_ICONS[(iconIndex ?? 0) % SANDBOX_ICONS.length],
      color:            '#64748B',
      standard:         mcp.standard || mcp.norm || '—',
      desc:             mcp.desc || '',
      projects_total:   mcp.project_count   || 0,
      projects_imported: mcp.projects_imported || 0,
      runs:             0,
      last_run:         mcp.last_run_date   || null,
      compliance_avg:   mcp.compliance_avg  ?? null,
      last_run_entity:  null,
      last_run_project: null,
      testing:          { iso: null, edges: null, cross: null, scale: null },
      kbModeled:            !!mcp.kb_modeled,
      hasScoping:           !!mcp.has_scoping,
      hasCorpusDirectives:  !!mcp.has_corpus_directives,
      strengthenReport: null,
      fixHistory:       null,
      feedStatus:       mcp.feed_status_summary
                          ? { status: mcp.feed_status_summary } : null,
      _mcpLight:        true,  // marqueur : données complètes pas encore chargées
    },
    entities: [],
    projects: [],
  };
}

// ─── LOAD PROJECT DETAIL (WEB-046) ────────────────────────────────────────
// Recharge les données d'un projet depuis chorus_project_detail et met à jour
// PROJECTS[sbId]. Retourne le projet mis à jour ou null en cas d'erreur.
async function loadProjectDetail(sbId, entityId, projId) {
  try {
    const d = await mcpFetch('chorus_project_detail', {
      sandbox: sbId, entity: entityId, project_slug: projId,
    });
    if (!d.ok || !d.project) throw new Error('Réponse vide');
    // Mettre à jour le cache PROJECTS
    if (!PROJECTS[sbId]) PROJECTS[sbId] = [];
    const idx = PROJECTS[sbId].findIndex(p => p.id === projId);
    if (idx >= 0) {
      PROJECTS[sbId][idx] = { ...PROJECTS[sbId][idx], ...d.project };
      return PROJECTS[sbId][idx];
    }
    PROJECTS[sbId].push(d.project);
    return d.project;
  } catch (err) {
    if (err.isMcpDown) return null; // MCP down — continuer avec cache
    console.warn('loadProjectDetail:', err.message);
    return null;
  }
}

// WEB-046 : expose _lastProjectRefreshTs globalement pour les tests E2E
window._lastRefreshTs = 0;

// WEB-046 — Met à jour l'indicateur "Mis à jour il y a X"
function _updateRefreshTimestamp() {
  window._lastRefreshTs = Date.now();
  const el  = document.getElementById('pv-refresh-timestamp');
  const sep = document.getElementById('pv-refresh-sep');
  if (!el) return;
  el.hidden = false;
  if (sep) sep.hidden = false;
  el.textContent = 'À l\'instant';
  el.classList.remove('refreshing');
  // Mettre à jour le texte toutes les 30s
  if (el._refreshTimer) clearInterval(el._refreshTimer);
  el._refreshTimer = setInterval(() => {
    const ago = Math.round((Date.now() - window._lastRefreshTs) / 1000);
    if (ago < 60)      el.textContent = `mis à jour il y a ${ago}s`;
    else if (ago < 3600) el.textContent = `mis à jour il y a ${Math.floor(ago / 60)} min`;
    else               el.textContent = `mis à jour il y a ${Math.floor(ago / 3600)} h`;
  }, 30000);
}

// ─── LOAD SANDBOX DETAIL (WEB-043) ────────────────────────────────────────
// Charge le détail complet d'un sandbox via chorus_sandbox_detail et met à
// jour SANDBOXES/ENTITIES/PROJECTS. Appelé lazily au clic (selectSandbox)
// et par refreshSandboxReports.
async function loadSandboxDetail(sbId) {
  try {
    const d = await mcpFetch('chorus_sandbox_detail', { sandbox: sbId });
    if (!d.ok || !d.sandbox) throw new Error('detail vide');
    const sb = d.sandbox;
    const iconIndex = Math.max(0, SANDBOXES.findIndex(s => s.id === sbId));
    const entry = buildSandboxEntry(sb, iconIndex);
    const idx = SANDBOXES.findIndex(s => s.id === sbId);
    if (idx >= 0) SANDBOXES[idx] = entry.sandbox; else SANDBOXES.push(entry.sandbox);
    ENTITIES[sbId] = entry.entities;
    PROJECTS[sbId] = entry.projects;
    return entry;
  } catch (err) {
    if (err.isMcpDown) {
      // Fallback vers /api/sandboxes/:id
      const r = await fetch(`${API}/api/sandboxes/${sbId}`);
      if (!r.ok) return null;
      const { sandbox: sb } = await r.json();
      if (!sb) return null;
      const iconIndex = Math.max(0, SANDBOXES.findIndex(s => s.id === sbId));
      const entry = buildSandboxEntry(sb, iconIndex);
      const idx = SANDBOXES.findIndex(s => s.id === sbId);
      if (idx >= 0) SANDBOXES[idx] = entry.sandbox; else SANDBOXES.push(entry.sandbox);
      ENTITIES[sbId] = entry.entities;
      PROJECTS[sbId] = entry.projects;
      return entry;
    }
    console.warn('loadSandboxDetail: erreur —', err.message);
    return null;
  }
}

async function initFromServer() {
  try {
    // ── MCP-first : chorus_scan_all (léger, sans .org agents) ─────────
    let sandboxes = null;
    let usedMcp = false;
    try {
      const d = await mcpFetch('chorus_scan_all');
      if (d.ok && d.sandboxes) { sandboxes = d.sandboxes; usedMcp = true; }
    } catch (mcpErr) {
      if (!mcpErr.isMcpDown) throw mcpErr;
      // MCP down → fallback ci-dessous
    }

    // ── Fallback : /api/scan complet ───────────────────────────────────
    if (!sandboxes) {
      const r = await fetch(`${API}/api/scan`);
      if (!r.ok) throw new Error(await r.text());
      ({ sandboxes } = await r.json());
    }

    SANDBOXES.length = 0;
    Object.keys(PROJECTS).forEach(k => delete PROJECTS[k]);
    Object.keys(ENTITIES).forEach(k => delete ENTITIES[k]);

    sandboxes.forEach((sb, i) => {
      let entry;
      if (usedMcp) {
        // Données légères depuis chorus_scan_all : entities/projects vides
        // (chargés à la demande via loadSandboxDetail au clic)
        entry = buildSandboxEntryFromMcpLight(sb, i);
      } else {
        // Données complètes depuis /api/scan
        entry = buildSandboxEntry(sb, i);
      }
      SANDBOXES.push(entry.sandbox);
      ENTITIES[sb.id] = entry.entities;
      PROJECTS[sb.id] = entry.projects;
    });

    renderGlobalDashboard();
    renderSidebar();

    // ── Lazy badges SP/Coverage sur les cartes kbModeled (WEB-043 T03) ──
    if (usedMcp) {
      _loadSpBadgesLazy();
    }

  } catch (err) {
    console.warn('Serveur MVP0 non disponible — mode simulation', err.message);
  }
}

// Charge les badges SP/Coverage de façon lazy pour les sandboxes kbModeled.
// Un seul appel chorus_coverage_report par sandbox, en arrière-plan.
async function _loadSpBadgesLazy() {
  for (const sb of SANDBOXES) {
    if (!sb.kbModeled) continue;
    const el = document.getElementById(`sb-cov-${sb.id}`);
    if (!el) continue;
    try {
      const d = await mcpFetch('chorus_coverage_report', { sandbox: sb.id });
      if (!d) continue;
      let badge = '';
      if (d.sp2)        badge = `<span class="sb-coverage-badge" style="background:rgba(16,185,129,.18);color:#10b981">SP2</span>`;
      else if (d.sp1)   badge = `<span class="sb-coverage-badge" style="background:rgba(16,185,129,.12);color:#10b981">SP1</span>`;
      else if (d.coverage_pct != null) badge = `<span class="sb-coverage-badge" style="background:rgba(100,116,139,.12);color:var(--text-secondary)">${d.coverage_pct}%</span>`;
      if (badge) { el.innerHTML = badge; el.style.display = 'inline'; }
    } catch { /* silencieux — badge absent si MCP down */ }
  }
}

// Descending chronological sort (most recent first) of a report list —
// used by all panels displaying a list of run reports (pipeline panel,
// overview/"Reports" tab of the project page, history).
// Priority to `dateTime` (full timestamp, most precise — ISO or
// YYYY-MM-DDTHH:MM:SS); falls back to `date` (day only) if `dateTime`
// is absent; entries with no known date are pushed to the end of the list.
function sortReportsByDateDesc(reports) {
  return [...(reports || [])].sort((a, b) => {
    const da = a.dateTime || a.date || null;
    const db = b.dateTime || b.date || null;
    if (!da && !db) return 0;
    if (!da) return  1;
    if (!db) return -1;
    return new Date(db) - new Date(da);
  });
}

/**
 * Ouvre le terminal en mode 'report' et lance automatiquement :
 *   chorus-check-report <sbId> workspace/<entityId>/reports/<run-report.json> --explain --summary
 * Remplace les anciens boutons 📋 (summary) / 💡 (explain) par un seul bouton
 * "🔍 Analyse" qui génère les deux rapports sans relancer le pipeline (ENG-069).
 */
function lvlTermAnalyseRun(sbId, entityId, projId, projName, reportFile, explainFile, syntheseFile) {
  const cmd = `chorus-check-report ${sbId} workspace/${entityId}/reports/${reportFile} --explain --summary`;
  openLevelTerminal(
    'report',
    { sbId, entityId, projId, projName, reportFile, explainFile, syntheseFile },
    cmd
  );
}

const SANDBOX_ICONS = ['🔐','📜','🏗️','♿','🏥','☁️','⚖️','🌍','📋'];

// Builds the { sandbox, entities, projects } entry expected by
// SANDBOXES/ENTITIES/PROJECTS from a raw sandbox object returned by
// the backend (same shape as each element of /api/scan or the single object
// from /api/sandboxes/:sbId). Factored out of initFromServer() to be
// reusable by refreshSandboxReports() (targeted refresh of a single sandbox
// after a run.pl / chorus-check / chorus-complete-report launched from the
// interactive ECA terminal — see its caller for context).
function buildSandboxEntry(sb, iconIndex) {
  const entityList = sb.entities || [];
  const allProjects = entityList.flatMap(e => e.projects || []);
  const imported = allProjects.filter(p => p.state === 'imported').length;
  const runs     = allProjects.filter(p => p.reportFile).length;
  const dates    = allProjects.map(p => p.reportData?.date).filter(Boolean).sort();

  // Conformité moyenne — moyenne des % de conformité sur tous les projets
  // ayant un rapport (évite de diluer avec les projets non encore exécutés).
  // Exclure les projets FAILED : leur score est non fiable (pipeline non terminé normalement).
  const runProjects = allProjects.filter(p => p.reportData && p.compliance != null && p.verdict !== 'FAILED');
  const complianceAvg = runProjects.length > 0
    ? Math.round(runProjects.reduce((s, p) => s + p.compliance, 0) / runProjects.length)
    : null;

  // Dernier run : entity + projet ayant la date de rapport la plus récente.
  let lastRunEntity = null, lastRunProject = null, lastRunDate = null;
  for (const e of entityList) {
    for (const p of (e.projects || [])) {
      const d = p.reportData?.date || null;
      if (d && (!lastRunDate || d > lastRunDate)) {
        lastRunDate = d; lastRunEntity = e.id; lastRunProject = p.id;
      }
    }
  }

  const sandbox = {
    id: sb.id,
    name: sb.name,
    icon: SANDBOX_ICONS[(iconIndex ?? 0) % SANDBOX_ICONS.length],
    color: '#64748B',
    desc: sb.desc || '',
    standard: sb.standard || sb.norm || '—',
    projects_total: allProjects.length,
    projects_imported: imported,
    runs,
    last_run: dates.length ? dates[dates.length - 1] : null,
    compliance_avg:   complianceAvg,
    last_run_entity:  lastRunEntity,
    last_run_project: lastRunProject,
    testing:         sb.testing         || { iso: null, edges: null, cross: null, scale: null },
    kbModeled:            !!sb.kbModeled,
    hasScoping:           !!sb.hasScoping,
    hasCorpusDirectives:  !!sb.hasCorpusDirectives,
    // strengthenReport — rapport chorus-strengthen (.last-strengthen-report.json)
    // lu par scanner.js § readLastStrengthenReport. Absent du rebuild initial →
    // renderKbConvergenceWorkflow affichait "Jamais analysé" après refreshSandboxReports.
    strengthenReport: sb.strengthenReport || null,
    // fixHistory — historique chorus-fix (.last-fix-history.json)
    // lu par scanner.js § readLastFixHistory. Persiste après convergence (total_gaps=0)
    // → permet d'afficher les corrections appliquées même quand strengthen montre 0 gap.
    fixHistory: sb.fixHistory || null,
    // feedStatus — état du checkpoint chorus-feed --unattended
    // (.chorus-unattended-state.json, lu par scanner.js § readFeedStatus).
    // ⚠️ Champ manquant ici jusqu'au 2026-11-04 : updateConfirmFeedBtn()
    // recevait donc toujours `null` au chargement initial de la page
    // (currentSandbox.feedStatus était undefined), forçant systématiquement
    // la branche "pas encore de checkpoint" — bouton "✅ Confirmer → Feed"
    // avec onclick = launchConfirmFeed() SANS ARGUMENT, quel que soit l'état
    // réel du fichier sur disque (passes_done, next_action, etc. tous perdus
    // jusqu'au premier tick du polling, lui-même jamais démarré pour la même
    // raison — cf. selectSandbox()'s `if (currentSandbox.hasScoping &&
    // currentSandbox.feedStatus)` guard, toujours faux sans ce champ).
    feedStatus: sb.feedStatus || null,
  };

  const entities = entityList.map(e => ({
    id:    e.id,
    label: e.label || e.id,
    path:  `workspace/${e.id}`,
  }));

  const projects = entityList.flatMap(e => (e.projects || []).map(p => {
    // run.pl pipeline report (verdict + count) — at most one, the
    // most recent known for this project.
    // p.reportFile is already relative to workspace/<entity>/ — either
    // "reports/xxx.json" (current convention), "../../reports/xxx.json"
    // (legacy sandbox root), or a plain markdown filename
    // ("compliance-report-xxx.md", implicitly under reports/).
    // All run-reports (most recent first for display)
    const runReportEntry = (p.runEntries && p.runEntries.length
      ? [...p.runEntries].reverse()   // most recent first
      : p.reportFile ? [{ file: p.reportFile, dir: null, data: p.reportData }] : []
    ).map(entry => {
      const fname = entry.file;
      const rdata = entry.data || p.reportData || {};
      const relPath = fname
        ? (/^reports\//.test(fname) ? fname : `reports/${fname}`)
        : null;
      return {
        icon:  '📋', kind: 'run', label: fname || p.reportFile,
        desc:  `${rdata.pipeline_solved ? 'SOLVED' : (p.verdict || '?')} · ${rdata.n_conforme ?? p.reportData?.conformes ?? 0}/${rdata.n_total ?? p.frames ?? 0} CONFORMES`,
        path:  relPath ? `sandboxes/${sb.id}/workspace/${e.id}/${relPath}` : '',
        date:  (rdata.generated_at || p.reportData?.date || '').slice(0,10) || new Date().toISOString().slice(0,10),
        dateTime: rdata.generated_at || p.reportData?.date || null,
        run:   'run.pl',
        explain_file:  entry.explain_file  ?? null,
        synthese_file: entry.synthese_file ?? null,
      };
    });

    // chorus-check reports (synthese-/explain-*.md) — only those
    // NOT already linked by timestamp to an existing run-report.
    // Linked files are already accessible via the 📋/💡 buttons on
    // their run row — duplicating them here would cause confusion.
    const linkedByRun = new Set(
      runReportEntry.flatMap(r => [r.explain_file, r.synthese_file]).filter(Boolean)
    );
    const checkReportEntries = (p.checkReports || [])
      .filter(filename => !linkedByRun.has(filename))
      .map(filename => {
        // Production date extracted from the filename — two formats
        // coexist depending on origin: YYYYMMDD-HHMMSS (ECA skill /
        // terminal, cf. chorus-complete-report.md et al.) or YYYYMMDD
        // only (legacy server.js § writeCheckReport, ROUTE 4
        // /check?action=). These reports have no structured date field
        // of their own (unlike run-reports which carry generated_at
        // in their JSON) — without this extraction they could never
        // be sorted or display a date in the UI (see chorus-web.html
        // § report lists).
        const tsMatch = filename.match(/-(\d{4})(\d{2})(\d{2})(?:-(\d{2})(\d{2})(\d{2}))?\.md$/);
        const date = tsMatch ? `${tsMatch[1]}-${tsMatch[2]}-${tsMatch[3]}` : null;
        // Full timestamp (minute precision if available, otherwise 00:00:00) —
        // used for chronological sorting of report lists; `date` (day only)
        // remains the displayed format, unchanged for compat with existing
        // code that already depends on it (pvReportRow, day-grouping in
        // openHistoryModal, etc.).
        const dateTime = tsMatch
          ? `${tsMatch[1]}-${tsMatch[2]}-${tsMatch[3]}T${tsMatch[4]||'00'}:${tsMatch[5]||'00'}:${tsMatch[6]||'00'}`
          : null;
        return {
          icon: filename.startsWith('explain-') ? '💡' : '📋',
          kind: filename.startsWith('explain-') ? 'explain' : 'summary',
          label: filename,
          desc: filename.startsWith('explain-')
            ? 'Explications règle par règle (chorus-check --explain)'
            : 'Synthèse 1 page (chorus-check --summary)',
          path: `sandboxes/${sb.id}/workspace/${e.id}/reports/${filename}`,
          date,
          dateTime,
          run: filename.startsWith('explain-') ? 'chorus-check --explain' : 'chorus-check --summary',
        };
      });

    // Journal de décisions terminologiques (thesaurus-log-<slug>.md)
    const thesLogEntry = p.thesaurusLog ? [{
      icon:  '📒',
      kind:  'thesaurus-log',
      label: p.thesaurusLog,
      desc:  'Journal de décisions terminologiques (résolutions depuis l\'onglet Thésaurus)',
      path:  `sandboxes/${sb.id}/workspace/${e.id}/reports/${p.thesaurusLog}`,
      date:  null,
      dateTime: null,
      run:   null,
    }] : [];

    return {
      id: p.id,
      name: p.name,
      type: 'pdf',
      entity: e.id,
      sourceFile:     p.sourceFile     || null,
      sourceBasename: p.sourceBasename || null,
      frames: p.frames || 0,
      evidence: 0,
      state: p.state,
      compliance: p.compliance,
      nonConformes: p.reportData?.nonConformes ?? null,
      aConfirmer:   p.reportData?.aConfirmer   ?? null,
      lastRun:    p.reportData?.date || null,
      importDate: (p.imports && p.imports.length)
        ? [...p.imports].sort((a,b) => (b.date||'') > (a.date||'') ? 1 : -1)[0].date || null
        : null,
      verdict: p.verdict,
      imports: p.imports || [],
      reports: [...runReportEntry, ...checkReportEntries, ...thesLogEntry],
      corpus: [],
      audit:  p.audit  || null,
    };
  }));

  return { sandbox, entities, projects };
}

// Targeted refresh of a single sandbox — called after an interactive ECA
// terminal (level 'project'/'report') may have produced new reports
// (run.pl relaunched, chorus-check --summary/--explain, chorus-complete-report)
// WITHOUT going through the direct SSE stream of runPipeline()/runChorusCheckAction()
// (which already update PROJECTS[...] locally). Without this call,
// window._lastReports / PROJECTS[sbId] would remain frozen on the state before
// the ECA command until the next F5 — same issue as the one fixed in
// finishPipeline()/runChorusCheckAction(), but on this distinct path.
// Best-effort: if the scan fails (network, sandbox not found), silently
// ignore rather than breaking the ongoing terminal session.
async function refreshSandboxReports(sbId) {
  if (!sbId) return;
  try {
    // WEB-043 : utiliser loadSandboxDetail (chorus_sandbox_detail + fallback /api/sandboxes/:id)
    const entry = await loadSandboxDetail(sbId);
    if (!entry) return;

    // Re-sync currentProject/_lastReports if the displayed page concerns
    // exactly this sandbox/project, so that already-rendered buttons
    // (e.g. 📊 View) reflect the new files without an F5.
    if (currentSandbox?.id === sbId) {
      currentSandbox = entry.sandbox;
      if (currentProject) {
        const freshProj = entry.projects.find(p => p.id === currentProject.id);
        if (freshProj) {
          currentProject = freshProj;
          window._lastReports = freshProj.reports || [];
        }
      }
    }

    renderSidebar();
    renderGlobalDashboard();
    if (document.getElementById('page-project')?.classList.contains('active') && currentProject) {
      const ent = entry.entities.find(e => e.id === currentProject.entity);
      renderProjectPage(currentProject, ent ? ent.label : (currentProject.entity || ''));
    } else {
      renderProjectsTab();
    }
    // Onglet "Tests" — rafraîchit les badges lastRun/convergence si l'onglet
    // est actuellement affiché sur CE sandbox (ex. après un test lancé via
    // runTestingStrategy, terminal de niveau 'sandbox' — voir levelTerminalExec).
    if (currentSandbox?.id === sbId && document.getElementById('tab-tests')?.classList.contains('active')) {
      renderTestingTab();
    }
    // Pipeline panel, if open on this project — refreshes ONLY the most
    // recent report (the one produced by the current/just-finished run),
    // not the full run-report history of the project. The pipeline execution
    // panel should show "the generated report", not a list — the full history
    // remains available via the Reports tab of the project page.
    if (!document.getElementById('pipeline-modal-overlay')?.hidden && currentProject) {
      const runReports = sortReportsByDateDesc(
        (currentProject.reports || []).filter(r => r.kind === 'run')
      );
      if (runReports.length) renderReportsList([runReports[0]]);
    }
  } catch (e) {
    console.warn('refreshSandboxReports: scan impossible —', e.message);
  }
}

// ─── PROJECT PAGE ─────────────────────────────────────────────
const TYPE_ICONS = { pdf: '📄', docx: '📝', zip: '🗜️', url: '🌐' };

async function selectProject(projId) {
  if (!currentSandbox) return;
  const sbId = currentSandbox.id;
  let proj = (PROJECTS[sbId] || []).find(p => p.id === projId);
  if (!proj) return;
  // Fix (cache thésaurus périmé entre deux projets/sessions) — _pvThesaurusCache
  // n'est sinon jamais invalidé par une simple navigation (seul un F5 complet
  // réinitialise les variables JS globales). Si l'onglet Thésaurus de ce projet
  // a déjà été consulté sous une session JS précédente (ex: avant un fix côté
  // code, ou après une session thesaurus-assistant qui a modifié les fichiers
  // sur disque), le cache en mémoire resterait silencieusement périmé sans
  // cette invalidation explicite à chaque (re)sélection de projet.
  delete _pvThesaurusCache[`${sbId}/${proj.entity}/${proj.id}`];
  // WEB-046 : revalidation lazy — toujours recharger depuis MCP à la sélection
  const fresh = await loadProjectDetail(sbId, proj.entity, projId);
  if (fresh) proj = fresh;
  currentProject = proj;

  // Breadcrumb
  const ents = (typeof ENTITIES !== 'undefined' ? ENTITIES[currentSandbox.id] : null) || [];
  const ent  = ents.find(e => e.id === proj.entity);
  const entLabel = ent ? ent.label : (proj.entity || '');

  document.getElementById('bc-sandbox').textContent = currentSandbox.name;
  if (entLabel) {
    document.getElementById('bc-entity').textContent = entLabel;
    document.getElementById('bc-entity').hidden = false;
    document.getElementById('bc-sep1').hidden   = false;
  } else {
    document.getElementById('bc-entity').hidden = true;
    document.getElementById('bc-sep1').hidden   = true;
  }
  document.getElementById('bc-project').textContent = proj.name;
  document.getElementById('bc-project').hidden = false;
  document.getElementById('bc-sep2').hidden    = false;

  // Switch page
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-project').classList.add('active');

  // Sidebar active
  document.querySelectorAll('.sandbox-item').forEach(el => el.classList.remove('active'));
  document.getElementById('sb-item-' + currentSandbox.id)?.classList.add('active');

  renderProjectPage(proj, entLabel);
  _updateRefreshTimestamp(); // WEB-046
}

function pvSwitchTab(name) {
  document.querySelectorAll('.pv-tab-btn').forEach(b => {
    const prefixMap = { apercu: 'ap', imports: 'im', rapports: 'ra', thesaurus: 'th' };
    b.classList.toggle('active', b.textContent.toLowerCase().startsWith(prefixMap[name] || name));
  });
  document.querySelectorAll('.pv-tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('pv-tab-' + name)?.classList.add('active');
  // Lazy loading — the Thesaurus panel fetches /api/sandboxes/:sbId/corpus
  // (data.thesaurus, same endpoint as the sandbox-level Corpus modal) only
  // on the first tab click, not at project open.
  if (name === 'thesaurus') renderPvThesaurusTab();
}

// Retourne uniquement les boutons d'action pour un rapport (👁️ + 🖥️).
// Used by pvReportRow and directly by the "Last run" panel.
function pvReportButtons(r, proj, sbId) {
  const isMd      = r.label && r.label.endsWith('.md');
  const isJson    = r.kind === 'run' && r.label && r.label.endsWith('.json');
  const isSummary = r.kind === 'summary';
  const isExplain = r.kind === 'explain';
  const safeProj  = (proj.name || '').replace(/'/g, "\\'");

  let viewBtn = '';
  if (isMd || isSummary || isExplain) {
    const lbl = isSummary ? '👁️ Summary' : isExplain ? '👁️ Explain' : '👁️';
    viewBtn = `<button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0"
      title="Voir ${r.label}"
      onclick="openMdView('${sbId}','${proj.entity}','${proj.id}','${r.label}')">${lbl}</button>`;
  } else if (isJson) {
    viewBtn = `<button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0"
      title="Voir ${r.label}"
      onclick="openReportView({label:'${r.label}',kind:'run',run:'run.pl'},{sbId:'${sbId}',sbName:'${(currentSandbox&&currentSandbox.name)||sbId}',entityId:'${proj.entity}',projId:'${proj.id}',projName:'${safeProj}'})">👁️</button>`;
  }

  const termBtn = `<button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0"
    title="Terminal ECA — ${r.label}"
    onclick="openLevelTerminal('report',{sbId:'${sbId}',entityId:'${proj.entity}',projId:'${proj.id}',projName:'${safeProj}',reportFile:'${r.label}',explainFile:${r.explain_file ? `'${r.explain_file}'` : 'null'},syntheseFile:${r.synthese_file ? `'${r.synthese_file}'` : 'null'}})">🖥️</button>`;

  // 📋 (synthese) et/ou 💡 (explain) si les rapports existent — 🔍 Analyse uniquement
  // si AUCUN des deux n'existe. Correction du bug ET-strict : hasSyn && hasExp affichait
  // "Analyse" même quand synthese-*.md existait seul (pas d'explain dans certains cas).
  let miniIcons = '';
  if (isJson) {
    const hasSyn = !!r.synthese_file;
    const hasExp = !!r.explain_file;
    if (!hasSyn && !hasExp) {
      // Aucun des deux → 🔍 Analyse pour les générer
      miniIcons =
        `<button class="btn btn-ghost btn-sm"
           style="padding:2px 8px;font-size:10px;flex-shrink:0;border:1px solid var(--text-muted);opacity:.8"
           title="chorus-check-report --explain --summary (sans pipeline)"
           onclick="lvlTermAnalyseRun('${sbId}','${proj.entity}','${proj.id}','${safeProj}','${r.label}',null,null)">🔍 Analyse</button>`;
    } else {
      // Au moins un existe → bouton(s) de visualisation individuel(s)
      if (hasSyn)
        miniIcons +=
          `<button class="btn btn-ghost btn-sm" title="${r.synthese_file}"
             onclick="openMdView('${sbId}','${proj.entity}','${proj.id}','${r.synthese_file}')"
             style="font-size:13px;padding:2px 6px">📋</button>`;
      if (hasExp)
        miniIcons +=
          `<button class="btn btn-ghost btn-sm" title="${r.explain_file}"
             onclick="openMdView('${sbId}','${proj.entity}','${proj.id}','${r.explain_file}')"
             style="font-size:13px;padding:2px 6px">💡</button>`;
      // Si l'un des deux manque encore, proposer un bouton "Compléter" discret
      if (!hasSyn || !hasExp)
        miniIcons +=
          `<button class="btn btn-ghost btn-sm"
             style="padding:2px 6px;font-size:10px;flex-shrink:0;opacity:.6"
             title="Générer ${!hasSyn ? 'synthese (📋)' : 'explain (💡)'} manquant"
             onclick="lvlTermAnalyseRun('${sbId}','${proj.entity}','${proj.id}','${safeProj}','${r.label}',${r.explain_file ? `'${r.explain_file}'` : 'null'},${r.synthese_file ? `'${r.synthese_file}'` : 'null'})">+</button>`;
    }
  }

  return `<div style="display:flex;align-items:center;gap:2px">${miniIcons}${viewBtn}${termBtn}</div>`;
}

// Generates the HTML for a full report row with the same buttons as the history modal.
function pvReportRow(r, proj, sbId) {
  // Date with minute precision when available (dateTime = ISO8601 or "YYYY-MM-DDTHH:MM:SS")
  const displayDate = r.dateTime
    ? r.dateTime.slice(0, 16).replace('T', ' ')
    : (r.date || '');

  // For run reports: show verdict + score (%), drop the "· N/N CONFORMES" line
  let descHtml = r.desc || '';
  if (r.kind === 'run') {
    const scoreMatch = (r.desc || '').match(/(\d+)\/(\d+)\s+CONFORMES/i);
    const verdictWord = (r.desc || '').startsWith('SOLVED') ? 'SOLVED'
      : (r.desc || '').startsWith('FAILED') ? 'FAILED' : (r.desc || '').split('·')[0].trim();
    const verdictColor = verdictWord === 'SOLVED' ? 'var(--success)'
      : verdictWord === 'FAILED' ? 'var(--error)' : 'inherit';
    let scoreHtml = '';
    if (scoreMatch) {
      const n = parseInt(scoreMatch[1]);
      const total = parseInt(scoreMatch[2]);
      const pct = Math.round(n / Math.max(total, 1) * 100);
      const pctColor = pct >= 80 ? 'var(--success)' : pct >= 50 ? 'var(--warn)' : 'var(--error)';
      scoreHtml = `&nbsp;<strong style="color:${pctColor}">${pct}%</strong>`
        + `&nbsp;<span style="color:var(--text-muted);font-size:10px">(${n}/${total})</span>`;
    }
    descHtml = `<span style="color:${verdictColor};font-weight:600">${verdictWord}</span>${scoreHtml}`;
  }

  return `
    <div class="pv-report-row">
      <span class="pv-report-icon">${r.icon || '📋'}</span>
      <div class="pv-report-info">
        <div class="pv-report-name">${r.label}</div>
        <div class="pv-report-desc">${descHtml}</div>
      </div>
      <span class="pv-report-date">${displayDate}</span>
      <div style="display:flex;gap:2px;flex-shrink:0">${pvReportButtons(r, proj, sbId)}</div>
    </div>`;
}

function renderProjectPage(proj, entLabel) {
  const sb = currentSandbox;
  const imports = proj.imports || [];
  const compColor = (proj.verdict === 'FAILED') ? 'var(--error)'
    : proj.compliance >= 80 ? 'var(--success)' : proj.compliance >= 50 ? 'var(--warn)' : 'var(--error)';

  // ── Header ───────────────────────────────────────────────────
  document.getElementById('pv-type-icon').textContent  = TYPE_ICONS[proj.type] || '📁';
  document.getElementById('pv-title').textContent      = proj.name;
  document.getElementById('pv-meta-sandbox').textContent = sb.icon + ' ' + sb.name;
  document.getElementById('pv-meta-entity').textContent  = entLabel || '—';
  const backBtn = document.getElementById('pv-btn-back-entity');
  if (backBtn) backBtn.textContent = '← ' + (entLabel || 'Entity');
  document.getElementById('pv-meta-id').textContent      = proj.id;

  // State badge removed from the header (redundant — the "Imported"/"Not imported"
  // info is already visible via the Pipeline/Re-import buttons, themselves hidden
  // based on proj.state, cf. below).
  const btnPipeline = document.getElementById('pv-btn-pipeline');
  const btnReimport = document.getElementById('pv-btn-reimport');
  btnPipeline.style.display = proj.state === 'imported'  ? '' : 'none';
  btnReimport.style.display = proj.state !== 'available' ? '' : 'none';

  // ── KPI cards ─────────────────────────────────────────────────
  document.getElementById('pv-kpi-frames').textContent    = proj.frames ?? '0';
  document.getElementById('pv-kpi-frames-sub').textContent = proj.frames ? 'corpus frames' : 'Lancer ▶ Pipeline';
  // KPI "Non conformes" — lu depuis reportData.nonConformes (direct, pas de back-calcul)
  // Le back-calcul (frames - round(compliance% × frames)) était incorrect : il incluait
  // les éléments _a_confirmer dans les non-conformes (ex: 47+4+5=56 frames, 84% → 9 au
  // lieu de 4 car round(84%×56)=47, 56-47=9 ≠ n_non_conforme=4).
  if (proj.compliance != null && proj.frames) {
    const nonconf  = proj.nonConformes ?? (proj.frames - Math.round(proj.compliance / 100 * proj.frames));
    const ncColor  = nonconf === 0 ? 'var(--success)' : nonconf <= 3 ? 'var(--warn)' : 'var(--error)';
    document.getElementById('pv-kpi-nonconf').textContent       = nonconf;
    document.getElementById('pv-kpi-nonconf').style.color       = ncColor;
    document.getElementById('pv-kpi-nonconf-sub').textContent   = nonconf === 0 ? 'tout conforme ✓' : `sur ${proj.frames} exigences`;
  } else {
    document.getElementById('pv-kpi-nonconf').textContent       = '0';
    document.getElementById('pv-kpi-nonconf').style.color       = 'var(--text-muted)';
    document.getElementById('pv-kpi-nonconf-sub').textContent   = 'Lancer ▶ Pipeline';
  }

  // KPI "À confirmer" — éléments _a_confirmer du dernier run
  const runReports = (proj.reports || []).filter(r => r.kind === 'run');
  const nAConf = proj.aConfirmer ?? null;
  const aConfEl    = document.getElementById('pv-kpi-aconfirmer');
  const aConfSub   = document.getElementById('pv-kpi-aconfirmer-sub');
  if (nAConf != null) {
    aConfEl.textContent     = nAConf || '0';
    aConfEl.style.color     = nAConf > 0 ? 'var(--warn)' : 'var(--success)';
    aConfSub.textContent    = nAConf === 0 ? 'tout résolu ✓' : `élément${nAConf > 1 ? 's' : ''} incertain${nAConf > 1 ? 's' : ''}`;
  } else {
    aConfEl.textContent     = '0';
    aConfEl.style.color     = 'var(--text-muted)';
    aConfSub.textContent    = 'Lancer ▶ Pipeline';
  }

  // KPI "Dernier run" — date + verdict SOLVED/FAILED
  const kpiLastRun = runReports[runReports.length - 1];
  if (kpiLastRun) {
    const isSolved   = (kpiLastRun.desc || '').toUpperCase().includes('SOLVED');
    const verdictLbl = isSolved ? 'SOLVED' : 'FAILED';
    const verdictClr = isSolved ? 'var(--success)' : 'var(--error)';
    document.getElementById('pv-kpi-lastrun').textContent     = kpiLastRun.date || proj.lastRun || '—';
    document.getElementById('pv-kpi-lastrun').style.color     = 'var(--text-secondary)';
    document.getElementById('pv-kpi-lastrun-sub').textContent = verdictLbl;
    document.getElementById('pv-kpi-lastrun-sub').style.color = verdictClr;
  } else if (proj.lastRun) {
    document.getElementById('pv-kpi-lastrun').textContent     = proj.lastRun;
    document.getElementById('pv-kpi-lastrun').style.color     = 'var(--text-secondary)';
    document.getElementById('pv-kpi-lastrun-sub').textContent = '';
  } else {
    document.getElementById('pv-kpi-lastrun').textContent     = 'Jamais';
    document.getElementById('pv-kpi-lastrun').style.color     = 'var(--text-muted)';
    document.getElementById('pv-kpi-lastrun-sub').textContent = 'Lancer ▶ Pipeline';
  }

  // ── Reset tabs ────────────────────────────────────────────────
  pvSwitchTab('apercu');

  // ── Tab Overview ─────────────────────────────────────────────
  let apercuHtml = '';

  // Compliance bar
  if (proj.compliance != null) {
    const conform = Math.round(proj.compliance / 100 * (proj.frames || 0));
    const _compFailed = proj.verdict === 'FAILED';
    const _failedBadge = _compFailed
      ? `<span style="font-size:10px;background:var(--error,#EF4444);color:#fff;border-radius:3px;padding:1px 6px;margin-left:6px;vertical-align:middle;font-family:'JetBrains Mono',monospace">⚠ run FAILED</span>`
      : '';
    apercuHtml += `
      <div class="pv-comp-bar-wrap">
        <div class="pv-comp-bar-label">
          <span class="pv-comp-pct" style="color:${compColor}">${proj.compliance}%</span>
          ${_failedBadge}
          <span class="pv-comp-detail">${conform} / ${proj.frames || '?'} frames conformes · last run ${proj.lastRun || '—'}</span>
        </div>
        <div class="pv-comp-bar"${_compFailed ? ' style="opacity:0.45"' : ''}>
          <div class="bar" style="width:${proj.compliance}%;background:${compColor}"></div>
        </div>
      </div>`;
  } else {
    apercuHtml += `<div class="pv-comp-bar-wrap"><div class="pv-empty">Aucune analyse de conformité disponible — lancez le pipeline.</div></div>`;
  }

  // Overview grid: last import + quick reports — sorted by date desc
  // (most recent first), consistent with other report lists in the app.
  const reports = sortReportsByDateDesc(proj.reports || []);
  const quickReports = reports.slice(0, 3);

  apercuHtml += `<div class="pv-overview-grid">`;

  // Last run card — reports is already sorted desc, so the first 'run'
  // found is indeed the most recent (no need for .reverse()).
  const lastRunReport = reports.find(r => r.kind === 'run');
  // Verdict : extrait du desc (ex: "SOLVED · 27/31 CONFORMES" ou "FAILED · …")
  const verdictRaw  = lastRunReport?.desc || '';
  const isSolved    = verdictRaw.toUpperCase().includes('SOLVED');
  const isFailed    = verdictRaw.toUpperCase().includes('FAILED');
  const verdictColor = isSolved ? 'var(--success)' : isFailed ? 'var(--error)' : 'var(--text-muted)';
  const verdictWord  = isSolved ? 'SOLVED' : isFailed ? 'FAILED' : (proj.lastRun ? '—' : null);

  apercuHtml += `<div class="pv-panel"><div class="pv-panel-title">Dernier run</div>`;
  if (proj.lastRun || lastRunReport) {
    const conform = (proj.compliance != null && proj.frames)
      ? Math.round(proj.compliance / 100 * proj.frames)
      : null;
    apercuHtml += `<div class="pv-last-import">
      <div class="pv-li-row">
        <span class="pv-li-key">Date</span>
        <span class="pv-li-val">${proj.lastRun || lastRunReport?.date || '—'}</span>
      </div>
      ${verdictWord ? `<div class="pv-li-row">
        <span class="pv-li-key">Verdict</span>
        <span class="pv-li-val" style="color:${verdictColor};font-weight:700">${verdictWord}</span>
      </div>` : ''}
      ${conform != null ? `<div class="pv-li-row">
        <span class="pv-li-key">Conformes</span>
        <span class="pv-li-val">${conform} / ${proj.frames} frames</span>
      </div>` : ''}
      ${proj.compliance != null ? `<div class="pv-li-row">
        <span class="pv-li-key">Score</span>
        <span class="pv-li-val" style="color:${compColor};font-weight:700">${proj.compliance}%</span>
      </div>` : ''}
      ${lastRunReport ? `<div class="pv-li-row" style="margin-top:4px;gap:6px;flex-wrap:wrap">
        <span class="pv-li-key">Rapport</span>
        <span style="font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--text-secondary);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${lastRunReport.label}</span>
        <div style="display:flex;gap:2px;flex-shrink:0">${pvReportButtons(lastRunReport, proj, sb.id)}</div>
      </div>` : ''}
    </div>`;
  } else {
    apercuHtml += `<div class="pv-empty">Aucun run — lancez <strong>▶ Pipeline</strong> pour produire un rapport.</div>`;
  }
  apercuHtml += `</div>`;

  // Quick reports card
  apercuHtml += `<div class="pv-panel"><div class="pv-panel-title">Rapports récents</div>`;
  if (quickReports.length) {
    apercuHtml += quickReports.map(r => pvReportRow(r, proj, sb.id)).join('');
    if (reports.length > 3) apercuHtml += `<div style="font-size:11px;color:var(--text-muted);margin-top:6px;text-align:right;cursor:pointer" onclick="pvSwitchTab('rapports')">+${reports.length - 3} autres → Rapports</div>`;
  } else {
    apercuHtml += `<div class="pv-empty">Aucun rapport disponible.</div>`;
  }
  apercuHtml += `</div>`;

  // ── Audit import panel ────────────────────────────────────────
  const aud = proj.audit || null;
  apercuHtml += `<div class="pv-panel"><div class="pv-panel-title">🔬 Audit import</div>`;
  if (!aud) {
    apercuHtml += `
      <div class="pv-empty" style="margin-bottom:8px">Audit non effectué — <code>chorus-audit-import</code> jamais lancé sur ce projet.</div>
      <button class="btn btn-ghost btn-sm" onclick="startAudit('${proj.id}')" style="font-size:11px">🔬 Auditer</button>`;
  } else {
    const actionable = (aud.gapsComblables||0) + (aud.gapsPartiels||0) + (aud.gapsMapping||0) + (aud.framesManquantes||0);
    const statusClr = actionable === 0 ? 'var(--success)' : 'var(--warn)';
    const patchNote = aud.patchApplied
      ? `${aud.patchesApplied || 0} slot(s) auto-rempli(s) depuis la source`
      : '';
    const statusTxt = actionable === 0
      ? (aud.patchApplied ? `✅ Audité · ${patchNote}` : '✅ Aucun gap actionnable')
      : `⚠ ${actionable} gap(s) restant(s)`;
    const patchTooltip = aud.patchApplied
      ? `title="Slots auto-remplis par chorus-audit-import --patch depuis le document source. Consulter le rapport pour le détail (element_id · slot · valeur injectée)."`
      : '';
    const rows = [
      aud.gapsComblables   > 0 ? `<div class="pv-li-row"><span class="pv-li-key">✅ Comblables</span><span class="pv-li-val" style="color:var(--success)">${aud.gapsComblables} slot(s) à auto-remplir (--patch disponible)</span></div>` : '',
      aud.patchesApplied   > 0 ? `<div class="pv-li-row" ${patchTooltip}><span class="pv-li-key">✅ Patchés</span><span class="pv-li-val" style="color:var(--success)">${aud.patchesApplied} slot(s) auto-rempli(s) depuis la source · <em style="font-weight:normal;opacity:.75">détail dans le rapport</em></span></div>` : '',
      aud.gapsPartiels     > 0 ? `<div class="pv-li-row"><span class="pv-li-key">⚠️ Partiels</span><span class="pv-li-val" style="color:var(--warn)">${aud.gapsPartiels} — source incomplète</span></div>` : '',
      aud.gapsMapping      > 0 ? `<div class="pv-li-row"><span class="pv-li-key">🔄 Mappings</span><span class="pv-li-val" style="color:var(--warn)">${aud.gapsMapping} — décision ingénieur</span></div>` : '',
      aud.framesManquantes > 0 ? `<div class="pv-li-row"><span class="pv-li-key">🚫 Frames</span><span class="pv-li-val" style="color:var(--error)">${aud.framesManquantes} type(s) manquant(s)</span></div>` : '',
      aud.gapsAbsents      > 0 ? `<div class="pv-li-row"><span class="pv-li-key">❌ Absents</span><span class="pv-li-val" style="color:var(--text-muted)">${aud.gapsAbsents} — hors périmètre</span></div>` : '',
    ].filter(Boolean).join('');
    const auditDate = aud.date ? `<span style="font-size:10px;color:var(--text-muted);margin-left:8px">${aud.date}</span>` : '';
    const reportLink = ''; // remplacé par le bouton "📄 Rapport détaillé" dans auditNextAction
    const auditBtnInner = auditNextAction(aud, proj.id, false, '', proj.entity || '', proj.hasUnintegratedThesaurus || false);
    apercuHtml += `
      <div style="font-size:12px;font-weight:600;color:${statusClr};margin-bottom:6px">${statusTxt}${auditDate}</div>
      <div class="pv-last-import">${rows}</div>
      ${reportLink}
      <div id="pv-apercu-audit-action" style="margin-top:8px">${auditBtnInner}</div>`;
  }
  apercuHtml += `</div>`;

  apercuHtml += `</div>`; // close pv-overview-grid

  document.getElementById('pv-tab-apercu').innerHTML = apercuHtml;

  // ── Tab Imports ───────────────────────────────────────────────
  let importsHtml = '';
  if (imports.length) {
    importsHtml += `<table class="pv-import-table">
      <thead><tr>
        <th>Date</th><th>Version</th><th>Frames</th><th>Modèle</th><th>Note</th><th></th>
      </tr></thead><tbody>`;
    [...imports].reverse().forEach(imp => {
      const viewBtn = imp.file
        ? `<button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px"
             title="Voir ${imp.file}"
             onclick="openMdView('${sb.id}','${proj.entity}','${proj.id}','${imp.file}')">👁️ Rapport</button>`
        : '';
      importsHtml += `<tr>
        <td style="font-family:'JetBrains Mono',monospace">${imp.date}</td>
        <td><span class="pv-version-badge">${imp.version}</span></td>
        <td style="color:var(--accent);font-family:'JetBrains Mono',monospace">${imp.frames}</td>
        <td style="color:var(--text-secondary)">${imp.model || '—'}</td>
        <td style="color:var(--text-muted);font-size:11px">${imp.note || '—'}</td>
        <td style="white-space:nowrap">${viewBtn}</td>
      </tr>`;
    });
    importsHtml += `</tbody></table>`;
  } else {
    importsHtml = `<div class="pv-empty">Aucun historique d'import.</div>`;
  }
  document.getElementById('pv-tab-imports').innerHTML = importsHtml;

  // ── Tab Rapports ──────────────────────────────────────────────
  let rapportsHtml = '';
  if (reports.length) {
    rapportsHtml = reports.map(r => pvReportRow(r, proj, sb.id)).join('');
  } else {
    rapportsHtml = `<div class="pv-empty">Aucun rapport généré pour ce projet. Lancez le pipeline pour en créer.</div>`;
  }
  document.getElementById('pv-tab-rapports').innerHTML = rapportsHtml;
}

// ── Tab Thesaurus (vue Projet) ────────────────────────────────
//
// Displays, for the selected project only, the thesaurus alignments that
// are resolved (✅) and unresolved (⚠️ Pending) for that project, via
// correlation by source filename (proj.sourceBasename, derived server-side
// from project.json._import._source_fichier — cf. scanFlatProject())
// against the "Source import" column of each row in the sharded thesaurus
// (agent/thesaurus/*.org, already exposed by /api/sandboxes/:sbId/corpus →
// data.thesaurus). Augments the ⚠️ Pending thesaurus entries with the
// `_a_confirmer` elements of the run-report itself (uncertainty already
// detected pipeline-side, not only import-side).
//
// Lazy loading (triggered by pvSwitchTab on the first click), cached by
// project. No navigation to an Agents panel — all useful content is
// displayed directly here, read-only; only a fallback link at the bottom
// opens the full sandbox thesaurus (unfiltered) for cases where per-project
// filtering is not sufficient.
let _pvThesaurusCache = {}; // "sbId/entity/projId" → { matched, hasFilter }
let _pendingThesaurusRestart  = null; // WEB-025d: { ctx, remaining } → auto-restart
let _pendingThesaurusComplete = null; // WEB-025d: { ctx } → lance le re-import après done
let _pendingCorpusAddDone     = null; // WEB-008: callback exécuté après terminal done (dry-run / intégration)
let _thesaurusVerifyCtx       = null; // WEB-025d: vérification post-import { sbId, entityId, confirmedTerms }

function _basenameNoExt(p) {
  if (!p) return null;
  const base = p.split('/').pop();
  return base.replace(/\.[^.]+$/, '');
}

// Distinguishes alignments auto-resolved at import time (chorus-import-project,
// confidence written verbatim as "✅ confirmed") from alignments resolved
// manually afterwards via the webapp's inline Pending confirmation
// (resolveThesaurusPending, server/chorus/thesaurus.js — confidence written as
// "✅ confirmed (validated via chorus-web <date>)"). Both share the same ✅
// prefix in the org file; only this suffix differentiates them — see
// chorus-import-project.md § "Write format per section" vs
// thesaurus.js § resolveThesaurusPending.
function _pvThesOrigin(confidence) {
  // WEB-027 Niveau 2 — project-scoped (validé manuellement, scopé au projet)
  const mProject = (confidence || '').match(/validated via chorus-web ([\d-]+)\s*—\s*project-scoped/);
  if (mProject) return { kind: 'manual-project', date: mProject[1] };
  // WEB-027 Niveau 3 — entity-promoted (valide pour tous les projets de l'entity)
  const mEntity = (confidence || '').match(/entity-promoted.*?validated via chorus-web ([\d-]+)/);
  if (mEntity) return { kind: 'manual-entity', date: mEntity[1] };
  // Legacy : confirmé manuellement via webapp (pré-Level2)
  const m = (confidence || '').match(/validated via chorus-web ([\d-]+)/);
  if (m) return { kind: 'manual', date: m[1] };
  return { kind: 'import', date: null };
}

// Renders the "Origine" column badge — 📥 Import (linked to the source
// import report) or ✍️ Résolution manuelle (with the validation date).
// `level` (2 ou 3, cf. chorus/thesaurus.js § scanSandboxThesaurus) est le
// critère STRUCTUREL fiable — prioritaire sur le parsing texte `confidence`
// (voir commentaire détaillé § colonne Action, renderPvThesaurusTab) : une
// ligne level=3 est TOUJOURS entity-wide même si son texte confidence dit
// juste "confirmed" au lieu de "entity-promoted" (édition manuelle du
// thesaurus.org, import legacy, etc.).
function _pvThesOriginBadge(confidence, sourceImport, level) {
  const origin = _pvThesOrigin(confidence);
  // Niveau 3 structurel (thesaurus.org § Aliases) — toujours entity-wide,
  // quel que soit le texte confidence exact.
  if (level === 3) {
    const date = origin.date || '?';
    return `<span style="color:#A78BFA" title="Vit dans thesaurus.org (Niveau 3 — entity-wide) — s'applique à tous les projets de l'entity">🏛️ Entity (${date})</span>`;
  }
  // WEB-027 Niveau 2 — scopé au projet uniquement
  if (origin.kind === 'manual-project') {
    return `<span style="color:var(--ok,#30D158)" title="Confirmé pour ce projet uniquement le ${origin.date} (Niveau 2 — project-scoped)">🔑 Projet (${origin.date})</span>`;
  }
  // Legacy : confirmé manuellement (Niveau 2 historique, pré-WEB-027)
  if (origin.kind === 'manual' || origin.kind === 'manual-entity') {
    return `<span style="color:var(--accent)" title="Confirmé manuellement le ${origin.date}">✍️ Manuel (${origin.date})</span>`;
  }
  return `<span style="color:var(--text-muted)" title="Résolu automatiquement lors de l'import">📥 ${sourceImport || 'Import'}</span>`;
}

async function renderPvThesaurusTab() {
  const proj = currentProject, sb = currentSandbox;
  if (!proj || !sb) return;
  const panel = document.getElementById('pv-tab-thesaurus');
  if (!panel) return;

  const cacheKey = `${sb.id}/${proj.entity}/${proj.id}`;
  let cached = _pvThesaurusCache[cacheKey];

  if (!cached) {
    panel.innerHTML = '<div class="pv-empty">Chargement…</div>';
    let thesaurus = [];
    try {
      const r = await fetch(`${API}/api/sandboxes/${sb.id}/corpus`);
      if (r.ok) thesaurus = (await r.json()).corpus?.thesaurus || [];
    } catch { /* backend indisponible — tableau vide, message ci-dessous */ }

    const target = proj.sourceBasename; // ex: "project-simul-01" — null si _import absent/illisible
    const hasFilter = !!target;

    // WEB-027 — isolation par entity : ne consulter que les shards de l'entity
    // courante (workspace/<entity>/thesaurus.org + JSON Niveau Projet).
    // §4 — Plus de repli cross-entity : si entityId est connu et qu'aucun shard
    // ne correspond (sandbox sans thésaurus pour cette entity), on utilise un
    // tableau vide → thésaurus vide affiché explicitement. L'ancien repli sur
    // la totalité des shards exposait et rendait actionnables les alias d'autres
    // entities depuis le projet courant.
    const entityId = proj.entity || null;
    const entityShards = entityId
      ? thesaurus.filter(s => (s.entity || s.shard) === entityId)
      : thesaurus;
    const shardsToUse = entityId ? entityShards : thesaurus;

    const allTypeElement = shardsToUse.flatMap(s => s.aliasesTypeElement.map(a => ({ ...a, shard: s.shard, level: s.level })));
    const allSlotValues  = shardsToUse.flatMap(s => s.aliasesSlotValues.map(a => ({ ...a, shard: s.shard, level: s.level })));

    // WEB-027 : inclure aussi les Pending de l'entité 'global' dont le scope
    // correspond à l'entity courante (migration legacy — global.org contient des
    // Pending avec scope=<entity> qui n'ont pas encore été redistribués).
    // Inclut également les Pending sans scope (scope=null/'global') pour compat.
    const globalShard = entityId
      ? thesaurus.find(s => (s.entity || s.shard) === 'global')
      : null;
    const globalPending = (globalShard && entityId)
      ? globalShard.pending
          .filter(p => !p.scope || p.scope === 'global' || p.scope === entityId)
          .map(p => ({ ...p, shard: globalShard.shard }))
      : [];
    // Fix (agrégation cross-projets des Pending) — un Pending Niveau 2
    // (<projId>.thesaurus.json § "pending") appartient structurellement au
    // projet qui l'a produit. Précédemment, tous les shards Niveau 2 de
    // l'entity étaient agrégés sans filtre de projId, faisant remonter dans
    // CHAQUE projet de l'entity les Pending non résolus de TOUS les autres
    // projets (incident : sandbox 08-ANSSI-PG-083-CENTRIC, entity eviden —
    // 5 Pending d'imports antérieurs visibles dans l'onglet Thésaurus d'un
    // projet sans rapport). Restriction : ne garder que (a) le shard
    // Niveau 2 du projet courant (s.projId === proj.id) et (b) les shards
    // Niveau 3 entity (pending normalement vide depuis ENG-071, conservé
    // par robustesse pour les données legacy). Les Pending des AUTRES
    // projets de l'entity ne sont plus affichés ici — chacun doit être
    // traité depuis l'onglet Thésaurus de SON propre projet.
    const allPending = [
      ...shardsToUse
        .filter(s => s.level === 3 || s.projId === proj.id)
        .flatMap(s => s.pending.map(a => ({ ...a, shard: s.shard }))),
      // Dédoublonnage : exclure les Pending global déjà présents dans shardsToUse
      ...globalPending.filter(gp =>
        !shardsToUse.some(s => s.pending.some(p => p.term === gp.term && p.sourceImport === gp.sourceImport))
      ),
    ];

    // Matching priority: server-resolved sourceBasename (from the import
    // report's own #+SOURCE: header — reliable, handles the common case
    // where "Source import" is just "import-report-NNN") > legacy inline
    // basename fallback (sourceImport already contains a filename, e.g.
    // "import-report-002 (workspace/test/reports/)") — see
    // chorus/thesaurus.js § _resolveSourceImportBasename for why this
    // two-tier resolution is needed.
    const matches = (row) => hasFilter &&
      (row.sourceBasename ? row.sourceBasename === target : _basenameNoExt(row.sourceImport) === target);

    // Fix (agrégation cross-projets) — `allPending` est désormais déjà
    // restreint au shard Niveau 2 du projet courant (+ Niveau 3 entity, cf.
    // plus haut) : plus besoin de filtrer par `sourceBasename` ici, et plus
    // de section "autres Pending de l'entity" (cf. suppression ci-dessous).
    // Un Pending Niveau 2 appartient à son projet par construction (c'est
    // le fichier <projId>.thesaurus.json lui-même qui le scope), le matching
    // par sourceBasename — fragile (résolution #+SOURCE:, collisions d'IDs
    // séquentiels, cf. WEB-028) — n'est plus nécessaire pour cette décision.
    const matchedPending  = allPending;
    const otherPending    = [];

    // P-18 fix — collecter les conflits (mapping collision cross-import)
    // depuis les shards Niveau 3. Les shards Niveau 2 (JSON projet) n'ont
    // pas de section Conflicts (uniquement thesaurus.org entity-level).
    const allConflicts = shardsToUse
      .filter(s => s.level === 3)
      .flatMap(s => (s.conflicts || []).map(c => ({ ...c, shard: s.shard || s.entity })));

    cached = {
      hasFilter,
      hasAnyThesaurus: thesaurus.length > 0,
      entityId,
      entityIsolated: true, // §4 : toujours isolé quand entityId est défini
      resolvedTypeElement: hasFilter ? allTypeElement.filter(matches) : allTypeElement,
      resolvedSlotValues:  hasFilter ? allSlotValues.filter(matches)  : allSlotValues,
      pending:             matchedPending,
      otherPending,
      conflicts:           allConflicts,
    };
    _pvThesaurusCache[cacheKey] = cached;
  }

  const { hasFilter, hasAnyThesaurus, entityId, entityIsolated, resolvedTypeElement, resolvedSlotValues, pending, otherPending, conflicts } = cached;

  if (!hasAnyThesaurus) {
    panel.innerHTML = '<div class="pv-empty">Aucun thesaurus trouvé pour ce sandbox — aucun import avec alignement terminologique n\'a encore été effectué.</div>';
    return;
  }

  // Dédoublonnage Pending/Resolved : masquer les Pending dont l'exacte paire
  // (terme + source) est déjà confirmée en Niveau Projet (thesaurus.json
  // project-scoped). Sans ce filtre, un terme confirmé en Projet + encore
  // en Pending Entity apparaîtrait dans les 2 sections.
  // §3 — Filtre sur (term, sourceImport) et non sur term seul : un même terme
  // provenant de deux imports distincts ne doit pas être masqué globalement —
  // seule la paire exacte confirmée est exclue.
  const resolvedKeys = new Set([
    ...resolvedTypeElement.map(a => `${a.term}\u0000${a.sourceImport || ''}`),
    ...resolvedSlotValues.map(a => `${a.term}\u0000${a.sourceImport || ''}`),
  ]);
  // P-19 fix — dedup par terme seul pour les alias Niveau 3 (entity-promoted).
  // Si un terme est confirmé au niveau entity (thesaurus.org § * Aliases, level 3),
  // il ne doit plus apparaître en Pending même si la sourceImport diffère
  // (imports de projets différents au sein de la même entity).
  // La décision entity est autoritative — tout pending résiduel est un artefact
  // de promotion-sans-cascade (désormais corrigé côté backend, mais les données
  // historiques peuvent contenir ces cas).
  const entityLevel3Terms = new Set([
    ...resolvedTypeElement.filter(a => a.level === 3).map(a => a.term),
    ...resolvedSlotValues.filter(a => a.level === 3).map(a => a.term),
  ]);
  const filteredPending = pending.filter(p =>
    !resolvedKeys.has(`${p.term}\u0000${p.sourceImport || ''}`) &&
    !entityLevel3Terms.has(p.term)
  );

  // Déplacé en amont (était calculé plus bas, près de la section Pending) pour
  // pouvoir afficher un compteur/lien d'ancrage juste après le badge Entity,
  // avant la (potentiellement longue) table "Resolved alignments" — fix
  // lisibilité : sans ce signal précoce, des Pending bien présents dans le
  // DOM restent "invisibles" en pratique car noyés en bas d'une page pouvant
  // compter des dizaines/centaines de lignes Resolved (cf. incident sandbox
  // 08-ANSSI-PG-083-CENTRIC, entity eviden : 5 Pending présents mais jamais
  // remarqués sous 73 lignes Resolved, sans aucun repère de scroll).
  const otherPendingDeduped = (otherPending || []).filter(op =>
    !resolvedKeys.has(`${op.term}\u0000${op.sourceImport || ''}`) &&
    !entityLevel3Terms.has(op.term)
  );

  const nResolved = resolvedTypeElement.length + resolvedSlotValues.length;
  const nPending  = filteredPending.length;
  const nPendingTotal = nPending + otherPendingDeduped.length;
  const nManual   = [...resolvedTypeElement, ...resolvedSlotValues]
    .filter(a => _pvThesOrigin(a.confidence).kind === 'manual').length;
  const nImport   = nResolved - nManual;

  let html = '';

  // ── WEB-027 : badge entity ──────────────────────────────────────────────
  if (entityId) {
    const isolBadge = entityIsolated
      ? `<span style="color:var(--ok,#30D158);font-size:10px">● isolé</span>`
      : `<span style="color:var(--warn,#FEBC2E);font-size:10px">⚠ compat legacy</span>`;
    html += `<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;
        padding:5px 10px;background:var(--surface2,#1c1c1e);border-radius:6px;
        border:1px solid var(--border,#30363d);font-size:11px">
      <span style="color:var(--text-muted)">Entity :</span>
      <code style="color:var(--accent,#58A6FF);font-weight:600">${escapeHtml(entityId)}</code>
      ${isolBadge}
      <span style="color:var(--text-muted);font-size:10px;margin-left:4px">
        — données isolées, aucun partage cross-entity (WEB-027)
      </span>
    </div>`;
  }

  // Fix (lisibilité thésaurus Pending) — badge/lien d'ancrage affiché AVANT
  // la table "Resolved alignments" (potentiellement très longue — 73 lignes
  // dans l'incident constaté, sandbox 08-ANSSI-PG-083-CENTRIC/eviden), pour
  // signaler immédiatement l'existence de termes à confirmer sans dépendre
  // du scroll ni d'un Ctrl+F manuel. Cible l'ancre #pv-thes-pending-section
  // posée sur le conteneur de la section Pending plus bas.
  const nConflicts = (conflicts || []).length;
  if (nPendingTotal > 0 || nConflicts > 0) {
    html += `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">`;
    if (nPendingTotal > 0) {
      html += `<a href="#pv-thes-pending-section" style="display:inline-flex;align-items:center;gap:6px;
          padding:5px 12px;background:var(--warn,#FEBC2E);color:#1c1c1e;font-weight:600;
          font-size:12px;border-radius:6px;text-decoration:none">
        ⚠️ ${nPendingTotal} terme${nPendingTotal > 1 ? 's' : ''} en attente de confirmation — aller à la section
      </a>`;
    }
    if (nConflicts > 0) {
      html += `<a href="#pv-thes-conflicts-section" style="display:inline-flex;align-items:center;gap:6px;
          padding:5px 12px;background:var(--error,#FF453A);color:#fff;font-weight:600;
          font-size:12px;border-radius:6px;text-decoration:none"
          title="Mappings contradictoires entre imports — arbitrage requis">
        🔴 ${nConflicts} conflit${nConflicts > 1 ? 's' : ''} terminologique${nConflicts > 1 ? 's' : ''} — aller à la section
      </a>`;
    }
    html += `</div>`;
  }

  if (!hasFilter) {
    html += `<div class="pv-empty" style="margin-bottom:12px">Origine du projet non résolue (<code>_import</code> absent ou illisible dans le fichier source) — filtrage par pertinence impossible, thesaurus de l'entity <code>${escapeHtml(entityId||'?')}</code> affiché ci-dessous.</div>`;
  }

  // ── Resolved (✅) ───────────────────────────────────────────────
  // _pvResolvedRows stores rows in render order so that pvThesUnconfirm(i)
  // (called by index, cf. inline onclick) can retrieve shard/term/
  // sourceImport without re-escaping these values in the HTML — same
  // pattern as _pvPendingRows below.
  _pvResolvedRows = [
    ...resolvedTypeElement.map(a => ({ ...a, kind: 'type_element' })),
    ...resolvedSlotValues.map(a => ({ ...a, kind: 'slot_value' })),
  ];

  html += `<div style="margin-bottom:16px">
    <div style="font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px">✅ Resolved alignments (${nResolved}) — <span style="color:var(--text-muted);font-weight:400;text-transform:none;letter-spacing:0">📥 ${nImport} à l'import · ✍️ ${nManual} validé(s) manuellement</span></div>`;
  if (nResolved) {
    html += `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead><tr style="border-bottom:1px solid var(--border)">
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Terme projet</th>
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">→ KB</th>
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Confiance</th>
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Origine</th>
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600"></th>
      </tr></thead>
      <tbody>
        ${_pvResolvedRows.map((a, i) => `
        <tr style="border-bottom:1px solid var(--border-light)">
          <td style="padding:4px 8px;color:var(--text-secondary)">${a.term}</td>
          <td style="padding:4px 8px;color:var(--accent);font-family:'JetBrains Mono',monospace">${a.kind === 'type_element' ? `type_element = ${a.target}` : `${a.slot} = ${a.value}`}</td>
          <td style="padding:4px 8px;color:var(--success);font-size:11px">${a.confidence || ''}</td>
          <td style="padding:4px 8px;font-size:11px">${_pvThesOriginBadge(a.confidence, a.sourceImport, a.level)}</td>
          <td style="padding:4px 8px;white-space:nowrap">${
            // Critère fiable = provenance STRUCTURELLE (a.level, cf.
            // chorus/thesaurus.js § scanSandboxThesaurus — level3Shards vs
            // level2Shards), pas un parsing du texte libre `confidence`.
            // Raison : une ligne Niveau 3 (thesaurus.org § Aliases) peut avoir
            // été écrite directement dans le fichier (édition manuelle, import
            // legacy, etc.) avec le texte générique "✅ confirmed (validated via
            // chorus-web <date>)" au lieu du texte "entity-promoted" normalement
            // produit par le bouton 🏢 — un parsing texte la classerait alors à
            // tort comme "manual" (Niveau 2, annulable), alors qu'elle vit déjà
            // dans thesaurus.org et EST, par construction, une promotion entity.
            // (Incident : sandbox 08-ANSSI-PG-083-CENTRIC, 5 lignes eviden —
            // texte "confirmed" mais level=3 réel.)
            //
            // level 3 → toujours entity-wide, jamais annulable depuis la webapp
            //   (garde-fou serveur symétrique dans unconfirmThesaurusAlias).
            // level 2 → annulable UNIQUEMENT si réellement confirmé manuellement
            //   (texte confidence contient "validated via chorus-web" sans
            //   "entity-promoted" — exclut les résolutions auto "certaine").
            a.level === 3
            ? ''
            : (['manual', 'manual-project'].includes(_pvThesOrigin(a.confidence).kind)
                ? `<button class="btn btn-ghost" style="font-size:11px;padding:2px 8px;color:var(--text-muted)" onclick="pvThesUnconfirm(${i})" title="Remet ce terme en attente de confirmation">↩️ Annuler</button>`
                : '')}</td>
        </tr>`).join('')}
      </tbody>
    </table></div>`;
  } else {
    html += `<div class="pv-empty">Aucun alignement résolu trouvé pour ce projet.</div>`;
  }
  html += `</div>`;

  // ── Unresolved (⚠️ Pending) ─────────────────────────────────────
  // Inline resolution: each row has ✅ Confirm / ❌ Reject buttons —
  // cf. pvThesToggleConfirm/pvThesConfirm/pvThesReject below.
  // _pvPendingRows stores rows in render order so that handlers
  // (called by index, cf. inline onclick) can retrieve shard/term/
  // sourceImport without re-escaping these values in the HTML.
  //
  // Fix (agrégation cross-projets) — `otherPending`/`otherPendingDeduped`
  // sont désormais toujours vides (allPending filtré au shard Niveau 2 du
  // projet courant, cf. § calcul de allPending). `_pvPendingRows` les
  // concatène encore par robustesse/compat (handlers onclick(i) inchangés)
  // mais la section HTML correspondante a été supprimée — voir plus bas.
  _pvPendingRows = [...filteredPending, ...otherPendingDeduped];

  html += `<div id="pv-thes-pending-section" style="margin-bottom:16px;scroll-margin-top:16px">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
      <span style="font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em">⚠️ En attente de confirmation (${nPending})</span>
      ${nPending ? `
        <label style="font-size:11px;color:var(--text-muted);display:flex;align-items:center;gap:4px;cursor:pointer" title="Coché : le LLM applique directement ses recommandations claires et ignore (sans bloquer) les termes ambigus — une seule passe, aucune interaction. Décoché (défaut) : chaque terme est soumis à validation via une question explicite (eca__ask_user), un terminal par terme traité.">
          <input type="checkbox" id="pv-thes-autonomous" onchange="_setThesaurusAutonomousMode(this.checked)" ${_getThesaurusAutonomousMode() ? 'checked' : ''}>
          Mode autonome
        </label>
        <button class="btn btn-ghost" style="font-size:11px;padding:2px 10px;color:var(--accent);border-color:var(--accent);border-radius:4px" onclick="startThesaurusAssistant()" title="Lancer un assistant ECA pour résoudre les mappings en attente">🤖 Assistant</button>
      ` : ''}
    </div>`;
  if (nPending) {
    html += `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead><tr style="border-bottom:1px solid var(--border)">
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Terme projet</th>
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Mapping proposé</th>
        <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Action</th>
      </tr></thead>
      <tbody>${filteredPending.map((p, i) => `
        <tr style="border-bottom:1px solid var(--border-light)">
          <td style="padding:4px 8px;color:var(--text-secondary)">${p.term}</td>
          <td style="padding:4px 8px;color:var(--warn);font-family:'JetBrains Mono',monospace;font-size:11px">${p.type_element ? `type_element = ${p.type_element}` : (p.proposed || '<em style="color:var(--text-muted)">—</em>')}</td>
          <td style="padding:4px 8px;white-space:nowrap">
            <button class="btn btn-ghost" style="font-size:11px;padding:2px 8px;color:var(--success)" onclick="pvThesToggleConfirm(${i})" id="pv-thes-confirm-btn-${i}">✅ Confirmer</button>
            <button class="btn btn-ghost" style="font-size:11px;padding:2px 8px;color:var(--error)" onclick="pvThesReject(${i})">❌ Rejeter</button>
            ${p.sourceImport ? `<button class="btn btn-ghost" style="font-size:11px;padding:2px 8px;color:var(--text-muted)" onclick="pvThesOpenImportReport('${p.sourceImport}','${escapeHtml(p.shard||'')}','${escapeHtml(p.term)}')" title="Voir la section _a_confirmer dans ${p.sourceImport}.org">📄 voir détail</button>` : ''}
          </td>
        </tr>
        <tr id="pv-thes-confirm-row-${i}" hidden style="border-bottom:1px solid var(--border-light)">
          <td colspan="3" style="padding:8px;background:var(--bg-elevated)">
            ${p.ambiguity ? `<div style="margin-bottom:8px;padding:6px 10px;background:var(--bg-elevated);border-left:3px solid var(--warn);border-radius:0 4px 4px 0;font-size:11px;color:var(--text-secondary);max-width:600px">⚠️ ${escapeHtml(p.ambiguity)}</div>` : ''}
            <div style="display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap">
              <div>
                <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px">type_element *</label>
                <input class="form-input" style="font-size:12px;padding:4px 8px;width:220px" id="pv-thes-te-${i}" value="${escapeHtml(p.type_element || _pvGuessTypeElement(p.proposed))}">
              </div>
              ${p.slot ? `
              <div>
                <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px">slot</label>
                <input class="form-input" style="font-size:12px;padding:4px 8px;width:220px;opacity:.7;cursor:default" id="pv-thes-slot-${i}" value="${escapeHtml(p.slot)}" readonly tabindex="-1">
              </div>
              ${p.value !== undefined && p.value !== null ? `
              <div>
                <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px">value</label>
                <input class="form-input" style="font-size:12px;padding:4px 8px;width:140px;opacity:.7;cursor:default" id="pv-thes-val-${i}" value="${escapeHtml(String(p.value))}" readonly tabindex="-1">
              </div>` : ''}` : ''}
              <button class="btn btn-primary" style="font-size:11px;padding:4px 10px" onclick="pvThesConfirm(${i})" title="Confirmer pour ce projet uniquement — enregistré en Niveau 2 (project-scoped, workspace/${escapeHtml(currentProject?.entity||'entity')}/${escapeHtml(currentProject?.id||'projId')}.thesaurus.json)">🔑 Valider (projet)</button>
              <button class="btn btn-ghost" style="font-size:11px;padding:4px 10px;color:#A78BFA;border-color:#A78BFA" onclick="pvThesPromote(${i})" title="Confirmer pour TOUTE l'entity ${escapeHtml(currentProject?.entity||'')} — s'appliquera à tous les futurs imports sans restriction de projet">🏢 Promouvoir au niveau ${escapeHtml(currentProject?.entity||'entity')}</button>
              <button class="btn btn-ghost" style="font-size:11px;padding:4px 10px" onclick="pvThesToggleConfirm(${i})">Annuler</button>
            </div>
          </td>
        </tr>`).join('')}
      </tbody>
    </table></div>`;
  } else {
    html += `<div class="pv-empty">Aucun terme en attente de confirmation pour ce projet.</div>`;
  }
  html += `</div>`;

  // Fix (agrégation cross-projets des Pending) — la section "Autres
  // termes en attente dans l'entity" a été supprimée : `otherPendingDeduped`
  // est désormais toujours vide (allPending est filtré en amont sur le
  // projet courant, cf. § calcul de allPending). Les Pending d'un AUTRE
  // projet de l'entity doivent être traités depuis l'onglet Thésaurus de
  // CE projet, pas agrégés ici.

  // ── P-18 fix — Conflicts section ───────────────────────────────
  // Affiche les conflits terminologiques cross-import (même terme,
  // mappings contradictoires entre deux imports distincts).
  // La section * Conflicts de thesaurus.org est écrite par le skill
  // chorus-import-project — arbitrage manuel requis (ré-import après
  // correction du thésaurus).
  if (nConflicts > 0) {
    html += `<details id="pv-thes-conflicts-section" open style="margin-bottom:16px;border:1px solid var(--error,#FF453A);border-radius:6px;padding:6px 10px;scroll-margin-top:16px">
      <summary style="cursor:pointer;font-size:11px;font-weight:600;color:var(--error,#FF453A);text-transform:uppercase;letter-spacing:.06em">
        🔴 Conflits terminologiques (${nConflicts}) — arbitrage requis
      </summary>
      <div style="font-size:11px;color:var(--text-muted);margin:6px 0 10px">
        Ces termes ont été alignés différemment lors d'imports distincts sur cette entity.
        Résoudre en choisissant le mapping correct → puis relancer <code>chorus-import-project</code>.
        Écrits dans <code>workspace/${escapeHtml(entityId||'')}/thesaurus.org § * Conflicts</code>
        par le skill <code>chorus-import-project</code>.
      </div>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px">
        <thead><tr style="border-bottom:1px solid var(--border)">
          <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Terme projet</th>
          <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Mapping existant</th>
          <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Nouveau mapping (conflit)</th>
          <th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600">Source import</th>
        </tr></thead>
        <tbody>${(conflicts || []).map(c => `
          <tr style="border-bottom:1px solid var(--border-light)">
            <td style="padding:4px 8px;color:var(--text-secondary);font-weight:600">${escapeHtml(c.term || '')}</td>
            <td style="padding:4px 8px;color:var(--success);font-family:'JetBrains Mono',monospace;font-size:11px">${escapeHtml(c.existingMapping || '—')}</td>
            <td style="padding:4px 8px;color:var(--error,#FF453A);font-family:'JetBrains Mono',monospace;font-size:11px">${escapeHtml(c.newMapping || '—')}</td>
            <td style="padding:4px 8px;color:var(--text-muted);font-size:11px">${escapeHtml(c.sourceImport || '—')}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    </details>`;
  }

  panel.innerHTML = html;
}

// ── Inline resolution of Pending rows (Thesaurus tab, Project view) ──
let _pvPendingRows = [];
let _pvResolvedRows = []; // populated by renderPvThesaurusTab — see pvThesUnconfirm below

// Extracts a candidate type_element from the "Proposed KB mapping" text
// (e.g. "type_element: chiffrement_authentifie ? (nom_mecanisme: GCM-SIV)"
// → "chiffrement_authentifie") — pre-fill only, the engineer is free
// to correct before confirming.
function _pvGuessTypeElement(proposed) {
  if (!proposed) return '';
  const m = proposed.match(/type_element:\s*([a-zA-Z_][\w]*)/i);
  return m ? m[1] : '';
}

// Extracts a candidate slot/value pair from the first parenthesised group
// "(slot: value)" found in the proposed text — used to pre-fill the
// optional "Aliases — slot values" row when the proposed mapping already
// suggests one (common case: "(nom_mecanisme: GCM-SIV)").
function _pvGuessSlotHint(proposed) {
  if (!proposed) return { slot: '', value: '' };
  const m = proposed.match(/\(([a-zA-Z_][\w]*)\s*:\s*([^)?]+?)\s*\)/);
  return m ? { slot: m[1], value: m[2].trim() } : { slot: '', value: '' };
}

function pvThesToggleConfirm(i) {
  const row = document.getElementById(`pv-thes-confirm-row-${i}`);
  if (row) row.hidden = !row.hidden;
}

// Met à jour dynamiquement la datalist des valeurs quand l'utilisateur
// change le slot dans le formulaire de confirmation.
function pvThesUpdateValDl(i, slotName) {
  const dl = document.getElementById(`pv-thes-vals-dl-${i}`);
  if (!dl) return;
  const cacheKey = currentSandbox && currentProject
    ? `${currentSandbox.id}/${currentProject.entity}/${currentProject.id}` : null;
  const cached = cacheKey ? _pvThesaurusCache[cacheKey] : null;
  const slotValues = cached?.resolvedSlotValues || [];
  const matches = slotValues.filter(a => (a.slot || a.target) === slotName.trim());
  dl.innerHTML = [...new Set(matches.map(a => String(a.value || '').trim()).filter(Boolean))]
    .map(v => `<option value="${v.replace(/"/g, '&quot;')}">`)
    .join('');
}

async function pvThesReject(i) {
  const p = _pvPendingRows[i];
  if (!p || !currentSandbox) return;
  if (!await confirmDialog({ title: `Classer "${p.term}" en hors-périmètre (Out-of-scope) ?` })) return;
  await _pvThesSubmitResolve({
    shard: p.shard, term: p.term, sourceImport: p.sourceImport, action: 'reject',
    scope:       p.scope || undefined,   // colonne 4 de * Pending (null → 'global' côté serveur)
    projectId:   currentProject?.id,
    entityId:    currentProject?.entity,
    projectName: currentProject?.name,
  });
}

async function pvThesConfirm(i) {
  const p = _pvPendingRows[i];
  if (!p || !currentSandbox) return;
  const typeElement = document.getElementById(`pv-thes-te-${i}`)?.value.trim();
  if (!typeElement) { showNotification({ type: 'warning', message: 'type_element requis pour confirmer.' }); return; }
  const slot  = document.getElementById(`pv-thes-slot-${i}`)?.value.trim();
  const value = document.getElementById(`pv-thes-val-${i}`)?.value.trim();
  await _pvThesSubmitResolve({
    shard: p.shard, term: p.term, sourceImport: p.sourceImport, action: 'confirm',
    typeElement, slot: slot || undefined, value: value || undefined,
    scope:       p.scope || undefined,
    projectId:   currentProject?.id,
    entityId:    currentProject?.entity,
    projectName: currentProject?.name,
  });
}

// WEB-027 — Promouvoir à l'entity : même que pvThesConfirm mais avec
// entityPromote:true → confidence "entity-promoted" + sourceImport effacé.
// L'alias s'applique à TOUS les futurs imports de cette entity (pas de
// restriction par projet/sourceImport), explicitement marqué dans le .org.
async function pvThesPromote(i) {
  const p = _pvPendingRows[i];
  if (!p || !currentSandbox) return;
  const typeElement = document.getElementById(`pv-thes-te-${i}`)?.value.trim();
  if (!typeElement) { showNotification({ type: 'warning', message: "type_element requis pour promouvoir à l'entity." }); return; }
  const slot  = document.getElementById(`pv-thes-slot-${i}`)?.value.trim();
  const value = document.getElementById(`pv-thes-val-${i}`)?.value.trim();
  const entity = currentProject?.entity || '?';
  if (!await confirmDialog({
    title: `Promouvoir "${p.term}" → ${typeElement} pour TOUTE l'entity "${entity}" ?`,
    consequence: "Ce mapping s'appliquera à tous les futurs imports sans restriction de projet.",
    destructive: true,
  })) return;
  await _pvThesSubmitResolve({
    shard: p.shard, term: p.term, sourceImport: p.sourceImport, action: 'confirm',
    typeElement, slot: slot || undefined, value: value || undefined,
    scope:       p.scope || undefined,
    projectId:   currentProject?.id,
    entityId:    currentProject?.entity,
    projectName: currentProject?.name,
    entityPromote: true,  // ← signale au serveur : confidence entity-promoted + sourceImport effacé
  });
}

async function _pvThesSubmitResolve(body) {
  try {
    const r = await fetch(`${API}/api/sandboxes/${currentSandbox.id}/thesaurus/resolve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || 'Échec de la résolution');
    // Invalidate the tab cache for this project and re-render from the
    // freshly written org file (no optimistic in-memory update —
    // we re-read the source of truth to remain reliable even when
    // multiple rows point to the same term).
    const cacheKey = `${currentSandbox.id}/${currentProject.entity}/${currentProject.id}`;
    delete _pvThesaurusCache[cacheKey];

    // Optimistic update — the thesaurus file is now newer than the project JSON.
    // Update PROJECTS cache + currentProject so the button appears immediately
    // without a full F5. The aperçu tab is NOT re-rendered (would switch tabs),
    // so we patch only the audit-action div directly via its stable id.
    const sbIdOpt = currentSandbox.id;
    const liveProj = (PROJECTS[sbIdOpt] || []).find(p => p.id === currentProject?.id);
    if (liveProj) {
      liveProj.hasUnintegratedThesaurus = true;
      currentProject = liveProj;
    }
    const auditActionEl = document.getElementById('pv-apercu-audit-action');
    if (auditActionEl && currentProject?.audit) {
      auditActionEl.innerHTML = auditNextAction(
        currentProject.audit, currentProject.id, false, '',
        currentProject.entity || '', true
      );
    }

    renderPvThesaurusTab();
  } catch (err) {
    showNotification({ type: 'error', message: 'Échec de la résolution du terme.', detail: err.message });
  }
}

// ── Opens the import report linked to a Pending row ("📄 voir détail") ──
//
// Calls openMdView() on the source import report (.org), then — once loaded —
// scrolls to the "Éléments avec _a_confirmer" section and highlights the
// specific term row inside the table, so the engineer lands directly on the
// relevant explanation without having to read the entire report.
//
// sourceImport : "import-report-<NNN>" (as stored in the * Pending table column)
// shard        : entity name (e.g. "eviden") — used as entityId for readReport
// term         : CBOM/project term to highlight (e.g. "CKM_RSA_AES_KEY_WRAP")
async function pvThesOpenImportReport(sourceImport, shard, term) {
  const proj = currentProject, sb = currentSandbox;
  if (!proj || !sb || !sourceImport) return;
  const entityId = shard || proj.entity;
  const filename = sourceImport.trim().replace(/\.org$/, '') + '.org';

  await openMdView(sb.id, entityId, proj.id, filename);

  // Content is now rendered — scroll to the _a_confirmer section, then to
  // the specific term row if present.
  const content = document.getElementById('mdv-content');
  if (!content) return;

  // 1. Find the heading whose id contains "_a_confirmer" or "confirmer"
  let sectionEl = null;
  for (const h of content.querySelectorAll('h2,h3,h4,h5')) {
    if (/_a_confirmer|l-ments-avec/i.test(h.id || '') || /_a_confirmer|confirmer/i.test(h.textContent)) {
      sectionEl = h;
      break;
    }
  }
  if (sectionEl) sectionEl.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // 2. Find the exact term row within any table under that section
  if (term) {
    for (const td of content.querySelectorAll('td')) {
      if (td.textContent.trim() === term) {
        const row = td.closest('tr');
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          row.style.transition = 'background 0.4s';
          row.style.background = 'var(--warn-bg, rgba(254,188,46,0.18))';
          setTimeout(() => { row.style.background = ''; }, 2800);
        }
        break;
      }
    }
  }
}

// Undoes a manual confirmation (webapp-only — server refuses this on an
// alias resolved at import time, see chorus/thesaurus.js §
// unconfirmThesaurusAlias). Moves the alias back to * Pending so it can be
// re-confirmed differently or rejected.
async function pvThesUnconfirm(i) {
  const a = _pvResolvedRows[i];
  if (!a || !currentSandbox) return;
  if (!await confirmDialog({ title: `Annuler la confirmation manuelle de "${a.term}" ?`, consequence: 'Le terme sera remis en attente de confirmation.' })) return;
  try {
    const r = await fetch(`${API}/api/sandboxes/${currentSandbox.id}/thesaurus/unconfirm`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shard: a.shard, term: a.term, sourceImport: a.sourceImport,
        projectId:   currentProject?.id,
        entityId:    currentProject?.entity,
        projectName: currentProject?.name,
      }),
    });
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || 'Échec de l\'annulation');
    const cacheKey = `${currentSandbox.id}/${currentProject.entity}/${currentProject.id}`;
    delete _pvThesaurusCache[cacheKey];
    // driftedElements : Frames du JSON projet déjà figées avec l'ancienne
    // résolution thésaurus (cf. chorus/thesaurus.js § _detectProjectJsonDrift).
    // unconfirmThesaurusAlias ne modifie jamais <projId>.json — sans cette
    // alerte explicite, l'annulation reste invisible pour le JSON déjà généré
    // tant qu'aucun re-import n'est relancé (verdict run.pl potentiellement
    // périmé vis-à-vis de la nouvelle décision thésaurus).
    if (Array.isArray(data.driftedElements) && data.driftedElements.length) {
      showNotification({
        type: 'warning',
        message: `Confirmation annulée — ${data.driftedElements.length} élément(s) du projet utilisent encore l'ancienne résolution de "${a.term}".`,
        detail: `Éléments concernés :\n${data.driftedElements.map(id => `  • ${id}`).join('\n')}\n\nRelancez un ré-import (--keep-patches) pour appliquer la nouvelle décision.`,
        duration: 0,
      });
    }
    renderPvThesaurusTab();
  } catch (err) {
    showNotification({ type: 'error', message: "Échec de l'annulation de la confirmation.", detail: err.message });
  }
}


// ── Actions depuis la page projet ────────────────────────────
function pvRunPipeline() {
  if (currentProject) selectProjectPipeline(currentProject.id);
}
function pvReimport() {
  if (currentProject) openImportModal(currentProject.id);
}
function pvTerminal() {
  if (!currentProject || !currentSandbox) return;
  openLevelTerminal('project', {
    sbId: currentSandbox.id, entityId: currentProject.entity,
    projId: currentProject.id, projName: currentProject.name,
  });
}

// ── Thesaurus assistant — terminal ECA pré-contextualisé pour résoudre ──────
// les entrées Pending du thésaurus entity de manière semi-automatique.
// Le LLM utilise eca__ask_user pour proposer chaque décision (Confirmer /
// Rejeter / Hors périmètre), met à jour thesaurus.org via eca__edit_file,
// puis indique les étapes suivantes (re-import, audit-import, etc.).
// WEB-025d — Rafraîchit le cache thésaurus depuis le serveur pour un projet donné.
// Appelé avant startThesaurusAssistant(true) lors d'un auto-restart multi-termes.
// Calcule la liste des Pending restants pour le projet courant, SANS
// réécrire _pvThesaurusCache avec des données partielles — fix (onglet
// Thésaurus vide après une session assistant) : cette fonction ne recalculait
// que `pending`, mais écrivait quand même resolvedTypeElement/resolvedSlotValues
// à `[]` en dur dans le cache partagé avec renderPvThesaurusTab(). Comme ce
// cache n'est ensuite jamais invalidé ailleurs par un simple changement
// d'onglet, les alias réellement confirmés (bien présents dans
// <projId>.thesaurus.json) restaient invisibles indéfiniment tant qu'aucune
// action manuelle (confirm/reject) ne passait par delete _pvThesaurusCache[...].
// Invalider complètement le cache ici et laisser renderPvThesaurusTab()
// refaire un fetch complet à la prochaine ouverture de l'onglet résout le
// problème : cette fonction retourne désormais directement la liste pending
// à l'appelant (startThesaurusAssistant) plutôt que de la stocker en cache.
async function _refreshThesaurusCache(sb, proj) {
  const cacheKey = `${sb.id}/${proj.entity}/${proj.id}`;
  delete _pvThesaurusCache[cacheKey]; // invalider — renderPvThesaurusTab refetchera au prochain rendu
  let thesaurus = [];
  try {
    const r = await fetch(`${API}/api/sandboxes/${sb.id}/corpus`);
    if (r.ok) thesaurus = (await r.json()).corpus?.thesaurus || [];
  } catch {}
  const entityId = proj.entity || null;
  const entityShards = entityId
    ? thesaurus.filter(s => (s.entity || s.shard) === entityId)
    : thesaurus;
  const globalShard = entityId
    ? thesaurus.find(s => (s.entity || s.shard) === 'global')
    : null;
  const globalPending = (globalShard && entityId)
    ? globalShard.pending
        .filter(p => !p.scope || p.scope === 'global' || p.scope === entityId)
        .map(p => ({ ...p, shard: globalShard.shard }))
    : [];
  // Fix (cohérence avec renderPvThesaurusTab § agrégation cross-projets) —
  // ne garder que (a) les shards Niveau 3 entity et (b) le shard Niveau 2
  // du projet courant, pas tous les Pending Niveau 2 de l'entity.
  const allPending = [
    ...entityShards
      .filter(s => s.level === 3 || s.projId === proj.id)
      .flatMap(s => s.pending.map(a => ({ ...a, shard: s.shard }))),
    ...globalPending.filter(gp =>
      !entityShards.some(s => s.pending.some(p => p.term === gp.term && p.sourceImport === gp.sourceImport))
    ),
  ];
  const target = proj.sourceBasename;
  const hasFilter = !!target;
  const matches = (row) => hasFilter &&
    (row.sourceBasename ? row.sourceBasename === target : _basenameNoExt(row.sourceImport) === target);
  return hasFilter ? allPending.filter(matches) : allPending;
}

// ── Mode autonome vs interactif — thesaurus-assistant ─────────────────────
// Préférence persistée en localStorage.
// Pas de dépendance à un projet/sandbox précis : c'est un réglage global de
// session de travail, cohérent avec un seul bouton 🤖 Assistant dans l'onglet.
//
// Défaut changé à AUTONOME (valeur absente en localStorage → '1') suite au
// bug ECA documenté en WEB-025d : après un eca__edit_file exécuté dans le
// contexte d'une continuation post-eca__ask_user, le second appel LLM ne
// redémarre jamais côté ECA → session interactive bloquée indéfiniment.
// Le mode autonome n'appelle jamais eca__ask_user (protocolAutonome) et est
// donc structurellement immunisé contre ce bug. L'utilisateur garde la
// possibilité de repasser en interactif via la case à cocher pour les cas
// nécessitant une décision humaine argumentée (ambiguïtés réelles laissées
// ⏭️ Pending par le mode autonome).
//
// WEB-025d bis (fix 2026-12-10) : le workaround serveur détectait uniquement
// les edits sur thesaurus.org (format org-mode entity-level). Suite à
// ENG-071/WEB-027, le protocole interactif édite désormais *.thesaurus.json
// (project-scoped, Niveau 2) — les aliases confirmés restent au niveau projet,
// jamais promus dans thesaurus.org. Le workaround a été étendu dans
// terminal.js pour couvrir les deux formats (.thesaurus.json en priorité).
function _getThesaurusAutonomousMode() {
  try {
    const v = localStorage.getItem('chorus-thesaurus-autonomous');
    return v === null ? true : v === '1';
  }
  catch { return true; }
}
function _setThesaurusAutonomousMode(checked) {
  try { localStorage.setItem('chorus-thesaurus-autonomous', checked ? '1' : '0'); } catch {}
}

async function startThesaurusAssistant(forceRefresh = false) {
  const proj = currentProject, sb = currentSandbox;
  if (!proj || !sb) return;

  // WEB-025d: invalider le cache avant le restart pour relire les termes
  // restants. _refreshThesaurusCache ne stocke plus de cache partiel (fix
  // onglet Thésaurus vide, voir sa doc) — elle retourne directement la
  // liste pending à jour quand forceRefresh est demandé.
  let pending;
  if (forceRefresh) {
    pending = await _refreshThesaurusCache(sb, proj);
  } else {
    const cacheKey = `${sb.id}/${proj.entity}/${proj.id}`;
    const cached = _pvThesaurusCache[cacheKey];
    pending = cached?.pending || [];
  }
  if (!pending.length) {
    lvlTermAppend('✅ Tous les termes du thésaurus ont été traités.', 'ok');
    return;
  }

  const autonomous  = _getThesaurusAutonomousMode();
  const thesPath    = `workspace/${proj.entity}/thesaurus.org`;
  const projRelPath = `workspace/${proj.entity}/${proj.id}.json`;

  // Sérialiser les entrées Pending pour le prompt ECA
  const pendingList = pending.map((p, i) =>
    `${i + 1}. Terme     : "${p.term}"\n` +
    `   Mapping   : ${p.proposed || '—'}\n` +
    `   Flag      : ${p.flag     || '—'}\n` +
    `   Source    : ${p.sourceImport || '—'}`
  ).join('\n\n');

  const protocolInteractif = [
    `Protocole :`,
    `1. Lis d'abord le thésaurus projet via eca__read_file("${projRelPath.replace('.json', '.thesaurus.json')}")`,
    `   pour connaître son état exact (§ pending). ⛔ Ne PAS lire/éditer thesaurus.org ici —`,
    `   ENG-071/WEB-027 : les décisions de CE protocole sont project-scoped (Niveau 2),`,
    `   jamais entity-wide (Niveau 3) sauf demande explicite de l'utilisateur de promouvoir.`,
    `2. Pour chaque terme, analyse le contexte KB si nécessaire (agent org), puis utilise`,
    `   eca__ask_user pour présenter ta recommandation avec justification et proposer :`,
    `   - ✅ Confirmer → déplacer vers § aliases_type_element ou aliases_slot_values`,
    `   - ❌ Rejeter   → supprimer l'entrée de § pending (sans l'ajouter ailleurs)`,
    `   - ⬜ Hors périmètre → déplacer vers workspace/${proj.entity}/thesaurus.org § * Out-of-scope`,
    `     (seule exception autorisée à l'écriture dans thesaurus.org — Out-of-scope reste entity-wide)`,
    `3. ⛔ FORMAT OBLIGATOIRE du champ confidence pour toute entrée ✅ Confirmer (requis pour que`,
    `   le bouton ↩️ Annuler apparaisse dans l'onglet Thésaurus de la webapp — sans ce format exact,`,
    `   l'alias reste confirmé mais devient indéfiniment non-annulable depuis l'UI) :`,
    `     "confidence": "✅ confirmed (validated via chorus-web ${new Date().toISOString().slice(0,10)} — project-scoped)"`,
    `   N'invente jamais un autre texte ("certaine", "confirmée", etc.) pour ce champ.`,
    `4. Après chaque décision, mets à jour immédiatement le fichier via eca__edit_file.`,
    `   Respecte scrupuleusement la structure JSON existante.`,
    `5. Une fois tous les termes traités, indique les étapes suivantes :`,
    `   - Si des aliases ont été confirmés → proposer un re-import du projet`,
    `     (commande : chorus-import-project + sandbox + source + --context ${proj.entity} + --out ${projRelPath} + --keep-patches)`,
    `   - Puis lancer un audit : chorus-audit-import sur ${projRelPath}`,
    `   - Si tout est rejeté/hors-périmètre → aucune action nécessaire.`,
  ];

  const protocolAutonome = [
    `Protocole — MODE AUTONOME (aucune interaction, une seule passe) :`,
    `1. Appelle le MCP chorus_slot_registry("${sb.id}") pour obtenir la liste complète`,
    `   des type_elements KB valides. ⛔ Ne pas lire les fichiers agent/*.org — 1 appel MCP suffit.`,
    `2. Pour CHAQUE terme Pending, appelle chorus_thesaurus_lookup("${sb.id}", "${proj.entity}", "<terme>")`,
    `   pour vérifier si ce terme est déjà dans le thésaurus.`,
    `   ⛔ Ne pas lire thesaurus.org via eca__read_file — utiliser chorus_thesaurus_lookup.`,
    `3. Pour chaque terme, décide en croisant le terme avec known_type_elements (step 1) :`,
    `   - Si correspondance CLAIRE avec un type_element KB (match non ambigu) → ✅ Confirmer`,
    `     Écrire dans ${projRelPath.replace('.json', '.thesaurus.json')} § aliases_type_element`,
    `     + supprimer de § pending.`,
    `     ⛔ FORMAT OBLIGATOIRE du champ confidence (requis pour que le bouton ↩️ Annuler`,
    `     apparaisse dans l'onglet Thésaurus de la webapp — sans ce format exact, l'alias`,
    `     reste confirmé mais devient indéfiniment non-annulable depuis l'UI) :`,
    `       "confidence": "✅ confirmed (validated via chorus-web ${new Date().toISOString().slice(0,10)} — project-scoped)"`,
    `     N'invente jamais un autre texte pour ce champ.`,
    `   - Si terme hors périmètre KB (aucun type_element pertinent) → ⬜ Hors périmètre`,
    `     Écrire dans workspace/${proj.entity}/thesaurus.org § * Out-of-scope.`,
    `   - Si ambiguïté réelle ou information insuffisante → ⏭️ Laisser en Pending, passer au suivant.`,
    `   ⛔ N'appelle JAMAIS eca__ask_user.`,
    `4. Une fois tous les termes passés en revue, produis un récapitulatif :`,
    `   - ✅ termes confirmés (liste + type_element assigné)`,
    `   - ⬜ termes classés hors périmètre (liste)`,
    `   - ⏭️ termes laissés en Pending (liste + motif de l'ambiguïté)`,
    `   Si des aliases ont été confirmés → proposer un re-import :`,
    `   chorus-import-project ${sb.id} <source> --context ${proj.entity} --out ${projRelPath} --keep-patches`,
  ];

  const autoCmd = [
    `# Assistant thésaurus — ${pending.length} terme(s) en attente — ${proj.entity}${autonomous ? ' — MODE AUTONOME' : ''}`,
    `# Thésaurus  : ${thesPath}`,
    `# Projet JSON: ${projRelPath}`,
    ``,
    `Tu es l'assistant de résolution du thésaurus pour le projet "${proj.name}"`,
    `(entity : ${proj.entity}, sandbox : ${sb.id}).`,
    ``,
    `${pending.length} terme(s) en attente de confirmation :`,
    ``,
    pendingList,
    ``,
    ...(autonomous ? protocolAutonome : protocolInteractif),
    ``,
    `⛔ Ne jamais modifier le fichier JSON du projet directement.`,
    `⛔ Ne promouvoir à l'entity (🏢) que si l'utilisateur le demande explicitement.`,
    `⛔ Ne pas appeler chorus-import-project avant que toutes les décisions soient prises.`,
  ].join('\n');

  // WEB-033 : mode autonome → passe LLM via endpoint Express, sans terminal ECA
  if (autonomous) {

    // Mode autonome : terminal ECA avec kind=thesaurus-assistant-auto
    // SKILL_CRITICAL_RULES interdit eca__ask_user → passe autonome, visible dans le terminal.
    // Le fetch endpoint (/thesaurus/mcp-assist) est réservé aux usages headless (API/scripts).
    openLevelTerminal('project', {
      sbId: sb.id, entityId: proj.entity, projId: proj.id, projName: proj.name,
      kind: 'thesaurus-assistant-auto',
    }, autoCmd);
    return;
  }

  // Mode interactif : terminal ECA classique
  openLevelTerminal('project', {
    sbId:     sb.id,
    entityId: proj.entity,
    projId:   proj.id,
    projName: proj.name,
    kind:     'thesaurus-assistant',
  }, autoCmd);
}

// ── Post-confirmation thésaurus : re-import automatique ──────────────────
// Lancé automatiquement après que tous les termes Pending ont été confirmés
// via le terminal assistant thésaurus (WEB-025d). Lance chorus-import-project
// avec --keep-patches pour appliquer les décisions thésaurus au projet JSON.
function startThesaurusPostImport(sbId, entityId, projId) {
  const proj = currentProject;
  // sourceFile est exposé directement par le scanner (scanner.js §sourceFile)
  // — pas dans _import. Fallbacks dans l'ordre : sourceFile (chemin complet),
  // sourcePath (répertoire sources), puis les champs _import legacy.
  const sourceFile = proj?.sourceFile
    || proj?.sourcePath
    || proj?._import?.source
    || proj?._import?.source_file;
  // chorus-audit-import --patch ne nécessite pas la source — on continue même sans.
  const projOut = `workspace/${entityId}/${projId}.json`;
  // Capturer les termes confirmés (validated via chorus-web) AVANT le re-import
  // pour pouvoir vérifier qu'aucun n'a réapparu dans * Pending après.
  _thesaurusVerifyCtx = { sbId, entityId, projId, confirmedTerms: [] };
  fetch(`${API}/api/sandboxes/${sbId}/corpus`)
    .then(r => r.ok ? r.json() : null)
    .then(data => {
      if (!data || !_thesaurusVerifyCtx) return;
      const shards = (data.corpus?.thesaurus || [])
        .filter(s => (s.entity || s.shard) === entityId);
      _thesaurusVerifyCtx.confirmedTerms = shards
        .flatMap(s => (s.aliasesSlotValues || []))
        .filter(a => /validated via chorus-web/i.test(a.confidence || ''))
        .map(a => a.term);
    })
    .catch(() => {});

  const cmd = [
    `# ✅ Thésaurus validé — re-import pour appliquer les décisions thésaurus`,
    `chorus-import-project ${sbId} ${sourceFile || `workspace/${entityId}/sources/<source>`} --context ${entityId} --out ${projOut} --keep-patches`,
  ].join('\n');
  openLevelTerminal('project', {
    sbId, entityId, projId,
    projName: proj?.name || projId,
    kind: 'thesaurus-reimport',
  }, cmd);
}

// ── Breadcrumb navigation ────────────────────────────────────
function bcGoSandbox() {
  if (!currentSandbox) { goHome(); return; }
  // Masquer breadcrumb projet
  document.getElementById('bc-project').hidden = true;
  document.getElementById('bc-entity').hidden  = true;
  document.getElementById('bc-sep1').hidden    = true;
  document.getElementById('bc-sep2').hidden    = true;
  document.getElementById('bc-sandbox').textContent = currentSandbox.name;
  // Recharger la page sandbox
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-sandbox').classList.add('active');
  if (currentEntityId) renderProjectsTab();
}

// "← Sandbox" depuis la vue projet : comme bcGoSandbox() mais efface aussi
// currentEntityId — ramène directement à la vue globale du sandbox (liste
// des entities), sans repasser par le niveau entity intermédiaire.
function bcGoSandboxRoot() {
  if (!currentSandbox) { goHome(); return; }
  document.getElementById('bc-project').hidden = true;
  document.getElementById('bc-entity').hidden  = true;
  document.getElementById('bc-sep1').hidden    = true;
  document.getElementById('bc-sep2').hidden    = true;
  document.getElementById('bc-sandbox').textContent = currentSandbox.name;
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-sandbox').classList.add('active');
  currentEntityId = null;
  renderProjectsTab();
}

// ─── RECENT PROJECTS ──────────────────────────────────────────
function relDate(dateStr) {
  if (!dateStr) return '—';
  const diff = Math.round((Date.now() - new Date(dateStr)) / 86400000);
  if (diff === 0) return "aujourd'hui";
  if (diff === 1) return 'hier';
  if (diff < 7)   return `il y a ${diff}j`;
  if (diff < 30)  return `il y a ${Math.round(diff / 7)}sem`;
  return `il y a ${Math.round(diff / 30)}mois`;
}

function renderRecentProjects(maxItems = 6) {
  const TYPE_ICON = { pdf: '📄', docx: '📝', zip: '🗜️' };
  const all = [];
  SANDBOXES.forEach(sb => {
    (PROJECTS[sb.id] || []).forEach(p => {
      if (p.state !== 'imported' && p.state !== 'importing') return;
      const ents = (typeof ENTITIES !== 'undefined' ? ENTITIES[sb.id] : null) || [];
      const ent  = ents.find(e => e.id === p.entity);
      all.push({ ...p, _sb: sb, _entityLabel: ent ? ent.label : (p.entity || '—') });
    });
  });

  // Tri : importing en tête, puis par lastRun desc
  all.sort((a, b) => {
    if (a.state === 'importing' && b.state !== 'importing') return -1;
    if (b.state === 'importing' && a.state !== 'importing') return  1;
    if (!a.lastRun && !b.lastRun) return 0;
    if (!a.lastRun) return  1;
    if (!b.lastRun) return -1;
    return new Date(b.lastRun) - new Date(a.lastRun);
  });

  const recent = all.slice(0, maxItems);

  const countEl = document.getElementById('recent-count');
  if (countEl) countEl.textContent = all.length > maxItems ? `${all.length} au total` : '';

  const strip = document.getElementById('recent-projects-strip');
  if (!strip) return;

  if (recent.length === 0) {
    strip.innerHTML = '<div style="color:var(--text-muted);font-size:12px;padding:4px 0">Aucun projet traité récemment</div>';
    return;
  }

  strip.innerHTML = recent.map(p => {
    const dotColor   = p.state === 'importing' ? 'var(--warn)' : 'var(--success)';
    const typeIcon   = TYPE_ICON[p.type] || '📁';
    const sbShort    = p._sb.name.split(/[\s\/·]/)[0]; // premier mot
    const entityShort = p._entityLabel.length > 16 ? p._entityLabel.slice(0, 14) + '…' : p._entityLabel;

    let compBadge;
    if (p.state === 'importing') {
      compBadge = `<span class="recent-comp-badge none">⏳ ${p.progress || 0}%</span>`;
    } else if (p.compliance != null) {
      const cls = (p.verdict === 'FAILED') ? 'low' : p.compliance >= 80 ? 'high' : p.compliance >= 50 ? 'mid' : 'low';
      const _failMark = p.verdict === 'FAILED' ? ' ⚠' : '';
      compBadge = `<span class="recent-comp-badge ${cls}">${p.compliance}%${_failMark}</span>`;
    } else {
      compBadge = `<span class="recent-comp-badge none">—</span>`;
    }

    return `
      <div class="recent-card"
           onclick="openRecentProject('${p._sb.id}','${p.entity}','${p.id}')"
           title="${p.name} · ${p._sb.name}">
        <div class="recent-card-sb">
          <span class="recent-card-sb-icon">${p._sb.icon}</span>
          <span class="recent-card-sb-name">${sbShort}</span>
          <span>·</span>
          <span class="recent-card-sb-entity">${entityShort}</span>
        </div>
        <div class="recent-card-name">${typeIcon} ${p.name}</div>
        <div class="recent-card-footer">
          <span class="recent-state-dot" style="background:${dotColor}" title="${p.state}"></span>
          ${compBadge}
          <span class="recent-date">${relDate(p.lastRun)}</span>
        </div>
      </div>`;
  }).join('');
}

function openRecentProject(sbId, entityId, projId) {
  // Positionner le sandbox courant sans déclencher la navigation sandbox
  currentSandbox  = SANDBOXES.find(s => s.id === sbId);
  currentEntityId = entityId || null;
  if (currentSandbox && projId) selectProject(projId);
  else if (currentSandbox)      selectSandbox(sbId);
}

// ─── GLOBAL DASHBOARD ─────────────────────────────────────────
function renderGlobalDashboard() {
  renderRecentProjects(6);

  const container = document.getElementById('sandbox-cards');
  container.innerHTML = SANDBOXES.map(sb => {
    const gaugePct  = sb.compliance_avg != null ? sb.compliance_avg
                    : (sb.projects_total > 0 ? Math.round(sb.projects_imported / sb.projects_total * 100) : 0);
    const gaugeLabel = sb.compliance_avg != null ? 'avg compliance' : 'import coverage';
    const barColor   = gaugePct >= 80 ? 'var(--success)' : gaugePct >= 50 ? 'var(--warn)' : 'var(--error)';

    const compAvgHtml = sb.compliance_avg != null
      ? `<span style="font-family:'JetBrains Mono',monospace;font-weight:700;font-size:16px;color:${barColor}">${sb.compliance_avg}%</span>`
      : `<span style="color:var(--text-muted)">—</span>`;

    const lastRunHtml = sb.last_run
      ? `<button class="btn btn-ghost btn-sm" style="font-family:'JetBrains Mono',monospace;font-size:11px;padding:2px 6px;border-color:transparent"
           title="Ouvrir le rapport du dernier run (${sb.last_run})"
           onclick="event.stopPropagation(); goToLastRun('${sb.id}')">${sb.last_run}</button>`
      : `<span style="color:var(--text-muted);font-size:11px">—</span>`;

    return `
      <div class="sb-overview-card" role="button" tabindex="0"
           aria-label="${sb.name} — ${sb.standard}"
           onclick="selectSandbox('${sb.id}')"
           onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();selectSandbox('${sb.id}');}">
        <div class="sb-ov-header">
          <div class="sb-ov-icon" style="background:${sb.color}22;font-size:18px">${sb.icon}</div>
          <div style="min-width:0;flex:1">
            <div class="sb-ov-title">${sb.name}
              <span id="sb-cov-${sb.id}" style="display:none;margin-left:6px;font-size:10px;vertical-align:middle"></span>
            </div>
            ${sb.desc ? `<div class="sb-ov-desc"><span style="font-size:11px;color:var(--text-muted)">${sb.desc}</span></div>` : ''}
          </div>
          <button class="btn btn-ghost btn-sm" style="margin-left:auto;flex-shrink:0"
            title="Terminal ECA — sandbox ${sb.id}"
            onclick="event.stopPropagation(); openLevelTerminal('sandbox', {sbId:'${sb.id}'})">🖥️</button>
        </div>
        <div class="sb-ov-stats">
          <div class="sb-ov-stat">
            <div class="sov-val">${sb.projects_imported}<span style="font-size:12px;color:var(--text-muted)">/${sb.projects_total}</span></div>
            <div class="sov-key">Importés</div>
          </div>
          <div class="sb-ov-stat">
            <div class="sov-val">${compAvgHtml}</div>
            <div class="sov-key">Conformité moy.</div>
          </div>
          <div class="sb-ov-stat" style="align-items:flex-end">
            <div style="line-height:1.2">${lastRunHtml}</div>
            <div class="sov-key">Last run</div>
          </div>
        </div>
        <div class="compliance-bar" title="${gaugeLabel} : ${gaugePct}%">
          <div class="bar" style="width:${gaugePct}%;background:${barColor}"></div>
        </div>
      </div>
    `;
  }).join('');
}

// ─── GO TO LAST RUN ────────────────────────────────────────────
// Navigue vers le sandbox → scope l'entity du dernier run → ouvre le
// pipeline modal du projet → pré-affiche le panneau de rapports existants.
function goToLastRun(sbId) {
  const sb = SANDBOXES.find(s => s.id === sbId);
  if (!sb || !sb.last_run_entity || !sb.last_run_project) {
    // Aucun run connu : simplement naviguer vers le sandbox
    selectSandbox(sbId);
    return;
  }

  // 1. Naviguer vers le sandbox (sélectionne la page, met à jour la sidebar)
  selectSandbox(sbId);

  // 2. Restreindre la vue au contexte (entity) du dernier run
  selectEntity(sb.last_run_entity);

  // 3. Trouver le projet du dernier run et pré-charger ses rapports
  const proj = (PROJECTS[sbId] || []).find(p => p.id === sb.last_run_project);
  if (!proj) return;

  // Pre-load _lastReports with the most recent run.pl report for the project
  // (the pipeline execution panel shows the generated report, not the
  // full history — which remains available via the Reports tab).
  const runReports = sortReportsByDateDesc((proj.reports || []).filter(r => r.kind === 'run'));
  const latestRunReport = runReports.length ? [runReports[0]] : [];
  if (latestRunReport.length) {
    window._lastReports = latestRunReport;
  }

  // 4. Ouvrir le pipeline modal pour ce projet
  selectProjectPipeline(sb.last_run_project);

  // 5. Immediately show the reports panel with the last existing run
  if (latestRunReport.length) {
    const reportsPanel = document.getElementById('pipeline-reports');
    if (reportsPanel) {
      reportsPanel.style.display = 'block';
      renderReportsList(latestRunReport);
    }
  }
}

// ─── SIDEBAR ──────────────────────────────────────────────────
function renderSidebar() {
  const list = document.getElementById('sidebar-list');
  // WEB-047 : tabindex + rôle button pour navigation clavier
  list.innerHTML = SANDBOXES.map(sb => `
    <div class="sandbox-item" id="sb-item-${sb.id}"
         role="button" tabindex="0"
         aria-label="${sb.name}"
         onclick="selectSandbox('${sb.id}')"
         onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();selectSandbox('${sb.id}');}">
      <div class="sb-icon" style="background:${sb.color}22">${sb.icon}</div>
      <div class="sb-info">
        <div class="sb-name">${sb.name}</div>
        <div class="sb-meta">${sb.projects_imported}/${sb.projects_total} proj</div>
      </div>
    </div>
  `).join('');
}

// ─── GO HOME (logo click) ──────────────────────────────────────
// Returns to the global dashboard (one card per sandbox in the central panel)
// — without reloading the page, reusing the grid already populated by
// initFromServer() (#sandbox-cards is never cleared elsewhere).
function goHome() {
  currentSandbox  = null;
  currentProject  = null;
  currentEntityId = null;
  document.querySelectorAll('.sandbox-item').forEach(el => el.classList.remove('active'));
  const bc = document.getElementById('bc-sandbox');
  if (bc) bc.textContent = 'Dashboard';
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-global').classList.add('active');
}

// ─── SELECT SANDBOX ───────────────────────────────────────────
function selectSandbox(id) {
  currentSandbox = SANDBOXES.find(s => s.id === id);
  currentProject = null;
  currentEntityId = null; // no entity selected by default
  // Fix (cache thésaurus périmé entre sandboxes) — purge toutes les entrées
  // _pvThesaurusCache préfixées par un autre sandbox.id que celui-ci, par
  // cohérence avec l'invalidation faite dans selectProject(). Évite qu'un
  // retour ultérieur sur un sandbox déjà visité resserve un cache obsolète
  // sans qu'un F5 complet de la page soit nécessaire.
  for (const key of Object.keys(_pvThesaurusCache)) {
    if (!key.startsWith(`${id}/`)) delete _pvThesaurusCache[key];
  }
  // Reset fold state for the new sandbox (start collapsed)
  window._ctxExpandState = {};

  // Update sidebar
  document.querySelectorAll('.sandbox-item').forEach(el => el.classList.remove('active'));
  document.getElementById('sb-item-' + id)?.classList.add('active');

  // Update breadcrumb
  document.getElementById('bc-sandbox').textContent = currentSandbox.name;

  // Switch pages
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-sandbox').classList.add('active');

  // Fill detail
  document.getElementById('sb-detail-name').textContent = currentSandbox.name;
  document.getElementById('sb-detail-desc').textContent = currentSandbox.standard + ' — ' + currentSandbox.desc;

  // Barre boutons Feed : Pipeline Feed (avant scoping) + Confirmer→Feed (après scoping)
  stopFeedStatusPolling();
  updatePipelineFeedBtn(currentSandbox.hasScoping);
  updateConfirmFeedBtn(currentSandbox.feedStatus || null, currentSandbox.hasScoping);
  if (currentSandbox.hasScoping && currentSandbox.feedStatus) {
    startFeedStatusPolling(currentSandbox.id, currentSandbox.feedStatus);
  }

  // Reset to projects tab
  switchTab('projects');

  // ── Données légères (MCP scan_all) : charger le détail en arrière-plan ──
  // Si ENTITIES[id] est vide (boot via chorus_scan_all), afficher un
  // indicateur et lancer chorus_sandbox_detail pour peupler les projets.
  if (!ENTITIES[id] || ENTITIES[id].length === 0) {
    document.getElementById('imported-list').innerHTML =
      '<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:12px">⏳ Chargement des projets…</div>';
    renderProjectsTab();
    // Chargement asynchrone — ne bloque pas l'affichage de la page sandbox
    loadSandboxDetail(id).then(entry => {
      if (!entry) return;
      if (currentSandbox?.id === id) {
        currentSandbox = SANDBOXES.find(s => s.id === id) || currentSandbox;
        renderProjectsTab();
        // Rafraîchir l'onglet Tests s'il est affiché
        if (document.getElementById('tab-tests')?.classList.contains('active')) {
          renderTestingTab();
        }
        // Mettre à jour les boutons Feed avec les données fraîches
        updatePipelineFeedBtn(currentSandbox.hasScoping);
        updateConfirmFeedBtn(currentSandbox.feedStatus || null, currentSandbox.hasScoping);
        if (currentSandbox.hasScoping && currentSandbox.feedStatus) {
          startFeedStatusPolling(currentSandbox.id, currentSandbox.feedStatus);
        }
      }
    }).catch(() => { /* silencieux */ });
  } else {
    renderProjectsTab();
  }

  // Reset corpus / pipeline
  // Réinitialisation corpus/pipeline — guards null (IDs retirés du HTML lors
  // de la migration vers les overlays modaux — WEB-001 Niveau 1.5)
  const _csh = document.getElementById('corpus-select-hint');   if (_csh) _csh.style.display = 'block';
  const _cc  = document.getElementById('corpus-content');        if (_cc)  _cc.style.display  = 'none';
  const _psh = document.getElementById('pipeline-select-hint'); if (_psh) _psh.style.display = 'block';
  const _pc  = document.getElementById('pipeline-content');      if (_pc)  _pc.style.display  = 'none';
}

// ─── ENTITY SELECTION (scopes the project view to a single entity) ────────
function selectEntity(entityId) {
  currentEntityId = entityId;
  renderProjectsTab();
}

function clearEntitySelection() {
  currentEntityId = null;
  renderProjectsTab();
}

// ─── PROJECTS TAB ─────────────────────────────────────────────
function renderProjectsTab() {
  if (!currentSandbox) return;
  const sbId = currentSandbox.id;
  const projs = PROJECTS[sbId] || [];
  const entities = ENTITIES[sbId] || [];

  // Bouton "+ Import project" : visible dès qu'au moins une entity existe
  // dans ce sandbox — PAS conditionné à currentEntityId. Avant ce correctif,
  // le bouton restait masqué tant qu'aucune entity n'était "sélectionnée",
  // mais la seule façon de sélectionner une entity était de cliquer sur un
  // groupe déjà affiché dans la liste — lui-même seulement rendu s'il
  // contenait au moins un projet (cf. renderEntityGroup ci-dessous, appelé
  // uniquement `if (grp.length)`). Une entity tout juste créée (dossier
  // workspace/<entity>/{sources,reports} vides, cf. createEntity()) n'avait
  // donc aucun point d'entrée pour y importer un premier projet — bug
  // découvert en conditions réelles sur le sandbox 08 (entity "test").
  // openImportModal() peuple déjà entièrement son <select id="import-context">
  // depuis ENTITIES[sbId] (toutes les entities, y compris vides) — seul le
  // bouton était en cause, pas la modal elle-même.
  const importBtnWrap = document.getElementById('import-project-btn-wrap');
  if (importBtnWrap) importBtnWrap.style.display = entities.length ? 'inline-block' : 'none';

  // Bandeau de scope — visible uniquement quand une entity est sélectionnée.
  // Les autres entities n'apparaissent alors plus du tout dans le panel.
  const scopeBar = document.getElementById('entity-scope-bar');
  if (scopeBar) {
    if (currentEntityId) {
      const ent = entities.find(e => e.id === currentEntityId);
      const label = ent ? ent.label : currentEntityId;
      const entPath = ent ? ent.path : `workspace/${currentEntityId}`;
      scopeBar.style.display = 'flex';
      scopeBar.innerHTML = `
        <button class="btn btn-ghost btn-sm" onclick="clearEntitySelection()">← Sandbox</button>
        <span class="entity-folder">${label}</span>
        <span class="entity-path">${entPath}/</span>
        <button class="btn btn-ghost btn-sm" title="Terminal ECA — entity ${label}" onclick="openLevelTerminal('entity', {sbId:'${sbId}', entityId:'${currentEntityId}', entityLabel:'${label}'})">🖥️</button>
      `;
    } else {
      scopeBar.style.display = 'none';
      scopeBar.innerHTML = '';
    }
  }

  // Importing section — filtrée par entity si une entity est sélectionnée
  const importingAll = projs.filter(p => p.state === 'importing');
  const importing = currentEntityId ? importingAll.filter(p => p.entity === currentEntityId) : importingAll;
  const impSection = document.getElementById('importing-section');
  impSection.style.display = importing.length ? 'block' : 'none';
  document.getElementById('importing-list').innerHTML = importing.length
    ? `<div class="proj-grid">${importing.map(p => projCard(p)).join('')}</div>`
    : '';

  // ── Sandbox vide : aucun projet du tout ──────────────────────
  if (projs.length === 0) {
    const ctx0 = entities[0];
    const entityPathEx = ctx0 ? `$workspace/${sbId}/${ctx0.path}/` : `$workspace/${sbId}/workspace/default/`;
    const sbIdSafe = escapeHtml(sbId);
    document.getElementById('imported-list').innerHTML = `
      <div class="empty-state es-onboarding" style="padding:36px 0 20px">
        <div class="es-icon">📭</div>
        <div class="es-title">Sandbox vide</div>
        <div class="es-sub">Commencez par importer votre corpus et configurer la base de connaissances.</div>
        <button class="btn btn-primary btn-primary-action" style="margin-top:16px"
                onclick="openLevelTerminal('sandbox', {sbId:'${sbIdSafe}'})">
          ▶ Importer un projet
        </button>
        <div class="onboarding-checklist">
          <div class="onboarding-step" data-step="1">
            <span class="os-num">1</span>
            <span class="os-label">Corpus — convertir vos documents via <code>chorus-pdf</code> / <code>chorus-word</code></span>
          </div>
          <div class="onboarding-step" data-step="2">
            <span class="os-num">2</span>
            <span class="os-label">Feed — modéliser la base de connaissances avec <code>chorus-feed</code></span>
          </div>
          <div class="onboarding-step" data-step="3">
            <span class="os-num">3</span>
            <span class="os-label">Import — aligner un projet documentaire avec <code>chorus-import-project</code></span>
          </div>
          <div class="onboarding-step" data-step="4">
            <span class="os-num">4</span>
            <span class="os-label">Run — lancer le pipeline de conformité avec <code>chorus-check</code></span>
          </div>
        </div>
        <div style="margin-top:12px;font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--text-muted)">${entityPathEx}</div>
      </div>`;
    document.getElementById('available-list').innerHTML = '';
    return;
  }

  const importedAll  = projs.filter(p => p.state === 'imported');
  const availableAll = projs.filter(p => p.state === 'available');
  const imported  = currentEntityId ? importedAll.filter(p => p.entity === currentEntityId)  : importedAll;
  const available = currentEntityId ? availableAll.filter(p => p.entity === currentEntityId) : availableAll;

  const _ctxExpandState = window._ctxExpandState || (window._ctxExpandState = {});

  function renderEntityGroup(list, entityId, section) {
    const ctx = entities.find(c => c.id === entityId);
    const label = ctx ? ctx.label : entityId;
    const ctxPath = ctx ? `$workspace/${sbId}/${ctx.path}/` : `$workspace/${sbId}/workspace/${entityId}/`;
    const count = list.length;
    const key = `${sbId}__${section}__${entityId}`;
    // Collapsed by default unless user explicitly expanded it
    const collapsed = _ctxExpandState[key] !== true;
    const colClass = collapsed ? ' collapsed' : '';
    return `
      <div class="entity-group${colClass}" id="entityg-${key.replace(/[^a-z0-9]/gi,'_')}">
        <div class="entity-header" style="cursor:pointer" title="Sélectionner cette entity"
             onclick="selectEntity('${entityId}')">
          <span class="entity-chevron" onclick="event.stopPropagation(); toggleEntityGroup('${key}')">▼</span>
          <span class="entity-folder">${label}</span>
          <span class="entity-path">${ctxPath}</span>
          <span style="margin-left:auto;font-size:11px;color:var(--text-muted)">${count} projet${count > 1 ? 's' : ''}</span>
          <button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px" title="Terminal ECA — entity ${label}" onclick="event.stopPropagation(); openLevelTerminal('entity', {sbId:'${sbId}', entityId:'${entityId}', entityLabel:'${label}'})">🖥️</button>
        </div>
        <div class="entity-proj-grid">
          ${sortByLastRun(list).map(p => projCard(p)).join('')}
        </div>
      </div>
    `;
  }

  // Scoped to a single entity: no more grouping — other entities no longer
  // appear in the panel at all. Rendered as a compact list (1 row/project)
  // rather than a grid of tall cards: avoids unnecessary vertical scrolling
  // when there is plenty of horizontal space but grid cards were tall
  // (multiple action rows).
  // Tri par date d'import décroissante (le plus récemment importé en premier)
  // Fallback : lastRun si importDate absent, puis en dernier si aucun
  const sortByLastRun = list => [...list].sort((a, b) => {
    const da = a.importDate || a.lastRun || null;
    const db = b.importDate || b.lastRun || null;
    if (!da && !db) return 0;
    if (!da) return  1;
    if (!db) return -1;
    return db > da ? 1 : db < da ? -1 : 0;
  });

  if (currentEntityId) {
    document.getElementById('imported-list').innerHTML = imported.length
      ? `<div class="proj-list">${sortByLastRun(imported).map(p => projRow(p)).join('')}</div>`
      : `<div class="empty-state"><div class="es-icon">📂</div><div class="es-title">Aucun projet importé</div><div class="es-sub">Cliquez "Import project" pour commencer</div></div>`;

    const availableSection = document.getElementById('available-section');
    if (available.length) {
      availableSection.style.display = 'block';
      document.getElementById('available-list').innerHTML =
        `<div class="proj-list">${sortByLastRun(available).map(p => projRow(p)).join('')}</div>`;
    } else {
      // Rien à afficher : on masque toute la section (titre inclus) pour
      // ne pas gaspiller d'espace vertical avec une info redondante.
      availableSection.style.display = 'none';
      document.getElementById('available-list').innerHTML = '';
    }
    return;
  }

  // Vue multi-entities : masquer la section "Available" si la liste est vide.
  document.getElementById('available-section').style.display = available.length ? 'block' : 'none';

  // Vue multi-entities (aucune sélection) — groupes collapsibles par entity
  const entityOrder = entities.map(c => c.id);
  const allEntityIds = [...new Set([...entityOrder, ...projs.map(p => p.entity || '_none')])];

  let importedHtml = '';
  if (imported.length === 0) {
    importedHtml = `<div class="empty-state"><div class="es-icon">📂</div><div class="es-title">Aucun projet importé</div><div class="es-sub">Sélectionnez une entity pour importer un projet</div></div>`;
  } else {
    for (const entityId of allEntityIds) {
      const grp = imported.filter(p => (p.entity || '_none') === entityId);
      if (grp.length) importedHtml += renderEntityGroup(grp, entityId, 'imp');
    }
  }
  document.getElementById('imported-list').innerHTML = importedHtml;

  let availableHtml = '';
  for (const entityId of allEntityIds) {
    const grp = available.filter(p => (p.entity || '_none') === entityId);
    if (grp.length) availableHtml += renderEntityGroup(grp, entityId, 'avail');
  }
  document.getElementById('available-list').innerHTML = availableHtml;
}

// ─── AUDIT IMPORT ───────────────────────────────────────────────
// Calcule le bouton d'action contextuelle selon l'état d'audit du projet.
//   compact=true  → bouton court pour projCard / projRow (sp = stopPropagation prefix)
//   compact=false → bouton + guidance texte pour le panel aperçu
// Retourne le bouton d'action contextuelle audit :
//   compact=true  → court (card/row) — pas de Pipeline (déjà présent dans pc-actions)
//   compact=false → full (panel aperçu) — guidance texte si gaps résiduels
// entityId : optionnel — requis pour afficher le bouton "📄 Rapport" en mode full
function auditNextAction(audit, projId, compact, sp = '', entityId = null, hasUnintegratedThesaurus = false) {
  if (!audit) {
    // Jamais audité
    return compact
      ? `<button class="btn btn-ghost btn-sm" onclick="${sp}startAudit('${projId}')" title="Lancer l'audit import (chorus-audit-import)">🔬</button>`
      : `<button class="btn btn-ghost btn-sm" onclick="startAudit('${projId}')" style="font-size:11px">🔬 Auditer</button>`;
  }
  if (audit.gapsComblables > 0 && !audit.patchApplied) {
    // Corrections comblables disponibles — tooltip enrichi avec le détail par élément
    // si disponible (audit.gapsComblablesDetail), sinon libellé générique de secours.
    const detail = Array.isArray(audit.gapsComblablesDetail) ? audit.gapsComblablesDetail : [];
    const compactTitle = detail.length
      ? `Appliquer ${audit.gapsComblables} correction(s) comblable(s) :\n`
        + detail.map(d => `• ${d.element} — ${d.slot} = ${d.valeur}`).join('\n')
      : `Appliquer ${audit.gapsComblables} correction(s) comblable(s) (--patch)`;
    if (compact) {
      return `<button class="btn btn-ghost btn-sm" onclick="${sp}startAudit('${projId}', true)" title="${escapeHtml(compactTitle)}">✅ ${audit.gapsComblables}</button>`;
    }
    const btn = `<button class="btn btn-ghost btn-sm" onclick="startAudit('${projId}', true)" style="font-size:11px" title="Déclenche chorus-audit-import --patch : écrit les valeurs ci-dessous directement dans le JSON du projet.">✅ Patch (${audit.gapsComblables})</button>`;
    const explain = detail.length
      ? `<div style="font-size:11px;color:var(--text-muted);margin-top:5px">
           ✅ <strong>${audit.gapsComblables}</strong> donnée(s) déjà présente(s) dans le document source mais non extraite(s) à l'import :
           <ul style="margin:4px 0 0 16px;padding:0">
             ${detail.map(d => `<li><code>${escapeHtml(d.element)}</code> → <code>${escapeHtml(d.slot)}</code> = <strong>${escapeHtml(String(d.valeur))}</strong>${d.justification ? ` <span style="opacity:.75">(${escapeHtml(d.justification)})</span>` : ''}</li>`).join('')}
           </ul>
         </div>`
      : `<div style="font-size:11px;color:var(--text-muted);margin-top:5px">✅ <strong>${audit.gapsComblables}</strong> donnée(s) déjà présente(s) dans le document source mais non extraite(s) à l'import — cliquer pour les appliquer automatiquement.</div>`;
    return btn + explain;
  }
  // Plus de comblables — guidance contextuelle (pas de Pipeline, déjà disponible)
  if (compact) return ''; // rien à afficher en vue compacte
  const steps = [];
  if (audit.gapsPartiels > 0)
    steps.push(`<div style="font-size:11px;color:var(--text-muted);margin-top:5px">⚠️ <strong>${audit.gapsPartiels}</strong> élément(s) partiels — pages source incomplètes. Identifier les éléments concernés dans le rapport, extraire les pages manquantes, relancer <code>chorus-import-project</code>, puis <code>chorus-audit-import</code>.</div>`);
  if (audit.gapsMapping > 0) {
    steps.push(`<div style="font-size:11px;color:var(--text-muted);margin-top:5px">🔄 <strong>${audit.gapsMapping}</strong> mapping(s) à confirmer — termes du document non reconnus par le KB.</div>`);
    if (hasUnintegratedThesaurus) {
      steps.push(`<button class="btn btn-ghost btn-sm" style="margin-top:4px;font-size:11px"
        onclick="startAuditResolveMapping('${projId}','${entityId}')"
        title="Relancer chorus-import-project depuis la même source après résolution du thésaurus">🔄 Ré-importer après thésaurus</button>`);
    } else {
      steps.push(`<div style="font-size:11px;color:var(--text-muted);margin-top:3px">ℹ️ Confirmer les mappings dans l'onglet <strong>Thesaurus</strong> pour activer le ré-import.</div>`);
    }
  }
  if (audit.framesManquantes > 0) {
    steps.push(`<div style="font-size:11px;color:var(--text-muted);margin-top:5px">🚫 <strong>${audit.framesManquantes}</strong> type(s) de Frame manquant(s) — non classifiables par le KB actuel.</div>`);
    steps.push(`<button class="btn btn-ghost btn-sm" style="margin-top:4px;font-size:11px"
      onclick="startAuditEnrichKb('${entityId}')"
      title="Ouvrir un terminal chorus-feed --enrich pour ajouter le(s) type(s) de Frame manquant(s)">🚫 Enrichir KB</button>`);
  }
  if (audit.gapsAbsents > 0)
    steps.push(`<div style="font-size:11px;color:var(--text-muted);margin-top:5px">❌ <strong>${audit.gapsAbsents}</strong> élément(s) structurellement absents du document source — hors périmètre. Aucune action requise.</div>`);
  // Bouton rapport détaillé (si rapport disponible et contexte connu)
  if (audit.report && entityId) {
    const rpParts = audit.report.replace(/\\/g, '/').split('/');
    const rpFile  = rpParts[rpParts.length - 1];
    const sbId    = currentSandbox ? currentSandbox.id : '';
    steps.push(`<button class="btn btn-ghost btn-sm" style="margin-top:8px;font-size:11px" onclick="openMdView('${sbId}','${entityId}','${projId}','${rpFile}')" title="${audit.report}">📄 Rapport détaillé</button>`);
  }
  return steps.join('');
}

// ── startAuditResolveMapping ──────────────────────────────────────────────
// Opens a pre-contextualised ECA terminal to resolve 🔄 mapping gaps:
// re-run chorus-import-project from the same source after thesaurus update.
function startAuditResolveMapping(projId, entityId) {
  const sbId = currentSandbox ? currentSandbox.id : '';
  if (!sbId) return;
  const proj = (PROJECTS[sbId] || []).find(p => p.id === projId);
  const srcFile = proj?.sourceFile || proj?.sourcePath || proj?.path || '';
  const outFile = `workspace/${entityId}/${projId}.json`;
  // Même projId réutilisé → le fichier Niveau 2 associé porte ce même nom
  // (cf. startImport() § reimportId branch — rappel 2-niveaux identique).
  const projThesaurusFile = `workspace/${entityId}/${projId}.thesaurus.json`;
  const entityThesaurusFile = `workspace/${entityId}/thesaurus.org`;

  const cmd = srcFile
    ? `chorus-import-project ${sbId} ${srcFile} --context ${entityId} --out ${outFile} --keep-patches\n`
      + `ℹ️ Résoudre les mappings 🔄 : mettre à jour le thésaurus (global.org ou <client>.org)\n`
      + `puis relancer chorus-audit-import ${sbId} ${outFile}\n`
      + `⛔ Thésaurus — consulter OBLIGATOIREMENT les 2 niveaux avant Phase 3 :\n`
      + `   • Niveau 2 (projet) : ${projThesaurusFile} — lire en priorité, le créer s'il n'existe pas.\n`
      + `   • Niveau 3 (entity) : ${entityThesaurusFile} — toujours consulté.`
    : `chorus-audit-import ${sbId} ${outFile}\n`
      + `ℹ️ Résoudre les mappings 🔄 dans le thésaurus, puis relancer chorus-audit-import.`;

  openLevelTerminal('project', { sbId, entityId, projId, projName: proj?.name || projId, kind: 'reimport-replace' }, cmd);
}

// ── startAuditEnrichKb ────────────────────────────────────────────────────
// Opens a pre-contextualised ECA terminal to resolve 🚫 missing Frame types:
// run chorus-feed --enrich to add the missing type(s) to the KB.
function startAuditEnrichKb(entityId) {
  const sbId = currentSandbox ? currentSandbox.id : '';
  if (!sbId) return;

  const cmd = `chorus-feed ${sbId} --enrich\n`
    + `ℹ️ Ajouter le(s) type(s) de Frame manquant(s) (🚫) signalés dans le rapport d'audit.\n`
    + `Consulter d'abord le rapport pour identifier les type_element concernés,\n`
    + `puis relancer chorus-audit-import après enrichissement.`;

  openLevelTerminal('corpus', { sbId }, cmd);
}

// Rendu du badge _audit (chorus-audit-import) sur les cartes de projets importés.
// audit = null → Non audité  |  audit.run=true + 0 gaps → Audité OK
//              | gaps > 0    → N gaps (comblables/partiels/mapping/frames manquantes)
function renderAuditBadge(audit) {
  if (!audit) {
    return `<span class="badge audit-none" title="Audit import non effectué (chorus-audit-import)">🔬 Non audité</span>`;
  }
  const actionable = (audit.gapsComblables || 0) + (audit.gapsPartiels || 0)
                   + (audit.gapsMapping || 0)  + (audit.framesManquantes || 0);
  if (actionable === 0) {
    const d = audit.date ? ` · ${audit.date}` : '';
    return `<span class="badge audit-ok" title="Audit import OK${d}">🔬 Audité</span>`;
  }
  const parts = [];
  if (audit.gapsComblables)   parts.push(`✅ ${audit.gapsComblables} comblable${audit.gapsComblables > 1 ? 's' : ''}`);
  if (audit.gapsPartiels)     parts.push(`⚠️ ${audit.gapsPartiels} partiel${audit.gapsPartiels > 1 ? 's' : ''}`);
  if (audit.gapsMapping)      parts.push(`🔄 ${audit.gapsMapping} mapping${audit.gapsMapping > 1 ? 's' : ''}`);
  if (audit.framesManquantes) parts.push(`🚫 ${audit.framesManquantes} frame${audit.framesManquantes > 1 ? 's' : ''} manquante${audit.framesManquantes > 1 ? 's' : ''}`);
  const tip = parts.join(' · ') + (audit.date ? ` · ${audit.date}` : '');
  return `<span class="badge audit-gaps" title="${tip}">🔬 ${actionable} gap${actionable > 1 ? 's' : ''}</span>`;
}

// Lance chorus-audit-import via le terminal ECA sandbox (même pattern que
// runTestingStrategy). Le refreshSandboxReports est déclenché automatiquement
// par levelTerminalExec après la fin de session (DONE) — le badge _audit se
// met à jour sans action supplémentaire.
function startAudit(projId, withPatch = false) {
  const sb   = currentSandbox;
  const proj = (PROJECTS[sb.id] || []).find(p => p.id === projId);
  if (!proj) return;
  const relFile = `workspace/${proj.entity}/${projId}.json`;

  // WEB-035 : patch direct via endpoint Express — pas de terminal ECA
  if (withPatch) {
    const btn = document.querySelector(
      `button[onclick*="startAudit('${projId}', true)"],button[onclick*='startAudit("${projId}", true)']`
    );
    if (btn) { btn.disabled = true; btn.textContent = '⏳'; }

    fetch(`${API}/api/sandboxes/${sb.id}/projects/${projId}/audit/patch-comblables`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ entityId: proj.entity }),
    })
      .then(r => r.json())
      .then(data => {
        if (data.ok) {
          if (btn) { btn.disabled = false; btn.textContent = `✅ ${data.patched} patché(s)`; }
          setTimeout(() => selectProject(projId), 600);
        } else {
          // Fallback terminal ECA — couvre :
          //   NO_DETAIL  : _audit sans gaps_comblables_detail (skill ancien)
          //   WIP_LOCKED : chorus-feed actif
          //   toute autre erreur endpoint
          if (btn) { btn.disabled = false; btn.textContent = '✅ Patch'; }
          console.warn('[WEB-035] patch-comblables fallback terminal:', data.error, data.message);
          openLevelTerminal('sandbox', { sbId: sb.id },
            `chorus-audit-import ${sb.id} ${relFile} --patch --autonomous`);
        }
      })
      .catch(err => {
        console.error('[WEB-035] fetch error:', err);
        if (btn) { btn.disabled = false; btn.textContent = '✅ Patch'; }
        openLevelTerminal('sandbox', { sbId: sb.id },
          `chorus-audit-import ${sb.id} ${relFile} --patch --autonomous`);
      });
    return;
  }

  // Audit sans patch : terminal ECA classique
  openLevelTerminal('sandbox', { sbId: sb.id }, `chorus-audit-import ${sb.id} ${relFile}`);
}

function projCard(p) {
  const typeIcons = { pdf: '📄', docx: '📝', zip: '🗜️', url: '🌐' };
  const sp = `event.stopPropagation();`;
  if (p.state === 'importing') {
    return `
      <div class="proj-card importing" style="cursor:pointer" onclick="selectProject('${p.id}')">
        <div class="pc-header">
          <div>
            <div class="pc-name">${typeIcons[p.type] || '📁'} ${p.name}</div>
            <div class="pc-id">${p.id}</div>
          </div>
          <span class="badge importing">⏳ Importing</span>
        </div>
        <div class="pc-meta">chorus-import-project — session ECA réelle en cours</div>
      </div>
    `;
  }
  if (p.state === 'available') {
    return `
      <div class="proj-card not-imported" style="cursor:pointer" onclick="selectProject('${p.id}')">
        <div class="pc-header">
          <div>
            <div class="pc-name">${typeIcons[p.type] || '📁'} ${p.name}</div>
            <div class="pc-id">${p.id}</div>
          </div>
          <span class="badge pending">Non importé</span>
        </div>
        <div class="pc-actions">
          <button class="btn btn-ghost btn-sm" onclick="${sp}quickImport('${p.id}')">↑ Import</button>
        </div>
      </div>
    `;
  }
  // imported
  const comp = p.compliance;
  const compColor = (p.verdict === 'FAILED') ? 'var(--error)'
    : comp >= 90 ? 'var(--success)' : comp >= 75 ? 'var(--warn)' : 'var(--error)';
  const auditBadge = renderAuditBadge(p.audit || null);
  const auditBtn = auditNextAction(p.audit || null, p.id, true, sp, p.entity || '', p.hasUnintegratedThesaurus || false);
  return `
    <div class="proj-card imported" style="cursor:pointer" onclick="selectProject('${p.id}')">
      <div class="pc-header">
        <div>
          <div class="pc-name">${typeIcons[p.type] || '📁'} ${p.name}</div>
          <div class="pc-id">${p.id}</div>
        </div>
        <div style="display:flex;gap:4px;align-items:center">
          ${auditBadge}
          <span class="badge imported">✓ Importé</span>
        </div>
      </div>
      <div class="pc-meta" style="display:flex;gap:12px">
        <span><span style="color:var(--accent)" class="mono">${p.frames}</span> frames</span>
        <span><span style="color:var(--info)" class="mono">${p.evidence}</span> evidence</span>
        <span style="color:${compColor};font-weight:600" class="mono">${comp}%${p.verdict === 'FAILED' ? ' ⚠' : ''}</span>
      </div>
      <div class="pc-meta" style="margin-top:4px">Last run: ${p.lastRun}</div>
      <div class="pc-actions">
        <button class="btn btn-success btn-sm" onclick="${sp}selectProjectPipeline('${p.id}')">▶ Pipeline</button>
        <button class="btn btn-ghost" style="font-size:11px" onclick="${sp}openImportModal('${p.id}')">↺ Ré-importer</button>
        ${auditBtn}
        <button class="btn btn-ghost" style="font-size:11px" onclick="${sp}openHistoryModal('${p.id}')" title="Rapports : ${reportCountLabel(p.reports)}">📋 ${reportCountLabel(p.reports)}</button>
        <button class="btn btn-ghost" style="font-size:11px" title="Terminal ECA — projet ${p.id}" onclick="${sp}openLevelTerminal('project', {sbId: currentSandbox.id, entityId: '${p.entity}', projId: '${p.id}', projName: '${(p.name||'').replace(/'/g,"\\'")}'})">🖥️</button>
      </div>
    </div>
  `;
}

// ─── PROJECT ROW ────────────────────────────────────────────────
// Compact 1-row/project rendering — used in the "scoped entity" view to
// avoid unnecessary scrolling through a grid of tall cards when there is
// plenty of horizontal space but limited height (cf. request: avoid
// vertical scrolling when the panel has room).
function projRow(p) {
  const typeIcons = { pdf: '📄', docx: '📝', zip: '🗜️', url: '🌐' };
  const icon = typeIcons[p.type] || '📁';
  const sp = `event.stopPropagation();`;

  if (p.state === 'importing') {
    return `
      <div class="proj-row importing" style="cursor:pointer" onclick="selectProject('${p.id}')">
        <span class="pr-name">${icon} ${p.name}</span>
        <span class="pr-id">${p.id}</span>
        <span class="pr-meta">chorus-import-project — session ECA réelle en cours</span>
        <span class="badge importing">⏳ Importing</span>
      </div>
    `;
  }
  if (p.state === 'available') {
    return `
      <div class="proj-row not-imported" style="cursor:pointer" onclick="selectProject('${p.id}')">
        <span class="pr-name">${icon} ${p.name}</span>
        <span class="pr-id">${p.id}</span>
        <span class="pr-meta"><span class="badge pending">Non importé</span></span>
        <span class="pr-actions">
          <button class="btn btn-ghost btn-sm" onclick="${sp}quickImport('${p.id}')">↑ Import</button>
        </span>
      </div>
    `;
  }
  // imported
  const comp = p.compliance;
  const compColor = (p.verdict === 'FAILED') ? 'var(--error)'
    : comp >= 90 ? 'var(--success)' : comp >= 75 ? 'var(--warn)' : 'var(--error)';
  const auditBadgeRow = renderAuditBadge(p.audit || null);
  const auditBtnRow = auditNextAction(p.audit || null, p.id, true, sp, p.entity || '', p.hasUnintegratedThesaurus || false);
  return `
    <div class="proj-row imported" style="cursor:pointer" onclick="selectProject('${p.id}')">
      <span class="pr-name" title="${p.name}">${icon} ${p.name}</span>
      <span class="pr-id" title="${p.id}">${p.id}</span>
      <span class="pr-meta">
        <span><span style="color:var(--accent)" class="mono">${p.frames}</span> frames</span>
        <span><span style="color:var(--info)" class="mono">${p.evidence}</span> evidence</span>
        <span style="color:${compColor};font-weight:600" class="mono">${comp}%${p.verdict === 'FAILED' ? ' ⚠' : ''}</span>
        <span>Last run: ${p.lastRun}</span>
      </span>
      <span class="pr-actions">
        <button class="btn btn-success btn-sm" onclick="${sp}selectProjectPipeline('${p.id}')">▶ Pipeline</button>
        <button class="btn btn-ghost btn-sm" onclick="${sp}openImportModal('${p.id}')" title="Ré-importer">↺</button>
        ${auditBtnRow}
        <button class="btn btn-ghost btn-sm" onclick="${sp}openHistoryModal('${p.id}')" title="Rapports : ${reportCountLabel(p.reports)}">📋 ${reportCountLabel(p.reports)}</button>
        <button class="btn btn-ghost btn-sm" title="Terminal ECA — projet ${p.id}" onclick="${sp}openLevelTerminal('project', {sbId: currentSandbox.id, entityId: '${p.entity}', projId: '${p.id}', projName: '${(p.name||'').replace(/'/g,"\\'")}'})">🖥️</button>
      </span>
    </div>
  `;
}

// ─── TABS ─────────────────────────────────────────────────────
function switchTab(name) {
  document.querySelectorAll('.tab-btn').forEach((b, i) => {
    const names = ['projects', 'tests'];
    b.classList.toggle('active', names[i] === name);
  });
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('tab-' + name).classList.add('active');
  // Chargement paresseux — pas besoin de fetch, les données testing/kbModeled
  // sont déjà portées par currentSandbox (cf. buildSandboxEntry).
  if (name === 'tests') renderTestingTab();
}

function toggleEntityGroup(key) {
  if (!window._ctxExpandState) window._ctxExpandState = {};
  const expanded = window._ctxExpandState[key] === true;
  window._ctxExpandState[key] = !expanded;
  const id = 'entityg-' + key.replace(/[^a-z0-9]/gi, '_');
  const el = document.getElementById(id);
  if (el) el.classList.toggle('collapsed', expanded); // if was expanded → collapse
}

// ─── TAB: TESTS (project-rules-iso/edges/cross/scale — sandbox root) ───
//
// 4 fixed strategies generated by chorus-create-project --strategy <slug>
// (cf. chorus-create-project.md § ID prefix and strategy reference):
//   iso   → project-rules-iso.json  — each rule tested in isolation
//   edges → project-edges.json     — threshold boundary values (threshold ± ε)
//   cross → project-cross.json     — multi-rule interactions
//   scale → project-scale.json     — volume stress (≥100 elements)
//
// Execution ALWAYS via chorus-check (never run.pl directly) — chorus-check
// triggers the diagnostic/reinforcement loop if the run does not give the
// expected result (cf. chorus-check.md), which a bare run.pl would miss.
// Launch therefore always goes through a sandbox-level ECA terminal with
// a pre-filled auto-executed chorus-check command.
const TESTING_META = {
  iso:   { label: 'Rules (iso)',  icon: '🧩', desc: 'Chaque règle testée isolément — 1 cas conforme + 1 cas non-conforme par règle.' },
  edges: { label: 'Edges',        icon: '📐', desc: 'Valeurs aux limites — seuil exact et seuil ± ε pour chaque slot continu.' },
  cross: { label: 'Cross-rules',  icon: '🔀', desc: 'Interactions entre règles — éléments déclenchant plusieurs règles simultanément.' },
  scale: { label: 'Scale',        icon: '📊', desc: 'Stress volumétrique — ≥ 100 éléments, tous types/classes, calibrage _MAX_CYCLES.' },
};
let _testsSelected = new Set();

// Lightweight README data cache (resolved bugs) per sandbox — reuses the
// same endpoint as the Corpus panel (/api/sandboxes/:sbId/corpus) to avoid
// duplicating the parsing already done in chorus.js § parseSandboxReadme.
// If _sbcData is already loaded for this sandbox (Corpus panel opened in the
// same session), it is reused directly without a re-fetch.
const _testingBugsCache = {};

async function fetchTestingBugs(sbId) {
  if (_testingBugsCache[sbId] !== undefined) return _testingBugsCache[sbId];
  // Immediate reuse if the Corpus panel has already loaded this sandbox.
  if (_sbcData && currentSandbox?.id === sbId && _sbcData.readme) {
    _testingBugsCache[sbId] = _sbcData.readme;
    return _sbcData.readme;
  }
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus`);
    if (!r.ok) { _testingBugsCache[sbId] = null; return null; }
    const { corpus } = await r.json();
    _testingBugsCache[sbId] = corpus?.readme || null;
  } catch {
    _testingBugsCache[sbId] = null;
  }
  return _testingBugsCache[sbId];
}

// Badge de convergence réelle — distinct du statut SOLVED/FAILED et du
// décompte brut conforme/non-conforme : un test "iso" attend volontairement
// des NON_CONFORME (1 cas conforme + 1 cas non-conforme par règle), donc
// "converger" ne veut PAS dire "0 NON_CONFORME" mais "les verdicts
// CONFORME/NON_CONFORME obtenus sont ceux attendus" (0 discordance).
// Source : $SANDBOX/.last-check-results.json produit par `chorus-check --all`
// (cf. Engine/agent/skills/chorus-check.md § 6-all.6, chorus/scanner.js §
// readLastCheckResults). `convergence` est `null` si ce fichier n'existe pas
// (jamais lancé en mode --all, ou invalidé par un chorus-feed depuis).
function renderConvergenceBadge(slug, convergence) {
  if (!convergence) {
    return `<div style="font-size:10px;color:var(--text-muted);font-style:italic">Convergence inconnue — lancez chorus-check --all</div>`;
  }
  const { discordances, stale, source } = convergence;
  const staleTag = stale
    ? ` <span style="color:var(--warn)" title="La KB a été modifiée depuis ce résultat (chorus-feed) — à relancer">⚠️ obsolète</span>`
    : '';
  // Pas de date ici — déjà affichée juste au-dessus (ligne SOLVED/FAILED,
  // r.date) : ce badge décrit la même exécution, redondant de la répéter.
  // `source: 'run-report'` = calculé côté webapp depuis le dernier run-report
  // de CE fichier (fallback quand .last-check-results.json est absent/ne
  // couvre pas ce fichier — cf. chorus/reports.js § computeConvergenceFromRunReport).
  // Moins autoritaire qu'un `chorus-check --all` réel (pas de rule_id par
  // discordance, pas de détection "stale" vs agent/.kb-hash) — signalé
  // discrètement, sans bloquer l'affichage du badge de convergence lui-même.
  const sourceTag = source === 'run-report'
    ? ` <span style="color:var(--text-muted)" title="Calculé depuis le dernier run-report de ce fichier — lancez chorus-check --all pour le détail par règle (rule_id) et la détection KB obsolète">·🧮</span>`
    : '';

  // Le badge ne reflète QUE les discordances (expected ≠ got) — jamais le
  // compteur "unprocessed" : un élément non traité n'est pas en soi un écart
  // de convergence (il peut s'agir d'un Frame de contrôle technique du
  // pipeline, hors périmètre de test -OK-/-KO-, cf. pipeline_control) et ne
  // doit pas assombrir un résultat par ailleurs sans aucune discordance.
  if (!discordances) {
    return `<div style="font-size:11px;font-weight:700;color:var(--success)">✅ Converge${staleTag}${sourceTag}</div>`;
  }

  const detail = `${discordances} discordance${discordances > 1 ? 's' : ''}`;

  return `<div style="font-size:11px;font-weight:700;color:var(--warn)">⚠️ ${detail}${staleTag}${sourceTag}</div>`;
}

// ─── CONVERGENCE LOOP INDICATOR ──────────────────────────────────────────
// 4 états basés sur testing + strengthenReport :
//   Converged       : tous les tests existants ont 0 discordance + 0 unprocessed
//   Gaps detected   : discordances > 0 ET rapport strengthen présent (→ propose chorus-fix)
//   Strengthen needed : discordances > 0 MAIS pas de rapport strengthen à jour
//   Not run         : aucun test généré ou jamais exécuté
function renderConvergenceIndicator(testing, strengthenReport, kbModeled) {
  const slugs = Object.keys(testing).filter(s => testing[s]);
  if (!slugs.length || !kbModeled) return '';

  const withConvergence = slugs.filter(s => testing[s]?.convergence);
  if (!withConvergence.length) {
    return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:6px;background:var(--bg-tertiary);margin-bottom:14px;font-size:12px;flex-wrap:wrap">
      <span style="color:var(--text-muted)">⬜</span>
      <span style="color:var(--text-muted)">Tests non exécutés</span>
      <button class="btn btn-ghost btn-sm" style="font-size:11px" onclick="runTestingSelection()"
        title="Lance chorus-check --all sur tous les tests générés">
        🖥️ chorus-check --all
      </button>
    </div>`;
  }

  const totalDisc = withConvergence.reduce((s, k) => s + (testing[k].convergence?.discordances || 0), 0);
  const totalUnproc = withConvergence.reduce((s, k) => s + (testing[k].convergence?.unprocessed || 0), 0);
  const anyStale = withConvergence.some(k => testing[k].convergence?.stale);

  if (totalDisc === 0 && totalUnproc === 0 && !anyStale) {
    return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:6px;background:rgba(34,197,94,.08);margin-bottom:14px;font-size:12px">
      <span>✅</span>
      <span style="color:var(--success);font-weight:600">Convergé</span>
      <span style="color:var(--text-muted)">— 0 discordance, 0 unprocessed sur ${withConvergence.length} test(s)</span>
    </div>`;
  }

  // Rapport strengthen présent et frais ?
  const reportFresh = strengthenReport && !strengthenReport.stale && strengthenReport.totalGaps > 0;
  const reportStale = strengthenReport && strengthenReport.stale;

  if (reportFresh) {
    const bB = strengthenReport.summary?.bucket_b || 0;
    const bC = strengthenReport.summary?.bucket_c || 0;
    const bA = strengthenReport.summary?.bucket_a || 0;
    return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:6px;background:rgba(251,146,60,.08);margin-bottom:14px;font-size:12px;flex-wrap:wrap">
      <span>⚠️</span>
      <span style="color:var(--warn);font-weight:600">${strengthenReport.totalGaps} gap(s) détecté(s)</span>
      <span style="color:var(--text-muted)">B:${bB} C:${bC} A:${bA}</span>
      ${bB + bC > 0 ? `<button class="btn btn-ghost btn-sm" style="font-size:11px;margin-left:4px" onclick="confirmRunChorusFix('dry-run')" title="Prévisualise les patches YAML sans écrire">🛠️ Appliquer (dry-run)</button>` : ''}
      <span style="color:var(--text-muted);font-size:10px;margin-left:auto">${(strengthenReport.timestamp || '').replace('T', ' ').slice(0, 16)}</span>
    </div>`;
  }

  if (totalDisc > 0) {
    const staleNote = reportStale ? ' · rapport périmé' : '';
    return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:6px;background:rgba(251,146,60,.08);margin-bottom:14px;font-size:12px;flex-wrap:wrap">
      <span>🔄</span>
      <span style="color:var(--warn);font-weight:600">${totalDisc} discordance(s)${staleNote}</span>
      <button class="btn btn-ghost btn-sm" style="font-size:11px" onclick="runStrengthenFull()"
        title="Analyse toutes les discordances de la suite complète — opération longue (chorus-strengthen)">
        🔧 Analyser avec chorus-strengthen
      </button>
    </div>`;
  }

  // unprocessed > 0 uniquement
  return `<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:6px;background:rgba(251,146,60,.08);margin-bottom:14px;font-size:12px">
    <span>⚠️</span>
    <span style="color:var(--warn);font-weight:600">${totalUnproc} élément(s) non traité(s)</span>
    <span style="color:var(--text-muted)">— vérifiez Feed.pm %SLOTS_REQUIS</span>
  </div>`;
}

// ─── STRENGTHEN GAP PANEL ─────────────────────────────────────────────────
// Panneau affiché sous les cartes de test quand un rapport strengthen est présent.
function renderStrengthenPanel(report, sbId) {
  if (!report || report.totalGaps === 0) {
    if (report && report.totalGaps === 0) {
      return `<div class="pv-panel" style="margin-top:18px;font-size:12px">
        <div style="font-weight:600;margin-bottom:6px">📋 Rapport de renforcement</div>
        <div style="color:var(--success)">✅ Aucun gap détecté${report.stale ? ' <span style="color:var(--text-muted)">(périmé — relancez chorus-strengthen)</span>' : ''}.</div>
      </div>`;
    }
    return '';
  }

  const bB = report.summary?.bucket_b || 0;
  const bC = report.summary?.bucket_c || 0;
  const bA = report.summary?.bucket_a || 0;
  const staleNote = report.stale
    ? `<span style="font-size:10px;color:var(--warn);margin-left:8px">⚠️ périmé — KB modifiée depuis</span>`
    : '';
  const ts = (report.timestamp || '').replace('T', ' ').slice(0, 16);

  const gapRows = report.gaps.map(g => {
    const bucketColor = g.bucket === 'B' ? 'var(--info)' : g.bucket === 'C' ? 'var(--warn)' : 'var(--text-muted)';
    const blockedBadge = g.blocked
      ? `<span style="font-size:9px;color:var(--error);margin-left:4px">🛑 bloqué</span>` : '';
    return `<details style="font-size:11px;border-bottom:1px solid var(--border);padding:4px 0">
      <summary style="cursor:pointer;display:flex;align-items:center;gap:6px">
        <span style="color:${bucketColor};font-weight:700;min-width:14px">${g.bucket}</span>
        <span style="color:var(--text-muted)">#${g.id}</span>
        <span>${g.gap_type?.replace(/_/g, ' ') || '?'}</span>
        <span style="color:var(--text-muted)">·</span>
        <span style="font-family:'JetBrains Mono',monospace">${g.element_id || '?'}</span>
        ${blockedBadge}
      </summary>
      <div style="padding:6px 0 2px 20px;color:var(--text-secondary)">
        <div><strong>Règle :</strong> ${g.rule_file || '—'} <span style="color:var(--text-muted)">(${g.agent || '?'})</span></div>
        <div><strong>Attendu :</strong> ${g.expected || '?'} → <strong>Obtenu :</strong> ${g.got || '?'}</div>
        ${g.hypothesis ? `<div><strong>Hypothèse :</strong> ${g.hypothesis}</div>` : ''}
        ${g.corpus_ref ? `<div><strong>Réf corpus :</strong> ${g.corpus_ref}</div>` : ''}
      </div>
    </details>`;
  }).join('');

  const blockedCount = report.gaps.filter(g => g.blocked).length;
  const blockedWarning = blockedCount > 0
    ? `<div style="font-size:11px;color:var(--warn);margin-bottom:8px">⚠️ ${blockedCount} patch(es) bloqué(s) par la garde anti-régression — révision manuelle requise.</div>`
    : '';

  const fixRunning = !!(_activeTerminalsCache || [])
    .find(t => t.sbId === sbId && t.kind === 'fix');
  const _fixBtn = (mode, label, title) => fixRunning
    ? `<button class="btn btn-ghost btn-sm" style="font-size:11px;opacity:.45" disabled
         title="chorus-fix en cours — attendez la fin">⏳ En cours…</button>`
    : `<button class="btn btn-ghost btn-sm" style="font-size:11px"
         onclick="confirmRunChorusFix('${mode}')" title="${title}">${label}</button>`;

  const fixBtns = (bB + bC > 0) ? `
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
      ${_fixBtn('dry-run', '🛠️ Dry-run (prévisualiser)',
          'Prévisualise les patches YAML et les corpus-correctif sans rien écrire')}
      ${bB > 0 ? _fixBtn('bucket-b', `⚡ Appliquer Bucket B (${bB} règle(s) YAML)`,
          'Applique les patches YAML Bucket B après confirmation') : ''}
      ${bC > 0 ? _fixBtn('bucket-c', `📄 Générer corpus-correctif (${bC} règle(s) manquante(s))`,
          'Génère corpus-correctif.txt et lance chorus-feed --enrich pour les gaps Bucket C') : ''}
    </div>` : '';

  return `<div class="pv-panel" style="margin-top:18px">
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
      <span style="font-weight:600;font-size:12px">📋 Rapport de renforcement</span>
      ${staleNote}
      <span style="font-size:10px;color:var(--text-muted);margin-left:auto">${ts}</span>
    </div>
    <div style="display:flex;gap:14px;margin-bottom:10px;font-size:12px">
      <span title="Ajustements YAML directs">🔧 Bucket B : <strong>${bB}</strong></span>
      <span title="Règles manquantes — chorus-feed --enrich">📄 Bucket C : <strong>${bC}</strong></span>
      <span title="Clarification corpus requise — révision humaine">🔍 Bucket A : <strong>${bA}</strong></span>
    </div>
    ${blockedWarning}
    <div style="max-height:260px;overflow-y:auto;border:1px solid var(--border);border-radius:4px;padding:4px 8px">
      ${gapRows}
    </div>
    ${fixBtns}
  </div>`;
}

// ─── FIX HISTORY PANEL ───────────────────────────────────────────────────
// Panneau affiché dans l'onglet Tests quand .last-fix-history.json existe.
// Panneau log chorus-fix — déplié sur demande (collapsed par défaut).
// Séparé volontairement du compteur "🎯 N gaps KB résolus" (README.org)
// qui est un cumulatif historique multi-sessions.
function renderFixHistoryPanel(report) {
  if (!report) return '';

  // Construit tous les runs (dernier en tête + précédents à la suite) pour
  // éviter une hiérarchie confuse "run courant / runs précédents".
  const allRuns = [report, ...(report.previousRuns || [])];
  const totalResolved = allRuns.reduce((s, r) => s + (r.gaps_resolved || 0), 0);
  const totalApplied  = allRuns.reduce((s, r) =>
    s + (r.patches || []).filter(p => p.status === 'applied').length, 0);

  // ── En-tête toujours visible ───────────────────────────────────────────
  // Montre le résumé en un coup d'œil sans ouvrir le panneau.
  const summaryBadge = totalResolved > 0
    ? `<span style="font-size:11px;color:var(--success);font-weight:600">
         ✓ ${totalResolved} gap${totalResolved > 1 ? 's' : ''} résolu${totalResolved > 1 ? 's' : ''}</span>`
    : `<span style="font-size:11px;color:var(--text-muted)">0 gap résolu</span>`;

  const runCount = allRuns.length;
  const runLabel = `${runCount} run${runCount > 1 ? 's' : ''}`;
  const lastTs   = (report.timestamp || '').replace('T', ' ').slice(0, 16);

  // ── Ligne de détail par run ────────────────────────────────────────────
  const _runRow = (r, idx) => {
    const rTs      = (r.timestamp || '').replace('T', ' ').slice(0, 16);
    const rApp     = (r.patches || []).filter(p => p.status === 'applied').length;
    const rBlk     = (r.patches || []).filter(p => p.status === 'blocked').length;
    const rSkp     = (r.patches || []).filter(p => p.status === 'skipped').length;
    const rDry     = r.dry_run
      ? `<span style="font-size:9px;padding:1px 4px;background:rgba(99,102,241,.15);color:var(--info);border-radius:3px">dry-run</span>`
      : '';
    const rDelta   = (r.gaps_before != null && r.gaps_after != null)
      ? `<span style="color:var(--text-muted)">${r.gaps_before} gap${r.gaps_before !== 1 ? 's' : ''} → ${r.gaps_after} gap${r.gaps_after !== 1 ? 's' : ''}</span>`
      : '';
    const rResolved = (r.gaps_resolved || 0) > 0
      ? `<span style="color:var(--success)">✓ ${r.gaps_resolved} résolu${r.gaps_resolved > 1 ? 's' : ''}</span>`
      : `<span style="color:var(--text-muted)">0 résolu</span>`;

    // Patches de ce run
    // Détecte si un patch porte sur un seuil numérique de conformité.
    // Pattern: >=N→>=M, >N→>M, <=N→<=M, ou mots-clés bits/niveau/seuil/taille.
    const _isThresholdPatch = (p) => {
      if (!p.change) return false;
      if (/>=?\d+\s*[→>-]+\s*>=?\d+/.test(p.change)) return true;
      if (/<=?\d+\s*[→>-]+\s*<=?\d+/.test(p.change)) return true;
      if (/\b(bits?|niveau|seuil|taille|score|longueur)\b/i.test(p.change)) return true;
      return false;
    };

    const patchRows = (r.patches || []).map(p => {
      const stIcon  = p.status === 'applied' ? '✅' : p.status === 'blocked' ? '🛑' : '⏭';
      const stColor = p.status === 'applied' ? 'var(--success)' : p.status === 'blocked' ? 'var(--error)' : 'var(--text-muted)';
      const isThreshold = _isThresholdPatch(p);
      const thresholdWarn = isThreshold
        ? `<span style="font-size:9px;padding:1px 5px;border-radius:3px;font-weight:600;
               background:rgba(239,68,68,.12);color:var(--error);border:1px solid rgba(239,68,68,.3);
               margin-left:4px" title="Seuil numérique de conformité modifié — validation humaine requise">
             ⚠️ seuil</span>`
        : '';
      return `<details style="font-size:11px;border-bottom:1px solid var(--border-light);padding:3px 0${isThreshold ? ';background:rgba(239,68,68,.04)' : ''}">
        <summary style="cursor:pointer;list-style:none;display:flex;align-items:center;gap:5px">
          <span style="color:${stColor}">${stIcon}</span>
          <span style="color:var(--text-muted)">#${p.gap_id}</span>
          <span>${(p.gap_type || '?').replace(/_/g, ' ')}</span>
          <span style="color:var(--text-muted)">·</span>
          <code style="font-size:10px">${p.element_id || '?'}</code>
          ${thresholdWarn}
        </summary>
        <div style="padding:4px 0 2px 20px;color:var(--text-secondary);font-size:10.5px">
          ${p.rule_file ? `<div>Règle : <code>${p.rule_file}</code>${p.agent ? ` <span style="color:var(--text-muted)">(${p.agent})</span>` : ''}</div>` : ''}
          ${p.change    ? `<div>Patch : <code>${p.change}</code>${isThreshold ? `<span style="font-size:10px;color:var(--error);margin-left:6px">— seuil de conformité : validation humaine requise (voir chorus-fix.md § SECURITY GUARD)</span>` : ''}</div>` : ''}
          ${p.blocked_reason ? `<div style="color:var(--error)">Bloqué : ${p.blocked_reason}</div>` : ''}
        </div>
      </details>`;
    }).join('') || `<div style="font-size:11px;color:var(--text-muted);padding:2px 0">Aucun patch dans ce run.</div>`;

    const ccLine = r.corpus_correctif
      ? `<div style="font-size:11px;margin-top:4px;color:var(--text-muted)">📄 ${r.corpus_correctif}</div>` : '';
    const bALine = (r.bucket_a_count || 0) > 0
      ? `<div style="font-size:11px;margin-top:2px;color:var(--text-muted)">🔍 ${r.bucket_a_count} item(s) Bucket A — clarification corpus requise</div>` : '';
    const borderStyle = idx === 0
      ? 'border-left:3px solid var(--accent);'
      : 'border-left:3px solid var(--border);opacity:.8;';

    return `
      <div style="padding:8px 10px;margin-bottom:8px;background:var(--bg-elevated);border-radius:6px;${borderStyle}">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
          <span style="font-size:11px;font-weight:600;color:var(--text-primary)">${idx === 0 ? 'Dernier run' : `Run ${runCount - idx}`}</span>
          ${rDry}
          <span style="font-size:10px;color:var(--text-muted)">${rTs}</span>
          <span style="margin-left:auto;display:flex;gap:8px;font-size:11px;align-items:center">
            ${rDelta}
            ${rResolved}
          </span>
        </div>
        <div style="font-size:10.5px;color:var(--text-muted);margin-bottom:4px">
          ✅ ${rApp} appliqué${rApp > 1 ? 's' : ''} · 🛑 ${rBlk} bloqué${rBlk > 1 ? 's' : ''} · ⏭ ${rSkp} ignoré${rSkp > 1 ? 's' : ''}
        </div>
        <div style="border:1px solid var(--border);border-radius:4px;padding:2px 6px;max-height:180px;overflow-y:auto">
          ${patchRows}
        </div>
        ${ccLine}${bALine}
      </div>`;
  };

  const runsHtml = allRuns.map((r, i) => _runRow(r, i)).join('');

  return `<div class="pv-panel" style="margin-top:10px">
    <div style="display:flex;align-items:center;gap:8px;cursor:pointer"
         onclick="toggleFixHistoryPanel(this)">
      <span class="cov-chevron">▸</span>
      <span style="font-weight:600;font-size:12px">🛠️ chorus-fix</span>
      <span style="font-size:11px;color:var(--text-muted)">${runLabel} · dernier : ${lastTs}</span>
      ${summaryBadge}
    </div>
    <div class="fix-history-body hidden" style="margin-top:8px">
      <div style="font-size:10.5px;color:var(--text-muted);margin-bottom:8px;padding:4px 8px;
                  background:var(--bg-elevated);border-radius:4px;border:1px solid var(--border-light)">
        ℹ️ Log technique des runs <code>chorus-fix</code> sur ce sandbox — distinct du
        compteur <em>🎯 gaps KB résolus</em> ci-dessus qui totalise l'ensemble des
        corrections documentées dans <code>README.org § Session notes</code>.
      </div>
      ${runsHtml}
    </div>
  </div>`;
}

function toggleFixHistoryPanel(header) {
  const body    = header.closest('.pv-panel').querySelector('.fix-history-body');
  const chevron = header.querySelector('.cov-chevron');
  body.classList.toggle('hidden');
  if (chevron) chevron.classList.toggle('open');
}

// ─── STRENGTHEN FULL-SUITE LAUNCHER ──────────────────────────────────────
// Déclenché depuis l'indicateur de convergence (suite complète, pas un seul slug).
// WEB-045 : async pour await confirmDialog()
  async function runStrengthenFull() {
  if (!currentSandbox) return;
  const sb = currentSandbox;

  const already = (_activeTerminalsCache || [])
    .find(t => t.sbId === sb.id && t.kind === 'strengthen');
  if (already) {
    showNotification({
      type: 'warning',
      message: `chorus-strengthen déjà en cours sur ce sandbox (depuis ${Math.round((already.elapsedMs || 0) / 60000)} min).`,
      detail: "Attendez sa fin avant d'en relancer un.",
    });
    return;
  }

  if (!await confirmDialog({
    title: `Lancer chorus-strengthen sur le sandbox « ${sb.id} » ?`,
    consequence: '⚠️ Opération longue (dizaines de minutes), très consommatrice de CPU.\nUn seul chorus-strengthen à la fois est autorisé par sandbox (timeout : 45 min).',
  })) return;

    openLevelTerminal('sandbox', { sbId: sb.id, kind: 'strengthen' },
      `chorus-strengthen ${sb.id}`);
  }
  
  // Lance chorus-check --all sans dépendre de _testsSelected (utilisé par Zone 2
  // boucle de convergence KB — étapes ① et ④). Si un seul projet existe, lance
  // chorus-check sur ce fichier ; sinon toujours --all.
  function runCheckAll() {
    if (!currentSandbox) return;
    const sb = currentSandbox;
    // Guard — refuse si un chorus-check est déjà actif sur ce sandbox
    const already = (_activeTerminalsCache || [])
      .find(t => t.sbId === sb.id && t.kind === 'check-all');
    if (already) {
      showNotification({
        type: 'warning',
        message: `chorus-check déjà en cours sur « ${sb.id} » (depuis ${Math.round((already.elapsedMs || 0) / 60000)} min).`,
        detail: 'Attendez la fin avant de relancer.',
      });
      return;
    }
    const existingSlugs = Object.keys(TESTING_META).filter(s => (sb.testing || {})[s]);
    if (!existingSlugs.length) return;
    const cmd = existingSlugs.length === 1
      ? `chorus-check ${sb.id} ${TESTING_FILES[existingSlugs[0]]}`
      : `chorus-check ${sb.id} --all`;
    openLevelTerminal('sandbox', { sbId: sb.id, kind: 'check-all' }, cmd);
  }

// ─── CHORUS-FIX LAUNCHER ──────────────────────────────────────────────────
async function confirmRunChorusFix(mode) {
  if (!currentSandbox) return;
  const sb = currentSandbox;
  const report = sb.strengthenReport;

  // Guard — refuse si un chorus-fix est déjà actif sur ce sandbox
  const alreadyFix = (_activeTerminalsCache || [])
    .find(t => t.sbId === sb.id && t.kind === 'fix');
  if (alreadyFix) {
    showNotification({
      type: 'warning',
      message: `chorus-fix déjà en cours sur « ${sb.id} » (depuis ${Math.round((alreadyFix.elapsedMs || 0) / 60000)} min).`,
      detail: 'Attendez la fin avant de relancer.',
    });
    return;
  }

  if (!report || report.totalGaps === 0) {
    showNotification({ type: 'info', message: 'Aucun gap à corriger. Lancez chorus-strengthen d\'abord.' });
    return;
  }
  if (report.stale) {
    if (!await confirmDialog({
      title: '⚠️ Rapport de renforcement périmé (KB modifiée depuis)',
      consequence: 'Lancez chorus-strengthen à nouveau pour un diagnostic à jour.\nContinuer quand même ?',
    })) return;
  }

  const bB = report.summary?.bucket_b || 0;
  const bC = report.summary?.bucket_c || 0;
  const blockedCount = (report.gaps || []).filter(g => g.blocked).length;
  const blockedNote = blockedCount > 0
    ? `\n\n⚠️ ${blockedCount} patch(es) sont bloqués par la garde anti-régression et ne seront PAS appliqués automatiquement.` : '';

  if (mode === 'dry-run') {
    openLevelTerminal('sandbox', { sbId: sb.id, kind: 'fix' },
      `chorus-fix ${sb.id} --dry-run`);
    return;
  }

  if (mode === 'bucket-b') {
    if (bB === 0) { showNotification({ type: 'info', message: 'Aucun gap Bucket B dans le rapport.' }); return; }
    if (!await confirmDialog({
      title: `Appliquer ${bB} patch(es) YAML (Bucket B) sur le sandbox « ${sb.id} » ?`,
      consequence: `⚡ Cette action modifie directement des fichiers YAML de règles.${blockedNote}\nRecommandé : effectuer un dry-run d'abord si ce n'est pas déjà fait.`,
      destructive: true,
    })) return;
    openLevelTerminal('sandbox', { sbId: sb.id, kind: 'fix' },
      `chorus-fix ${sb.id} --bucket-b`);
    return;
  }

  if (mode === 'bucket-c') {
    if (bC === 0) { showNotification({ type: 'info', message: 'Aucun gap Bucket C dans le rapport.' }); return; }
    if (!await confirmDialog({
      title: `Générer corpus-correctif et lancer chorus-feed --enrich pour ${bC} gap(s) Bucket C ?`,
      consequence: `📄 Un fichier corpus-correctif-NNN.txt sera créé dans « ${sb.id} », puis chorus-feed --enrich sera lancé automatiquement.\nCette opération peut être longue.`,
    })) return;
    openLevelTerminal('sandbox', { sbId: sb.id, kind: 'fix' },
      `chorus-fix ${sb.id} --bucket-c`);
  }
}

// ─── ZONE 2 — BOUCLE DE CONVERGENCE KB ───────────────────────────────────
// Remplace renderConvergenceIndicator() + renderStrengthenPanel().
// Affiche 4 étapes linéaires avec état et bouton d'action contextuel.
// Chaque étape n'est actionnable que si l'étape précédente est complétée.
//
//  ① Vérifier   chorus-check --all    ✅/⚠️/○
//  ② Diagnostiquer chorus-strengthen  ✅/⚠️ périmé/○
//  ③ Corriger KB  chorus-fix          ✅/B:N C:N/○
//  ④ Re-vérifier  chorus-check --all  ✅/○  (apparaît après ③ seulement)
function renderKbConvergenceWorkflow(testing, strengthenReport, sbId, kbModeled, ruleTraceGaps = null) {
  if (!kbModeled) return '';

  const slugs = Object.keys(testing).filter(s => testing[s]);
  if (!slugs.length) return '';

  // ── État étape ①  (chorus-check --all) ──────────────────────────────
  const totalDisc    = slugs.reduce((s, k) => s + (testing[k].convergence?.discordances || 0), 0);
  const totalUnproc  = slugs.reduce((s, k) => s + (testing[k].convergence?.unprocessed  || 0), 0);
  const anyStale     = slugs.some(k => testing[k].convergence?.stale);
  const checkTs      = slugs.map(k => testing[k].convergence?.timestamp).filter(Boolean).sort().pop();
  const checkDone    = slugs.some(k => testing[k].convergence);
  // ENG-037 — _rule_trace gaps (from .last-check-results.json or .chorus-unattended-state.json)
  // Passed as 5th parameter from renderTestingTab (sb.ruleTraceGaps).
  const ruleTraceBadge = (ruleTraceGaps !== null && ruleTraceGaps > 0)
    ? `<span style="color:var(--warn);font-size:10px;margin-left:8px"
           title="${ruleTraceGaps} règle(s) YAML ne publient pas _rule_trace — lancez chorus-feed --enrich pour compléter la traçabilité">⚠️ ${ruleTraceGaps} règle(s) sans traçabilité → enrich</span>`
    : (ruleTraceGaps === 0)
      ? `<span style="color:var(--success);font-size:10px;margin-left:8px" title="Toutes les règles publient _rule_trace">✅ traçabilité complète</span>`
      : '';

  // Détection d'un chorus-check actif sur ce sandbox (kind='check-all')
  const checkRunning = !!(_activeTerminalsCache || [])
    .find(t => t.sbId === sbId && t.kind === 'check-all');
  const checkBtn = (label) => checkRunning
    ? `<button class="btn btn-ghost btn-sm" style="font-size:11px;opacity:.45" disabled title="chorus-check en cours — attendez la fin">⏳ En cours…</button>`
    : `<button class="btn btn-ghost btn-sm" style="font-size:11px" onclick="runCheckAll()">${label}</button>`;

  let step1State, step1Badge, step1Action = '';
  if (!checkDone) {
    step1State = 'pending';
    step1Badge = `<span style="color:var(--text-muted)">○ jamais lancé</span>${ruleTraceBadge}`;
    step1Action = checkBtn('▶ Vérifier');
  } else if (anyStale) {
    step1State = 'stale';
    step1Badge = `<span style="color:var(--warn)">⚠️ périmé — résultats obsolètes</span>${ruleTraceBadge}`;
    step1Action = checkBtn('▶ Re-lancer');
  } else if (totalDisc === 0 && totalUnproc === 0) {
    step1State = 'ok';
    step1Badge = `<span style="color:var(--success)">✅ ${slugs.length} projet(s) convergés</span>
      <span style="color:var(--text-muted);font-size:10px;margin-left:6px">${(checkTs||'').slice(0,16).replace('T',' ')}</span>${ruleTraceBadge}`;
    step1Action = checkBtn('▶ Re-vérifier');
  } else {
    step1State = 'disc';
    step1Badge = `<span style="color:var(--warn)">⚠️ ${totalDisc} discordance(s)</span>
      <span style="color:var(--text-muted);font-size:10px;margin-left:6px">${(checkTs||'').slice(0,16).replace('T',' ')}</span>${ruleTraceBadge}`;
    step1Action = checkBtn('▶ Re-lancer');
  }

  // ── État étape ②  (chorus-strengthen) ───────────────────────────────
  const strengthenRunning = !!(_activeTerminalsCache || [])
    .find(t => t.sbId === sbId && t.kind === 'strengthen');
  const strengthenBtn = (label) => strengthenRunning
    ? `<button class="btn btn-ghost btn-sm" style="font-size:11px;opacity:.45" disabled title="chorus-strengthen en cours — attendez la fin">⏳ En cours…</button>`
    : `<button class="btn btn-ghost btn-sm" style="font-size:11px" onclick="runStrengthenFull()">${label}</button>`;

  const sr = strengthenReport;
  const step2Enabled = (step1State === 'disc' || step1State === 'ok');
  let step2State, step2Badge, step2Action = '', step2Detail = '';
  if (!step2Enabled) {
    step2State = 'waiting';
    step2Badge = `<span style="color:var(--text-muted)">○ en attente de l'étape ①</span>`;
  } else if (!sr) {
    step2State = 'pending';
    step2Badge = `<span style="color:var(--text-muted)">○ jamais analysé</span>`;
    step2Action = strengthenBtn('🔍 Diagnostiquer');
  } else if (sr.stale) {
    step2State = 'stale';
    step2Badge = `<span style="color:var(--warn)">⚠️ périmé — KB modifiée depuis</span>`;
    step2Action = strengthenBtn('🔍 Re-analyser');
  } else {
    const bB = sr.summary?.bucket_b || 0, bC = sr.summary?.bucket_c || 0, bA = sr.summary?.bucket_a || 0;
    const nBugs = (sr.projectBugs || []).length;
    if (sr.totalGaps === 0 && nBugs === 0) {
      step2State = 'ok';
      step2Badge = `<span style="color:var(--success)">✅ 0 gap KB</span>
        <span style="color:var(--text-muted);font-size:10px;margin-left:6px">${(sr.timestamp||'').slice(0,16).replace('T',' ')}</span>`;
    } else {
      step2State = 'gaps';
      const parts = [];
      if (bB) parts.push(`B:${bB}`); if (bC) parts.push(`C:${bC}`); if (bA) parts.push(`A:${bA}`);
      if (nBugs) parts.push(`🔧 ${nBugs} bug(s) fichier`);
      step2Badge = `<span style="color:var(--warn)">⚠️ ${sr.totalGaps} gap(s) KB${nBugs ? ` · ${nBugs} bug(s) fichier` : ''}</span>
        <span style="color:var(--text-muted);font-size:10px;margin-left:6px">${parts.join(' ')} · ${(sr.timestamp||'').slice(0,16).replace('T',' ')}</span>`;
      if (nBugs) {
        const bugSlugs = [...new Set((sr.projectBugs||[]).map(b => (b.project_file||'').replace('project-','').replace('.json','')))];
        step2Detail += `<div style="font-size:11px;color:var(--warn);margin-top:4px;padding:4px 8px;background:rgba(251,146,60,.08);border-radius:4px">
          🔧 Bug(s) fichier détecté(s) — fix : cliquez ⟲ sur ${bugSlugs.map(s=>`<code>${s}</code>`).join(', ')} (Phase 5b C2–C5 auto)
        </div>`;
      }
    }
    step2Action = strengthenBtn('🔍 Re-analyser');
  }

  // ── État étape ③  (chorus-fix) ───────────────────────────────────────
  const step3Enabled = (step2State === 'gaps');
  const bB = sr?.summary?.bucket_b || 0, bC = sr?.summary?.bucket_c || 0;
  let step3State, step3Badge, step3Action = '';
  if (!step3Enabled) {
    step3State = 'waiting';
    step3Badge = `<span style="color:var(--text-muted)">○ en attente de l'étape ②</span>`;
  } else {
    step3State = 'ready';
    const parts = [];
    if (bB) parts.push(`${bB} règle(s) YAML`); if (bC) parts.push(`${bC} enrichissement(s) KB`);
    step3Badge = `<span style="color:var(--info)">${parts.join(' · ') || '—'}</span>`;
    const fixRunning3 = !!(_activeTerminalsCache || [])
      .find(t => t.sbId === sbId && t.kind === 'fix');
    const _fixBtn3 = (mode, label) => fixRunning3
      ? `<button class="btn btn-ghost btn-sm" style="font-size:11px;opacity:.45" disabled
           title="chorus-fix en cours — attendez la fin">⏳ En cours…</button>`
      : `<button class="btn btn-ghost btn-sm" style="font-size:11px"
           onclick="confirmRunChorusFix('${mode}')">${label}</button>`;
    step3Action = `<span style="display:flex;gap:6px;flex-wrap:wrap">
      ${_fixBtn3('dry-run', '🛠️ Dry-run')}
      ${bB ? _fixBtn3('bucket-b', `⚡ B (${bB})`) : ''}
      ${bC ? _fixBtn3('bucket-c', `📄 C (${bC})`) : ''}
    </span>`;
  }

  // ── État étape ④  (re-vérifier) — visible seulement si ③ actionnable ─
  const step4Visible = (step3State === 'ready' || step3State === 'done');
  const step4Html = step4Visible ? `
    <div style="display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:6px;background:var(--bg-secondary);font-size:12px">
      <span style="color:var(--text-muted);font-weight:700;min-width:16px">④</span>
      <span style="min-width:90px">🔄 Re-vérifier</span>
      <code style="font-size:10px;color:var(--text-muted)">chorus-check --all</code>
      <span style="flex:1;color:var(--text-muted)">○ après correction KB</span>
      ${checkBtn('▶ Lancer')}
    </div>` : '';

  // ── Global : 🏁 Convergé ──────────────────────────────────────────────
  if (step1State === 'ok' && step2State === 'ok') {
    return `<div style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:8px;background:rgba(34,197,94,.1);margin-bottom:14px;font-size:12px">
      <span style="font-size:16px">🏁</span>
      <span style="color:var(--success);font-weight:700">Convergé — KB validée, 0 gap, 0 discordance</span>
    </div>`;
  }

  const stepRow = (n, icon, label, cmd, badge, action, detail='') => `
    <div style="display:flex;align-items:flex-start;gap:10px;padding:8px 12px;border-radius:6px;background:var(--bg-secondary);font-size:12px">
      <span style="color:var(--text-muted);font-weight:700;min-width:16px;padding-top:1px">${n}</span>
      <span style="min-width:90px;white-space:nowrap">${icon} ${label}</span>
      <code style="font-size:10px;color:var(--text-muted);white-space:nowrap">${cmd}</code>
      <span style="flex:1">${badge}</span>
      <span>${action}</span>
    </div>${detail}`;

  return `<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:16px">
    <div style="font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:2px">Boucle de convergence KB</div>
    ${stepRow('①','▶','Vérifier',    'chorus-check --all', step1Badge, step1Action)}
    ${stepRow('②','🔍','Diagnostiquer','chorus-strengthen',  step2Badge, step2Action, step2Detail)}
    ${stepRow('③','🔧','Corriger KB', 'chorus-fix',          step3Badge, step3Action)}
    ${step4Html}
  </div>`;
}

function renderTestingTab() {

  const sb = currentSandbox;
  const panel = document.getElementById('tab-tests');
  if (!sb || !panel) return;

  const testing           = sb.testing || {};
  const kbModeled         = !!sb.kbModeled;
  const strengthenReport  = sb.strengthenReport || null;
  const fixHistory        = sb.fixHistory        || null;

  const cards = Object.keys(TESTING_META).map(slug => {
    const meta  = TESTING_META[slug];
    const entry = testing[slug]; // null si fichier absent, sinon {file, lastRun, convergence}
    const exists = !!entry;
    const checked = _testsSelected.has(slug);

    // ── Badge unique de statut (WEB-022) ──────────────────────────────
    // Distingue 5 états : ✅ convergé / ⚠️ disc KB / 🔧 bug fichier / ○ non exécuté / ○ non généré
    // Les bugs fichier (C2–C5) viennent de strengthenReport.projectBugs filtré sur ce slug.
    const fileBugsForSlug = (strengthenReport?.projectBugs || [])
      .filter(b => (b.project_file || '').replace('project-','').replace('.json','') === slug);
    const disc = entry?.convergence?.discordances || 0;

    let statusBadge;
    if (!exists) {
      statusBadge = `<span style="font-size:11px;color:var(--text-muted)">○ Pas encore généré</span>`;
    } else if (!entry.lastRun) {
      statusBadge = `<span style="font-size:11px;color:var(--text-muted)">○ Jamais exécuté</span>`;
    } else if (fileBugsForSlug.length > 0) {
      statusBadge = `<span style="font-size:11px;color:var(--warn)">🔧 Bug fichier → cliquez ⟲</span>
        <span style="font-size:10px;color:var(--text-muted);display:block">${fileBugsForSlug.map(b=>b.bug_type).join(', ')}</span>`;
    } else if (disc > 0) {
      statusBadge = `<span style="font-size:11px;color:var(--warn)">⚠️ ${disc} disc. KB — voir boucle ↓</span>`;
    } else {
      statusBadge = `<span style="font-size:11px;color:var(--success)">✅ Convergé</span>`;
    }

    // Run info ligne (compact — SOLVED/FAILED + counts + date)
    let runInfo = '';
    if (exists && entry.lastRun) {
      const r = entry.lastRun;
      const isSolved = r.verdict === 'SOLVED';
      runInfo = `<div style="font-size:10px;color:var(--text-muted);margin-top:2px">
        <span style="color:${isSolved?'var(--success)':'var(--error)'};font-weight:600">${r.verdict}</span>
        · ${r.conformes??0}/${r.totalFrames??0}
        · <span>${(r.date||'').slice(0,16).replace('T',' ')}</span>
      </div>`;
    }

    const statusHtml = `<div style="margin:6px 0">${statusBadge}${runInfo}</div>`;

    // ── Actions : ▶ Lancer + ⟲ Régénérer toujours présents (WEB-022)
    // "🔧 Renforcer" supprimé — déplacé dans Zone 2 (boucle de convergence KB)
    const actionsHtml = exists
      ? `<button class="btn btn-ghost btn-sm" style="font-size:11px" onclick="runTestingStrategy('${slug}')" title="Lancer chorus-check sur ce fichier projet">▶ Lancer</button>
         <button class="btn btn-ghost btn-sm" style="font-size:11px;padding:2px 6px" onclick="regenerateTestingStrategy('${slug}')" title="Régénérer ce test depuis la KB avec corrections C1–C5 automatiques (Phase 5b)">⟲ Regénérer</button>`
      : (kbModeled
          ? `<button class="btn btn-ghost btn-sm" style="font-size:11px" onclick="generateTestingStrategy('${slug}')">+ Générer</button>`
          : `<button class="btn btn-ghost btn-sm" style="font-size:11px" disabled title="La KB doit être modélisée (chorus-feed) avant de générer des tests">+ Générer</button>`);

    return `
      <div class="pv-panel" style="display:flex;flex-direction:column;gap:4px">
        <div style="display:flex;align-items:center;gap:8px">
          ${exists ? `<input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleTestSelection('${slug}', this.checked)">` : `<span style="width:13px;display:inline-block"></span>`}
          <span style="font-size:15px">${meta.icon}</span>
          <span style="font-weight:600;font-size:13px">${meta.label}</span>
          <span style="margin-left:auto;font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--text-muted)">${entry ? entry.file : TESTING_FILES[slug]}</span>
        </div>
        ${exists && entry.fileDate
          ? `<div style="font-size:10px;color:var(--text-muted);text-align:right;margin-top:-4px">créé le ${entry.fileDate}</div>`
          : ''}
        <div style="font-size:11px;color:var(--text-muted)">${meta.desc}</div>
        ${statusHtml}
        <div>${actionsHtml}</div>
      </div>`;
  }).join('');

  const nExisting = Object.values(testing).filter(Boolean).length;
  const existingSlugsAll = Object.keys(TESTING_META).filter(s => testing[s]);
  const allSelected = nExisting > 0 && existingSlugsAll.every(s => _testsSelected.has(s));
  const kbWarning = kbModeled ? '' : `<div class="pv-empty" style="margin-bottom:12px">⚠️ La KB de ce sandbox n'est pas encore modélisée (<code>agent/chorus/index.org</code> absent) — lancez <code>chorus-feed</code> avant de générer des tests.</div>`;

  panel.innerHTML = `
    ${kbWarning}

    <!-- ══ ZONE 1 — Projets de test ══════════════════════════════════════ -->
    <div style="margin-bottom:18px">
      <div style="font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Projets de test</div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-secondary);cursor:${nExisting ? 'pointer' : 'default'}">
          <input type="checkbox" ${allSelected ? 'checked' : ''} ${nExisting === 0 ? 'disabled' : ''} onchange="toggleSelectAllTests(this.checked)">
          Tout sélectionner
        </label>
        <button class="btn btn-primary btn-sm" ${_testsSelected.size === 0 ? 'disabled' : ''} onclick="runTestingSelection()">▶ Lancer la sélection (${_testsSelected.size})</button>
        ${kbModeled ? `<button class="btn btn-ghost btn-sm" onclick="generateAllTests()" title="${nExisting > 0 ? 'Sauvegarde les tests existants puis relance chorus-create-project --batch' : 'Lance chorus-create-project --batch pour générer les 4 tests'}">🔄 ${nExisting > 0 ? 'Re-générer tous' : 'Générer tous'}</button>` : ''}
        ${nExisting > 1 ? `<span style="font-size:11px;color:var(--text-muted)">${nExisting}/4 générés</span>` : ''}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px">
        ${cards}
      </div>
    </div>

    <!-- ══ ZONE 2 — Boucle de convergence KB ═════════════════════════════ -->
    ${renderKbConvergenceWorkflow(testing, strengthenReport, sb.id, kbModeled, sb.ruleTraceGaps ?? null)}

    <!-- ══ ZONE 3 — Historique des corrections (chorus-fix) ══════════════ -->
    ${renderFixHistoryPanel(fixHistory)}

    <div id="testing-bugs-section" style="margin-top:18px"></div>
  `;

  // Chargement paresseux (+ cache) des bugs résolus trouvés dans
  // README.org § Session notes — réutilisé depuis le panneau Corpus /
  // Knowledge Base si déjà chargé, sinon fetch dédié. Rendu asynchrone pour
  // ne pas bloquer l'affichage des cartes de tests ci-dessus.
  // Capture strengthen + testing convergence pour le compteur auto
  const _sbStrengthen = strengthenReport;
  const _sbTesting    = testing;
  fetchTestingBugs(sb.id).then(readme => {
    // L'utilisateur a pu changer de sandbox/onglet entre-temps.
    if (currentSandbox?.id !== sb.id) return;
    const section = document.getElementById('testing-bugs-section');
    if (section) section.innerHTML = renderTestingBugsSection(readme, sb.id, _sbStrengthen, _sbTesting);
  });
}

// ─── RESOLVED BUGS — summary card + accordion (cards, grouped by session) ──
// Reuses readme.bugsFixed / readme.bugsTable (parsed by chorus.js §
// parseSandboxReadme from README.org § Session notes). The raw table
// (generic headers/rows, 1st column = "Session" if multi-session) is
// rebuilt here as small cards, more readable than a `|`-separated table,
// grouped by session to give a real debugging history.
let _testingBugsOpen = false;

// Auto-compute resolved bugs from strengthen report when all tests have converged.
// Used as a fallback / supplement when README.org hasn't been updated yet.
// Returns strengthen.totalGaps if: report is fresh (not stale), and every test
// file's convergence shows 0 discordances + 0 unprocessed.
function computeAutoResolvedBugs(strengthenReport, testing) {
  if (!strengthenReport || strengthenReport.stale) return 0;
  if (!strengthenReport.totalGaps) return 0;
  const entries = Object.values(testing || {}).filter(Boolean);
  if (!entries.length) return 0;
  const allConverged = entries.every(e =>
    e.convergence?.converged === true &&
    (e.convergence?.discordances || 0) === 0 &&
    (e.convergence?.unprocessed  || 0) === 0
  );
  return allConverged ? (strengthenReport.totalGaps || 0) : 0;
}

function renderTestingBugsSection(readme, sbId, strengthenReport, testing) {
  // Only Type-2 KB semantic gaps belong in the Tests tab — infrastructure
  // bugs (Type 1, "bloquants") are one-time historical events, not test KPIs.
  const autoCount   = computeAutoResolvedBugs(strengthenReport, testing);
  const kbGaps      = readme?.kbGapsFixed || 0;
  const n           = Math.max(kbGaps, autoCount);
  if (!n) return '';

  // Infrastructure bugs are shown in the KB tab — add a small cross-link here.
  const infraCount  = readme?.infraBugsFixed || 0;
  const infraNote   = infraCount
    ? `<span style="font-size:11px;color:var(--text-muted);margin-left:8px">
         (+ <a onclick="openSandboxCorpusToKb('${sbId}')" style="cursor:pointer;color:var(--text-muted);text-decoration:underline dotted" title="Voir les bugs infrastructure dans l'onglet KB">🔧 ${infraCount} bug${infraCount > 1 ? 's' : ''} infrastructure</a>)
       </span>`
    : '';

  // Detail table : prefer kbGapsTable (explicit README entries). If autoCount
  // is the winning source (strengthen converged but README not yet updated),
  // no detail table is available yet.
  const tbl = (n === kbGaps || (n === autoCount && kbGaps > 0)) ? readme?.kbGapsTable : null;
  const hasSessionCol = tbl && tbl.headers[0] === 'Session';

  // Groups rows by session (if "Session" column present), otherwise
  // a single "Single session" section.
  const groups = new Map();
  if (tbl) {
    tbl.rows.forEach(r => {
      const key   = hasSessionCol ? r[0] : '—';
      const cells = hasSessionCol ? r.slice(1) : r;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(cells);
    });
  }
  const headers = tbl ? (hasSessionCol ? tbl.headers.slice(1) : tbl.headers) : [];

  const cardsHtml = [...groups.entries()].map(([session, rows]) => `
    <div style="margin-bottom:10px">
      ${hasSessionCol ? `<div style="font-size:11px;font-weight:600;color:var(--text-muted);margin:8px 0 6px;display:flex;align-items:center;gap:6px">
        <span style="width:6px;height:6px;border-radius:50%;background:var(--accent);display:inline-block"></span>
        ${session}
      </div>` : ''}
      <div style="display:flex;flex-direction:column;gap:6px">
        ${rows.map(cells => `
          <div style="background:var(--bg-surface);border:1px solid var(--border);border-left:3px solid var(--error,#EF4444);border-radius:6px;padding:8px 10px;font-size:12px">
            ${cells.map((c, i) => headers[i]
              ? `<div style="margin-bottom:${i < cells.length - 1 ? '3' : '0'}px">
                   <span style="color:var(--text-muted);font-size:10px;text-transform:uppercase;letter-spacing:.03em">${headers[i]}</span>
                   <span style="color:var(--text-secondary);margin-left:4px">${c}</span>
                 </div>`
              : ''
            ).join('')}
          </div>
        `).join('')}
      </div>
    </div>
  `).join('');

  return `
    <div class="pv-panel">
      <div style="display:flex;align-items:center;gap:10px;cursor:pointer" onclick="toggleTestingBugsSection()">
        <span style="font-size:15px">🎯</span>
        <span style="font-weight:600;font-size:13px">${n} gap${n > 1 ? 's' : ''} KB résolu${n > 1 ? 's' : ''}</span>
        <span style="font-size:11px;color:var(--text-muted)">cumulatif · source README.org § Session notes</span>
        ${infraNote}
        <span id="testing-bugs-chevron" class="cov-chevron${_testingBugsOpen ? ' open' : ''}" style="margin-left:auto">▸</span>
      </div>
      <div id="testing-bugs-detail" class="${_testingBugsOpen ? '' : 'hidden'}" style="margin-top:10px">
        ${cardsHtml || `<div class="pv-empty">${autoCount > kbGaps ? `${autoCount} gap${autoCount > 1 ? 's' : ''} résolus (source : .last-strengthen-report.json) — README.org § Session notes pas encore mis à jour.` : 'Détail indisponible — voir README.org § Session notes.'}</div>`}
        <div style="margin-top:4px">
          <button class="btn btn-ghost btn-sm" style="font-size:11px" onclick="openSandboxCorpusToKb('${sbId}')">
            📚 Voir dans Knowledge Base
          </button>
        </div>
      </div>
    </div>
  `;
}

function toggleTestingBugsSection() {
  _testingBugsOpen = !_testingBugsOpen;
  document.getElementById('testing-bugs-detail')?.classList.toggle('hidden', !_testingBugsOpen);
  document.getElementById('testing-bugs-chevron')?.classList.toggle('open', _testingBugsOpen);
}

// Cross-link "📚 See in Knowledge Base" — opens the Corpus panel of the
// sandbox and switches directly to the Knowledge Base tab, where the full
// detail (+ KB health, enrichments, final validation) is already rendered
// by openSandboxCorpus() (cf. § SESSION — enrichments + validation).
async function openSandboxCorpusToKb(sbId) {
  if (currentSandbox?.id !== sbId) {
    const sb = SANDBOXES.find(s => s.id === sbId);
    if (sb) currentSandbox = sb;
  }
  await openSandboxCorpus();
  switchSbcTab('overview');
}

const TESTING_FILES = {
  iso: 'project-rules-iso.json', edges: 'project-edges.json',
  cross: 'project-cross.json', scale: 'project-scale.json',
};

function toggleTestSelection(slug, checked) {
  if (checked) _testsSelected.add(slug); else _testsSelected.delete(slug);
  renderTestingTab();
}

// "Select all" — applies only to already-generated tests (a missing test
// cannot be "selected" for execution; only the "+ Generate this test"
// button on its own card applies in that case).
function toggleSelectAllTests(checked) {
  const sb = currentSandbox;
  if (!sb) return;
  const existingSlugs = Object.keys(TESTING_META).filter(s => (sb.testing || {})[s]);
  if (checked) existingSlugs.forEach(s => _testsSelected.add(s));
  else existingSlugs.forEach(s => _testsSelected.delete(s));
  renderTestingTab();
}

// Generates a missing test file — opens the sandbox-level ECA terminal
// with chorus-create-project --strategy <slug> in auto-execute mode.
// The sandbox/testing list will be refreshed manually (refreshSandboxQuiet
// or reload) once generation is complete on the agent side.
function generateTestingStrategy(slug) {
  if (!currentSandbox) return;
  openLevelTerminal('sandbox', { sbId: currentSandbox.id },
    `chorus-create-project ${currentSandbox.id} --strategy ${slug}`);
}

// Regenerates a SINGLE already-existing test file (⟲ icon next to an
// existing test's actions) — distinct from generateTestingStrategy (which
// targets a missing file, no backup needed). Backs up the existing file
// with a timestamped suffix first, same convention as generateAllTests(),
// to never silently overwrite a test that may have already been run/
// validated/analysed via chorus-strengthen.
async function regenerateTestingStrategy(slug) {
  if (!currentSandbox) return;
  const sb = currentSandbox;
  const entry = (sb.testing || {})[slug];
  const file = entry ? entry.file : TESTING_FILES[slug];
  if (!await confirmDialog({
    title: `Régénérer « ${TESTING_META[slug]?.label || slug} » (${file}) ?`,
    consequence: 'Le fichier existant sera sauvegardé avec un suffixe horodaté, puis régénéré depuis la KB.',
  })) return;

  const cmd = `Avant toute chose, sauvegarde le fichier de test existant "${file}" dans ${sb.id} `
    + `en le copiant avec un suffixe horodaté (ex: ${file}.bak-AAAAMMJJ-HHMMSS) dans le même dossier. `
    + `Confirme le backup effectué, puis lance chorus-create-project ${sb.id} --strategy ${slug} `
    + `pour régénérer ce test.`;

  openLevelTerminal('sandbox', { sbId: sb.id }, cmd);
}

// Generates/re-generates ALL tests at once via chorus-create-project
// --batch (4 strategies: iso/edges/cross/scale). If test files already
// exist, the agent is explicitly asked to back them up (timestamped copy)
// before any replacement — never a silent overwrite of a test that may
// have already been run/validated. Left as natural language (rather than
// server-side scripted) so the agent confirms each backup before launching
// generation, cf. the convention used by other multi-step commands in
// this tab (runTestingSelection).
function generateAllTests() {
  if (!currentSandbox) return;
  const sb = currentSandbox;
  const testing = sb.testing || {};
  const existingFiles = Object.keys(TESTING_FILES)
    .filter(s => testing[s])
    .map(s => TESTING_FILES[s]);

  const cmd = existingFiles.length > 0
    ? `Avant toute chose, sauvegarde les fichiers de test existants suivants dans ${sb.id} `
      + `en les copiant avec un suffixe horodaté (ex: project-rules-iso.json.bak-AAAAMMJJ-HHMMSS) `
      + `dans le même dossier : ` + existingFiles.map(f => `"${f}"`).join(', ') + `. `
      + `Confirme chaque backup effectué, puis lance chorus-create-project ${sb.id} --batch `
      + `pour re-générer les 4 tests (iso/edges/cross/scale).`
    : `chorus-create-project ${sb.id} --batch`;

  openLevelTerminal('sandbox', { sbId: sb.id }, cmd);
}

// Runs a single existing test via chorus-check (never run.pl directly — cf.
// comment § TAB: TESTS at the top of the file).
function runTestingStrategy(slug) {
  if (!currentSandbox) return;
  const file = TESTING_FILES[slug];
  openLevelTerminal('sandbox', { sbId: currentSandbox.id },
    `chorus-check ${currentSandbox.id} ${file}`);
}

// Launches chorus-strengthen for a non-converged test — ALWAYS gated by an
// explicit confirmation modal first (never a direct onclick → fetch), given
// the known risk: this command can run for a long time, produce infinite
// loops on the Perl side, and spike CPU to 99% (cf. user warning). The
// terminal session is opened with kind:'strengthen' (see openLevelTerminal /
// levelTerminalExec § ctx.kind), which the server uses to (a) reject a 2nd
// concurrent strengthen on the same sandbox and (b) cap the timeout at 45min
// by default instead of 60 — see server/routes/terminal.js.
async function confirmRunStrengthen(slug) {
  if (!currentSandbox) return;
  const sb      = currentSandbox;
  const meta    = TESTING_META[slug];
  const testing = sb.testing || {};

  // Reject immediately, client-side, if we already know (via the global
  // terminal badge / last poll of /api/terminals/active) that a strengthen
  // session is active on this sandbox — avoids a round-trip just to get
  // the same server-side refusal. Not a strict guarantee (race condition
  // possible if two tabs act at the same time) — the server-side check in
  // terminal.js is the actual authoritative guard.
  const already = (_activeTerminalsCache || [])
    .find(t => t.sbId === sb.id && t.kind === 'strengthen');
  if (already) {
    showNotification({
      type: 'warning',
      message: `chorus-strengthen déjà en cours (depuis ${Math.round((already.elapsedMs || 0) / 60000)} min).`,
      detail: "Attendez sa fin avant d'en relancer un — exécution concurrente fortement déconseillée (risque CPU élevé).",
    });
    return;
  }

  if (!await confirmDialog({
    title: `Lancer chorus-strengthen sur le test « ${meta.label} » (${sb.id}) ?`,
    consequence: '⚠️ Opération longue (dizaines de minutes), très consommatrice de CPU.\nUn seul chorus-strengthen à la fois est autorisé par sandbox (timeout : 45 min).',
  })) return;

  // chorus-strengthen's documented trigger (`chorus-strengthen <sandbox>`)
  // always runs the FULL suite (all project-*.json) — there is no native
  // CLI scoping option (cf. Engine/agent/skills/chorus-strengthen.md § Phase
  // 0/1). The user explicitly asked to limit this button to the single
  // selected test, not the whole sandbox — so scope is restricted via an
  // explicit natural-language instruction rather than the bare trigger,
  // listing the other project files to leave untouched.
  const file = TESTING_FILES[slug];
  const otherFiles = Object.keys(TESTING_FILES)
    .filter(s => s !== slug && testing[s])
    .map(s => TESTING_FILES[s]);
  const scopeNote = otherFiles.length
    ? ` Limite-toi exclusivement au fichier "${file}" — ignore les autres fichiers de la suite `
      + `(${otherFiles.map(f => `"${f}"`).join(', ')}), même si chorus-strengthen analyse `
      + `normalement la suite complète par défaut.`
    : ` Limite-toi exclusivement au fichier "${file}".`;

  openLevelTerminal('sandbox', { sbId: sb.id, kind: 'strengthen' },
    `chorus-strengthen ${sb.id}` + scopeNote);
}

// ─── PIPELINE FEED ──────────────────────────────────────────────────────────
// Lance le pipeline complet de préparation + alimentation d'un sandbox.
// Flux :
//   1. Pré-vol client-side : fetch /corpus-files → overlay checkboxes → confirm
//   2. Terminal ECA avec liste déjà confirmée dans le prompt (pas d'eca__ask_user
//      en étape 0 — évite le bug DONE_INSTRUCTION qui fermait la session après
//      la réponse eca__ask_user et empêchait les étapes 1-4 de démarrer).

async function launchPipelineFeed() {
  if (!currentSandbox) return;
  const sb = currentSandbox;

  // Essayer d'abord instructions-directives.md (liste ordonnée déclarée par l'opérateur)
  let files        = [];
  let fromInstructions = false;
  try {
    const ri = await fetch(`${API}/api/sandboxes/${sb.id}/corpus-instructions`);
    const di = await ri.json();
    if (di.ok && di.files && di.files.length) {
      files            = di.files;
      fromInstructions = true;
    }
  } catch {}

  // Fallback : scan récursif du dossier corpus/
  if (!fromInstructions) {
    try {
      const r = await fetch(`${API}/api/sandboxes/${sb.id}/corpus-files`);
      const d = await r.json();
      if (d.ok) files = d.files || [];
    } catch {}
  }

  showPipelineFeedPreflight(sb, files, fromInstructions);
}

/** Affiche l'overlay pré-vol avec la liste des fichiers corpus. */
function showPipelineFeedPreflight(sb, files, fromInstructions = false) {
  const overlay = document.getElementById('pipeline-feed-preflight');
  if (!overlay) return;

  document.getElementById('pf-preflight-sandbox').textContent = `sandbox : ${sb.id}`;

  const list = document.getElementById('pf-preflight-list');
  list.innerHTML = '';

  if (!files.length) {
    list.innerHTML = '<div style="color:var(--text-muted);font-size:12px;padding:8px 0">Aucun fichier trouvé dans corpus/</div>';
  } else {
    // Bandeau d'info si la liste vient de instructions-directives.md
    if (fromInstructions) {
      const banner = document.createElement('div');
      banner.style.cssText = 'font-size:11px;color:var(--text-muted);padding:4px 0 8px;border-bottom:1px solid var(--border);margin-bottom:6px';
      banner.innerHTML = '📋 <em>Ordre défini dans <code>instructions-directives.md</code> — pré-sélectionné automatiquement.</em>';
      list.appendChild(banner);
    }

    files.forEach((f) => {
      const row = document.createElement('label');
      row.className = 'pf-file-row';
      // Afficher la passe si disponible (fromInstructions)
      const metaStr = fromInstructions && f.passe
        ? `<span class="pf-file-size">passe ${f.passe} · ${f.mode || 'feed'}</span>`
        : (f.size != null
          ? `<span class="pf-file-size">${f.size > 1024 ? `${(f.size/1024).toFixed(1)} ko` : `${f.size} o`}</span>`
          : '');
      row.innerHTML =
        `<input type="checkbox" name="pf-file" value="${escapeHtml(f.relPath)}" checked>` +
        `<span class="pf-file-name">${escapeHtml(f.relPath)}</span>` +
        metaStr;
      list.appendChild(row);
    });
  }

  // Stocker le contexte sandbox pour confirmPipelineFeedPreflight
  overlay.dataset.sbId = sb.id;
  updatePipelineFeedCount();
  overlay.hidden = false;

  // Mettre à jour le compteur quand on coche/décoche
  list.addEventListener('change', updatePipelineFeedCount);
}

function updatePipelineFeedCount() {
  const checked = document.querySelectorAll('#pf-preflight-list input[name=pf-file]:checked');
  const total   = document.querySelectorAll('#pf-preflight-list input[name=pf-file]');
  const el = document.getElementById('pf-preflight-count');
  if (el) el.textContent = `${checked.length} / ${total.length} fichier${total.length > 1 ? 's' : ''} sélectionné${checked.length > 1 ? 's' : ''}`;
  const btn = document.getElementById('pf-preflight-launch');
  if (btn) btn.disabled = checked.length === 0;
}

function closePipelineFeedPreflight() {
  const overlay = document.getElementById('pipeline-feed-preflight');
  if (overlay) overlay.hidden = true;
}

function confirmPipelineFeedPreflight() {
  const overlay = document.getElementById('pipeline-feed-preflight');
  if (!overlay) return;
  const sbId = overlay.dataset.sbId;
  if (!sbId) return;

  const selected = [...document.querySelectorAll('#pf-preflight-list input[name=pf-file]:checked')]
    .map(cb => cb.value);
  if (!selected.length) return;
  closePipelineFeedPreflight();

  const fileList = selected.map(f => `  • ${f}`).join('\n');
  // Session 1 : directives + scoping seulement.
  // Pas d'eca__ask_user — ECA écrit DONE naturellement après chorus-corpus-scoping.
  // La confirmation SCOPING et le lancement du feed sont gérés côté client
  // (bouton "✅ Confirmer → Feed") pour éviter les bugs eca__ask_user mid-session
  // (perte de contexte du sbId, DONE_INSTRUCTION prématurée).
  const cmd =
    `Prépare le sandbox "${sbId}" pour le pipeline Feed.\n\n` +
    `Fichiers corpus à utiliser (sélection confirmée par l'utilisateur) :\n` +
    `${fileList}\n\n` +
    `ÉTAPE 1 — Lance : chorus-corpus-directives ${sbId} --init\n` +
    `ÉTAPE 2 — Une fois les directives générées, lance : chorus-corpus-scoping ${sbId}\n\n` +
    `⛔ Ne lance PAS chorus-feed. Arrête-toi après chorus-corpus-scoping.\n` +
    `L'utilisateur reviewera SCOPING.md et confirmera manuellement avant le feed.`;

  openLevelTerminal('sandbox', { sbId, kind: 'pipeline-feed' }, cmd);
}

// ─── CONFIRM → FEED ───────────────────────────────────────────────────────
// Session N du pipeline : l'utilisateur clique "Confirmer → Feed".
// Lance chorus-feed --unattended dans une session dédiée.
// `maxPasses` (optionnel) : si fourni, injecte --max-passes <N> dans la
// commande — utilisé par launchConfirmFeedWithHigherMaxPasses() ci-dessous
// quand le checkpoint précédent s'est arrêté en stopped_max_passes (sans
// cela, relancer sans --max-passes recalcule le même plafond par défaut
// (2 × nb fichiers corpus) et re-bloque immédiatement sur le même palier).
// `nextAction` (optionnel) : le champ `next_action` du précédent
// `.chorus-unattended-state.json` (checkpoint de la passe précédente) —
// contient un résumé détaillé écrit par la session ECA précédente (règle
// ajoutée, items Deferred reconfirmés non-codifiables et pourquoi, fichier
// à prioriser à la prochaine passe, etc.). Sans ce contexte, chaque
// relance ne dispose que de la mécanique Mode A/B générique
// (files_mode_b_pending) — fonctionnellement suffisante, mais sans la
// justification/priorisation explicite de la session précédente, au
// risque de retraiter inutilement des items déjà reconnus non-codifiables.
function launchConfirmFeed(maxPasses, nextAction) {
  if (!currentSandbox) return;
  const sbId = currentSandbox.id;
  const maxPassesFlag = maxPasses ? ` --max-passes ${maxPasses}` : '';
  const prevContext = nextAction
    ? `\n\nContexte de la session précédente (checkpoint .chorus-unattended-state.json, ` +
      `champ next_action) — à prendre en compte pour prioriser cette passe, ne pas ` +
      `redemander de clarification dessus :\n"${nextAction}"`
    : '';
  const cmd =
    `Lance : chorus-feed ${sbId} --unattended${maxPassesFlag}\n\n` +
    `SCOPING.md a été confirmé par l'utilisateur avant cette session. ` +
    `Utilise-le tel quel sans redemander de validation.` +
    (maxPasses
      ? ` Le plafond --max-passes ${maxPasses} a été fixé explicitement par ` +
        `l'utilisateur pour dépasser le précédent arrêt stopped_max_passes — ` +
        `ne pas le recalculer ni le reproposer.`
      : '') +
    prevContext;
  openLevelTerminal('sandbox', { sbId, kind: 'pipeline-feed' }, cmd);
  // Basculer immédiatement le bouton en état "running" sans attendre le polling
  updateConfirmFeedBtn({ status: 'running', passesDone: 0, maxPasses: 0, coveragePct: 0, pendingA: 0, pendingB: 0 }, true);
  startFeedStatusPolling(sbId, { status: 'running' });
}

// Déclenché par le bouton "⚠️ Max passes" (état stopped_max_passes) :
// propose un nouveau plafond à l'utilisateur avant de relancer, au lieu de
// relancer silencieusement avec le même plafond par défaut qui re-bloquerait
// immédiatement sans aucune progression (cf. note dans launchConfirmFeed).
function launchConfirmFeedWithHigherMaxPasses(currentMaxPasses, nextAction) {
  const current = Number(currentMaxPasses) || 0;
  const suggested = current + Math.max(6, Math.ceil(current / 2));
  const input = window.prompt(
    `Le plafond --max-passes précédent (${current}) est atteint sans convergence.\n\n` +
    `Nouveau plafond --max-passes à utiliser pour relancer chorus-feed --unattended :`,
    String(suggested)
  );
  if (input === null) return; // annulé
  const n = parseInt(input, 10);
  if (!Number.isInteger(n) || n <= current) {
    showNotification({ type: 'warning', message: `Valeur invalide — le nouveau plafond doit être un entier strictement supérieur à ${current}.` });
    return;
  }
  launchConfirmFeed(n, nextAction);
}

// ─── PIPELINE FEED BUTTON ─────────────────────────────────────────────────
// Visible uniquement AVANT la confirmation de SCOPING.md (étape 1/2).
// Dès que hasScoping = true, ce bouton disparaît au profit de "Confirmer → Feed".
function updatePipelineFeedBtn(hasScoping) {
  const btn = document.getElementById('btn-pipeline-feed');
  if (!btn) return;
  btn.hidden = !!hasScoping;
}

// ─── FEED STATUS POLLING ──────────────────────────────────────────────────
// Met à jour le bouton "Confirmer → Feed" en temps réel sans rechargement
// de page via polling sur GET /api/sandboxes/:sbId/feed-status.

let _feedStatusPoller = null;

function stopFeedStatusPolling() {
  if (_feedStatusPoller) { clearInterval(_feedStatusPoller); _feedStatusPoller = null; }
}

async function fetchFeedStatus(sbId) {
  // WEB-043 : chorus_feed_status MCP avec fallback /api/sandboxes/:id/feed-status
  try {
    const d = await mcpFetch('chorus_feed_status', { sandbox: sbId });
    if (!d.ok || !d.found) return null;
    // Normaliser la réponse MCP vers la shape attendue par updateConfirmFeedBtn
    return {
      status:                  d.status        || 'waiting',
      converged:               d.status === 'converged',
      passesDone:              d.passes_done   || 0,
      maxPasses:               d.max_passes    || 0,
      coveragePct:             0,
      pendingA:                0,
      pendingB:                0,
      nextAction:              d.next_action   || null,
      newRulesThisPass:        0,
      suggestedNextFile:       d.current_file  || null,
      deferredUnchangedPasses: 0,
      unresolvedDeferredNotes: [],
      lastUpdate:              d.last_update   || null,
    };
  } catch (err) {
    if (!err.isMcpDown) return null;
    // Fallback
    try {
      const r = await fetch(`${API}/api/sandboxes/${sbId}/feed-status`);
      if (!r.ok) return null;
      const d = await r.json();
      return d.ok ? d.feedStatus : null;
    } catch { return null; }
  }
}

// Déclenché par le bouton "⚠️ Feed bloqué" (checkpoint running périmé —
// cf. isFeedStatusStaleRunning). Demande confirmation (action irréversible
// sur le fichier JSON, même si bénigne), appelle le endpoint serveur qui
// revalide côté serveur avant d'écrire, puis rafraîchit immédiatement
// l'affichage du bouton sans attendre le prochain tick de polling.
async function unstickFeedStatus(sbId, feedStatus) {
  if (!await confirmDialog({
    title: `Checkpoint "running" bloqué depuis plus de ${Math.round(FEED_RUNNING_STALE_MS / 60000)} min`,
    consequence: `Dernière mise à jour : ${feedStatus.lastUpdate || '?'}\nCela indique probablement qu'une session chorus-feed --unattended précédente a crashé.\nDébloquer le bouton (reset à "waiting") ?`,
  })) return;
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/feed-status/unstick`, { method: 'POST' });
    const d = await r.json();
    if (!d.ok) { showNotification({ type: 'error', message: `Échec du déblocage.`, detail: d.error || 'erreur inconnue' }); return; }
    const fs = await fetchFeedStatus(sbId);
    updateConfirmFeedBtn(fs, currentSandbox && currentSandbox.hasScoping);
  } catch (e) {
    showNotification({ type: 'error', message: 'Échec du déblocage.', detail: e.message });
  }
}

// Seuil à partir duquel une stagnation (Deferred inchangé sur N passes
// consécutives) est jugée significative et affichée à l'utilisateur.
const FEED_STAGNATION_WARN_THRESHOLD = 2;

// Seuil (ms) à partir duquel un checkpoint resté en status "running" sans
// mise à jour est considéré périmé (session crashée — conteneur redémarré,
// process tué — plutôt qu'une passe simplement longue). chorus-feed.md
// documente qu'un crash laisse le checkpoint en "running" indéfiniment
// (reprise prévue CÔTÉ AGENT au prochain lancement — "resume from
// current_file" — mais rien ne relance cet agent automatiquement depuis la
// webapp), ce qui bloquait silencieusement le bouton sur "⏳ Feed en
// cours…" sans aucun moyen de débloquer autrement qu'en éditant le fichier
// JSON à la main (incident 2026-11-04, sandbox 06-CC-3.1.5). Valeur
// généreuse (10 min) pour ne jamais faux-positiver sur une passe Mode
// B --enrich légitimement longue sur un gros corpus.
const FEED_RUNNING_STALE_MS = 10 * 60 * 1000;

function isFeedStatusStaleRunning(feedStatus) {
  if (!feedStatus || feedStatus.status !== 'running' || !feedStatus.lastUpdate) return false;
  const last = new Date(feedStatus.lastUpdate).getTime();
  if (Number.isNaN(last)) return false;
  return (Date.now() - last) > FEED_RUNNING_STALE_MS;
}

// Construit, à partir des champs structurés du checkpoint (chorus-feed.md
// § Step 4 — new_rules_this_pass / suggested_next_file /
// deferred_unchanged_passes / unresolved_deferred_notes), un court suffixe
// compact pour le libellé du bouton (ex: " · +1 règle · ⚠️ 2 passes sans
// progrès") et une phrase longue pour le tooltip. Centralisé ici car
// réutilisé par les deux états ('waiting' et 'stopped_max_passes') qui
// peuvent tous deux porter ces informations.
function feedStatusBadges(feedStatus) {
  const labelParts = [];
  const titleParts = [];

  if (feedStatus.newRulesThisPass > 0) {
    labelParts.push(`+${feedStatus.newRulesThisPass} règle${feedStatus.newRulesThisPass > 1 ? 's' : ''}`);
    titleParts.push(`${feedStatus.newRulesThisPass} nouvelle(s) règle(s) ajoutée(s) lors de la dernière passe`);
  }
  if (feedStatus.deferredUnchangedPasses >= FEED_STAGNATION_WARN_THRESHOLD) {
    labelParts.push(`⚠️ ${feedStatus.deferredUnchangedPasses} passes sans progrès`);
    titleParts.push(`Deferred inchangé depuis ${feedStatus.deferredUnchangedPasses} passes consécutives — le backlog restant nécessite probablement un autre agent/fichier non encore enrichi`);
  }
  if (feedStatus.suggestedNextFile) {
    labelParts.push(`→ ${feedStatus.suggestedNextFile}`);
    titleParts.push(`Fichier suggéré pour la prochaine passe : ${feedStatus.suggestedNextFile}`);
  }
  if ((feedStatus.unresolvedDeferredNotes || []).length > 0) {
    const n = feedStatus.unresolvedDeferredNotes.length;
    titleParts.push(
      `${n} item(s) Deferred reconfirmé(s) non-codifiable(s) cette passe : ` +
      feedStatus.unresolvedDeferredNotes.map(x => `${x.item} (${x.reason})`).join(' · ')
    );
  }

  return {
    labelSuffix: labelParts.length ? ` · ${labelParts.join(' · ')}` : '',
    titleSuffix: titleParts.length ? ` · ${titleParts.join(' · ')}` : '',
  };
}

// Adapte l'apparence du bouton selon l'état du checkpoint.
// feedStatus = null  → pas encore de checkpoint (première session)
// feedStatus.status  → 'running' | 'waiting' | 'converged' | 'stopped_max_passes'
function updateConfirmFeedBtn(feedStatus, hasScoping) {
  const btn = document.getElementById('btn-confirm-feed');
  if (!btn) return;

  if (!hasScoping) { btn.hidden = true; stopFeedStatusPolling(); return; }

  btn.hidden = false;

  if (!feedStatus) {
    // Première session — pas encore de checkpoint
    btn.disabled    = false;
    btn.textContent = '✅ Confirmer → Feed';
    btn.style.color       = 'var(--ok,#30D158)';
    btn.style.borderColor = 'var(--ok,#30D158)';
    btn.style.opacity     = '1';
    btn.title   = 'SCOPING.md confirmé — lance chorus-feed --unattended';
    // ⚠️ Wrapper obligatoire — `btn.onclick = launchConfirmFeed;` (sans
    // wrapper) transmettrait le PointerEvent du clic DOM natif comme
    // premier argument (maxPasses), produisant un prompt du type
    // "chorus-feed ... --max-passes [object PointerEvent]".
    btn.onclick = () => launchConfirmFeed();
    return;
  }

  switch (feedStatus.status) {
    case 'running':
      if (isFeedStatusStaleRunning(feedStatus)) {
        // Checkpoint figé en "running" sans mise à jour depuis plus de
        // FEED_RUNNING_STALE_MS — session crashée (conteneur redémarré,
        // process tué) plutôt qu'une passe en cours. Le JSON ne se corrige
        // jamais tout seul (seul un nouveau chorus-feed écrirait "waiting"),
        // donc ne pas laisser le bouton bloqué indéfiniment : proposer de
        // débloquer manuellement (reset local status → "waiting", puis
        // relance normale) plutôt que forcer une édition du fichier à la main.
        btn.disabled    = false;
        btn.textContent = '⚠️ Feed bloqué (session crashée ?)';
        btn.style.color       = 'var(--warn,#FF9F0A)';
        btn.style.borderColor = 'var(--warn,#FF9F0A)';
        btn.style.opacity     = '1';
        btn.title   = `Checkpoint "running" sans mise à jour depuis plus de ${Math.round(FEED_RUNNING_STALE_MS / 60000)} min ` +
          `(dernière maj : ${feedStatus.lastUpdate}) — la session précédente a probablement crashé. ` +
          `Cliquer pour débloquer (reset local à "waiting") et relancer.`;
        btn.onclick = () => unstickFeedStatus(currentSandbox.id, feedStatus);
        break;
      }
      btn.disabled    = true;
      btn.textContent = '⏳ Feed en cours…';
      btn.style.color       = 'var(--accent,#0A84FF)';
      btn.style.borderColor = 'var(--accent,#0A84FF)';
      btn.style.opacity     = '0.75';
      btn.title   = feedStatus.passesDone
        ? `Passe ${feedStatus.passesDone}/${feedStatus.maxPasses} en cours — couverture ${feedStatus.coveragePct}%`
        : 'Session en cours…';
      btn.onclick = null;
      break;

    case 'waiting': {
      const pending = (feedStatus.pendingA || 0) + (feedStatus.pendingB || 0);
      const badges = feedStatusBadges(feedStatus);
      btn.disabled    = false;
      btn.textContent = `▶ Feed (${feedStatus.passesDone}/${feedStatus.maxPasses})${badges.labelSuffix}`;
      btn.style.color       = badges.labelSuffix.includes('⚠️') ? 'var(--warn,#FF9F0A)' : 'var(--ok,#30D158)';
      btn.style.borderColor = badges.labelSuffix.includes('⚠️') ? 'var(--warn,#FF9F0A)' : 'var(--ok,#30D158)';
      btn.style.opacity     = '1';
      btn.title   = feedStatus.nextAction
        ? `${pending} fichier(s) en attente · couverture ${feedStatus.coveragePct}%${badges.titleSuffix} · ${feedStatus.nextAction}`
        : `${pending} fichier(s) en attente · couverture ${feedStatus.coveragePct}%${badges.titleSuffix} · cliquer pour continuer`;
      btn.onclick = () => launchConfirmFeed(undefined, feedStatus.nextAction);
      break;
    }

    case 'converged':
      btn.disabled    = true;
      btn.textContent = `✅ Complet (${feedStatus.coveragePct}%)`;
      btn.style.color       = 'var(--ok,#30D158)';
      btn.style.borderColor = 'transparent';
      btn.style.opacity     = '0.6';
      btn.title   = `Convergence atteinte en ${feedStatus.passesDone} passes`;
      btn.onclick = null;
      stopFeedStatusPolling();
      break;

    case 'stopped_max_passes': {
      const badges = feedStatusBadges(feedStatus);
      btn.disabled    = false;
      btn.textContent = `⚠️ Max passes${badges.labelSuffix}`;
      btn.style.color       = 'var(--warn,#FF9F0A)';
      btn.style.borderColor = 'var(--warn,#FF9F0A)';
      btn.style.opacity     = '1';
      btn.title   = `${feedStatus.passesDone}/${feedStatus.maxPasses} passes — plafond atteint sans convergence${badges.titleSuffix} · cliquer pour fixer un nouveau --max-passes`;
      btn.onclick = () => launchConfirmFeedWithHigherMaxPasses(feedStatus.maxPasses, feedStatus.nextAction);
      break;
    }

    default:
      btn.disabled    = false;
      btn.textContent = '✅ Confirmer → Feed';
      btn.style.color       = 'var(--ok,#30D158)';
      btn.style.borderColor = 'var(--ok,#30D158)';
      btn.style.opacity     = '1';
      // Cas non explicitement géré ci-dessus (ex: status "cancelled", ou
      // toute valeur imprévue) — transmettre quand même nextAction si
      // présent, par cohérence avec les cas 'waiting'/'stopped_max_passes'
      // (sans quoi ce fallback silencieux perdait le contexte alors même
      // qu'il pouvait être présent dans le checkpoint).
      btn.onclick = () => launchConfirmFeed(undefined, feedStatus.nextAction);
  }
}

function startFeedStatusPolling(sbId, initialStatus) {
  stopFeedStatusPolling();
  // Pas de polling si déjà convergé
  if (initialStatus && (initialStatus.status === 'converged' || initialStatus.status === 'stopped_max_passes')) return;
  // Fréquence : rapide si session en cours, lente si en attente
  const interval = (initialStatus && initialStatus.status === 'running') ? 5000 : 15000;
  _feedStatusPoller = setInterval(async () => {
    if (!currentSandbox || currentSandbox.id !== sbId) { stopFeedStatusPolling(); return; }
    const fs = await fetchFeedStatus(sbId);
    updateConfirmFeedBtn(fs, currentSandbox.hasScoping);
    if (!fs) return;
    if (fs.status === 'converged' || fs.status === 'stopped_max_passes') {
      stopFeedStatusPolling();
    } else if (fs.status === 'running' && interval > 5000) {
      // Était en polling lent, passer en rapide
      startFeedStatusPolling(sbId, fs);
    } else if (fs.status === 'waiting' && interval < 15000) {
      // Session terminée, repasser en polling lent
      startFeedStatusPolling(sbId, fs);
    }
  }, interval);
}

// Runs the current selection. If all present tests are selected
// → chorus-check --all (native batch mode, more efficient). Otherwise, a single
// natural-language command listing each chorus-check to run
// sequentially — left to the ECA agent rather than server-side scripted,
// precisely so that each file can trigger its own diagnostic/reinforcement
// loop if needed (cf. chorus-check.md).
function runTestingSelection() {
  if (!currentSandbox || _testsSelected.size === 0) return;
  const sb = currentSandbox;
  const testing = sb.testing || {};
  const existingSlugs = Object.keys(TESTING_META).filter(s => testing[s]);
  const selected = [..._testsSelected].filter(s => testing[s]);

  let cmd;
  if (selected.length === existingSlugs.length && existingSlugs.length > 1) {
    cmd = `chorus-check ${sb.id} --all`;
  } else if (selected.length === 1) {
    cmd = `chorus-check ${sb.id} ${TESTING_FILES[selected[0]]}`;
  } else {
    const files = selected.map(s => TESTING_FILES[s]);
    cmd = `Lance successivement chorus-check ${sb.id} sur chacun des fichiers suivants, dans cet ordre : `
      + files.map(f => `"${f}"`).join(', ')
      + `. Pour chaque fichier, exécute chorus-check ${sb.id} <fichier> (jamais run.pl directement) et résume le verdict avant de passer au suivant.`;
  }
  openLevelTerminal('sandbox', { sbId: sb.id }, cmd);
}

// ─── THESAURUS RENDERER ───────────────────────────────────────
let _thesData = [];
let _thesFilter = 'all';

function renderThesaurus(entries, filter) {
  _thesData = entries || [];
  _thesFilter = filter || 'all';

  const scopes = [...new Set(_thesData.map(e => e.scope))];
  const globalCount = _thesData.filter(e => e.scope === 'global').length;
  const entityCount = _thesData.filter(e => e.scope !== 'global').length;
  const typeCount   = _thesData.filter(e => e.kind === 'type').length;
  const slotCount   = _thesData.filter(e => e.kind === 'slot').length;

  const filtered = _thesData.filter(e => {
    if (_thesFilter === 'all')    return true;
    if (_thesFilter === 'global') return e.scope === 'global';
    if (_thesFilter === 'entity') return e.scope !== 'global';
    if (_thesFilter === 'type')   return e.kind === 'type';
    if (_thesFilter === 'slot')   return e.kind === 'slot';
    return true;
  });

  const shards = [...new Set(_thesData.map(e => e.shard))];

  const wrap = document.getElementById('corpus-thesaurus-wrap');
  wrap.innerHTML = `
    <div class="thes-summary">
      <div class="thes-summary-pill">
        <span class="pill-count">${_thesData.length}</span> total entries
      </div>
      <div class="thes-summary-pill">
        <span class="thes-scope global">global</span>
        <span class="pill-count">${globalCount}</span>
      </div>
      ${entityCount > 0 ? `<div class="thes-summary-pill">
        <span class="thes-scope entity">entity</span>
        <span class="pill-count">${entityCount}</span>
      </div>` : ''}
      <div class="thes-summary-pill">
        <span class="thes-kind">type</span>
        <span class="pill-count">${typeCount}</span>
      </div>
      <div class="thes-summary-pill">
        <span class="thes-kind">slot</span>
        <span class="pill-count">${slotCount}</span>
      </div>
      <div style="margin-left:auto;display:flex;align-items:center;gap:4px;font-size:10px;color:var(--text-muted)">
        Shards: ${shards.map(s => `<span class="thes-shard">${s}</span>`).join(' ')}
      </div>
    </div>
    <div class="thes-controls">
      <div class="thes-filter">
        ${['all','global','entity','type','slot'].map(f =>
          `<button onclick="renderThesaurus(null,'${f}')" class="${_thesFilter===f?'active':''}">${f}</button>`
        ).join('')}
      </div>
      <span style="margin-left:auto;font-size:11px;color:var(--text-muted)">${filtered.length} entries</span>
    </div>
    <table class="thes-table">
      <thead>
        <tr>
          <th>Surface term</th>
          <th></th>
          <th>KB slot</th>
          <th>Kind</th>
          <th>Scope</th>
          <th>Shard</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.length ? filtered.map(e => `
          <tr>
            <td class="thes-surface">${e.surface}</td>
            <td class="thes-arrow">→</td>
            <td class="thes-slot">${e.slot}</td>
            <td><span class="thes-kind">${e.kind}</span></td>
            <td><span class="thes-scope ${e.scope === 'global' ? 'global' : 'entity'}">${e.scope}</span></td>
            <td class="thes-shard">${e.shard}</td>
          </tr>
        `).join('') : `<tr><td colspan="6" style="color:var(--text-muted);padding:12px 10px;font-size:12px">No entries match this filter.</td></tr>`}
      </tbody>
    </table>
  `;
}

// ─── PIPELINE ────────────────────────────────────────────────
const PIPELINE_STEPS = [
  { id: 'load',    label: 'Load KB' },
  { id: 'resolve', label: 'Resolve corpus' },
  { id: 'infer',   label: 'Forward chain' },
  { id: 'check',   label: 'Check rules' },
  { id: 'verdict', label: 'Verdict' },
];

function selectProjectPipeline(projId) {
  if (!currentSandbox) return;
  const proj = (PROJECTS[currentSandbox.id] || []).find(p => p.id === projId);
  if (!proj) return;
  currentProject = proj;

  // Reset modal state
  document.getElementById('pipeline-proj-name').textContent = proj.name;
  document.getElementById('eca-wrap').style.display = 'none';
  document.getElementById('pipeline-verdict').style.display = 'none';
  document.getElementById('pipeline-steps').style.display = 'none';
  document.getElementById('pipeline-reports').style.display = 'none';
  document.getElementById('pipeline-log').innerHTML = '';
  const trigger = document.getElementById('eca-session-trigger');
  if (trigger) trigger.style.display = 'none';
  const ecaSess = document.getElementById('eca-session-wrap');
  if (ecaSess) ecaSess.style.display = 'none';
  const btn = document.getElementById('pipeline-run-btn');
  btn.disabled = false; btn.textContent = '▶ Lancer run.pl';
  pipelineRunning = false;
  resetEnginePanel();

  updateCmdPreview();
  document.getElementById('pipeline-modal-overlay').hidden = false;
}

async function closePipelineModal() {
  if (pipelineRunning) {
    if (!await confirmDialog({
      title: 'Un run.pl est en cours d\'exécution.',
      consequence: 'Fermer ce panneau n\'interrompt PAS le traitement côté serveur — il continue en arrière-plan, mais vous ne pourrez plus suivre sa progression.',
    })) return;
  }
  document.getElementById('pipeline-modal-overlay').hidden = true;
}


function projFilePath(proj, sbId) {
  // Convention réelle : workspace/<entity>/<projId>.json (flat)
  const entityId = proj.entity;
  return `workspace/${entityId}/${proj.id}.json`;
}

function updateCmdPreview() {
  if (!currentSandbox || !currentProject) return;
  const sbId     = currentSandbox.id;
  const projFile = projFilePath(currentProject, sbId);
  const perlEl = document.getElementById('cmd-perl-preview');
  if (perlEl) perlEl.textContent = `perl $SANDBOX/run.pl ${projFile}`;
}

function copyCmd(id) {
  const el = document.getElementById(id || 'cmd-perl-preview');
  if (el) navigator.clipboard.writeText(el.textContent).catch(() => {});
}

function renderPipelineSteps(activeId) {
  const done = [];
  let found = false;
  const html = PIPELINE_STEPS.map(s => {
    const isDone = !found && s.id !== activeId;
    const isActive = s.id === activeId;
    if (isActive) found = true;
    let cls = isDone ? 'done' : isActive ? 'active' : '';
    const icon = isDone ? '✓' : isActive ? '<span class="spinner"></span>' : '–';
    return `<div class="pipeline-step ${cls}">
      <span class="ps-num">${icon}</span>
      <span class="ps-label">${s.label}</span>
    </div>`;
  }).join('');
  document.getElementById('pipeline-steps').innerHTML = html;
}

// ─── INFERENCE ENGINE (pipeline panel) ───────────────────────
// Live-parses lines actually printed by run.pl
// (Chorus::Expert/Chorus::Engine) during SSE streaming — NO simulated data:
// each displayed field corresponds to a line actually produced by the Perl
// process for THIS specific run. If a line does not appear (a run.pl variant
// that does not print it), the corresponding panel element is simply hidden.
//
// Lignes reconnues (communes à tous les run.pl des sandboxes Chorus) :
//   "Feed: N element(s) loaded"                  → nombre d'éléments chargés
//   "  KB hash  : <sha256 ou n/a>"                → empreinte figée des règles YAML
//   "  Pipeline       : SOLVED ✅ | FAILED/TIMEOUT ❌"
//   "  %-16s  %7s  %6s  %6s  %5s" (tableau agent)  → ligne "Agent  Ciblés  OK  KO  NA"
let _enginePanelState = null;

function resetEnginePanel() {
  _enginePanelState = { feedCount: null, kbHash: null, agents: [] };
  const panel = document.getElementById('engine-panel');
  if (panel) panel.style.display = 'none';
  const agentsWrap = document.getElementById('engine-panel-agents');
  if (agentsWrap) agentsWrap.style.display = 'none';
}

function renderEnginePanel() {
  const st = _enginePanelState;
  if (!st) return;
  const panel = document.getElementById('engine-panel');
  if (!panel) return;

  const hasAnything = st.feedCount !== null || st.kbHash !== null || st.agents.length > 0;
  if (!hasAnything) { panel.style.display = 'none'; return; }
  panel.style.display = 'block';

  const stats = [];
  if (st.feedCount !== null) {
    stats.push(`Feed : <span class="eng-stat-val">${st.feedCount}</span> élément${st.feedCount !== 1 ? 's' : ''} chargé${st.feedCount !== 1 ? 's' : ''} en Frames`);
  }
  if (st.kbHash !== null) {
    const short = st.kbHash.length > 16 ? st.kbHash.slice(0, 12) + '…' : st.kbHash;
    stats.push(`KB fingerprint : <span class="eng-stat-val" title="${st.kbHash}">${short}</span>`);
  }
  if (st.agents.length > 0) {
    stats.push(`Agents tracés : <span class="eng-stat-val">${st.agents.length}</span>`);
  }
  document.getElementById('engine-panel-stats').innerHTML = stats.join(' &nbsp;·&nbsp; ');

  const agentsWrap = document.getElementById('engine-panel-agents');
  if (st.agents.length > 0) {
    agentsWrap.style.display = 'block';
    document.getElementById('engine-agents-tbody').innerHTML = st.agents.map(a => `
      <tr>
        <td>${a.label}</td>
        <td>${a.targeted}</td>
        <td class="eng-ok">${a.ok !== '-' ? a.ok : '–'}</td>
        <td class="eng-ko">${a.ko !== '-' ? a.ko : '–'}</td>
        <td>${a.na !== '-' ? a.na : '–'}</td>
      </tr>`).join('');
  } else {
    agentsWrap.style.display = 'none';
  }
}

// Regex for the agent table row — handles the two formats actually
// printed by run.pl across the fleet (with or without NA column):
//   "  %-16s  %7d  %6s  %6s  %5s\n"  (CC/ETSI/ANSSI — avec NA)
//   "  %-16s  %7d  %6s  %6s\n"       (TimberFrame demo — sans NA)
const RE_AGENT_ROW = /^\s*([A-Za-zÀ-ÿ][\w À-ÿ]*?)\s{2,}(\d+)\s{2,}(-|\d+)\s{2,}(-|\d+)(?:\s{2,}(-|\d+))?\s*$/;

function parseEngineLogLine(line) {
  if (!_enginePanelState) return;
  let m;

  if ((m = line.match(/^Feed:\s*(\d+)\s+element/))) {
    _enginePanelState.feedCount = parseInt(m[1], 10);
    renderEnginePanel();
    return;
  }
  if ((m = line.match(/^\s*KB hash\s*:\s*(\S.*)$/))) {
    const val = m[1].trim();
    if (val && !val.startsWith('n/a')) _enginePanelState.kbHash = val;
    renderEnginePanel();
    return;
  }
  // Agent table row "Validation process — traversal by agent" — explicitly
  // ignores the header ('Agent  Targeted  OK  KO  NA') by requiring a
  // number in the 2nd capture group.
  if ((m = line.match(RE_AGENT_ROW)) && m[1].trim() !== 'Agent') {
    const [, label, targeted, ok, ko, na] = m;
    // Avoids duplicates if the same line is re-parsed (should not
    // happen with the SSE stream, but defensive)
    if (!_enginePanelState.agents.some(a => a.label === label.trim())) {
      _enginePanelState.agents.push({
        label: label.trim(),
        targeted: targeted.trim(),
        ok: (ok || '-').trim(),
        ko: (ko || '-').trim(),
        na: (na || '-').trim(),
      });
      renderEnginePanel();
    }
    return;
  }
}

function ecaTs() {
  return new Date().toTimeString().slice(0,8);
}

function addLog(msg, type = 'info') {
  const log = document.getElementById('pipeline-log');
  const line = document.createElement('div');
  line.className = 'eca-line';
  line.innerHTML = `<span class="eca-ts">${ecaTs()}</span><span class="eca-${type}">${msg}</span>`;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function ecaShowCmd(cmd) {
  const log = document.getElementById('pipeline-log');
  const line = document.createElement('div');
  line.className = 'eca-line';
  line.innerHTML = `<span class="eca-prompt">chorus:~$</span><span class="eca-cmd"> ${cmd}</span>`;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function ecaShowCursor() {
  const log = document.getElementById('pipeline-log');
  const line = document.createElement('div');
  line.className = 'eca-line';
  line.id = 'eca-cursor-line';
  line.innerHTML = `<span class="eca-prompt">chorus:~$</span><span class="eca-cursor"></span>`;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function ecaRemoveCursor() {
  const cl = document.getElementById('eca-cursor-line');
  if (cl) cl.remove();
}

function runPipeline() {
  if (pipelineRunning) return;
  if (!currentProject) return;
  pipelineRunning = true;

  const btnId  = 'pipeline-run-btn';
  const btn    = document.getElementById(btnId);
  btn.disabled = true; btn.textContent = '⏳ En cours...';

  const proj      = currentProject;
  const sbId      = currentSandbox.id;
  const entityId  = proj.entity;
  const workspace = `sandboxes/${sbId}/workspace/${entityId}`;

  const log = document.getElementById('pipeline-log');
  log.innerHTML = '';
  resetEnginePanel();
  const ecaWrap = document.getElementById('eca-wrap');
  ecaWrap.style.display = 'block';
  document.getElementById('eca-title').textContent = `chorus — run.pl — ${sbId}/${entityId}`;
  document.getElementById('pipeline-verdict').style.display = 'none';
  document.getElementById('pipeline-reports').style.display = 'none';
  document.getElementById('pipeline-steps').style.display = 'flex';
  renderPipelineSteps(PIPELINE_STEPS[0].id);

  ecaShowCmd(`perl run.pl --sandbox ${sbId} --entity ${entityId} --project ${proj.id}`);
  ecaShowCursor();

  const url = `${API}/api/sandboxes/${sbId}/entities/${entityId}/projects/${proj.id}/run`;
  let first = true;

  function fail(message) {
    if (first) { ecaRemoveCursor(); first = false; }
    addLog(`❌ ${message}`, 'warn');
    pipelineRunning = false;
    btn.disabled = false; btn.textContent = '↺ Relancer run.pl';
    notifyBrowser('❌ Erreur pipeline', `${proj.name} · ${message}`);
  }

  fetch(url, { method: 'POST' }).then(async r => {
    if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
    const reader  = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const part of parts) {
        const eMatch = part.match(/^event: (\w+)/m);
        const dMatch = part.match(/^data: (.+)/m);
        if (!eMatch || !dMatch) continue;
        const data = JSON.parse(dMatch[1]);
        if (eMatch[1] === 'log') {
          if (first) { ecaRemoveCursor(); first = false; }
          addLog(data.line, data.level === 'warn' ? 'warn' : 'info');
          parseEngineLogLine(data.line);
        } else if (eMatch[1] === 'done') {
          const exitLine = document.createElement('div');
          exitLine.className = 'eca-line eca-exit';
          exitLine.innerHTML = `<span class="eca-prompt">chorus:~$</span><span class="eca-dim"> [Process exited with code </span><span class="eca-ok">0</span><span class="eca-dim">]</span>`;
          log.appendChild(exitLine);
          log.scrollTop = log.scrollHeight;
          renderPipelineSteps(PIPELINE_STEPS[PIPELINE_STEPS.length - 1].id);
          finishPipeline(proj, workspace, btnId, data.reportData, data.reportFile);
        } else if (eMatch[1] === 'error') {
          fail(data.message);
        }
      }
    }
  }).catch(err => fail(err.message));
}

function finishPipeline(proj, workspace, btnId, reportData, reportFile) {
  try {
    _finishPipelineImpl(proj, workspace, btnId, reportData, reportFile);
  } catch (err) {
    console.error('finishPipeline failed — view will not be up to date without reload:', err);
  }
  // Systematic re-fetch from the server, in addition (not as a replacement)
  // to the in-memory patch done in _finishPipelineImpl above —
  // that patch can silently fail if `proj`/`currentProject` no longer exactly
  // matches the live object in PROJECTS[] (e.g. object rebuilt meanwhile
  // by a concurrent refresh), in which case the view would remain frozen
  // until a full F5 despite the report already written to disk (confirmed:
  // run-report-*.json present, but no in-memory structures updated).
  // This fallback is idempotent and cheap (a single GET /api/sandboxes/:sbId)
  // — it fixes the view even if the optimistic patch above could not be applied.
  if (currentSandbox?.id) refreshSandboxReports(currentSandbox.id);
}

function _finishPipelineImpl(proj, workspace, btnId, reportData, reportFile) {
  pipelineRunning = false;
  const btn = document.getElementById(btnId || 'pipeline-run-btn');
  btn.disabled = false;
  btn.textContent = '↺ Relancer run.pl';

  // All steps done
  document.getElementById('pipeline-steps').innerHTML = PIPELINE_STEPS.map(s =>
    `<div class="pipeline-step done"><span class="ps-num">✓</span><span class="ps-label">${s.label}</span></div>`
  ).join('');

  const verdictCode = reportData?.verdict || 'FAILED';
  const isSolved    = verdictCode === 'SOLVED';
  const total       = reportData?.totalFrames || proj.frames || 0;
  const conformes   = reportData?.conformes || 0;
  const nonConf     = reportData?.nonConformes || 0;
  const aConfirmer  = reportData?.aConfirmer || 0;
  const label       = reportFile || `compliance-report-${proj.id}.md`;

  notifyBrowser(
    isSolved ? '✅ Pipeline terminé — SOLVED' : '⚠️ Pipeline terminé — FAILED',
    `${proj.name} · ${conformes}/${total} CONFORMES`
  );

  // Verdict box + post-verdict chorus-check actions
  const verdict = document.getElementById('pipeline-verdict');
  verdict.style.display = 'block';
  verdict.innerHTML = `
    <div class="verdict-box ${isSolved ? 'solved' : 'failed'}">
      <div class="vb-icon">${isSolved ? '✅' : '⚠️'}</div>
      <div style="flex:1;min-width:0">
        <div class="vb-title">${verdictCode}</div>
        <div class="vb-detail">
${conformes} / ${total} exigences CONFORMES · ${nonConf} NON_CONFORME${aConfirmer ? ` · ${aConfirmer} à confirmer` : ''}<br>
Sandbox : ${currentSandbox.name} · Projet : ${proj.name}<br>
Run : ${new Date().toISOString().slice(0,19).replace('T',' ')} UTC
        </div>
      </div>
    </div>
`;

  // Rapport de conformité réel produit par run.pl
  const reportEntry = {
    icon: '📋',
    kind: 'run',
    label,
    desc: `${verdictCode} · ${conformes}/${total} CONFORMES`,
    path: `${workspace}/${proj.id}/${label}`,
    date: reportData?.date || new Date().toISOString().slice(0,10),
    run: 'run.pl',
    _reportData: reportData,
  };
  const liveProj = (PROJECTS[currentSandbox.id]||[]).find(p=>p.id===proj.id);
  if (liveProj) {
    if (!liveProj.reports) liveProj.reports = [];
    liveProj.reports.push(reportEntry);
    liveProj.verdict = verdictCode;
    if (total) liveProj.compliance = Math.round((conformes / total) * 100);
    liveProj.lastRun = reportEntry.date;
    if (total) liveProj.frames = total;
    // currentProject often points to the same object as liveProj, but this
    // is not guaranteed (e.g. object rebuilt elsewhere) — force sync so that
    // renderProjectPage() (called just after) reads the fresh values via
    // currentProject.
    if (currentProject && currentProject.id === liveProj.id) currentProject = liveProj;
  }

  // Refresh all PROJECTS-derived views — without this explicit refresh, the
  // sidebar/dashboard/projects tab and the project page itself would remain
  // frozen on the pre-run data until the next full page reload (F5), with
  // only initFromServer() re-querying them before this fix.
  renderSidebar();
  renderGlobalDashboard();
  if (document.getElementById('page-project')?.classList.contains('active') && currentProject) {
    const ents = (typeof ENTITIES !== 'undefined' ? ENTITIES[currentSandbox.id] : null) || [];
    const ent  = ents.find(e => e.id === currentProject.entity);
    renderProjectPage(currentProject, ent ? ent.label : (currentProject.entity || ''));
  } else {
    renderProjectsTab();
  }

  const wrap = document.getElementById('pipeline-reports');
  wrap.style.display = 'block';
  renderReportsList([reportEntry]);
}

function renderReportsList(reports) {
  // Sort by date desc (most recent first) — applied to the full list
  // (not only the runs displayed below) so that window._lastReports and
  // the indices used by openReportView()/openMdView() remain consistent
  // with the visual order.
  reports = sortReportsByDateDesc(reports);

  // Show only run-reports (.json) — explain/synthese reports are
  // represented by icons on each run row, linked by timestamp.
  const runReports = reports.filter(r => r.kind === 'run');
  const sbId     = currentSandbox?.id;
  const entityId = currentProject?.entity;
  const projId   = currentProject?.id;

  document.getElementById('reports-list').innerHTML = runReports.map((r) => {
    // Compliance score in bold and coloured
    const scoreMatch = r.desc.match(/(\d+)\/(\d+) CONFORMES/);
    const pct = scoreMatch
      ? Math.round(parseInt(scoreMatch[1]) / Math.max(parseInt(scoreMatch[2]), 1) * 100)
      : null;
    const pctColor = pct === null ? 'var(--text-muted)'
                   : pct >= 80   ? 'var(--ok)'
                   : pct >= 50   ? 'var(--warn,#f5a623)'
                   :               'var(--err)';
    const scoreHtml = scoreMatch
      ? `<strong style="color:${pctColor}">${pct}%</strong>&nbsp;<span style="color:var(--text-muted)">(${scoreMatch[1]}/${scoreMatch[2]})</span>`
      : '';
    const verdictStyle = r.desc.startsWith('SOLVED') ? 'color:var(--ok)' : 'color:var(--err)';

    // Index dans le tableau complet (pour openReportView)
    const fullIdx = reports.indexOf(r);

    // 🔍 Analyse — chorus-check-report --explain --summary (sans pipeline)
    const safeProjName = (currentProject?.name || projId || '').replace(/'/g, "\\'");
    const miniIcons = `<button class="btn btn-ghost btn-sm"
         style="padding:2px 8px;font-size:10px;flex-shrink:0;border:1px solid var(--text-muted);opacity:.8"
         title="chorus-check-report --explain --summary (sans pipeline)"
         onclick="lvlTermAnalyseRun('${sbId}','${entityId}','${projId}','${safeProjName}','${r.label}',${r.explain_file ? `'${r.explain_file}'` : 'null'},${r.synthese_file ? `'${r.synthese_file}'` : 'null'})">🔍 Analyse</button>`;

    return `
    <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--bg-surface);border:1px solid var(--border);border-radius:6px">
      <span style="font-size:15px">📋</span>
      <div style="min-width:0;flex:1">
        <div class="mono" style="font-size:12px;color:var(--accent)">${r.label}</div>
        <div style="font-size:11px;margin-top:2px">
          <span style="${verdictStyle};font-weight:600">${r.desc.split('·')[0].trim()}</span>
          ${scoreHtml ? `&nbsp;·&nbsp;${scoreHtml}` : ''}
          ${r.date ? `&nbsp;·&nbsp;<span style="color:var(--text-muted)">${r.date}</span>` : ''}
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:2px">
        ${miniIcons}
        <button class="btn btn-ghost btn-sm" onclick="openReportView(_lastReports[${fullIdx}])">📊 View</button>
      </div>
    </div>`;
  }).join('');

  window._lastReports = reports;
}

/* ─── CHORUS-COMPLETE-REPORT ────────────────────────────── */

async function runCompleteReport(reportIndex, _directReport) {
  if (pipelineRunning) return;
  if (!currentProject || !currentSandbox) return;

  const report = _directReport || (window._lastReports || [])[reportIndex];
  if (!report) return;

  const proj   = currentProject;
  const sbId   = currentSandbox.id;
  const entityId  = proj.entity;
  const workspace = `sandboxes/${sbId}/workspace/${entityId}/reports/${proj.id}`;

  // Show ECA terminal
  document.getElementById('eca-wrap').style.display = 'block';
  const log = document.getElementById('pipeline-log');
  log.innerHTML = '';
  document.getElementById('eca-title').textContent = `chorus-complete-report — ${sbId}/${entityId} / ${proj.id}`;
  ecaShowCmd(`chorus-complete-report ${sbId} ${entityId} ${proj.id} --source ${report.label}`);
  ecaShowCursor();

  const url = `${API}/api/sandboxes/${sbId}/entities/${entityId}/projects/${proj.id}/check`
            + `?action=complete-report&input=${encodeURIComponent(report.label)}`;
  const es  = new EventSource(url);
  let first = true;
  let fullText = '';

  es.addEventListener('log', e => {
    if (first) { ecaRemoveCursor(); first = false; }
    const { line } = JSON.parse(e.data);
    addLog(line, 'info');
  });

  es.addEventListener('chunk', e => {
    const { text } = JSON.parse(e.data);
    fullText += text;
  });

  es.addEventListener('done', e => {
    const { filename } = JSON.parse(e.data);
    es.close();

    const exitLine = document.createElement('div');
    exitLine.className = 'eca-line eca-exit';
    exitLine.innerHTML = `<span class="eca-prompt">chorus:~$</span><span class="eca-dim"> [Process exited with code </span><span class="eca-ok">0</span><span class="eca-dim">]</span>`;
    log.appendChild(exitLine);
    log.scrollTop = log.scrollHeight;

    if (!filename) return;

    const newReport = {
      icon:  '📝',
      kind:  'complete-report',
      label: filename,
      desc:  `Rapport complet · issu de ${report.label}`,
      path:  `${workspace}/${filename}`,
      date:  new Date().toISOString().slice(0,10),
      run:   'chorus-complete-report',
      _sourceExplain: report.label,
      _text: fullText,
    };

    const allReports = [...(window._lastReports || [])];
    // Insert right after the source explain report
    const srcIdx = allReports.indexOf(report);
    if (srcIdx >= 0) allReports.splice(srcIdx + 1, 0, newReport);
    else allReports.push(newReport);
    renderReportsList(allReports);
  });

  es.addEventListener('error', e => {
    es.close();
    let message = 'connexion SSE perdue';
    try { message = JSON.parse(e.data).message; } catch {}
    addLog(`❌ ${message}`, 'warn');
  });
}

/* ─── REPORT VIEW MODAL ─────────────────────────────────── */

let _rvCurrentFilter = 'ALL';
let _rvCurrentReport = null;
let _mdvCtx = null;   // contexte du viewer Markdown (sbId, entityId, projId, filename)

// Element reason/motif — same fallback chain as run.pl (a single generic
// "motif" field, or one of its type_element-specific variants),
// plus English equivalents found on sandboxes with EN corpora
// (e.g. 02-building-en) where Helpers.pm writes "non_conformity_motif"/"reason"
// au lieu de "motif".
// Generic fallback: any motif_* field present on the element (handles new
// domain-specific Helpers — e.g. motif_structure, motif_facade,
// motif_calfeutrement, motif_circulations from sandbox 03 construction bois,
// or any future sandbox — without requiring hardcoded names here).
function elementMotif(e) {
  // 1. Explicit well-known fields (fast path, preserves existing order)
  const explicit = e.motif ?? e.motif_impact ?? e.motif_generation ?? e.motif_affectation
    ?? e.motif_enrolement ?? e.motif_introduction ?? e.motif_utilisation
    ?? e.motif_fin_de_vie ?? e.motif_renouvellement ?? e.motif_recouvrement
    ?? e.archi_motif ?? e.motif_fourniture_code_source
    ?? e.non_conformity_motif ?? e.reason ?? e.non_conformity_reason;
  if (explicit != null) return explicit;
  // 2. Generic fallback: first motif_* field found (domain-agnostic)
  const genericKey = Object.keys(e).find(k => k.startsWith('motif_'));
  if (genericKey) return e[genericKey];
  // 3. generic_motif (Helpers.pm fallback slot)
  if (e.generic_motif != null) return e.generic_motif;
  return '—';
}

// Generic "caveat" splitter — structured slot first (ENG-071), legacy
// regex heuristic as fallback. Some rules across sandboxes (e.g. R06/R07 of
// 08-ANSSI-PG-083-CENTRIC, written before ENG-071) append a trailing clause
// to `motif` that reads like a failure ("RèglePQSécuAsym non satisfaite
// sans hybridation post-quantique déclarée") even though the element's
// verdict stays CONFORME (the clause is a non-blocking recommendation, not
// the reason for the verdict). Displayed as-is, this trailing clause is
// visually indistinguishable from a real non-conformity reason and
// misleads at a glance.
//
// This is a display-only change (no YAML/KB change, no engine semantics
// touched): it first looks for the structured `caveat_motif`/
// `caveat_motif_<aspect>` slot (ENG-071 convention for newly-authored
// rules); if absent, it falls back to detecting a trailing " — ...<negative
// keyword>..." clause on legacy CONFORME motifs and splits it out so it can
// be rendered as a separate, visually distinct "⚠️ réserve" annotation
// instead of being read as part of the compliance justification.
//
// The legacy regex pattern is intentionally generic (no hardcoded
// rule/domain names) so it applies to any current sandbox motif following
// the pre-ENG-071 "<justification> — <RègleX> non satisfaite/non
// respectée/requise ...>" convention.
const CAVEAT_TRAILING_RE = /\s+—\s+([^—]*?(?:non satisfaite|non respect[ée]e?s?|non conforme|requise?)[^—]*)$/i;

function splitMotifCaveat(e, motif, status) {
  // 0. Structured slot takes priority (ENG-071 — chorus-engine-yaml.md
  // § "Convention — caveat_motif pour réserve non bloquante sur CONFORME").
  // Any rule authored after ENG-071 writes this slot directly instead of
  // concatenating the reserve into `motif` — no regex needed in that case.
  const structured = e.caveat_motif ??
    (Object.keys(e).find(k => k.startsWith('caveat_motif_')) &&
     e[Object.keys(e).find(k => k.startsWith('caveat_motif_'))]);
  if (structured != null) return { main: motif, caveat: structured };

  // 1. Legacy fallback heuristic — motifs written before ENG-071 that still
  // concatenate the reserve into the main motif text.
  if (status !== 'CONFORME' || typeof motif !== 'string') return { main: motif, caveat: null };
  const m = motif.match(CAVEAT_TRAILING_RE);
  if (!m) return { main: motif, caveat: null };
  const caveat = m[1].trim();
  const main = motif.slice(0, m.index).trim();
  if (!main) return { main: motif, caveat: null }; // guard: don't empty the whole cell
  return { main, caveat };
}

// Transforms the elements[] of the real run-report-*.json into displayable rows.
// Replaces the former generateMockRows() (100% fictional data, including the
// per-row "confidence" index — which has no equivalent in the real
// Chorus pipeline data).
function rowsFromRunReport(data) {
  return (data.elements || []).map(e => {
    // Verdicts bilingues : certains sandboxes (corpus EN, ex. UK Approved
    // Doc A) produisent des Frames avec verdict YES/NO/UNKNOWN au lieu de
    // CONFORME/NON_CONFORME/UNKNOWN (FR). Both forms must be recognised
    // so that the report-view does not group all English-language
    // elements under "to confirm" by default.
    // Integer verdicts: some multi-agent pipelines (run.pl T5) emit
    // verdict=1 (compliant) / verdict=0 (non-compliant) when verdict_of() returns
    // the value of an integer slot (component_operation_declared, dependency_catalog_ok…)
    // rather than a string (conformite_globale). Both forms must be recognised.
    const CONFORME_VALUES     = ['CONFORME', 'YES', 'SOLVED', 1, true];
    const NON_CONFORME_VALUES = ['NON_CONFORME', 'NO', 'FAILED', 0];
    const status = e.a_confirmer
      ? 'A_CONFIRMER'
      : CONFORME_VALUES.includes(e.verdict)
        ? 'CONFORME'
        : NON_CONFORME_VALUES.includes(e.verdict)
          ? 'NON_CONFORME'
          : e.verdict === '(unprocessed)' ? 'UNPROCESSED' : 'A_CONFIRMER';
          // UNPROCESSED = frame contextuel (ex: type erp, ouvrage) — non évalué structurellement
          // A_CONFIRMER = _a_confirmer:true ou verdict inconnu — incertitude métier réelle
    const chain = Array.isArray(e._rule_trace) && e._rule_trace.length
      ? e._rule_trace.map(t => t.rule_id).join(' → ')
      : '—';
    const { main: motif, caveat } = splitMotifCaveat(e, elementMotif(e), status);
    return {
      ref:          e.id || '?',
      label:        e.type_element || '?',
      status,
      rawVerdict:   e.verdict,
      motif,
      caveat,
      source:       chain,
    };
  });
}

// Optional `ctx` { sbId, sbName, entityId, projId, projName } allows calling
// Ouvre le dernier rapport run du projet courant avec un filtre pré-activé.
// Appelé par les KPI cards "Non conformes" et "À confirmer" du projet.
function pvKpiOpenReport(filter) {
  if (!currentProject) return;
  const runReports = sortReportsByDateDesc(
    (currentProject.reports || []).filter(r => r.kind === 'run')
  );
  if (!runReports.length) return; // aucun run disponible — KPI card affiche "—"
  openReportView(runReports[0], undefined, filter);
}

// this viewer outside of the pipeline modal context (e.g. from the report
// history of a project that is not necessarily currentProject) —
// falls back to currentProject/currentSandbox otherwise.
async function openReportView(reportInfo, ctx, initialFilter = 'ALL') {
  const sbId      = ctx?.sbId      ?? currentSandbox?.id;
  const sbName    = ctx?.sbName    ?? currentSandbox?.name;
  const entityId  = ctx?.entityId  ?? currentProject?.entity;
  const projId    = ctx?.projId    ?? currentProject?.id;
  const projName  = ctx?.projName  ?? currentProject?.name;
  if (!sbId || !entityId || !projId) return;
  _rvCurrentReport = reportInfo;

  document.getElementById('rv-filename').textContent = reportInfo.label || `run-report-${projId}.json`;
  document.getElementById('rv-sandbox').textContent  = sbName || sbId;
  document.getElementById('rv-projet').textContent   = projName || projId;
  document.getElementById('rv-norme').textContent    = SANDBOXES.find(s => s.id === sbId)?.standard || '—';
  document.getElementById('rv-run').textContent      = reportInfo.run || 'run.pl';
  document.getElementById('rv-duration').textContent = '—'; // not tracked by run.pl — never fabricated

  // Store context so footer buttons (Summary/Explain) can use it
  window._rvCtx = { sbId, entityId, projId, projName: projName || projId };
  document.getElementById('report-view-overlay').hidden = false;
  const tbody = document.getElementById('rv-tbody');
  tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">Chargement du rapport réel…</td></tr>`;

  // Real data only: elements from run-report-*.json (verdict, motif,
  // rule chain) — no more simulated values (the per-row "confidence" index
  // of the old view did not exist in real data and was removed, replaced
  // by the actual motif).
  let data = null;
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/entities/${entityId}/projects/${projId}/run-report`);
    if (r.ok) ({ data } = await r.json());
  } catch { /* réseau indisponible — géré ci-dessous */ }

  if (!data) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">Aucun run-report trouvé pour ce projet — lancez <code class="mono">run.pl</code> d'abord.</td></tr>`;
    document.getElementById('rv-verdict-badge').textContent = '—';
    document.getElementById('rv-verdict-badge').className = 'rv-badge';
    document.getElementById('rv-frames').textContent = '—';
    document.getElementById('rv-date').textContent = '—';
    document.getElementById('rv-avg-conf').textContent = '—';
    updateRvFooter([]);
    return;
  }

  const isSolved = !!data.pipeline_solved;
  document.getElementById('rv-verdict-badge').textContent = isSolved ? 'SOLVED' : 'FAILED';
  document.getElementById('rv-verdict-badge').className = `rv-badge ${isSolved ? 'CONFORME' : 'NON_CONFORME'}`;
  document.getElementById('rv-frames').textContent = `${data.n_total ?? '—'} éléments`;
  document.getElementById('rv-date').textContent = (data.generated_at || '').replace('T', ' ').slice(0, 19) || '—';
  const tauxConf = data.n_total ? Math.round((data.n_conforme / data.n_total) * 100) : 0;
  document.getElementById('rv-avg-conf').textContent = `${tauxConf}%`;

  const rows = rowsFromRunReport(data);
  tbody.innerHTML = rows.map(r => `
    <tr data-status="${r.status}">
      <td><code class="mono" style="font-size:11px;color:var(--accent)">${r.ref}</code></td>
      <td style="color:var(--text-primary)">${r.label}${(r.status==='A_CONFIRMER'||r.status==='UNPROCESSED') && r.rawVerdict && r.rawVerdict!=='CONFORME' && r.rawVerdict!=='NON_CONFORME' ? ` <span style="color:var(--text-muted);font-size:10px">(${r.rawVerdict})</span>` : ''}</td>
      <td><span class="rv-badge ${r.status}">${{CONFORME:'CONFORME',NON_CONFORME:'NON CONFORME',A_CONFIRMER:'À confirmer',UNPROCESSED:'Non évalué'}[r.status]||r.status}</span></td>
      <td style="font-size:11px;color:var(--text-secondary);max-width:280px">${r.motif}${r.caveat ? `<br><span style="color:var(--text-muted);font-style:italic" title="Réserve non bloquante — n'affecte pas le verdict CONFORME">⚠️ ${r.caveat}</span>` : ''}</td>
      <td><span style="font-size:10px;color:var(--text-muted);font-family:'JetBrains Mono',monospace">${r.source}</span></td>
    </tr>`
  ).join('') || `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">Aucun élément dans ce rapport.</td></tr>`;

  updateRvFooter(rows);
  filterReport('ALL');
  if (initialFilter !== 'ALL') filterReport(initialFilter);

  // Show "chorus-complete-report" button only for --explain reports —
  // et seulement si ce rapport n'a pas déjà été croisé (chorus-complete-report
  // Phase C4). Sans cette seconde vérification, le bouton "📝 Complete"
  // would remain displayed indefinitely even after a successful cross-check —
  // unlike the simple Markdown viewer (👁️, mdv-cross-area) which already detects
  // the enriched state via the same textual marker (see detectCompleteReportDone()).
  const completeBtn = document.getElementById('rv-complete-btn');
  if (completeBtn) {
    if (reportInfo && reportInfo.kind === 'explain' && reportInfo.label) {
      completeBtn.style.display = '';
      completeBtn.disabled   = false;
      completeBtn.title      = '';
      completeBtn.textContent = '📝 Complete';
      // Contenu texte non chargé par cette vue (seul le run-report JSON
      // structured content is, to populate the table above) — it is
      // fetched separately, best-effort: a network error simply leaves
      // the button active (previous behaviour, non-regressive).
      fetch(`${API}/api/sandboxes/${sbId}/entities/${entityId}/projects/${projId}/reports/${reportInfo.label}`)
        .then(r => r.ok ? r.text() : null)
        .then(text => {
          const status = detectCompleteReportDone(text);
          if (status && _rvCurrentReport === reportInfo) {
            completeBtn.disabled = true;
            if (status.kind === 'nothing') {
              // Zero-target guard — nothing to cross-check, re-running will
              // change nothing (cf. updateMdvCrossArea() for the same badge
              // in the simple Markdown viewer).
              completeBtn.title       = `chorus-complete-report exécuté le ${status.date} — rien à vérifier (aucun élément ❓ incertain)`;
              completeBtn.textContent = `✓ Complété (${status.date})`;
            } else {
              completeBtn.title       = `Déjà croisé avec la source le ${status.date}`;
              completeBtn.textContent = `✓ Complété (${status.date})`;
            }
          }
        })
        .catch(() => { /* best-effort — bouton reste actif en cas d'échec */ });
    } else {
      completeBtn.style.display = 'none';
    }
  }

  updateRvCheckButtons();
}

/**
 * Updates the Summary / Explain buttons in the report-view modal footer.
 * Always in "Generate" mode — old analyses from other runs must not
 * appear here; they are accessible via the history modal.
 * Exception: if the analysis was produced in the CURRENT session (it is
 * in _lastReports with kind summary/explain AND the current run-report is
 * also there), "View" can be offered — it is a fresh analysis of the same run.
 */
function updateRvCheckButtons() {
  const ctx      = window._rvCtx || {};
  const sbId     = ctx.sbId;
  const entityId = ctx.entityId;
  const projId   = ctx.projId;
  if (!sbId || !entityId || !projId) return;

  // Priority 1: fresh same-session analysis (in _lastReports alongside a run-report).
  // Priority 2: linked by timestamp — from explain_file/synthese_file on the run entry
  //             OR derived from the run label (handles minimal reportInfo from history modal).
  // If NONE found for either kind → single "Analyse" button (chorus-check-report mode, ENG-069).
  // ⛔ No cross-slug fallback — only files explicitly linked to this run are valid.
  const sessionReports = window._lastReports || [];
  const hasCurrentRun  = sessionReports.some(r => r.kind === 'run');
  const proj           = (PROJECTS[sbId] || []).find(p => p.id === projId);

  // Resolve the best available report for each kind — strict slug match only
  const resolved = {};
  for (const kind of ['summary', 'explain']) {
    const fresh = hasCurrentRun ? sessionReports.find(r => r.kind === kind) : null;

    // Path A: explain_file/synthese_file already on the reportInfo (full entry)
    const directFile = kind === 'explain'
      ? (_rvCurrentReport?.explain_file  ?? null)
      : (_rvCurrentReport?.synthese_file ?? null);
    let linked = directFile ? { kind, label: directFile } : null;

    // Path B: reportInfo is minimal (only label — e.g. from history modal 👁️).
    // Derive the timestamp and look up the matching run entry in proj.reports,
    // which was populated by initFromServer() with the correct linked files.
    if (!linked && !fresh) {
      const ts = (_rvCurrentReport?.label || '').match(/run-report-(\d{8}-\d{6})\.json/)?.[1];
      if (ts) {
        const matchingRun = (proj?.reports || []).find(r => r.kind === 'run' && (r.label || '').includes(ts));
        const mFile = kind === 'explain' ? matchingRun?.explain_file : matchingRun?.synthese_file;
        if (mFile) linked = { kind, label: mFile };
      }
    }

    resolved[kind] = fresh || linked;  // null → Analyse button
  }

  const analyseBtn  = document.getElementById('rv-analyse-btn');
  const summaryBtn  = document.getElementById('rv-summary-btn');
  const explainBtn  = document.getElementById('rv-explain-btn');

  // ── Cas : au moins un rapport existe → 🔍 Analyse caché, boutons 📋/💡 visibles ──
  if (resolved.summary || resolved.explain) {
    if (analyseBtn) analyseBtn.style.display = 'none';

    for (const kind of ['summary', 'explain']) {
      const btn   = kind === 'summary' ? summaryBtn : explainBtn;
      if (!btn) continue;
      const existing = resolved[kind];
      const fresh    = hasCurrentRun ? sessionReports.find(r => r.kind === kind) : null;

      if (existing) {
        btn.style.display     = '';
        btn.innerHTML         = kind === 'summary' ? '📋 Summary' : '💡 Explain';
        btn.style.borderColor = fresh ? 'var(--success)' : '';
        btn.style.color       = fresh ? 'var(--success)' : '';
        btn.title             = existing.label;
        btn.onclick           = () => openMdView(sbId, entityId, projId, existing.label);
      } else {
        btn.style.display = 'none'; // rapport manquant → généré via Analyse
      }
    }
    return;
  }

  // ── Cas : aucun rapport n'existe → bouton unique 🔍 Analyse ──
  if (summaryBtn)  summaryBtn.style.display  = 'none';
  if (explainBtn)  explainBtn.style.display  = 'none';
  if (analyseBtn) {
    const runReportFile = _rvCurrentReport?.label;
    analyseBtn.style.display = '';
    analyseBtn.innerHTML     = '🔍 Analyse';
    analyseBtn.title         = 'chorus-check-report --explain --summary (sans pipeline)';
    analyseBtn.onclick       = () => {
      const ctx    = window._rvCtx || {};
      const rFile  = runReportFile || '';
      const rPath  = `workspace/${ctx.entityId}/reports/${rFile}`;
      const cmd    = `chorus-check-report ${ctx.sbId} ${rPath} --explain --summary`;
      closeReportView();
      openLevelTerminal('project', { sbId: ctx.sbId, entityId: ctx.entityId,
        projId: ctx.projId, projName: ctx.projName || ctx.projId }, cmd);
    };
  }
}

/**
 * Opens a pre-contextualised ECA terminal to generate ONE report (--summary OR
 * --explain) from the current run-report WITHOUT relaunching the pipeline.
 *
 * ⛔ --summary et --explain ne sont JAMAIS combinés en une seule session :
 * l'agent architect (extended thinking) génère trop de contenu en un tour →
 * timeout Java backend → "Error in input stream". Chaque rapport = une session.
 *
 * @param {string} kind  'summary' | 'explain'
 */
function openAnalyseFromReport(kind = 'summary') {
  const ctx      = window._rvCtx || {};
  const sbId     = ctx.sbId;
  const entityId = ctx.entityId;
  const projId   = ctx.projId;
  const projName = ctx.projName;
  if (!sbId || !entityId || !projId) return;

  const runReportFile = _rvCurrentReport?.label;   // ex: "run-report-20261003-112847.json"
  if (!runReportFile) return;

  const runReportPath = `workspace/${entityId}/reports/${runReportFile}`;

  const cmd = `chorus-check-report ${sbId} ${runReportPath} --${kind}`;

  closeReportView();
  openLevelTerminal('project', { sbId, entityId, projId, projName: projName || projId }, cmd);
}

function closeReportView() {
  document.getElementById('report-view-overlay').hidden = true;
}

// ─── CONTEXTUALISED ECA TERMINAL — run report panel ──────────────────────────
// Opens an ECA terminal pre-contextualised with sandbox / entity / project /
// run-report slug + linked explain/synthese files if available.
function openRvTerminal() {
  const ctx = window._rvCtx || {};
  if (!ctx.sbId) return;

  // Resolve the explain/synthese files linked to THIS run (same logic as updateRvCheckButtons)
  const proj = (PROJECTS[ctx.sbId] || []).find(p => p.id === ctx.projId);
  const slug = (_rvCurrentReport?.label || '').match(/run-report-(\d{8}-\d{6})\.json/)?.[1];
  let explainFile  = _rvCurrentReport?.explain_file  ?? null;
  let syntheseFile = _rvCurrentReport?.synthese_file ?? null;
  if ((!explainFile || !syntheseFile) && slug && proj) {
    const matchRun = (proj.reports || []).find(r => r.kind === 'run' && (r.label || '').includes(slug));
    explainFile  = explainFile  || matchRun?.explain_file  || null;
    syntheseFile = syntheseFile || matchRun?.synthese_file || null;
  }

  openLevelTerminal('report', {
    sbId:        ctx.sbId,
    entityId:    ctx.entityId,
    projId:      ctx.projId,
    projName:    ctx.projName,
    reportFile:  _rvCurrentReport?.label || '',
    explainFile,
    syntheseFile,
  });
}

function runCompleteReportFromModal() {
  // Find index of current report in _lastReports to delegate to runCompleteReport(i)
  const reports = window._lastReports || [];
  const idx = reports.findIndex(r => r === _rvCurrentReport ||
    (r.kind === 'explain' && r.label === (_rvCurrentReport && _rvCurrentReport.label)));
  closeReportView();
  if (idx >= 0) {
    runCompleteReport(idx);
  } else {
    // Report may not be in list yet (e.g. opened from verdict) — run directly
    runCompleteReport(-1, _rvCurrentReport);
  }
}

function filterReport(status) {
  _rvCurrentFilter = status;
  // Update buttons
  const btnMap = { ALL:'rv-f-all', CONFORME:'rv-f-conforme', NON_CONFORME:'rv-f-nonconf', A_CONFIRMER:'rv-f-aconfirm' };
  Object.entries(btnMap).forEach(([s, id]) => {
    const btn = document.getElementById(id);
    if (btn) btn.classList.toggle('active', s === status);
  });
  // Show/hide rows (data-status is the row's true compliance status, never mutated)
  const rows = document.querySelectorAll('#rv-tbody tr[data-status]');
  let visible = 0;
  rows.forEach(tr => {
    const rowStatus = tr.getAttribute('data-status');
    // UNPROCESSED (frame contextuel) est inclus dans le filtre A_CONFIRMER
    // pour rester visible quand l'utilisateur clique "À confirmer",
    // mais affiché avec un badge "Non évalué" distinct.
    const show = status === 'ALL'
      || rowStatus === status
      || (status === 'A_CONFIRMER' && rowStatus === 'UNPROCESSED');
    tr.style.display = show ? '' : 'none';
    if (show) visible++;
  });
  document.getElementById('rv-count').textContent = `${visible} exigence${visible !== 1 ? 's' : ''} affichée${visible !== 1 ? 's' : ''}`;
}

function updateRvFooter(rows) {
  const conf   = rows.filter(r => r.status === 'CONFORME').length;
  const nonc   = rows.filter(r => r.status === 'NON_CONFORME').length;
  const pend   = rows.filter(r => r.status === 'A_CONFIRMER').length;
  const unproc = rows.filter(r => r.status === 'UNPROCESSED').length;
  document.getElementById('rv-footer-stats').textContent =
    `${conf} CONFORME · ${nonc} NON_CONFORME · ${pend} À confirmer`
    + (unproc ? ` · ${unproc} non évalué${unproc > 1 ? 's' : ''} (frame contextuel)` : '')
    + ` · ${rows.length} total`;
}

async function runChorusCheckAction(action) {
  if (pipelineRunning) return;
  if (!currentProject || !currentSandbox) return;

  const proj      = currentProject;
  const sbId      = currentSandbox.id;
  const entityId  = proj.entity;
  const workspace = `sandboxes/${sbId}/workspace/${entityId}/reports/${proj.id}`;

  // Disable both action buttons while running
  const vaBtn = document.getElementById(`va-btn-${action}`);
  if (vaBtn) { vaBtn.disabled = true; vaBtn.style.opacity = '.5'; }

  pipelineRunning = true;
  const log = document.getElementById('pipeline-log');
  log.innerHTML = '';
  document.getElementById('eca-wrap').style.display = 'block';
  document.getElementById('eca-title').textContent = `chorus-check --${action} — ${sbId}/${entityId}`;

  ecaShowCmd(`chorus-check ${sbId} ${entityId} ${proj.id} --${action}`);
  ecaShowCursor();

  const url = `${API}/api/sandboxes/${sbId}/entities/${entityId}/projects/${proj.id}/check?action=${action}`;
  const es  = new EventSource(url);
  let first = true;
  let fullText = '';

  function done() {
    es.close();
    pipelineRunning = false;
    if (vaBtn) { vaBtn.disabled = false; vaBtn.style.opacity = '1'; }
  }

  es.addEventListener('log', e => {
    if (first) { ecaRemoveCursor(); first = false; }
    const { line } = JSON.parse(e.data);
    addLog(line, 'info');
  });

  es.addEventListener('chunk', e => {
    const { text } = JSON.parse(e.data);
    fullText += text;
  });

  es.addEventListener('done', e => {
    const { filename } = JSON.parse(e.data);
    done();

    const exitLine = document.createElement('div');
    exitLine.className = 'eca-line eca-exit';
    exitLine.innerHTML = `<span class="eca-prompt">chorus:~$</span><span class="eca-dim"> [Process exited with code </span><span class="eca-ok">0</span><span class="eca-dim">]</span>`;
    log.appendChild(exitLine);
    log.scrollTop = log.scrollHeight;

    if (vaBtn) {
      vaBtn.style.borderColor = 'var(--success)';
      vaBtn.style.position = 'relative';
      const doneTag = document.createElement('span');
      doneTag.style.cssText = 'position:absolute;top:6px;right:8px;font-size:10px;color:var(--success)';
      doneTag.textContent = '✓ généré';
      vaBtn.appendChild(doneTag);
    }

    const reportEntry = {
      icon: action === 'summary' ? '📋' : '💡',
      kind: action,
      label: filename,
      desc: action === 'summary'
        ? 'Synthèse 1 page — chiffres clés, recommandation (chorus-check --summary)'
        : 'Explications règle par règle — NON_CONFORME (chorus-check --explain)',
      path: `${workspace}/${filename}`,
      date: new Date().toISOString().slice(0,10),
      run: `chorus-check --${action}`,
      _text: fullText,
    };

    // Push to proj.reports[]
    const checkProj = (PROJECTS[sbId]||[]).find(p=>p.id===proj.id);
    if (checkProj) {
      if (!checkProj.reports) checkProj.reports = [];
      checkProj.reports.push(reportEntry);
    }

    const existingReports = window._lastReports ? [...window._lastReports] : [];
    existingReports.push(reportEntry);
    renderReportsList(existingReports);

    // Refresh PROJECTS-derived views — same reason as in
    // finishPipeline(): without this explicit call, the sidebar/dashboard/
    // projects tab would remain frozen on the pre-summary/--explain state
    // until the next F5 (initFromServer()).
    renderSidebar();
    renderGlobalDashboard();
    if (document.getElementById('page-project')?.classList.contains('active') && currentProject) {
      const ents = (typeof ENTITIES !== 'undefined' ? ENTITIES[sbId] : null) || [];
      const ent  = ents.find(e => e.id === currentProject.entity);
      renderProjectPage(currentProject, ent ? ent.label : (currentProject.entity || ''));
    } else {
      renderProjectsTab();
    }

    // Show ECA session trigger after --summary or --explain
    const trigger = document.getElementById('eca-session-trigger');
    if (trigger) trigger.style.display = 'block';
  });

  es.addEventListener('error', e => {
    done();
    let message = 'connexion SSE perdue';
    try { message = JSON.parse(e.data).message; } catch {}
    addLog(`❌ ${message}`, 'warn');
  });
}

// ─── ECA SESSION TRIGGER (pipeline modal, post --summary/--explain) ───
// Delegates to the generic multi-level terminal (openLevelTerminal) so that
// the experience is identical to the 🖥️ sandbox/entity/project/report buttons.
function openEcaSessionForProject() {
  if (!currentProject || !currentSandbox) return;
  openLevelTerminal('project', {
    sbId:     currentSandbox.id,
    entityId: currentProject.entity,
    projId:   currentProject.id,
    projName: currentProject.name,
  });
}

// ─── GENERIC ECA TERMINAL — levels sandbox / entity / project / report ──────
//
// A single interactive terminal, reusable at every navigation level.
// The loaded context (and therefore the responses) varies by level:
//   sandbox  → sandbox overview (entities, projects, standard)
//   entity   → entity projects, path workspace/<entity>/
//   project  → frames + latest project reports (sources/ + reports/)
//   report   → content of the specific selected report
let _lvlTermCtx = null;
// Chronomètre par tâche : taskId → { startedAt: ms, completedAt?: ms }
let _taskTimers  = new Map();

// ─── TASK CENTER (WEB-052) ────────────────────────────────────────────────
// Tracks active / recently completed terminal operations.
// _tasks : Map<id, { id, cmd, startTs, done, waiting, elapsed, _timer, _interval }>
const TaskCenter = (() => {
  const _tasks = new Map();
  const SHOW_DELAY_MS = 10_000; // show item after 10s of operation

  function _render() {
    const list   = document.getElementById('task-center-panel');
    const badge  = document.getElementById('task-center-badge');
    const countEl = document.getElementById('task-center-count');
    if (!list) return;

    const tasks  = [..._tasks.values()];
    const active = tasks.filter(t => !t.done);

    if (badge) {
      badge.hidden = active.length === 0;
      if (countEl) countEl.textContent = active.length === 1 ? '1 tâche' : `${active.length} tâches`;
    }

    if (tasks.length === 0) {
      list.innerHTML = '<div class="tc-empty">Aucune opération en cours</div>';
      return;
    }

    list.innerHTML = tasks.map(t => {
      const dur = t.elapsed != null ? `${t.elapsed}s` : `${Math.round((Date.now() - t.startTs) / 1000)}s`;
      return `
        <div class="task-center-item ${t.waiting ? 'waiting' : t.done ? 'done' : 'running'}"
             data-task-id="${escapeHtml(t.id)}">
          <div class="tc-item-cmd" title="${escapeHtml(t.cmd || '')}">${escapeHtml((t.cmd || '…').slice(0, 60))}</div>
          <div class="task-duration">${dur}</div>
          ${t.waiting ? `<div class="task-waiting-input">⏸ En attente de réponse</div>` : ''}
          ${t.done   ? `<div class="tc-status-done">✅ Terminé</div>` : ''}
        </div>`;
    }).join('');
  }

  function register(id, cmd) {
    if (!id) return;
    _tasks.set(id, {
      id, cmd: cmd || '…', startTs: Date.now(),
      done: false, waiting: false, elapsed: null,
      _timer: null, _interval: null,
    });
    // Show the item after SHOW_DELAY_MS
    const entry = _tasks.get(id);
    entry._timer = setTimeout(() => { if (_tasks.has(id)) _render(); }, SHOW_DELAY_MS);
    // Update duration live every second (once shown)
    entry._interval = setInterval(() => { if (_tasks.has(id) && !_tasks.get(id).done) _render(); }, 1000);
  }

  function complete(id, elapsed) {
    const t = _tasks.get(id);
    if (!t) return;
    clearTimeout(t._timer);
    clearInterval(t._interval);
    t.done = true; t.elapsed = elapsed; t.waiting = false;
    // Update document title for 5s
    const orig = document.title.replace(/^[✅⚠️]\s*/, '');
    document.title = `✅ ${orig}`;
    setTimeout(() => { document.title = orig; }, 5000);
    _render();
    // Remove entry after 15s
    setTimeout(() => { _tasks.delete(id); _render(); }, 15_000);
  }

  function setWaiting(id, question) {
    const t = _tasks.get(id);
    if (!t) return;
    clearTimeout(t._timer); // show immediately
    t.waiting = true; t.question = question || '';
    _render();
  }

  function clearWaiting(id) {
    const t = _tasks.get(id);
    if (!t) return;
    t.waiting = false;
    _render();
  }

  // For testing: bypass the SHOW_DELAY_MS timer and immediately render.
  function forceShow(id) {
    const t = _tasks.get(id);
    if (!t) return;
    clearTimeout(t._timer);
    _render();
  }

  return { register, complete, setWaiting, clearWaiting, forceShow };
})();

function toggleTaskCenter() {
  const panel = document.getElementById('task-center-panel');
  if (!panel) return;
  panel.hidden = !panel.hidden;
}
// ─────────────────────────────────────────────────────────────────────────
let _lvlTermHistory = [];
let _lvlTermStartTs = 0;   // timestamp de début de la requête courante
let _lvlTermHistIdx = -1;
let _lvlTermSessionId = null;
let _lvlTermAbortCtrl = null;  // AbortController de la requête SSE courante
let _lvlTermLastCmd   = null;  // dernière commande exécutée (pour Retry)
let _lvlTermMinimized = false; // true si le terminal est réduit (overlay masqué, stream/session toujours vivants)
// WEB-025d watchdog — filet de sécurité côté client pour le mode interactif
// thesaurus-assistant. Le bug ECA documenté (continuation post-ask_user
// bloquée) est normalement absorbé serveur-side (thesaurus-restart → fermeture
// proactive → relance auto), mais si cette chaîne casse silencieusement
// (edit_file non détecté, Pending non décompté, etc.) plus aucun événement
// SSE n'arrive et l'overlay reste figé indéfiniment. Ce timer détecte
// l'absence d'événement prolongée et affiche un bouton de relance manuelle.
let _lvlTermWatchdogHandle   = null;
const LVL_TERM_WATCHDOG_MS   = 20000; // 20s sans événement → suspect
// Regroupement visuel des sous-agents parallèles (Engine/TODO.org [#J]
// Axe 5, étape 3) — subagentChatId → élément DOM de la section pliable
// correspondante, pour router chaque 'subagent-tool' reçu vers la bonne
// section (plutôt que de les mélanger dans le flux linéaire principal).
// Réinitialisé à chaque ouverture de terminal (openLevelTerminal).
let _lvlTermSubagentSections = new Map();

function levelPromptLabel(ctx) {
  const { level, sbId, entityId, projId, reportFile } = ctx;
  if (level === 'sandbox') return `${sbId} ?>`;
  if (level === 'entity')  return `${sbId}/${entityId} ?>`;
  if (level === 'project') return `${sbId}/${entityId}/${projId} ?>`;
  if (level === 'report')  return `${sbId}/${entityId}/${projId}/${reportFile} ?>`;
  return 'chorus ?>';
}

// ── Lightweight terminal history persistence ────────────────────────────
// Key indexed on the CONTEXT (sandbox/entity/project/report), not on
// _lvlTermSessionId which is regenerated at every opening — this is exactly
// what allows history to be recovered after an accidental close or page refresh.
// ONLY the frozen history of completed exchanges (event:done) is persisted:
// never during active streaming, to avoid any attempt (out of scope here) to
// "resume" an SSE stream already closed server-side on tab close.
const LVL_TERM_HIST_PREFIX  = 'eca-term-hist:';
const LVL_TERM_HIST_MAXCHAR = 60_000; // ~60 Ko bruts conservés par contexte
const LVL_TERM_HIST_TTL_MS  = 7 * 24 * 3600 * 1000; // purge après 7 jours d'inactivité

function lvlTermHistKey(ctx) {
  if (!ctx) return null;
  return LVL_TERM_HIST_PREFIX +
    [ctx.sbId, ctx.level, ctx.entityId || '', ctx.projId || '', ctx.reportFile || ''].join(':');
}

/** Saves the current terminal output state (frozen HTML, excluding the
 * cursor/in-progress input lines) under the context key. Truncates if needed
 * by keeping only the end (the most recent exchanges). */
function lvlTermSaveHistory() {
  const key = lvlTermHistKey(_lvlTermCtx);
  const out = document.getElementById('lvl-term-output');
  if (!key || !out) return;
  let html = out.innerHTML;
  if (html.length > LVL_TERM_HIST_MAXCHAR) {
    html = html.slice(html.length - LVL_TERM_HIST_MAXCHAR);
  }
  try {
    localStorage.setItem(key, JSON.stringify({ html, savedAt: Date.now() }));
  } catch { /* quota localStorage dépassé — best-effort, pas bloquant */ }
}

/** Restores (if present and not expired) the previous history for this
 * context, inserted just after the welcome message. Returns true if
 * restoration took place (to visually inform the user). */
function lvlTermRestoreHistory(ctx) {
  const key = lvlTermHistKey(ctx);
  if (!key) return false;
  let raw;
  try { raw = localStorage.getItem(key); } catch { return false; }
  if (!raw) return false;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { localStorage.removeItem(key); return false; }
  if (!parsed || !parsed.html || (Date.now() - (parsed.savedAt || 0)) > LVL_TERM_HIST_TTL_MS) {
    localStorage.removeItem(key);
    return false;
  }
  const out = document.getElementById('lvl-term-output');
  if (!out) return false;
  const sep = document.createElement('div');
  sep.className = 'lvl-term-restore-sep';
  sep.textContent = `━━━ Historique restauré (dernière activité ${new Date(parsed.savedAt).toLocaleString('fr-FR')}) ━━━`;
  out.appendChild(sep);
  const wrap = document.createElement('div');
  wrap.innerHTML = parsed.html;
  out.appendChild(wrap);
  out.scrollTop = out.scrollHeight;
  return true;
}

/** Purges the persisted history for a given context (called on
 * explicit terminal close by the user). */
function lvlTermClearHistory(ctx) {
  const key = lvlTermHistKey(ctx);
  if (key) { try { localStorage.removeItem(key); } catch {} }
}

/** Handler du bouton 🗑 — efface l'historique persisté ET l'affichage
 * courant du contexte actif, après confirmation (action non réversible). */
async function lvlTermClearHistoryConfirm() {
  if (!_lvlTermCtx) return;
  if (!await confirmDialog({ title: 'Effacer définitivement l\'historique sauvegardé ?', destructive: true })) return;
  lvlTermClearHistory(_lvlTermCtx);
  const out = document.getElementById('lvl-term-output');
  document.querySelectorAll('.lvl-term-restore-sep').forEach(el => {
    // Removes the restore separator and everything it introduced
    let next = el.nextElementSibling;
    el.remove();
    if (next) next.remove();
  });
}

function lvlTermSameCtx(a, b) {
  if (!a || !b) return false;
  return a.level === b.level && a.sbId === b.sbId && (a.entityId||null) === (b.entityId||null)
    && (a.projId||null) === (b.projId||null) && (a.reportFile||null) === (b.reportFile||null);
}

// ── Taille de police du terminal ECA (réglable à chaud, persistée) ───────
// Scope strict : uniquement .lvl-term-panel (cf. CSS data-fontsize), aucun
// impact sur le reste de la webapp. Persisté dans localStorage pour que la
// préférence survive aux réouvertures/rechargements.
const LVL_TERM_FONTSIZES = ['xxs3', 'xxs2', 'xxs', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl'];
const LVL_TERM_FONTSIZE_PCT = { xxs3: 50, xxs2: 60, xxs: 70, xs: 85, sm: 92, md: 100, lg: 115, xl: 130, xxl: 145 };
const LVL_TERM_FONTSIZE_KEY = 'eca-lvlterm-fontsize';
const LVL_TERM_FONTSIZE_DEFAULT_IDX = LVL_TERM_FONTSIZES.indexOf('md');

function lvlTermApplyFontSize(size) {
  const panel = document.querySelector('.lvl-term-panel');
  if (panel) panel.dataset.fontsize = size;
  const pct = document.getElementById('lvl-term-fontsize-pct');
  if (pct) pct.textContent = `${LVL_TERM_FONTSIZE_PCT[size] ?? 100}%`;
}

function lvlTermAdjustFontSize(delta) {
  const current = localStorage.getItem(LVL_TERM_FONTSIZE_KEY) || 'md';
  let idx = LVL_TERM_FONTSIZES.indexOf(current);
  if (idx < 0) idx = LVL_TERM_FONTSIZE_DEFAULT_IDX;
  if (delta === 0) {
    idx = LVL_TERM_FONTSIZE_DEFAULT_IDX; // Ctrl+0 → reset
  } else {
    idx = Math.max(0, Math.min(LVL_TERM_FONTSIZES.length - 1, idx + delta));
  }
  const next = LVL_TERM_FONTSIZES[idx];
  localStorage.setItem(LVL_TERM_FONTSIZE_KEY, next);
  lvlTermApplyFontSize(next);
  // Conserver le scroll en bas si on était déjà en bas (évite un "saut" de
  // lecture quand le zoom change la hauteur du contenu).
  const out = document.getElementById('lvl-term-output');
  if (out) out.scrollTop = out.scrollHeight;
}

/** Copie l'intégralité du log de la session (zone de sortie + réponse ECA
 * si visible) au format texte brut, pour partage externe (ticket, MR, etc.). */
function lvlTermCopyFullLog() {
  const out = document.getElementById('lvl-term-output');
  const replyZone = document.getElementById('lvl-term-reply-zone');
  const reply = document.getElementById('lvl-term-reply');
  if (!out) return;
  let text = (out.innerText || out.textContent || '').trim();
  if (replyZone && !replyZone.hidden && reply) {
    const replyText = (reply.innerText || reply.textContent || '').trim();
    if (replyText) text += '\n\n--- Réponse ECA ---\n\n' + replyText;
  }
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.querySelector('.eca-session-titlebar button[onclick="lvlTermCopyFullLog()"]');
    if (btn) { const orig = btn.textContent; btn.textContent = '✅'; setTimeout(() => { btn.textContent = orig; }, 1200); }
  }).catch(() => {});
}

/** Exporte la session complète (log + réponse ECA) en Markdown, téléchargé
 * comme fichier .md — utile pour une démonstration ou un partage externe
 * de session ECA (contrairement à lvlTermCopyFullLog, qui copie en brut
 * dans le presse-papier, ceci produit un fichier horodaté téléchargeable). */
function lvlTermExportSession() {
  const out = document.getElementById('lvl-term-output');
  const replyZone = document.getElementById('lvl-term-reply-zone');
  const reply = document.getElementById('lvl-term-reply');
  if (!out) return;
  const ctxLabel = _lvlTermCtx ? levelPromptLabel(_lvlTermCtx).replace(' ?>', '') : 'session';
  const now = new Date();
  const ts = now.toISOString().slice(0, 19).replace(/[T:]/g, '-');
  let md = `# Session ECA — ${ctxLabel}\n\n_Exportée le ${now.toLocaleString('fr-FR')}_\n\n## Log\n\n\`\`\`\n`;
  md += (out.innerText || out.textContent || '').trim();
  md += '\n```\n';
  if (replyZone && !replyZone.hidden && reply) {
    const replyText = (reply.innerText || reply.textContent || '').trim();
    if (replyText) md += `\n## Dernière réponse ECA\n\n${replyText}\n`;
  }
  const blob = new Blob([md], { type: 'text/markdown' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url;
  a.download = `eca-session-${ctxLabel.replace(/[^a-zA-Z0-9_-]+/g, '_')}-${ts}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  const btn = document.querySelector('.eca-session-titlebar button[onclick="lvlTermExportSession()"]');
  if (btn) { const orig = btn.textContent; btn.textContent = '✅'; setTimeout(() => { btn.textContent = orig; }, 1200); }
}

// ── Bouton flottant "Aller en bas" ────────────────────────────────────────
// Affiché quand l'utilisateur a scrollé au-dessus du bas de la zone de
// sortie (ex. pour relire un passage pendant qu'un stream est actif) —
// masqué automatiquement dès qu'on est de nouveau en bas.
function lvlTermScrollToBottom() {
  const out = document.getElementById('lvl-term-output');
  if (out) out.scrollTop = out.scrollHeight;
  const btn = document.getElementById('lvl-term-scrollbottom-btn');
  if (btn) btn.hidden = true;
}

function lvlTermCheckScrollToBottom() {
  const out = document.getElementById('lvl-term-output');
  const btn = document.getElementById('lvl-term-scrollbottom-btn');
  if (!out || !btn) return;
  const distanceFromBottom = out.scrollHeight - out.scrollTop - out.clientHeight;
  btn.hidden = distanceFromBottom < 60;
}

// ── Recherche dans le log (Ctrl+F scopé à #lvl-term-output) ──────────────
let _lvlTermSearchMatches = [];
let _lvlTermSearchIdx = -1;

function lvlTermSearchOpen() {
  const bar = document.getElementById('lvl-term-search-bar');
  const input = document.getElementById('lvl-term-search-input');
  if (!bar || !input) return;
  bar.hidden = false;
  input.focus();
  input.select();
}

function lvlTermSearchClose() {
  const bar = document.getElementById('lvl-term-search-bar');
  const input = document.getElementById('lvl-term-search-input');
  if (bar) bar.hidden = true;
  if (input) input.value = '';
  lvlTermSearchClearHighlights();
  _lvlTermSearchMatches = [];
  _lvlTermSearchIdx = -1;
  const count = document.getElementById('lvl-term-search-count');
  if (count) count.textContent = '0/0';
}

function lvlTermSearchClearHighlights() {
  const out = document.getElementById('lvl-term-output');
  if (!out) return;
  out.querySelectorAll('mark.lvl-term-search-hit').forEach(m => {
    const parent = m.parentNode;
    parent.replaceChild(document.createTextNode(m.textContent), m);
    parent.normalize();
  });
}

function lvlTermSearchInput() {
  const input = document.getElementById('lvl-term-search-input');
  const out   = document.getElementById('lvl-term-output');
  const count = document.getElementById('lvl-term-search-count');
  if (!input || !out || !count) return;
  lvlTermSearchClearHighlights();
  _lvlTermSearchMatches = [];
  _lvlTermSearchIdx = -1;
  const term = input.value.trim();
  if (!term) { count.textContent = '0/0'; return; }
  const termLower = term.toLowerCase();

  // Parcourt les text nodes de la zone de sortie et surligne chaque
  // occurrence (insensible à la casse) avec <mark class="lvl-term-search-hit">.
  const walker = document.createTreeWalker(out, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement && n.parentElement.closest('script,style'))
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const textNodes = [];
  let n;
  while ((n = walker.nextNode())) textNodes.push(n);

  textNodes.forEach(node => {
    const text = node.textContent;
    const lower = text.toLowerCase();
    if (!lower.includes(termLower)) return;
    const frag = document.createDocumentFragment();
    let last = 0;
    let idx;
    while ((idx = lower.indexOf(termLower, last)) !== -1) {
      if (idx > last) frag.appendChild(document.createTextNode(text.slice(last, idx)));
      const mark = document.createElement('mark');
      mark.className = 'lvl-term-search-hit';
      mark.textContent = text.slice(idx, idx + term.length);
      frag.appendChild(mark);
      _lvlTermSearchMatches.push(mark);
      last = idx + term.length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  });

  count.textContent = `${_lvlTermSearchMatches.length ? 1 : 0}/${_lvlTermSearchMatches.length}`;
  if (_lvlTermSearchMatches.length) {
    _lvlTermSearchIdx = 0;
    lvlTermSearchFocusCurrent();
  }
}

function lvlTermSearchFocusCurrent() {
  const count = document.getElementById('lvl-term-search-count');
  _lvlTermSearchMatches.forEach(m => m.classList.remove('lvl-term-search-hit-active'));
  if (_lvlTermSearchIdx < 0 || _lvlTermSearchIdx >= _lvlTermSearchMatches.length) return;
  const el = _lvlTermSearchMatches[_lvlTermSearchIdx];
  el.classList.add('lvl-term-search-hit-active');
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (count) count.textContent = `${_lvlTermSearchIdx + 1}/${_lvlTermSearchMatches.length}`;
}

function lvlTermSearchNav(delta) {
  if (!_lvlTermSearchMatches.length) return;
  _lvlTermSearchIdx = (_lvlTermSearchIdx + delta + _lvlTermSearchMatches.length) % _lvlTermSearchMatches.length;
  lvlTermSearchFocusCurrent();
}

function lvlTermSearchKeydown(e) {
  if (e.key === 'Escape') { e.preventDefault(); lvlTermSearchClose(); document.getElementById('lvl-term-input')?.focus(); return; }
  if (e.key === 'Enter') { e.preventDefault(); lvlTermSearchNav(e.shiftKey ? -1 : 1); return; }
}

function openLevelTerminal(level, ctx, autoCmd = null) {
  const requestedCtx = { level, ...ctx };

  // Re-opening a minimised terminal on EXACTLY the same context: do not
  // reinitialise anything (session/stream in progress, output already shown) —
  // simply show the overlay again as-is, restored identically.
  // ⚠️ Guard: skip this restoration path entirely when a fresh `autoCmd` is
  // provided (e.g. "Confirmer → Feed" / "Pipeline Feed" buttons) — otherwise
  // a minimised terminal from a PREVIOUS click (possibly on a stale/older
  // prompt — server restarted, --max-passes/next_action context changed
  // since) gets silently restored as-is and the new autoCmd is never sent.
  // lvlTermSameCtx() does not distinguish ctx.kind ('pipeline-feed' vs a
  // plain consultation terminal), so without this guard any repeat click
  // on a "launch with fresh context" button while a same-context terminal
  // is minimised would replay the old session instead of starting anew.
  if (!autoCmd && _lvlTermMinimized && lvlTermSameCtx(_lvlTermCtx, requestedCtx)) {
    hideMinimizedTerminalIndicator();
    _lvlTermMinimized = false;
    document.getElementById('level-terminal-overlay').hidden = false;
    const out = document.getElementById('lvl-term-output');
    if (out) out.scrollTop = out.scrollHeight;
    const input = document.getElementById('lvl-term-input');
    if (input && !input.disabled) input.focus();
    return;
  }

  // Another minimised terminal was active: close it cleanly (stop +
  // ECA chat deletion) before opening a new one — never more than one
  // terminal/session alive in the background at a time.
  if (_lvlTermMinimized) {
    hideMinimizedTerminalIndicator();
    levelTerminalStop();
    if (_lvlTermCtx && _lvlTermCtx.sbId && _lvlTermSessionId) {
      fetch(`${API}/api/sandboxes/${_lvlTermCtx.sbId}/terminal`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: _lvlTermSessionId }),
      }).catch(() => {});
    }
    _lvlTermMinimized = false;
  }

  _lvlTermCtx = requestedCtx;
  _lvlTermHistory = [];
  _lvlTermHistIdx = -1;
  // A single ECA chat per terminal opening — preserves history between
  // turns (cf. server.js § ROUTE 5bis /terminal, chatId = `term-${sessionId}`).
  _lvlTermSessionId = 'lvlterm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  _lvlTermSubagentSections = new Map();
  _taskTimers = new Map(); // reset chronomètres à chaque nouvelle session
  lvlTermSearchClose();

  const overlay = document.getElementById('level-terminal-overlay');
  const out     = document.getElementById('lvl-term-output');
  const badge   = document.getElementById('lvl-term-badge');

  badge.textContent = level;
  document.getElementById('lvl-term-title').textContent =
    `ECA — ${levelPromptLabel(_lvlTermCtx).replace(' ?>','')} — session interactive`;
  document.getElementById('lvl-term-prompt').textContent = levelPromptLabel(_lvlTermCtx);
  // Nouvelle session = pas encore de skill chargé — masquer le bandeau
  // persisté d'une éventuelle session précédente (Engine/TODO.org [#J] Axe 3).
  const skillBanner = document.getElementById('lvl-term-skill-banner');
  if (skillBanner) skillBanner.hidden = true;
  // Idem pour le panneau de tâches (Engine/TODO.org [#J] Axe 4).
  const taskboardPanel = document.getElementById('lvl-term-taskboard');
  if (taskboardPanel) taskboardPanel.hidden = true;
  // Réinitialiser zone 3 + resizers à chaque nouvelle session
  const replyZone = document.getElementById('lvl-term-reply-zone');
  const replyContent = document.getElementById('lvl-term-reply');
  if (replyZone)    {
    replyZone.hidden = true;
    // Réinitialiser uniquement les propriétés que le resizer peut avoir modifiées.
    // NE PAS faire style.cssText='' : cela effacerait display:flex/flex-direction/etc.
    // qui sont désormais dans la CSS class #lvl-term-reply-zone (scrollabilité).
    replyZone.style.height    = '200px';
    replyZone.style.minHeight = '';
    replyZone.style.maxHeight = '';
    replyZone.style.flex      = '';
  }
  if (replyContent) { replyContent.innerHTML = ''; }
  const rr = document.getElementById('lvl-term-resizer-reply');
  const rt = document.getElementById('lvl-term-resizer-task');
  if (rr) { rr.hidden = true; rr._resizerInited = false; }
  if (rt) { rt.hidden = true; rt._resizerInited = false; }

  out.innerHTML = '';
  overlay.hidden = false;
  lvlTermApplyFontSize(localStorage.getItem(LVL_TERM_FONTSIZE_KEY) || 'md');
  const scrollBtn = document.getElementById('lvl-term-scrollbottom-btn');
  if (scrollBtn) scrollBtn.hidden = true;

  const welcome = [];
  if (level === 'sandbox') {
    const sb = SANDBOXES.find(s => s.id === ctx.sbId);
    const entities = ENTITIES[ctx.sbId] || [];
    welcome.push(
      { cls:'dim',  text: `━━━ ECA session — sandbox ${ctx.sbId} ━━━` },
      { cls:'info', text: `[ECA] Contexte chargé : ${sb ? sb.standard : '?'} · ${entities.length} entity(ies)` },
      { cls:'dim',  text: `Exemples : "liste les entities" · "chorus-check --all" · "résumé du sandbox"` },
    );
  } else if (level === 'entity') {
    const projs = (PROJECTS[ctx.sbId] || []).filter(p => p.entity === ctx.entityId);
    welcome.push(
      { cls:'dim',  text: `━━━ ECA session — entity ${ctx.entityId} (${ctx.sbId}) ━━━` },
      { cls:'info', text: `[ECA] Contexte chargé : workspace/${ctx.entityId}/ · ${projs.length} projet(s)` },
      { cls:'dim',  text: `Exemples : "liste les projets" · "quel est le taux de conformité moyen ?"` },
    );
  } else if (level === 'project') {
    const proj = (PROJECTS[ctx.sbId] || []).find(p => p.id === ctx.projId);
    welcome.push(
      { cls:'dim',  text: `━━━ ECA session — ${ctx.sbId}/${ctx.entityId}/${ctx.projId} ━━━` },
      { cls:'info', text: `[ECA] Contexte chargé : workspace/${ctx.entityId}/${ctx.projId}.json · ${proj ? proj.frames : 0} frames · workspace/${ctx.entityId}/reports/` },
      { cls:'dim',  text: `Exemples : "liste les NON_CONFORMES" · "chorus-check --explain" · "Pourquoi R07 ?"` },
    );
  } else if (level === 'report') {
    const proj = (PROJECTS[ctx.sbId] || []).find(p => p.id === ctx.projId);
    const slug = (ctx.reportFile || '').match(/run-report-(\d{8}-\d{6})\.json/)?.[1] || '?';
    const hasSynthese = !!ctx.syntheseFile;
    const hasExplain  = !!ctx.explainFile;
    welcome.push(
      { cls:'dim',  text: `━━━ ECA session — run-report ${slug} ━━━` },
      { cls:'info', text: `[ECA] Sandbox  : ${ctx.sbId}` },
      { cls:'info', text: `[ECA] Entity   : workspace/${ctx.entityId}/` },
      { cls:'info', text: `[ECA] Projet   : ${ctx.projId}.json  (${proj ? proj.frames : '?'} éléments)` },
      { cls:'info', text: `[ECA] Run      : workspace/${ctx.entityId}/reports/${ctx.reportFile}` },
      { cls: hasSynthese ? 'ok'  : 'warn', text: `[ECA] Synthèse : ${hasSynthese ? ctx.syntheseFile : '⚠ absent — lancer chorus-check --summary'}` },
      { cls: hasExplain  ? 'ok'  : 'warn', text: `[ECA] Explain  : ${hasExplain  ? ctx.explainFile  : '⚠ absent — lancer chorus-check --explain'}` },
      { cls:'dim',  text: `Exemples : "chorus-complete-report ${ctx.sbId} ${ctx.entityId} --slug ${slug}" · "explique les NON_CONFORMES" · "quels artefacts pipeline ?"` },
    );
  }

  let t = 0;
  welcome.forEach(({ cls, text }) => {
    setTimeout(() => lvlTermAppend(text, cls), t);
    t += 180;
  });
  setTimeout(() => {
    // Historique NON restauré automatiquement à l'ouverture : chaque
    // ouverture de terminal doit démarrer sur une session propre, sans
    // texte/buffer de l'ancienne session pour ce contexte (cf. demande
    // utilisateur — la restauration silencieuse de localStorage faisait
    // réapparaître l'historique de la session précédente). La fonction
    // lvlTermRestoreHistory() et le mécanisme de persistance restent en
    // place (bouton 🗑 lvlTermClearHistoryConfirm, lvlTermSaveHistory)
    // pour une réactivation future explicite si besoin, mais ne sont
    // plus invoqués automatiquement ici.
    const input = document.getElementById('lvl-term-input');
    if (input) input.focus();
    // Auto-execute command if provided (chorus-check --summary/--explain)
    if (autoCmd) {
      setTimeout(() => {
        if (input) { input.value = autoCmd; }
        levelTerminalExec(autoCmd);
        if (input) { input.value = ''; }
      }, 400);
    }
  }, t + 100);
}

// ─── CHORUS-CHECK TERMINAL ────────────────────────────────────
// Opens the ECA terminal at 'project' level and automatically runs
// chorus-check --summary or --explain on the existing compliance report.
// The ECA skill receives the report path — it does not relaunch run.pl.
function openChorusCheckTerminal(action) {
  if (!currentProject || !currentSandbox) return;
  const proj     = currentProject;
  const sbId     = currentSandbox.id;
  const entityId = proj.entity;

  // Find the existing compliance report (produced by run.pl)
  const reports   = window._lastReports || [];
  const runReport = reports.find(r => r.kind === 'run' || (r.run || '').startsWith('run.pl'));
  const reportFile = runReport ? runReport.label : null;

  // Command sent to ECA: explicitly indicate the existing report
  // so that chorus-check does not relaunch run.pl
  const cmd = reportFile
    ? `chorus-check ${sbId} ${proj.id} --${action}\n`
      + `⚠ Le rapport de conformité a déjà été généré : workspace/${entityId}/reports/${reportFile}\n`
      + `Utilise ce rapport existant — ne relance pas run.pl.`
    : `chorus-check ${sbId} ${proj.id} --${action}`;

  openLevelTerminal('project', {
    sbId,
    entityId,
    projId:   proj.id,
    projName: proj.name,
  }, cmd);
}

async function closeLevelTerminal() {
  if (_lvlTermAbortCtrl) {
    if (!await confirmDialog({
      title: 'Session ECA en cours dans ce terminal.',
      consequence: 'Fermer ce panneau interrompt la génération et perd l\'historique.\nPour laisser le traitement continuer, utilisez plutôt « ➖ Réduire ».',
      destructive: true,
    })) return;
    // Interrupt the ongoing stream before deleting the chat, otherwise the
    // generation would keep writing to a chat that has just been deleted
    // server-side (same sequence as levelTerminalStop()).
    levelTerminalStop();
  }
  // Definitively close the ECA chat for this session — without this call,
  // the chat would remain open indefinitely on the eca-server (observed in
  // practice: chats in "idle"/"running" status never cleaned up), despite the
  // panel being closed on the UI side. Best-effort: panel close is never
  // blocked by this call (fire-and-forget).
  if (_lvlTermCtx && _lvlTermCtx.sbId && _lvlTermSessionId) {
    fetch(`${API}/api/sandboxes/${_lvlTermCtx.sbId}/terminal`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: _lvlTermSessionId }),
    }).catch(() => {});
  }
  document.getElementById('level-terminal-overlay').hidden = true;
  _lvlTermCtx = null;
  _lvlTermSessionId = null;
  _lvlTermMinimized = false;
  hideMinimizedTerminalIndicator();
}

/** Minimises the terminal without interrupting anything: simply hides the
 * overlay; the ongoing SSE fetch (if any) continues receiving chunks and
 * feeding the background history (the browser keeps the HTTP stream open
 * as long as the tab is loaded — unlike a close which cancels the stream
 * and deletes the ECA chat server-side). Displays a floating indicator
 * allowing the terminal to be reopened identically via
 * openLevelTerminal() on the same context (cf. lvlTermSameCtx). */
function minimizeLevelTerminal() {
  if (!_lvlTermCtx) return;
  _lvlTermMinimized = true;
  document.getElementById('level-terminal-overlay').hidden = true;
  showMinimizedTerminalIndicator();
}

function showMinimizedTerminalIndicator() {
  let el = document.getElementById('lvl-term-minimized-indicator');
  if (!el) {
    el = document.createElement('div');
    el.id = 'lvl-term-minimized-indicator';
    el.style.cssText =
      'position:fixed;bottom:18px;right:18px;z-index:850;display:flex;align-items:center;gap:8px;' +
      'background:var(--bg-surface,#161B22);border:1px solid var(--accent,#3B82F6);border-radius:24px;' +
      'padding:8px 14px 8px 12px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.4);' +
      'font-family:\'JetBrains Mono\',monospace;font-size:12px;color:var(--text-primary,#E6EDF3)';
    el.onclick = () => {
      if (_lvlTermCtx) openLevelTerminal(_lvlTermCtx.level, _lvlTermCtx);
    };
    document.body.appendChild(el);
  }
  const label = _lvlTermCtx ? levelPromptLabel(_lvlTermCtx).replace(' ?>', '') : '?';
  const busy = !!_lvlTermAbortCtrl;
  el.innerHTML =
    `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${busy ? '#F5A623' : '#10B981'};${busy ? 'animation:lvlTermPulse 1.2s infinite' : ''}"></span>` +
    `<span>🖥️ ECA — ${escapeHtml(label)}</span>` +
    `<span style="color:var(--text-muted,#8B949E)">${busy ? '· en cours…' : '· réduit'}</span>`;
  el.hidden = false;
}

function hideMinimizedTerminalIndicator() {
  const el = document.getElementById('lvl-term-minimized-indicator');
  if (el) el.hidden = true;
}

function levelTerminalStop() {
  // 1. Annuler le fetch SSE côté navigateur
  if (_lvlTermAbortCtrl) { _lvlTermAbortCtrl.abort(); _lvlTermAbortCtrl = null; }
  // 2. Signal the server to stop the ECA subReq — sessionId required for
  // the server to find the correct activeTerminals entry (indexed by
  // session, not by sandbox, since the ECA chat isolation fix —
  // see server.js § ROUTE 5bis/5quater).
  if (_lvlTermCtx && _lvlTermCtx.sbId && _lvlTermSessionId) {
    fetch(`${API}/api/sandboxes/${_lvlTermCtx.sbId}/terminal/stop`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: _lvlTermSessionId }),
    }).catch(() => {});
  }
  _lvlTermClearWatchdog();
}

// ── WEB-025d watchdog (filet de sécurité, mode interactif thesaurus) ──────
// Voir déclaration de _lvlTermWatchdogHandle/LVL_TERM_WATCHDOG_MS plus haut.
// Armé uniquement pour ctx.kind === 'thesaurus-assistant' (jamais pour
// '-auto', ni pour les autres kinds — ces derniers peuvent légitimement
// rester silencieux longtemps, ex: chorus-feed/chorus-check). Réarmé à
// chaque événement SSE reçu (voir appel _lvlTermArmWatchdog() en tête de
// boucle de lecture) — ne se déclenche donc que sur un silence réel.
function _lvlTermClearWatchdog() {
  if (_lvlTermWatchdogHandle) { clearTimeout(_lvlTermWatchdogHandle); _lvlTermWatchdogHandle = null; }
  const w = document.getElementById('lvl-term-watchdog-line');
  if (w) w.remove();
}

function _lvlTermArmWatchdog(ctx) {
  _lvlTermClearWatchdog();
  if (ctx?.kind !== 'thesaurus-assistant') return; // mode interactif uniquement
  _lvlTermWatchdogHandle = setTimeout(() => {
    _lvlTermWatchdogHandle = null;
    const out = document.getElementById('lvl-term-output');
    if (!out || document.getElementById('lvl-term-watchdog-line')) return;
    const line = document.createElement('div');
    line.id = 'lvl-term-watchdog-line';
    line.className = 'eca-session-line warn';
    line.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap';
    line.innerHTML =
      `<span>⚠️ Aucune réponse depuis ${Math.round(LVL_TERM_WATCHDOG_MS / 1000)}s — ` +
      `session probablement bloquée (bug ECA connu, WEB-025d). ` +
      `Le mode 🤖 autonome n'est pas affecté par ce bug.</span>`;
    const relaunchBtn = document.createElement('button');
    relaunchBtn.className = 'lvl-term-retry-btn';
    relaunchBtn.textContent = '🔁 Relancer manuellement';
    relaunchBtn.onclick = () => {
      relaunchBtn.disabled = true;
      relaunchBtn.textContent = '🔁 Relance…';
      levelTerminalStop();
      if (ctx.sbId && _lvlTermSessionId) {
        fetch(`${API}/api/sandboxes/${ctx.sbId}/terminal`, {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: _lvlTermSessionId }),
        }).catch(() => {}).finally(() => {
          line.remove();
          setTimeout(() => startThesaurusAssistant(true), 400);
        });
      } else {
        line.remove();
        setTimeout(() => startThesaurusAssistant(true), 400);
      }
    };
    line.appendChild(relaunchBtn);
    out.appendChild(line);
    out.scrollTop = out.scrollHeight;
  }, LVL_TERM_WATCHDOG_MS);
}

// ─── DOM RING BUFFER — cap on the number of live displayed nodes ──────────
// A heavy session (chorus-feed, chorus-create-project --batch…) can produce
// hundreds of tool-calls. Without a limit, the DOM of #lvl-term-output would
// grow indefinitely during the active session (distinct from the persisted
// history cap LVL_TERM_HIST_MAXCHAR, which only applies to localStorage
// saving once the exchange is frozen). The oldest DOM nodes beyond
// LVL_TERM_MAX_LINES are therefore pruned — the ECA agent and the sandbox
// are never affected, only the live display is trimmed.
const LVL_TERM_MAX_LINES = 2000;

function lvlTermPruneOldLines() {
  const out = document.getElementById('lvl-term-output');
  if (!out) return;
  const excess = out.children.length - LVL_TERM_MAX_LINES;
  if (excess <= 0) return;
  // Insère (une seule fois, de façon idempotente) un marqueur juste avant
  // la coupe pour signaler visuellement la troncature, puis retire les
  // nœuds les plus anciens en tête du buffer.
  let marker = out.querySelector('.eca-term-pruned-marker');
  if (!marker) {
    marker = document.createElement('div');
    marker.className = 'eca-session-line dim eca-term-pruned-marker';
    marker.textContent = `… lignes plus anciennes retirées de l'affichage (limite ${LVL_TERM_MAX_LINES} lignes — l'historique complet reste disponible côté sandbox) …`;
    out.insertBefore(marker, out.firstChild);
  }
  // Removes from the beginning, skipping the marker itself.
  let removed = 0;
  let node = out.firstChild;
  while (node && removed < excess) {
    const next = node.nextSibling;
    if (node !== marker) { out.removeChild(node); removed++; }
    node = next;
  }
}

function lvlTermAppend(text, cls = 'resp') {
  // Zone 3 (Réponse ECA) : chunks de réponse texte uniquement
  if (cls === 'resp') {
    const replyZone    = document.getElementById('lvl-term-reply-zone');
    const replyContent = document.getElementById('lvl-term-reply');
    if (replyZone && replyContent) {
      replyZone.hidden = false;
      // Afficher le resizer Log↔Réponse et l'initialiser
      const r = document.getElementById('lvl-term-resizer-reply');
      if (r) { r.hidden = false; _lvlTermMakeResizer('lvl-term-resizer-reply', 'lvl-term-output', 'lvl-term-reply-zone', 'bottom'); }
      const line = document.createElement('div');
      line.className = `eca-session-line ${cls}`;
      line.textContent = text;
      replyContent.appendChild(line);
      replyContent.scrollTop = replyContent.scrollHeight;
      return line;
    }
  }
  // Zone 2 (Log des actions) : tout le reste
  const out  = document.getElementById('lvl-term-output');
  const line = document.createElement('div');
  line.className = `eca-session-line ${cls}`;
  line.textContent = text;
  out.appendChild(line);
  lvlTermPruneOldLines();
  out.scrollTop = out.scrollHeight;
  return line;
}

// Border colour by tool family — consistent with the terminal panel legend
// (read = neutral, edit = accent, shell = warn,
// git = info, agent = purple to clearly distinguish a spawned sub-agent).
const TOOL_FAMILY_COLOR = {
  read:  '#4E6A8A',
  edit:  '#58A6FF',
  shell: '#D29922',
  git:   '#3FB950',
  agent: '#B388FF',
  task:  '#8B949E',
  skill: '#4E9BF5',
  other: '#6E7B8A',
};

/**
 * Met à jour le bandeau "Skill actif" du panneau terminal (Engine/TODO.org
 * [#J] Axe 3) à partir d'un événement SSE 'skill' ({ name, history }).
 * Persiste à l'écran même après défilement du log principal — bandeau fixe
 * sous la titlebar, voir chorus-web.html § #lvl-term-skill-banner.
 */
function lvlTermUpdateSkillBanner({ name, history }) {
  const banner = document.getElementById('lvl-term-skill-banner');
  const nameEl = document.getElementById('lvl-term-skill-name');
  const histEl = document.getElementById('lvl-term-skill-history');
  if (!banner || !nameEl) return;
  banner.hidden = false;
  nameEl.textContent = name || '?';
  if (histEl) {
    const prior = Array.isArray(history) ? history.slice(0, -1) : [];
    histEl.textContent = prior.length ? prior.join(' → ') + ' → ' : '';
  }
}

function _fmtDuration(ms) {
  if (ms < 1000)  return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m${String(s).padStart(2, '0')}s`;
}

const TASKBOARD_STATUS_ICON = {
  pending:     '☐',
  'in-progress': '⏳',
  done:        '☑',
};
const TASKBOARD_STATUS_COLOR = {
  pending:       'var(--text-muted)',
  'in-progress': 'var(--warn,#FEBC2E)',
  done:          'var(--success,#28C840)',
};

/**
 * Met à jour le panneau de tâches du terminal (Engine/TODO.org [#J] Axe 4)
 * à partir d'un événement SSE 'taskboard', lui-même dérivé de l'état
 * consolidé que ECA fournit nativement à chaque appel eca__task (plan/
 * start/complete/…) — voir eca-client.js#classifyToolCall § isTaskUpdate.
 * Checklist en direct : ☐ pending · ⏳ in-progress · ☑ done.
 */
function lvlTermUpdateTaskboard({ tasks, summary, activeSummary }) {
  const panel   = document.getElementById('lvl-term-taskboard');
  const sumEl   = document.getElementById('lvl-term-taskboard-summary');
  const listEl  = document.getElementById('lvl-term-taskboard-list');
  if (!panel || !listEl) return;
  panel.hidden = false;
  // Afficher le resizer Taskboard↔Log et l'initialiser
  const rt = document.getElementById('lvl-term-resizer-task');
  if (rt) { rt.hidden = false; _lvlTermMakeResizer('lvl-term-resizer-task', 'lvl-term-taskboard', 'lvl-term-output', 'top'); }

  if (sumEl && summary) {
    sumEl.textContent =
      `${summary.done}/${summary.total} terminée(s)` +
      (summary.inProgress ? ` · ${summary.inProgress} en cours` : '') +
      (activeSummary ? ` — ${activeSummary}` : '');
  }

  // ── Chronomètres — détecter les transitions de statut ─────────────────
  const now = Date.now();
  (tasks || []).forEach(t => {
    const st = t.status;
    if (st === 'in_progress' || st === 'in-progress') {
      if (!_taskTimers.has(t.id)) _taskTimers.set(t.id, { startedAt: now });
    } else if (st === 'done') {
      const timer = _taskTimers.get(t.id);
      if (timer && !timer.completedAt) timer.completedAt = now;
    }
  });

  listEl.innerHTML = (tasks || []).map(t => {
    const icon  = TASKBOARD_STATUS_ICON[t.status] || '☐';
    const color = TASKBOARD_STATUS_COLOR[t.status] || 'var(--text-muted)';
    const strike = t.status === 'done' ? 'text-decoration:line-through;opacity:.7' : '';

    // Badge chrono
    let timeBadge = '';
    const timer = _taskTimers.get(t.id);
    if (timer) {
      if (t.status === 'done' && timer.completedAt) {
        const elapsed = _fmtDuration(timer.completedAt - timer.startedAt);
        timeBadge = `<span style="font-size:10px;opacity:.55;margin-left:4px">${elapsed}</span>`;
      } else if (t.status === 'in_progress' || t.status === 'in-progress') {
        timeBadge = `<span style="font-size:10px;opacity:.55;margin-left:4px">⏱</span>`;
      }
    }

    return `<div style="display:flex;align-items:baseline;gap:6px;color:${color}">
      <span>${icon}</span>
      <span style="${strike}">#${t.id} ${escapeHtml(t.subject || '')}</span>
      ${timeBadge}
      ${t.isBlocked ? '<span style="color:var(--error,#EF4444);font-size:10px">⛔ bloquée</span>' : ''}
    </div>`;
  }).join('');
}

/**
 * Renders an enriched tool-call (icon + family + summary), with a clickable
 * fold to the full detail (tool output) when available.
 * `toolInfo` comes from eca-client.js#classifyToolCall — see its docs for
 * the field details { family, icon, label, name, hint, summary, detail,
 * isSubagent, agentName, subagentChatId, agentModel, agentStep }.
 *
 * Sub-agent case (isSubagent === true, tool "spawn_agent"): rendered as a
 * foldable SECTION (Engine/TODO.org [#J] Axe 5, étape 3) rather than a
 * single line — registered in _lvlTermSubagentSections by subagentChatId
 * so that subsequent 'subagent-tool' events (the sub-agent's OWN internal
 * tool calls — grep/read_file/etc. — see eca-client.js#subscribeEcaEvents
 * § onSubagentToolLog) can be appended inside this section instead of
 * polluting the main linear flow. If 'subagent-tool' events for this
 * subagentChatId already arrived BEFORE this final spawn_agent summary
 * (the common case — see lvlTermAppendSubagentTool, which creates a
 * placeholder section on first arrival), this call reuses and enriches
 * that existing section (header: agentName/agentModel, final result)
 * instead of creating a duplicate.
 */
function lvlTermAppendTool(toolInfo) {
  const out = document.getElementById('lvl-term-output');
  const color = TOOL_FAMILY_COLOR[toolInfo.family] || TOOL_FAMILY_COLOR.other;

  if (toolInfo.isSubagent && toolInfo.subagentChatId) {
    return lvlTermFinalizeSubagentSection(toolInfo, color);
  }

  const line = document.createElement('div');
  line.className = 'eca-session-line dim eca-tool-line';
  line.style.borderLeft = `2px solid ${color}`;

  const hasDetail = !!(toolInfo.detail && toolInfo.detail.trim());
  const head = document.createElement('div');
  head.className = 'eca-tool-head';
  head.style.cursor = hasDetail ? 'pointer' : 'default';

  const labelHtml = `<span class="eca-tool-label" style="color:${color}">${toolInfo.label || 'Outil'}</span>`;

  head.innerHTML =
    `<span class="eca-tool-icon">${toolInfo.icon || '⚙'}</span>` +
    labelHtml +
    `<span class="eca-tool-summary">${escapeHtml(toolInfo.summary || toolInfo.name || '…')}</span>` +
    (hasDetail ? `<span class="eca-tool-chevron">▸</span>` : '');
  line.appendChild(head);

  if (hasDetail) {
    const detail = document.createElement('pre');
    detail.className = 'eca-tool-detail hidden';
    detail.textContent = toolInfo.detail;
    line.appendChild(detail);
    head.onclick = () => {
      detail.classList.toggle('hidden');
      head.querySelector('.eca-tool-chevron').textContent =
        detail.classList.contains('hidden') ? '▸' : '▾';
    };
  }

  out.appendChild(line);
  lvlTermPruneOldLines();
  out.scrollTop = out.scrollHeight;
  return line;
}

/**
 * Crée (si absente) la section pliable DOM pour un sous-agent donné, et y
 * ajoute une ligne pour un tool-call interne reçu via l'événement SSE
 * 'subagent-tool' (Engine/TODO.org [#J] Axe 5, étape 3).
 * Appelée généralement AVANT lvlTermAppendTool/lvlTermFinalizeSubagentSection
 * pour ce même subagentChatId (le détail arrive en continu pendant que le
 * sous-agent travaille ; le résumé final n'arrive qu'à la toute fin) — la
 * section est donc créée ici en premier, avec un en-tête provisoire
 * ("agent…" sans nom tant que agentName n'est pas encore connu), puis
 * enrichie par lvlTermFinalizeSubagentSection une fois le spawn_agent
 * terminé.
 */
function lvlTermAppendSubagentTool(subagentChatId, toolInfo) {
  const out = document.getElementById('lvl-term-output');
  let section = _lvlTermSubagentSections.get(subagentChatId);

  if (!section) {
    const color = TOOL_FAMILY_COLOR.agent;
    const wrap = document.createElement('div');
    wrap.className = 'eca-session-line dim eca-tool-line eca-subagent-line';
    wrap.style.borderLeft = `3px solid ${color}`;

    const head = document.createElement('div');
    head.className = 'eca-tool-head';
    head.style.cursor = 'pointer';
    head.innerHTML =
      `<span class="eca-tool-icon">🤖</span>` +
      `<span class="eca-subagent-tag" style="color:${color};border-color:${color}">agent: …</span>` +
      `<span class="eca-tool-summary">en cours…</span>` +
      `<span class="eca-tool-chevron">▾</span>`;
    wrap.appendChild(head);

    const body = document.createElement('div');
    body.className = 'eca-subagent-body';
    wrap.appendChild(body);

    head.onclick = () => {
      body.classList.toggle('hidden');
      head.querySelector('.eca-tool-chevron').textContent =
        body.classList.contains('hidden') ? '▸' : '▾';
    };

    out.appendChild(wrap);
    section = { wrap, head, body, finalized: false };
    _lvlTermSubagentSections.set(subagentChatId, section);
  }

  const color = TOOL_FAMILY_COLOR[toolInfo.family] || TOOL_FAMILY_COLOR.other;
  const hasDetail = !!(toolInfo.detail && toolInfo.detail.trim());
  const subLine = document.createElement('div');
  subLine.className = 'eca-tool-head';
  subLine.style.cursor = hasDetail ? 'pointer' : 'default';
  subLine.style.paddingLeft = '14px';
  subLine.innerHTML =
    `<span class="eca-tool-icon">${toolInfo.icon || '⚙'}</span>` +
    `<span class="eca-tool-label" style="color:${color}">${toolInfo.label || 'Outil'}</span>` +
    `<span class="eca-tool-summary">${escapeHtml(toolInfo.summary || toolInfo.name || '…')}</span>` +
    (hasDetail ? `<span class="eca-tool-chevron">▸</span>` : '');

  if (hasDetail) {
    const detail = document.createElement('pre');
    detail.className = 'eca-tool-detail hidden';
    detail.textContent = toolInfo.detail;
    subLine.onclick = () => {
      detail.classList.toggle('hidden');
      subLine.querySelector('.eca-tool-chevron').textContent =
        detail.classList.contains('hidden') ? '▸' : '▾';
    };
    section.body.appendChild(subLine);
    section.body.appendChild(detail);
  } else {
    section.body.appendChild(subLine);
  }

  out.scrollTop = out.scrollHeight;
}

/**
 * Enrichit (ou crée si aucun 'subagent-tool' n'est jamais arrivé — cas d'un
 * sous-agent qui conclut sans exécuter d'outil, ex. réponse directe) la
 * section pliable d'un sous-agent avec son résultat final, une fois
 * l'événement spawn_agent/toolCalled reçu sur le chat parent.
 */
function lvlTermFinalizeSubagentSection(toolInfo, color) {
  const out = document.getElementById('lvl-term-output');
  let section = _lvlTermSubagentSections.get(toolInfo.subagentChatId);

  if (!section) {
    // Aucun détail de sous-agent capté (cas rare — ex. refus immédiat par
    // le sous-agent, voir test réel en session où un chemin hors workspace
    // produit une erreur textuelle sans aucun tool-call interne) : repli
    // sur l'ancien rendu ligne simple, pas de section vide à créer.
    const wrap = document.createElement('div');
    wrap.className = 'eca-session-line dim eca-tool-line eca-subagent-line';
    wrap.style.borderLeft = `3px solid ${color}`;
    const head = document.createElement('div');
    head.className = 'eca-tool-head';
    wrap.appendChild(head);
    out.appendChild(wrap);
    section = { wrap, head, body: null, finalized: false };
  }

  const { head } = section;
  const hasDetail = !!(toolInfo.detail && toolInfo.detail.trim());
  head.style.cursor = hasDetail || section.body ? 'pointer' : 'default';
  const stepHtml = toolInfo.agentStep
    ? `<span class="eca-subagent-step">étape ${toolInfo.agentStep}${toolInfo.agentMaxSteps ? '/' + toolInfo.agentMaxSteps : ''}</span>`
    : '';
  head.innerHTML =
    `<span class="eca-tool-icon">🤖</span>` +
    `<span class="eca-subagent-tag" style="color:${color};border-color:${color}">agent: ${escapeHtml(toolInfo.agentName || '?')}</span>` +
    stepHtml +
    `<span class="eca-tool-summary">${escapeHtml(toolInfo.summary || toolInfo.name || '…')}</span>` +
    (hasDetail ? `<span class="eca-tool-chevron">▸</span>` : '');
  if (toolInfo.agentModel) {
    head.title = `Sous-agent "${toolInfo.agentName}" — modèle ${toolInfo.agentModel}` +
      (toolInfo.subagentChatId ? ` — chat ${toolInfo.subagentChatId}` : '');
  }

  if (hasDetail) {
    const detail = document.createElement('pre');
    detail.className = 'eca-tool-detail hidden';
    detail.textContent = toolInfo.detail;
    section.wrap.appendChild(detail);
    head.onclick = () => {
      detail.classList.toggle('hidden');
      head.querySelector('.eca-tool-chevron').textContent =
        detail.classList.contains('hidden') ? '▸' : '▾';
    };
  }

  section.finalized = true;
  lvlTermPruneOldLines();
  out.scrollTop = out.scrollHeight;
  return section.wrap;
}

function levelTerminalKeydown(e) {
  const input = document.getElementById('lvl-term-input');
  if (e.ctrlKey && (e.key === '=' || e.key === '+')) {
    e.preventDefault();
    lvlTermAdjustFontSize(1);
    return;
  }
  if (e.ctrlKey && e.key === '-') {
    e.preventDefault();
    lvlTermAdjustFontSize(-1);
    return;
  }
  if (e.ctrlKey && e.key === '0') {
    e.preventDefault();
    lvlTermAdjustFontSize(0);
    return;
  }
  if (e.ctrlKey && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault();
    lvlTermSearchOpen();
    return;
  }
  if (e.key === 'Escape' && !input.value.trim() && _lvlTermAbortCtrl) {
    e.preventDefault();
    levelTerminalStop();
    return;
  }
  if ((e.key === 'r' || e.key === 'R') && e.altKey && !_lvlTermAbortCtrl && _lvlTermLastCmd) {
    e.preventDefault();
    levelTerminalExec(_lvlTermLastCmd);
    return;
  }
  if (e.key === 'Tab' && !input.value.trim()) {
    // Toggle fold de la dernière réponse foldable
    e.preventDefault();
    const out = document.getElementById('lvl-term-output');
    if (out) {
      const foldables = out.querySelectorAll('.eca-session-line.foldable');
      if (foldables.length) toggleFold(foldables[foldables.length - 1]);
    }
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    // Enter alone → submit; Shift+Enter → newline (default textarea behaviour)
    e.preventDefault();
    const cmd = input.value.trim();
    input.value = '';
    input.style.height = '';   // reset auto-grown height
    if (!cmd) return;
    _lvlTermHistory.unshift(cmd);
    _lvlTermHistIdx = -1;
    levelTerminalExec(cmd);
  } else if (e.key === 'ArrowUp' && !e.shiftKey) {
    // Only navigate history when caret is on the first line
    const atTop = input.selectionStart <= (input.value.indexOf('\n') || input.value.length);
    if (!atTop) return;
    e.preventDefault();
    if (_lvlTermHistIdx < _lvlTermHistory.length - 1) {
      _lvlTermHistIdx++;
      input.value = _lvlTermHistory[_lvlTermHistIdx];
    }
  } else if (e.key === 'ArrowDown' && !e.shiftKey) {
    const atBottom = input.selectionStart >= (input.value.lastIndexOf('\n') + 1);
    if (!atBottom) return;
    e.preventDefault();
    if (_lvlTermHistIdx > 0) {
      _lvlTermHistIdx--;
      input.value = _lvlTermHistory[_lvlTermHistIdx];
    } else {
      _lvlTermHistIdx = -1;
      input.value = '';
    }
  }
}

async function levelTerminalExec(cmd) {
  if (!_lvlTermCtx) return;
  const ctx    = _lvlTermCtx;
  const prompt = levelPromptLabel(ctx);

  const out = document.getElementById('lvl-term-output');
  const cmdLine = document.createElement('div');
  cmdLine.className = 'eca-session-line cmd';
  cmdLine.innerHTML = `<span class="eca-ps">${escapeHtml(prompt)}</span> ${escapeHtml(cmd)}`;
  out.appendChild(cmdLine);
  lvlTermPruneOldLines();
  out.scrollTop = out.scrollHeight;

  if (cmd.toLowerCase() === 'clear') { out.innerHTML = ''; return; }

  _lvlTermLastCmd = cmd;
  _lvlTermStartTs = Date.now();
  TaskCenter.register(_lvlTermSessionId, cmd); // WEB-052

  // Spinner animé + timer
  const thinking = document.createElement('div');
  thinking.className = 'eca-session-line dim lvl-term-thinking';
  thinking.innerHTML = '<span class="lvl-term-spinner"></span><span class="lvl-term-elapsed">0s</span>';
  out.appendChild(thinking);
  out.scrollTop = out.scrollHeight;
  const elapsedEl = thinking.querySelector('.lvl-term-elapsed');
  const timerInterval = setInterval(() => {
    if (elapsedEl) elapsedEl.textContent = Math.round((Date.now() - _lvlTermStartTs) / 1000) + 's';
  }, 1000);

  const input = document.getElementById('lvl-term-input');
  if (input) input.disabled = true;

  // Bouton Stop visible
  const stopBtn = document.getElementById('lvl-term-stop-btn');
  if (stopBtn) stopBtn.hidden = false;

  // AbortController pour ce fetch
  _lvlTermAbortCtrl = new AbortController();

  // WEB-025d watchdog — armé ici (no-op si ctx.kind !== 'thesaurus-assistant'),
  // réarmé à chaque événement SSE reçu ci-dessous.
  _lvlTermArmWatchdog(ctx);

  // ── Read the SSE streaming response ──────────────────────────────
  // ROUTE 5bis now returns text/event-stream:
  //   event: chunk   data: { text }          ← streamed token
  //   event: tool    data: { summary }       ← tool call in progress
  //   event: ask     data: { question, toolId, chatId } ← ask_user ECA
  //   event: ping    data: { t }             ← keepalive
  //   event: done    data: {}                ← normal end
  //   event: error   data: { message }       ← error
  let replyLine = null;  // ligne accumulatrice pour les chunks
  let thinkingRemoved = false;
  let doneShown = false;   // vrai dès qu'un badge de fin a été affiché

  function ensureThinkingRemoved() {
    if (!thinkingRemoved) {
      clearInterval(timerInterval);
      thinking.remove();
      thinkingRemoved = true;
    }
  }

  try {
    const resp = await fetch(`${API}/api/sandboxes/${ctx.sbId}/terminal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: _lvlTermAbortCtrl.signal,
      body: JSON.stringify({
        level:      ctx.level,
        entityId:   ctx.entityId,
        projId:     ctx.projId,
        reportFile: ctx.reportFile,
        sessionId:  _lvlTermSessionId,
        message:    cmd,
        timeoutMinutes: ctx.kind === 'strengthen'
          ? Math.min(SETTINGS.eca.terminalTimeoutMinutes, 45)
          : SETTINGS.eca.terminalTimeoutMinutes,
        kind:       ctx.kind || null,
      }),
    });

    if (!resp.ok || !resp.body) {
      ensureThinkingRemoved();
      let errMsg = 'erreur réseau';
      try { const d = await resp.json(); errMsg = d.error || errMsg; } catch {}
      lvlTermAppend(`✖ ${errMsg}`, 'err');
    } else {
      const reader  = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      outer: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const blocks = buf.split('\n\n');
        buf = blocks.pop();
        for (const block of blocks) {
          if (!block.trim()) continue;
          const evtM = block.match(/^event:\s*(\S+)/m);
          const datM = block.match(/^data:\s*(.+)/m);
          if (!evtM) continue;
          const evt = evtM[1];
          let data = {};
          if (datM) { try { data = JSON.parse(datM[1]); } catch {} }

          // WEB-025d watchdog — tout événement reçu prouve que la session
          // n'est pas bloquée ; réarme le timer de silence.
          _lvlTermArmWatchdog(ctx);

          if (evt === 'chunk') {
            ensureThinkingRemoved();
            if (!replyLine) replyLine = lvlTermAppend('', 'resp');
            // append plain text; render markdown later on done
            replyLine.textContent += data.text || '';
            // scroll Zone 3 (reply), pas Zone 2 (log)
            const replyContent = document.getElementById('lvl-term-reply');
            if (replyContent) replyContent.scrollTop = replyContent.scrollHeight;
            else out.scrollTop = out.scrollHeight;

          } else if (evt === 'tool') {
            ensureThinkingRemoved();
            lvlTermAppendTool(data);

          } else if (evt === 'skill') {
            lvlTermUpdateSkillBanner(data);

          } else if (evt === 'taskboard') {
            lvlTermUpdateTaskboard(data);

          } else if (evt === 'subagent-tool') {
            ensureThinkingRemoved();
            lvlTermAppendSubagentTool(data.subagentChatId, data.toolInfo);

          } else if (evt === 'ask') {
            ensureThinkingRemoved();
            replyLine = null; // nouvelle réponse après la question
            TaskCenter.setWaiting(_lvlTermSessionId, data.question || ''); // WEB-052
            lvlTermAskUser(ctx, data.question || '', data.toolId, data.isApproval, data.options, data.autoSelectAfterSeconds || null);

          } else if (evt === 'thesaurus-restart') {
            // WEB-025d — Thésaurus multi-termes : terme traité, N restants.
            // ECA bloque systématiquement après le 1er edit_file dans le
            // contexte d'une réponse ask_user (bug ECA côté continuation LLM).
            // Solution : fermer la session courante et relancer l'assistant
            // automatiquement pour les termes suivants.
            ensureThinkingRemoved();
            const nLeft = data.remaining || 0;
            lvlTermAppend(
              `♻️ Terme traité — ${nLeft} terme(s) restant(s), relance automatique…`,
              'info'
            );
            _pendingThesaurusRestart = { ctx, remaining: nLeft };

          } else if (evt === 'thesaurus-status') {
            // WEB-025d — Tous les termes traités (Pending vide).
            // Afficher le statut + bouton re-import (toujours disponible).
            if (data.complete && ctx.projId && ctx.entityId && ctx.sbId) {
              ensureThinkingRemoved();
              const hasAliases = data.hasConfirmedAliases;
              // Stocker le contexte — le bouton sera ajouté dans le handler 'done'
              // directement sur la ligne doneLine (à côté du bouton Retry).
              _pendingThesaurusComplete = {
                ctx,
                hasConfirmedAliases: hasAliases,
              };
            }

          } else if (evt === 'refresh') {
            // Live refresh de l'onglet Tests (WEB-021) — déclenché par
            // server/routes/terminal.js quand ECA écrit un fichier clé
            // (.last-check-results.json, .last-strengthen-report.json)
            // AVANT le DONE final. Met à jour les badges de convergence
            // et le strengthen panel sans attendre la fin du terminal.
            refreshSandboxReports(ctx.sbId);

          } else if (evt === 'ping') {
            // keepalive — update the "thinking" message if still visible
            if (!thinkingRemoved) thinking.textContent = `… ECA réfléchit … (${Math.round((Date.now() - _lvlTermStartTs) / 1000)}s)`;

          } else if (evt === 'error') {
            ensureThinkingRemoved();
            _lvlTermClearWatchdog();
            lvlTermAppend(`✖ Erreur eca-server : ${data.message || '?'}`, 'err');
            break outer;

          } else if (evt === 'done') {
            ensureThinkingRemoved();
            _lvlTermClearWatchdog();
            // Clean up the textual "DONE" marker that ECA sometimes writes at
            // the end of a response (cf. DONE_INSTRUCTION in server.js), but
            // the badge is now UNCONDITIONAL: the end of processing is signalled
            // by event:done itself, not by the presence of the word in the text.
            if (replyLine) {
              const raw = replyLine.textContent;
              if (/\s*\bDONE\b\s*$/.test(raw)) {
                replyLine.textContent = raw.replace(/\s*\bDONE\b\s*$/, '').trimEnd();
              }
            }
            doneShown = true;
            lvlTermResetAskBanner(); // Fix A+C : cacher bannière + restaurer titre
            // Fold long responses + Markdown rendering
            if (replyLine) {
              renderMarkdownInline(replyLine);
              maybeFoldResponse(replyLine);
              // Séparateur visuel dans zone 3 pour le prochain échange
              const replySep = document.createElement('hr');
              replySep.style.cssText = 'border:none;border-top:1px solid var(--border,#30363d);margin:6px 0;opacity:.5';
              const replyContent = document.getElementById('lvl-term-reply');
              if (replyContent) replyContent.appendChild(replySep);
            }
            const elapsed = Math.round((Date.now() - _lvlTermStartTs) / 1000);
            TaskCenter.complete(_lvlTermSessionId, elapsed); // WEB-052
            const doneLine = lvlTermAppend(`✅ Terminé (${elapsed}s)`, 'ok done-badge');
            if (_lvlTermLastCmd) {
              const retryBtn = document.createElement('button');
              retryBtn.className = 'lvl-term-retry-btn';
              retryBtn.textContent = '↻ Retry';
              const lastCmd = _lvlTermLastCmd;
              retryBtn.onclick = () => levelTerminalExec(lastCmd);
              doneLine.appendChild(retryBtn);
            }
            // WEB-025d — Bouton re-import thésaurus sur la ligne Terminé
            if (_pendingThesaurusComplete && doneLine) {
              const _tc = _pendingThesaurusComplete;
              _pendingThesaurusComplete = null;
              const reimportBtn = document.createElement('button');
              reimportBtn.className = 'lvl-term-retry-btn';
              reimportBtn.style.cssText = _tc.hasConfirmedAliases
                ? 'color:var(--accent,#4A9EFF);border-color:var(--accent,#4A9EFF);margin-left:4px'
                : 'opacity:.55;margin-left:4px';
              reimportBtn.textContent = '🔄 Re-importer';
              reimportBtn.title = _tc.hasConfirmedAliases
                ? 'Appliquer les décisions thésaurus au projet JSON (chorus-import-project --keep-patches)'
                : 'Aucun alias confirmé — re-import non nécessaire (cliquer pour forcer)';
              reimportBtn.onclick = () => {
                reimportBtn.disabled = true;
                reimportBtn.textContent = '🔄 En cours…';
                startThesaurusPostImport(_tc.ctx.sbId, _tc.ctx.entityId, _tc.ctx.projId);
              };
              doneLine.appendChild(reimportBtn);
            }
            // Visual separator between exchanges
            const sep = document.createElement('hr');
            sep.className = 'lvl-term-sep';
            out.appendChild(sep);
            // Persist the frozen exchange (see § Lightweight terminal history
            // persistence) — never during active streaming,
            // only once the exchange is actually complete.
            lvlTermSaveHistory();
            // Un run.pl/chorus-check/chorus-complete-report lancé depuis ce
            // terminal ('project'/'report') peut avoir produit de nouveaux
            // rapports sur le filesystem — rescanner le sandbox pour que
            // PROJECTS[...]/_lastReports (et donc le bouton 📊 View, la liste
            // report lists, etc.) reflect these files without waiting for an F5.
            // 'sandbox' est inclus aussi : c'est le niveau utilisé par
            // l'onglet Tests (runTestingStrategy → chorus-check <sb> <file>)
            // — sans ce rescan, les badges de convergence/lastRun de l'onglet
            // Tests restaient figés sur l'état précédent après un test lancé
            // depuis ce terminal.
            if (ctx.level === 'sandbox' || ctx.level === 'project' || ctx.level === 'report') {
              refreshSandboxReports(ctx.sbId);
            }
            // WEB-008 — corpus-add dry-run / intégration : callback post-done
            if (_pendingCorpusAddDone) {
              const _cad = _pendingCorpusAddDone;
              _pendingCorpusAddDone = null;
              setTimeout(() => _cad(), 600);
            }
            // WEB-025d — Thésaurus multi-termes : auto-restart pour les termes restants.
            if (_pendingThesaurusRestart) {
              _pendingThesaurusRestart = null;
              setTimeout(() => startThesaurusAssistant(true), 600);
            }
            // WEB-025d — Vérification thésaurus post-import.
            if (ctx.kind === 'thesaurus-reimport' && _thesaurusVerifyCtx) {
              const v = _thesaurusVerifyCtx;
              _thesaurusVerifyCtx = null;
              if (v.confirmedTerms?.length) {
                fetch(`${API}/api/sandboxes/${v.sbId}/corpus`)
                  .then(r => r.ok ? r.json() : null)
                  .then(data => {
                    if (!data) return;
                    const shards = (data.corpus?.thesaurus || [])
                      .filter(s => (s.entity || s.shard) === v.entityId);
                    const newPending = shards.flatMap(s => (s.pending || []).map(p => p.term));
                    const corrupted = v.confirmedTerms.filter(t => newPending.includes(t));
                    if (corrupted.length > 0) {
                      lvlTermAppend(
                        `⚠️ Régression thésaurus : ${corrupted.length} terme(s) confirmé(s) réapparu(s) dans Pending après re-import.`,
                        'warn'
                      );
                      corrupted.forEach(t => lvlTermAppend(`   → "${t}"`, 'warn'));
                    } else {
                      lvlTermAppend(
                        `✅ Thésaurus vérifié — aucune régression, toutes les confirmations préservées.`,
                        'ok'
                      );
                    }
                  })
                  .catch(() => {});
              }
            }
            break outer;
          }
        }
      }
      ensureThinkingRemoved();
      // Fallback: the stream closed (reader.done) without an explicit event:done
      // (e.g. network cut, server crash). End is signalled anyway.
      if (!doneShown) {
        const elapsed = Math.round((Date.now() - _lvlTermStartTs) / 1000);
        TaskCenter.complete(_lvlTermSessionId, elapsed); // WEB-052
        lvlTermResetAskBanner();
        lvlTermAppend(`⏸ Session terminée (${elapsed}s)`, 'dim done-badge');
        doneShown = true;
        lvlTermSaveHistory();
        if (ctx.level === 'sandbox' || ctx.level === 'project' || ctx.level === 'report') {
          refreshSandboxReports(ctx.sbId);
        }
      }
    }
  } catch (e) {
    ensureThinkingRemoved();
    if (e.name === 'AbortError') {
      lvlTermAppend('⏹ Génération annulée', 'warn');
    } else {
      lvlTermAppend(`✖ Erreur réseau : ${e.message}`, 'err');
    }
  } finally {
    _lvlTermAbortCtrl = null;
    _lvlTermClearWatchdog();
    const stopBtn = document.getElementById('lvl-term-stop-btn');
    if (stopBtn) stopBtn.hidden = true;
    if (input) { input.disabled = false; if (!_lvlTermMinimized) input.focus(); }
    out.scrollTop = out.scrollHeight;
    // If the terminal was minimised during generation, update the floating
    // indicator ("in progress…" dot → "done") rather than leaving a
    // frozen state until the terminal is reopened.
    if (_lvlTermMinimized) showMinimizedTerminalIndicator();
  }
}

// ─── TERMINAL HELPERS ─────────────────────────────────────────

function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

/** Compact report count label: "1 run" or "1 run · 13 analyses" */
function reportCountLabel(reports) {
  const reps = reports || [];
  const runN = reps.filter(r => r.kind === 'run').length;
  const anlN = reps.filter(r => r.kind === 'summary' || r.kind === 'explain').length;
  if (!runN && !anlN) return '0';
  if (!anlN) return `${runN}`;
  if (!runN) return `${anlN} analyses`;
  return `${runN} run · ${anlN} analyses`;
}

/**
 * Displays the question asked by ECA (ask_user).
 * - Shows a STICKY BANNER above the scrollable output (always visible).
 * - If options[] are provided, renders clickable buttons (no need to type).
 * - Always also renders an inline text input for freeform answers.
 * - Updates the terminal title with a "⏸" badge (Fix C).
 * The response is submitted via POST /terminal/respond.
 */
/**
 * Initialise un resizer (drag-bar) entre deux zones du terminal.
 * @param {string} resizerId  id du div.lvl-term-resizer
 * @param {string} topId      id de la zone supérieure (hauteur fixée)
 * @param {string} bottomId   id de la zone inférieure (hauteur ajustée au drag)
 * @param {'top'|'bottom'}    which  quelle zone change de hauteur au drag
 */
function _lvlTermMakeResizer(resizerId, topId, bottomId, which = 'bottom') {
  const resizer = document.getElementById(resizerId);
  if (!resizer) return;
  if (resizer._resizerInited) return; // éviter double-init
  resizer._resizerInited = true;

  resizer.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const top    = document.getElementById(topId);
    const bottom = document.getElementById(bottomId);
    const startY = e.clientY;
    const startH = which === 'bottom'
      ? (bottom ? bottom.getBoundingClientRect().height : 0)
      : (top    ? top.getBoundingClientRect().height    : 0);

    resizer.classList.add('dragging');
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';

    function onMove(e) {
      const dy = e.clientY - startY;
      const target = which === 'bottom' ? bottom : top;
      if (!target) return;
      // 'bottom' zone: drag vers le haut (dy<0) → agrandit
      const newH = which === 'bottom'
        ? Math.max(60, startH - dy)
        : Math.max(60, startH + dy);
      target.style.height    = newH + 'px';
      target.style.minHeight = newH + 'px';
      target.style.maxHeight = newH + 'px';
      target.style.flex      = `0 0 ${newH}px`;
    }

    function onUp() {
      resizer.classList.remove('dragging');
      document.body.style.cursor  = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup',   onUp);
    }

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup',   onUp);
  });
}

/** Copie le texte brut de la zone Réponse ECA dans le presse-papier. */
function lvlTermCopyReply() {
  const el = document.getElementById('lvl-term-reply');
  if (!el) return;
  const text = el.innerText || el.textContent || '';
  navigator.clipboard.writeText(text.trim()).then(() => {
    const btn = document.querySelector('#lvl-term-reply-zone button[onclick="lvlTermCopyReply()"]');
    if (btn) { const orig = btn.textContent; btn.textContent = '✅'; setTimeout(() => { btn.textContent = orig; }, 1200); }
  }).catch(() => {});
}

/** Réduit / agrandit la zone Réponse ECA. */
function lvlTermToggleReply() {
  const el   = document.getElementById('lvl-term-reply');
  const btn  = document.getElementById('lvl-term-reply-toggle');
  if (!el) return;
  const collapsed = el.style.display === 'none';
  el.style.display = collapsed ? '' : 'none';
  if (btn) btn.textContent = collapsed ? '─' : '＋';
}

function lvlTermAskUser(ctx, question, toolId, isApproval = false, options = [], autoSelectAfterSeconds = null) {
  const out    = document.getElementById('lvl-term-output');
  const banner = document.getElementById('lvl-term-ask-banner');
  const bannerQ = document.getElementById('lvl-term-ask-question');
  const title  = document.getElementById('lvl-term-title');

  // ── Fix A : bannière sticky ───────────────────────────────────────────
  if (banner) {
    if (bannerQ) bannerQ.textContent = question;
    banner.hidden = false;
  }
  // ── Fix C : badge pulsant sur le titre ────────────────────────────────
  if (title && !title.dataset.origTitle) title.dataset.origTitle = title.textContent;
  if (title) title.textContent = `⏸ En attente — ${title.dataset.origTitle || 'ECA'}`;

  // ── Ligne question dans le flux ────────────────────────────────────────
  const qLine = document.createElement('div');
  qLine.className = 'eca-session-line warn';
  qLine.textContent = isApproval ? `🔐 ECA — ${question}` : `❓ ECA — ${question}`;
  out.appendChild(qLine);

  // ── Fix B : boutons d'options cliquables ─────────────────────────────
  const wrap = document.createElement('div');
  wrap.className = 'eca-ask-user-wrap';
  wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:6px 0';

  const optList = Array.isArray(options) ? options : [];

  // ── Auto-résolution avec countdown (Obvious tier) ─────────────────────
  const autoOpt  = optList.find(o => (o.description || '').toLowerCase().startsWith('[auto]'));
  const autoSecs = autoSelectAfterSeconds != null ? Number(autoSelectAfterSeconds)
                 : (autoOpt ? 30 : null);
  let autoHandle  = null;
  let autoRemain  = autoSecs;
  let autoCountEl = null;

  function cancelAuto() {
    if (autoHandle)  { clearInterval(autoHandle); autoHandle = null; }
    if (autoCountEl) { autoCountEl.remove(); autoCountEl = null; }
  }

  if (optList.length) {
    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;padding-left:4px';
    optList.forEach(opt => {
      const isAutoOpt = opt === autoOpt;
      const btn = document.createElement('button');
      btn.className = 'btn btn-ghost btn-sm';
      const borderColor = isAutoOpt ? 'var(--ok,#30D158)' : 'var(--warn,#FEBC2E)';
      const textColor   = isAutoOpt ? 'var(--ok,#30D158)' : 'var(--warn,#FEBC2E)';
      btn.style.cssText = `font-size:11px;border:1px solid ${borderColor};color:${textColor}`;
      btn.textContent   = (opt.label || opt) + (isAutoOpt ? ' ⚡' : '');
      const desc = (opt.description || '').replace(/^\[auto\]\s*/i, '');
      btn.title   = desc + (isAutoOpt ? '\n(auto-appliqué si pas de réponse)' : '');
      btn.onclick = () => { cancelAuto(); submitAnswer(opt.label || opt); };
      btnRow.appendChild(btn);
    });
    wrap.appendChild(btnRow);

    // Countdown bar — uniquement quand auto-résolution active (Obvious tier)
    if (autoOpt && autoSecs) {
      autoCountEl = document.createElement('div');
      autoCountEl.style.cssText =
        'display:flex;align-items:center;gap:8px;padding-left:4px;margin-top:2px;font-size:10px;' +
        'color:var(--ok,#30D158);font-family:"JetBrains Mono",monospace;opacity:0.85';
      autoCountEl.innerHTML =
        `<span class="auto-count-text">⚡ Auto-résolution évidente — appliquée dans ${autoRemain}s</span>` +
        `<div style="flex:1;height:2px;background:#1e3a2b;border-radius:1px;overflow:hidden">` +
        `  <div class="auto-count-bar" style="height:100%;background:var(--ok,#30D158);` +
        `       width:100%;transition:width 1s linear"></div></div>`;
      wrap.appendChild(autoCountEl);
    }
  }

  // ── Bouton ⏭️ Passer — Ambiguous tier (pas d'option [auto]) ─────────────
  // Permet de passer sans bloquer : envoie "__passer__" → converti en "passer"
  // côté serveur → eca__ask_user retourne "passer" → skill applique _a_confirmer.
  if (!autoOpt && optList.length) {
    const skipBtn = document.createElement('div');
    skipBtn.style.cssText = 'padding-left:4px;margin-top:6px;border-top:1px solid rgba(255,255,255,.08);padding-top:6px';
    skipBtn.innerHTML = `<button style="font-size:11px;padding:3px 10px;background:transparent;
        border:1px solid rgba(255,255,255,.2);border-radius:4px;color:var(--text-muted);cursor:pointer"
        title="Laisser en _a_confirmer et continuer — résoudre plus tard">
      ⏭️ Passer <span style="opacity:.6;font-size:10px">(_a_confirmer — décider plus tard)</span>
    </button>`;
    skipBtn.querySelector('button').onclick = () => submitAnswer('__passer__');
    wrap.appendChild(skipBtn);
  }

  // Champ texte libre (toujours présent — fallback ou réponse libre)
  const inputRow = document.createElement('div');
  inputRow.style.cssText = 'display:flex;align-items:center;gap:6px';
  inputRow.innerHTML = `
    <span class="eca-session-prompt-label" style="color:var(--warn)">réponse ?›</span>
    <input class="eca-session-input" style="flex:1;border:none;outline:none;font-size:12px;
      font-family:'JetBrains Mono',monospace;color:#E6EDF3;background:transparent;caret-color:#F59E0B"
      placeholder="${optList.length ? 'ou tapez une réponse libre…' : 'Tapez votre réponse et appuyez sur Entrée…'}"
      autocomplete="off" spellcheck="false">
  `;
  wrap.appendChild(inputRow);
  out.appendChild(wrap);
  out.scrollTop = out.scrollHeight;

  // Démarrage countdown APRÈS insertion DOM
  if (autoOpt && autoSecs && autoCountEl) {
    const bar  = autoCountEl.querySelector('.auto-count-bar');
    const text = autoCountEl.querySelector('.auto-count-text');
    autoHandle = setInterval(() => {
      autoRemain--;
      if (text) text.textContent = `⚡ Auto-résolution évidente — appliquée dans ${autoRemain}s`;
      if (bar)  bar.style.width  = `${Math.max(0, (autoRemain / autoSecs) * 100)}%`;
      if (autoRemain <= 0) { cancelAuto(); submitAnswer(autoOpt.label || autoOpt); }
    }, 1000);
  }

  const answerInput = wrap.querySelector('input');
  if (answerInput) answerInput.focus();

  async function submitAnswer(answer) {
    cancelAuto();
    if (answer !== '__passer__' && !(answer || '').trim()) return;
    wrap.remove();

    // Cacher la bannière et restaurer le titre
    if (banner) banner.hidden = true;
    if (title && title.dataset.origTitle) {
      title.textContent = title.dataset.origTitle;
      delete title.dataset.origTitle;
    }

    const aLine = document.createElement('div');
    aLine.className = 'eca-session-line cmd';
    aLine.innerHTML = `<span style="color:var(--warn)">réponse ?›</span> ${escapeHtml(answer)}`;
    out.appendChild(aLine);
    out.scrollTop = out.scrollHeight;

    try {
      await fetch(`${API}/api/sandboxes/${ctx.sbId}/terminal/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: answer, sessionId: _lvlTermSessionId, toolId }),
      });
    } catch (e) {
      lvlTermAppend(`✖ Erreur envoi réponse : ${e.message}`, 'err');
    }
  }

  if (answerInput) {
    answerInput.addEventListener('keydown', e => {
      cancelAuto();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitAnswer((answerInput.value || '').trim());
      }
    });
  }

  // Cacher la bannière aussi quand le terminal se ferme (DONE)
  // → géré dans lvlTermResetAskBanner() appelé sur event:done
}

/** Réinitialise la bannière "En attente" et le titre du terminal.
 *  Appelée à la fin de chaque session (event:done, stop, error). */
function lvlTermResetAskBanner() {
  TaskCenter.clearWaiting(_lvlTermSessionId); // WEB-052
  const banner = document.getElementById('lvl-term-ask-banner');
  if (banner) banner.hidden = true;
  const title = document.getElementById('lvl-term-title');
  if (title && title.dataset.origTitle) {
    title.textContent = title.dataset.origTitle;
    delete title.dataset.origTitle;
  }
}

// ─── MARKDOWN INLINE ──────────────────────────────────────────
// Applied to a .resp element after event:done (never during streaming).
// Renderer minimal sans dépendance externe.
function renderMarkdownInline(el) {
  // Sauvegarder le texte brut pour Copy / Fold
  if (!el.dataset.rawText) el.dataset.rawText = el.textContent;

  let t = el.textContent;

  // Escape residual HTML (security)
  t = t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

  // Blocs de code (``` ... ```) — avant tout le reste
  t = t.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) =>
    `<pre class="md-code"${lang ? ` data-lang="${lang}"` : ''}><code>${code}</code></pre>`);

  // Code inline `…`
  t = t.replace(/`([^`\n]+)`/g, '<code class="md-inline">$1</code>');

  // Titres
  t = t.replace(/^### (.+)$/gm, '<h4 class="md-h4">$1</h4>');
  t = t.replace(/^## (.+)$/gm,  '<h3 class="md-h3">$1</h3>');
  t = t.replace(/^# (.+)$/gm,   '<h2 class="md-h2">$1</h2>');

  // Gras / italique
  t = t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/\*(.+?)\*/g,     '<em>$1</em>');

  // Listes (- ou *)
  t = t.replace(/^[ \t]*[-\*] (.+)$/gm, '<li class="md-li">$1</li>');
  t = t.replace(/(<li[^>]*>[\s\S]*?<\/li>\n?)+/g, '<ul class="md-ul">$&</ul>');

  // Tableaux Markdown pipe (ex. "| Ordre | Règle | Référence corpus |" suivi
  // d'une ligne séparatrice "|---|---|---|") — sans ce bloc, ces lignes
  // n'étaient jamais reconnues comme un tableau et s'affichaient telles
  // quelles (pipes littéraux) une fois les retours à la ligne convertis en
  // <br> par le bloc suivant (cf. rapport chorus-check --explain, section
  // "Chaîne de règles (_rule_trace)"). Un bloc de tableau = au moins 2
  // lignes commençant par "|", la 2e étant une ligne séparatrice
  // (uniquement des "-", "|", ":" et espaces).
  t = t.replace(/^((?:\|.*\|[ \t]*\n){2,})/gm, (block) => {
    const lines = block.replace(/\n$/, '').split('\n');
    if (lines.length < 2) return block;
    const isSep = (l) => /^\|?[ \t:|-]+\|?$/.test(l.trim()) && /-/.test(l);
    if (!isSep(lines[1])) return block;
    const splitRow = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    const header = splitRow(lines[0]);
    const bodyRows = lines.slice(2).map(splitRow);
    let html = '<table class="md-table"><thead><tr>';
    header.forEach(c => { html += `<th>${c}</th>`; });
    html += '</tr></thead><tbody>';
    bodyRows.forEach(row => {
      html += '<tr>';
      row.forEach(c => { html += `<td>${c}</td>`; });
      html += '</tr>';
    });
    html += '</tbody></table>';
    return html;
  });

  // Sauts de ligne résiduels (hors blocs pre)
  // On préserve les newlines dans les pre ; on convertit les autres
  const parts = t.split(/(<pre[\s\S]*?<\/pre>)/);
  t = parts.map((p, i) =>
    i % 2 === 0 ? p.replace(/\n/g, '<br>') : p
  ).join('');

  el.innerHTML = t;
}

// ─── FOLD / UNFOLD ────────────────────────────────────────────
const FOLD_THRESHOLD = 20; // lignes

function maybeFoldResponse(el) {
  // Utiliser rawText (texte brut) si disponible (après renderMarkdownInline)
  const raw = el.dataset.rawText || el.textContent;
  const lines = raw.split('\n');
  if (lines.length < FOLD_THRESHOLD) return;
  el.dataset.fullText = raw;
  el.dataset.folded = '1';
  el.classList.add('foldable');
  // Show the first 4 lines + toggle
  el.textContent = lines.slice(0, 4).join('\n') + '\n…';
  const toggle = document.createElement('button');
  toggle.className = 'lvl-term-fold-toggle';
  toggle.textContent = `▶ ${lines.length} lignes — cliquer pour déplier`;
  toggle.onclick = () => toggleFold(el);
  el.appendChild(toggle);
}

function toggleFold(el) {
  const out = document.getElementById('lvl-term-output');
  if (el.dataset.folded === '1') {
    // Expand: restore raw text then re-render Markdown
    el.dataset.folded = '0';
    el.textContent = el.dataset.fullText;
    renderMarkdownInline(el);
    const toggle = document.createElement('button');
    toggle.className = 'lvl-term-fold-toggle';
    const n = el.dataset.fullText.split('\n').length;
    toggle.textContent = `▲ Replier (${n} lignes)`;
    toggle.onclick = () => toggleFold(el);
    el.appendChild(toggle);
  } else {
    // Replier : revenir au texte brut tronqué
    el.dataset.folded = '1';
    const lines = (el.dataset.fullText || '').split('\n');
    el.textContent = lines.slice(0, 4).join('\n') + '\n…';
    const toggle = document.createElement('button');
    toggle.className = 'lvl-term-fold-toggle';
    toggle.textContent = `▶ ${lines.length} lignes — cliquer pour déplier`;
    toggle.onclick = () => toggleFold(el);
    el.appendChild(toggle);
  }
  if (out) out.scrollTop = out.scrollHeight;
}

// ─── IMPORT ───────────────────────────────────────────────────
function openHistoryModal(projId) {
  const sbId = currentSandbox ? currentSandbox.id : null;
  const proj = (PROJECTS[sbId]||[]).find(p=>p.id===projId);
  if (!proj) return;
  document.getElementById('hm-proj-name').textContent = proj.name;
  // Find context path
  const ctx = (ENTITIES[sbId]||[]).find(c=>c.id===proj.entity) || (ENTITIES[sbId]||[])[0];
  const ctxPath = ctx ? `$workspace/${sbId}/${ctx.path}/${projId}.json` : `$workspace/${sbId}/.../${projId}.json`;
  document.getElementById('hm-proj-path').textContent = ctxPath;

  const body = document.getElementById('hm-body');
  const reports = proj.reports || [];

  if (reports.length === 0) {
    body.innerHTML = '<div class="hm-empty">Aucun rapport généré pour ce projet.<br><span style="font-size:11px">Lancez <code>run.pl</code> ou <code>chorus-check</code> pour produire des rapports.</span></div>';
  } else {
    // summary/explain sont accessibles via les boutons "Summary" /
    // "Explain" du panneau de vue d'un rapport de pipeline — on les
    // excluded from the list to avoid redundancy.
    const analyses = reports.filter(r => r.kind === 'summary' || r.kind === 'explain');

    // Group run-reports by date (summary/explain exclus)
    const byDate = {};
    for (const r of reports) {
      if (r.kind === 'summary' || r.kind === 'explain') continue;
      const d = r.date || 'Inconnu';
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(r);
    }
    // Sort dates descending
    const dates = Object.keys(byDate).sort((a,b)=>b.localeCompare(a));
    let html = '';
    for (const d of dates) {
      const reps = sortReportsByDateDesc(byDate[d]);
      // Collect unique run commands for this date
      const runs = [...new Set(reps.map(r=>r.run||'run.pl'))];
      html += `<div class="hm-run-group">
        <div class="hm-run-label">
          ${d}
          ${runs.map(r=>`<span class="hm-run-badge">${r}</span>`).join('')}
        </div>`;
      for (const r of reps) {
        const isMd   = r.label && r.label.endsWith('.md');
        const isJson = r.kind === 'run' && r.label && r.label.endsWith('.json');
        let viewBtn = '';
        if (isMd) {
          viewBtn = `<button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0" title="Voir ${r.label}" onclick="openMdView('${sbId}', '${proj.entity}', '${projId}', '${r.label}')">👁️</button>`;
        } else if (isJson) {
          viewBtn = `<button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0" title="Voir ${r.label} (rapport structuré run.pl)" onclick="openReportView({label:'${r.label}', kind:'run', run:'run.pl'}, {sbId:'${sbId}', sbName:'${(currentSandbox&&currentSandbox.name)||sbId}', entityId:'${proj.entity}', projId:'${projId}', projName:'${proj.name}'})">👁️</button>`;
        }
        // 🔍 Analyse — chorus-check-report --explain --summary (sans pipeline)
        const safeProjName = (proj.name || '').replace(/'/g, "\\'");
        const miniIcons = isJson
          ? `<button class="btn btn-ghost btn-sm"
               style="padding:2px 8px;font-size:10px;flex-shrink:0;border:1px solid var(--text-muted);opacity:.8"
               title="chorus-check-report --explain --summary (sans pipeline)"
               onclick="lvlTermAnalyseRun('${sbId}','${proj.entity}','${projId}','${safeProjName}','${r.label}',${r.explain_file ? `'${r.explain_file}'` : 'null'},${r.synthese_file ? `'${r.synthese_file}'` : 'null'})">🔍 Analyse</button>`
          : '';

        html += `<div class="hm-report-row">
          <div class="hm-report-icon">${r.icon||'📋'}</div>
          <div class="hm-report-info">
            <div class="hm-report-name">${r.label}</div>
            <div class="hm-report-desc">${r.desc||''}</div>
          </div>
          <div class="hm-report-path" title="${r.path||''}">${r.path||''}</div>
          <div style="display:flex;align-items:center;gap:2px;flex-shrink:0">
            ${miniIcons}
            ${viewBtn}
            <button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0" title="Terminal ECA — rapport ${r.label}" onclick="openLevelTerminal('report', {sbId:'${sbId}', entityId:'${proj.entity}', projId:'${projId}', projName:'${(proj.name||'').replace(/'/g,"\\'")}', reportFile:'${r.label}', explainFile:${r.explain_file ? `'${r.explain_file}'` : 'null'}, syntheseFile:${r.synthese_file ? `'${r.synthese_file}'` : 'null'}})">🖥️</button>
          </div>
        </div>`;
      }
      html += '</div>';
    }
    // Section "Analyses" séparée — les fichiers summary/explain ne sont pas
    // structurellement liés à un run-report spécifique (pas de référence
    // cross-linked in the data). They are displayed in a separate section
    // to avoid any false association with a particular run.
    if (analyses.length) {
      const sortedAnalyses = sortReportsByDateDesc(analyses);
      html += `<div style="margin-top:14px">
        <div style="font-size:10px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.08em;margin-bottom:6px">
          Analyses (${analyses.length}) — non liées à un run spécifique
        </div>`;
      for (const r of sortedAnalyses) {
        const icon = r.kind === 'summary' ? '📋' : '💡';
        const label = r.kind === 'summary' ? 'Summary' : 'Explain';
        html += `<div class="hm-report-row">
          <div class="hm-report-icon">${icon}</div>
          <div class="hm-report-info">
            <div class="hm-report-name">${r.label}</div>
            <div class="hm-report-desc">${r.desc||''}${r.date ? ` · ${r.date}` : ''}</div>
          </div>
          <div class="hm-report-path" title="${r.path||''}">${r.path||''}</div>
          <button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0"
            title="Voir ${r.label}"
            onclick="openMdView('${sbId}', '${proj.entity}', '${projId}', '${r.label}')">👁️ ${label}</button>
          <button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0"
            title="Terminal ECA — ${r.label}"
            onclick="openLevelTerminal('report', {sbId:'${sbId}', entityId:'${proj.entity}', projId:'${projId}', projName:'${(proj.name||'').replace(/'/g,"\\'")}', reportFile:'${r.label}', explainFile:${r.kind === 'explain' ? `'${r.label}'` : 'null'}, syntheseFile:${r.kind === 'summary' ? `'${r.label}'` : 'null'}})">🖥️</button>
        </div>`;
      }
      html += `</div>`;
    }
    body.innerHTML = html;
  }

  openDialog('history-modal-overlay'); // WEB-050
}

function closeHistoryModal() {
  closeDialog('history-modal-overlay'); // WEB-050
}

// ─── ORG-MODE RENDERER ──────────────────────────────────────────
// Lightweight Org-mode → HTML converter for import-report-*.org files.
// Handles: #+TITLE/KEYWORDS header, * headings, #+BEGIN_SRC/QUOTE/EXAMPLE,
// org pipe tables, - lists, inline ~code~ *bold* /italic/ markup.
// Output uses standard HTML elements (.mdv-content h1/h2/table/pre/blockquote)
// so the existing CSS applies without modification (except .org-meta below).

function _orgEsc(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function _orgInline(s) {
  let r = _orgEsc(s);
  // ~code~ and =verbatim=
  r = r.replace(/~([^~\n]{1,100})~/g,    '<code>$1</code>');
  r = r.replace(/=([^=\n]{1,100})=/g,    '<code>$1</code>');
  // *bold* — only between word boundaries / spaces (avoid false matches in tables)
  r = r.replace(/(^|[\s(])\*([^*\n]{1,120})\*(?=$|[\s),.])/gm, '$1<strong>$2</strong>');
  // /italic/
  r = r.replace(/(^|[\s(])\/([^/\n]{1,80})\/(?=$|[\s),.])/gm, '$1<em>$2</em>');
  return r;
}

function _orgTable(lines) {
  const isSep = l => /^\s*\|[-+| \t]+\|\s*$/.test(l) && !/[^|\-+ \t]/.test(l);
  const dataLines = lines.filter(l => !isSep(l));
  const sepIdx    = lines.findIndex(isSep);

  function rowHtml(line, tag) {
    const cells = line.split('|').slice(1, -1).map(c => c.trim());
    return '<tr>' + cells.map(c => `<${tag}>${_orgInline(c)}</${tag}>`).join('') + '</tr>';
  }

  if (sepIdx < 1) {
    // No separator → all tbody
    return '<table>' + dataLines.map(l => rowHtml(l, 'td')).join('') + '</table>';
  }

  const headLines = lines.slice(0, sepIdx).filter(l => !isSep(l));
  const bodyLines = lines.slice(sepIdx + 1).filter(l => !isSep(l));
  return '<table>'
    + '<thead>' + headLines.map(l => rowHtml(l, 'th')).join('') + '</thead>'
    + '<tbody>' + bodyLines.map(l => rowHtml(l, 'td')).join('') + '</tbody>'
    + '</table>';
}

function renderOrgMode(src) {
  const lines = src.split('\n');
  const out   = [];
  let i       = 0;

  // ── Collect #+KEYWORD: header lines at the very top ────────────────────
  const meta = {};
  while (i < lines.length && /^#\+\w/.test(lines[i])) {
    const m = lines[i].match(/^#\+(\w+):\s*(.*)/);
    if (m && !/^(BEGIN|END)_/i.test(m[1])) meta[m[1].toUpperCase()] = m[2].trim();
    i++;
  }

  if (meta.TITLE) out.push(`<h1>${_orgEsc(meta.TITLE)}</h1>`);
  const bits = [];
  if (meta.DATE)    bits.push(`📅 ${_orgEsc(meta.DATE)}`);
  if (meta.SANDBOX) bits.push(`🗂 ${_orgEsc(meta.SANDBOX)}`);
  if (meta.CONTEXT) bits.push(`🏢 ${_orgEsc(meta.CONTEXT)}`);
  if (bits.length) out.push(`<div class="org-meta">${bits.join('&emsp;·&emsp;')}</div>`);

  // ── Body ────────────────────────────────────────────────────────────────
  let paraLines = [];

  function flushPara() {
    const txt = paraLines.join('\n').trim();
    if (txt) out.push(`<p>${_orgInline(txt)}</p>`);
    paraLines = [];
  }

  while (i < lines.length) {
    const line = lines[i];

    // Ignore stray #+KEY: lines in body
    if (/^#\+\w+:/.test(line) && !/^#\+(BEGIN|END)_/i.test(line)) { i++; continue; }

    // #+BEGIN_xxx … #+END_xxx blocks
    const bm = line.match(/^#\+BEGIN_(\w+)/i);
    if (bm) {
      flushPara();
      const kind = bm[1].toUpperCase();
      const blockLines = [];
      i++;
      while (i < lines.length && !/^#\+END_/i.test(lines[i])) { blockLines.push(lines[i]); i++; }
      i++; // consume #+END_xxx
      const raw = blockLines.join('\n').replace(/^\n+|\n+$/g, '');
      if      (kind === 'SRC')   out.push(`<pre><code>${_orgEsc(raw)}</code></pre>`);
      else if (kind === 'QUOTE') out.push(`<blockquote>${_orgInline(raw)}</blockquote>`);
      else                       out.push(`<pre class="org-example">${_orgEsc(raw)}</pre>`);
      continue;
    }

    // * Headings  ** Sub  *** Sub-sub  (→ h2, h3, h4)
    const hm = line.match(/^(\*+) +(.*)/);
    if (hm) {
      flushPara();
      const lvl = Math.min(hm[1].length + 1, 5); // * → h2, ** → h3, *** → h4, **** → h5
      const _headId = hm[2].toLowerCase().replace(/[^a-z0-9_\u00C0-\u024F]+/g, '-').replace(/^-|-$/g, '');
      out.push(`<h${lvl} id="${_headId}">${_orgInline(hm[2])}</h${lvl}>`);
      i++; continue;
    }

    // Org pipe tables
    if (/^\s*\|/.test(line)) {
      flushPara();
      const tLines = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { tLines.push(lines[i]); i++; }
      out.push(_orgTable(tLines));
      continue;
    }

    // - / + Unordered list
    if (/^[ \t]*[-+] /.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^[ \t]*[-+] /.test(lines[i])) {
        items.push(lines[i].replace(/^[ \t]*[-+] /, ''));
        i++;
      }
      out.push('<ul>' + items.map(t => `<li>${_orgInline(t)}</li>`).join('') + '</ul>');
      continue;
    }

    // N. Ordered list
    if (/^[ \t]*\d+\. /.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^[ \t]*\d+\. /.test(lines[i])) {
        items.push(lines[i].replace(/^[ \t]*\d+\. /, ''));
        i++;
      }
      out.push('<ol>' + items.map(t => `<li>${_orgInline(t)}</li>`).join('') + '</ol>');
      continue;
    }

    // Blank line → flush paragraph
    if (/^\s*$/.test(line)) { flushPara(); i++; continue; }

    // Regular text line → accumulate
    paraLines.push(line);
    i++;
  }

  flushPara();
  return out.join('\n');
}

// ─── MARKDOWN REPORT VIEWER ─────────────────────────────────────
// Displays the real content of a .md report (explain-/synthese-/
// compliance-report-) rendered as HTML via marked.js.
async function openMdView(sbId, entityId, projId, filename) {
  _mdvCtx = { sbId, entityId, projId, filename };
  document.getElementById('mdv-title').textContent = filename;
  document.getElementById('mdv-sub').textContent = `${sbId} / ${entityId} / ${projId}`;
  document.getElementById('mdv-content').innerHTML = 'Chargement…';
  const crossArea = document.getElementById('mdv-cross-area');
  if (crossArea) crossArea.innerHTML = '';
  updateMdvTerminalArea(sbId, entityId, projId, filename);
  document.getElementById('md-view-overlay').hidden = false;

  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/entities/${entityId}/projects/${projId}/reports/${filename}`);
    if (!r.ok) throw new Error(await r.text());
    const text = await r.text();
    const isOrg = filename.endsWith('.org');
    document.getElementById('mdv-content').innerHTML =
      isOrg
        ? renderOrgMode(text)
        : (typeof marked !== 'undefined') ? marked.parse(text) : `<pre>${text}</pre>`;
    updateMdvCrossArea(filename, text);
  } catch (e) {
    document.getElementById('mdv-content').innerHTML =
      `<div style="color:var(--error);font-size:12px">Impossible de charger ${filename} : ${e.message}</div>`;
    if (crossArea) crossArea.innerHTML = '';
  }
}

function closeMdView() {
  _mdvCtx = null;
  _mdvRuleCtx = null;
  const toggle = document.getElementById('mdv-rule-toggle');
  if (toggle) toggle.hidden = true;
  document.getElementById('md-view-overlay').hidden = true;
}

// "💾 Save as HTML/PDF" button in the Markdown viewer panel — calls
// server.js § ROUTE export directly (scripts/md2html.py / md2pdf.py as a
// subprocess, never via an ECA skill — deterministic conversion, no LLM
// required). Direct download of the converted file; nothing is persisted
// in the sandbox.
async function exportMdReport(format) {
  if (!_mdvCtx) return;
  const { sbId, entityId, projId, filename } = _mdvCtx;
  const url = `${API}/api/sandboxes/${sbId}/entities/${entityId}/projects/${projId}/reports/${filename}/export/${format}`;

  try {
    const r = await fetch(url);
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${r.status}`);
    }
    const blob = await r.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename.replace(/\.(md|org)$/, `.${format}`);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
  } catch (e) {
    showNotification({ type: 'error', message: `Export ${format.toUpperCase()} échoué.`, detail: e.message });
  }
}

// "🖥️ Terminal ECA" button in the Markdown viewer footer — visible only for
// explain-*.md reports (explicit request; other kinds — synthese-/compliance-report-
// already have their own terminal button on their row in the report lists,
// cf. pvReportButtons/openHistoryModal). Opens the ECA terminal at 'report'
// level, same parameter convention as other entry points (explainFile set,
// syntheseFile null).
function updateMdvTerminalArea(sbId, entityId, projId, filename) {
  const area = document.getElementById('mdv-terminal-area');
  if (!area) return;

  const isExplain = filename && filename.startsWith('explain-') && filename.endsWith('.md');
  if (!isExplain) { area.innerHTML = ''; return; }

  const proj = (PROJECTS[sbId] || []).find(p => p.id === projId);
  const projName = (proj?.name || '').replace(/'/g, "\\'");

  area.innerHTML = `<button class="btn btn-ghost btn-sm"
    title="Terminal ECA — ${filename}"
    onclick="openLevelTerminal('report', {sbId:'${sbId}', entityId:'${entityId}', projId:'${projId}', projName:'${projName}', reportFile:'${filename}', explainFile:'${filename}', syntheseFile:null})">🖥️ Terminal ECA</button>`;
}

// ─── CROSS-CHECK STATUS (explain-*.md viewer) ─────────────────────────────
//
// Detects whether the explain report has already been enriched by chorus-complete-report
// (Phase C4 inserts "Vérification croisée (chorus-complete-report, YYYY-MM-DD)").
// Displays either an "enriched" badge (green) or a "Cross-check source" button
// that opens the ECA terminal pre-contextualised with the chorus-complete-report command.

function updateMdvCrossArea(filename, content) {
  const crossArea = document.getElementById('mdv-cross-area');
  if (!crossArea) return;

  // Applies only to explain-*.md reports
  const isExplain = filename && filename.startsWith('explain-') && filename.endsWith('.md');
  if (!isExplain) { crossArea.innerHTML = ''; return; }

  const status = detectCompleteReportDone(content);

  if (status && status.kind === 'nothing') {
    // Zero-target guard — nothing to cross-check (no ❓ uncertain elements).
    // Neutral badge distinct from "✅ Cross-checked with source": the cross-check
    // did run, but there was structurally nothing to do. Prevents a user,
    // seeing the "🔀 Cross-check source" button still active, from re-running
    // the skill in a loop thinking it never ran.
    crossArea.innerHTML =
      `<span class="mdv-cross-badge mdv-cross-badge-neutral" title="chorus-complete-report a été exécuté — aucun élément ❓ incertain à cross-checker dans ce rapport, relancer ne changera rien">` +
      `✅ Croisé avec source` +
      `<span class="mdv-cross-date">${status.date}</span>` +
      `</span>`;
  } else if (status) {
    // Already enriched — informational badge
    crossArea.innerHTML =
      `<span class="mdv-cross-badge" title="Ce rapport a été enrichi par croisement avec le document source via chorus-complete-report">` +
      `✅ Croisé avec source` +
      `<span class="mdv-cross-date">${status.date}</span>` +
      `</span>`;
  } else {
    // Not yet enriched — button to launch the cross-check
    crossArea.innerHTML =
      `<button class="btn btn-ghost btn-sm" onclick="openMdvCrossCheckTerminal()" ` +
      `title="Croiser les éléments incertains (❓) de ce rapport avec le document source original — chorus-complete-report">` +
      `🔀 Cross-check source</button>`;
  }
}

/**
 * Detects whether an explain-*.md report has already been processed by
 * chorus-complete-report (Phase C4, or its "zero-target guard") from its
 * raw text content. Returns `{ kind, date }` if found, otherwise `null`:
 *   - `kind: 'checked'` — at least one element was actually cross-checked
 *     (one of the 5 classifications ✅ 🛠️ ❓ 🏷️ ⚖️, see chorus-complete-report.md
 *     § Phase C3 Step 4).
 *   - `kind: 'nothing'` — the skill ran but found no ❓ uncertain /
 *     `_a_confirmer` elements to cross-check (zero-target guard, § Phase C1)
 *     — re-running the skill on this report will produce nothing different
 *     as long as no new uncertain elements appear.
 *
 * Recognises the current blockquote format:
 *   > 🔎 **Vérification croisée** (`chorus-complete-report`, YYYY-MM-DD) — <emoji> <label>
 * and the old bold format (backward compat — reports produced before the
 * skill's formatting change, Phase C4):
 *   **<emoji> Vérification croisée (chorus-complete-report, YYYY-MM-DD) :**
 *
 * Shared by updateMdvCrossArea() (simple Markdown viewer, 👁️) and
 * openReportView() (report-view modal / filterable table, 📝 Complete button)
 * — without this factorisation, the two display points of the "cross-check
 * already done?" button diverged and could show contradictory states for
 * the same file.
 */
function detectCompleteReportDone(content) {
  if (!content) return null;
  const m = content.match(
    /(?:>\s*🔎\s*\*\*Vérification croisée\*\*\s*\(`?chorus-complete-report`?,\s*(\d{4}-\d{2}-\d{2})\)\s*—\s*(ℹ️|[✅🛠️❓🏷️⚖️])|\*\*(ℹ️|[✅🛠️❓🏷️⚖️])\s*Vérification croisée\s*\(chorus-complete-report,\s*(\d{4}-\d{2}-\d{2})\))/
  );
  if (!m) return null;
  const date  = m[1] || m[4];
  const emoji = m[2] || m[3];
  return { kind: emoji === 'ℹ️' ? 'nothing' : 'checked', date };
}

/**
 * Ouvre le terminal ECA pré-contextualisé et lance chorus-complete-report.
 * Extrait le slug timestamp (YYYYMMDD-HHMMSS) depuis le nom du fichier explain.
 */
function openMdvCrossCheckTerminal() {
  const ctx = _mdvCtx;
  if (!ctx) return;

  const { sbId, entityId, projId, filename } = ctx;
  // Slug timestamp : dernière occurrence de YYYYMMDD-HHMMSS avant .md
  const slug = (filename.match(/(\d{8}-\d{6})\.md$/) || [])[1] || null;

  // Resolve the synthese-*.md file linked to the same run (same slug) —
  // without this, the 'report' terminal would systematically show "⚠ absent"
  // for the synthesis even when it actually existed on disk: this function
  // never passed syntheseFile to openLevelTerminal(), only explainFile
  // (see the same resolution logic in openRvTerminal() above, reapplied
  // here for this distinct entry point — opened from the simple Markdown
  // viewer 👁️, not from the report-view modal).
  const proj = (PROJECTS[sbId] || []).find(p => p.id === projId);
  const matchRun = slug
    ? (proj?.reports || []).find(r => r.kind === 'run' && (r.label || '').includes(slug))
    : null;
  const syntheseFile = matchRun?.synthese_file || null;

  const cmd = slug
    ? `chorus-complete-report ${sbId} ${entityId} --slug ${slug}`
    : `chorus-complete-report ${sbId} ${entityId}`;

  closeMdView();

  openLevelTerminal('report', {
    sbId,
    entityId,
    projId,
    projName: projId,
    reportFile: slug ? `run-report-${slug}.json` : filename,
    explainFile: filename,
    syntheseFile,
  }, cmd);
}

// ─── AGENT KB ORG VIEWER ────────────────────────────────────────
// Displays the full real content of agent/chorus/<slug>.org (the
// "👁️ Details" button in the Agents tab) — same modal as the markdown
// viewer, with a lightweight org→markdown preprocessor for correct
// rendering via marked.js. The file is still served as-is by the backend —
// no data is reformulated, only the presentation syntax is adapted.
// Two pitfalls to handle, both related to org table indentation
// (tables in agent/chorus/*.org are indented under their heading,
// e.g. "  |-----+-----|"):
//   1. marked.js (GFM) requires a flush-left table — an indented table
//      is simply not recognised as a table (rendered as plain text with
//      visible pipe characters, unreadable).
//   2. org marks column intersections on the separator row with "+"
//      ("|-----+------+-----|" — NO internal "|", only at the two ends).
//      Markdown requires a "|" at EVERY intersection ("|-----|------|-----|").
//      The "+" org characters must therefore be converted to "|" markdown
//      — not to "-" (which would merge all columns into one giant cell,
//      equally unreadable).
function orgToMarkdownLite(text) {
  const lines = text.split('\n').map(line => {
    const trimmed = line.trim();
    if (!/^\|.*\|$/.test(trimmed)) return line;
    // Table row (data or separator) — always un-indented for marked.
    // If it is a separator row (only -/+/:/spaces between the bars),
    // convert org "+" (intersections) to markdown "|".
    if (/^\|[\-+:\s]+\|$/.test(trimmed)) return trimmed.replace(/\+/g, '|');
    return trimmed;
  });
  return lines.join('\n')
    .replace(/^(\*+)(\s+)/gm, (m, stars) => '#'.repeat(stars.length) + ' ')
    .replace(/^#\+\w+:.*$/gm, '');
}

async function openAgentOrgView(slug, highlightRuleId) {
  if (!currentSandbox) return;
  const sbId = currentSandbox.id;
  _mdvCtx = null;  // pas un rapport explain — pas de cross-check
  _mdvRuleCtx = null;
  const ruleToggle = document.getElementById('mdv-rule-toggle');
  if (ruleToggle) ruleToggle.hidden = true;
  const crossArea = document.getElementById('mdv-cross-area');
  if (crossArea) crossArea.innerHTML = '';
  document.getElementById('mdv-title').textContent = `${slug}.org`;
  document.getElementById('mdv-sub').textContent = `${sbId} / agent/chorus/${slug}.org`;
  document.getElementById('mdv-content').innerHTML = 'Chargement…';
  document.getElementById('md-view-overlay').hidden = false;

  // WEB-043 : chorus_agent_org MCP avec fallback /api/sandboxes/:id/agents/:slug/org
  try {
    let text = null;
    try {
      const d = await mcpFetch('chorus_agent_org', { sandbox: sbId, agent_slug: slug });
      if (d.ok && d.content) text = d.content;
    } catch (mcpErr) {
      if (!mcpErr.isMcpDown) throw mcpErr;
    }
    if (!text) {
      const r = await fetch(`${API}/api/sandboxes/${sbId}/agents/${slug}/org`);
      if (!r.ok) throw new Error((await r.json().catch(()=>({error:r.statusText}))).error || r.statusText);
      text = await r.text();
    }
    document.getElementById('mdv-content').innerHTML =
      (typeof marked !== 'undefined') ? marked.parse(orgToMarkdownLite(replaceRuleHeadingsWithTable(text))) : `<pre>${text}</pre>`;
    mdvMakeRuleCatalogClickable(slug, highlightRuleId);
  } catch (e) {
    document.getElementById('mdv-content').innerHTML =
      `<div style="color:var(--error);font-size:12px">Impossible de charger ${slug}.org : ${e.message}</div>`;
  }
}

// Post-traitement DOM du rendu Markdown standard de agent/chorus/<slug>.org :
// rend chaque ligne de la vraie table "Rule catalog" (| # | Rule | Purpose |
// Corpus §/p. |, ou toute variante avec une colonne "Rule") cliquable →
// ouvre le viewer org/YAML de cette règle (openRuleView). C'est l'UNIQUE
// point d'entrée vers ce viewer — openSandboxCorpus() (carte Agent) ne fait
// plus qu'appeler openAgentOrgView(slug, ruleId) pour scroller/surligner la
// ligne correspondante, jamais openRuleView() directement.
function mdvMakeRuleCatalogClickable(slug, highlightRuleId) {
  const content = document.getElementById('mdv-content');
  // Trouve la table dont l'en-tête contient une colonne "Rule" — repère le
  // <table> via son premier <th> correspondant (insensible à la casse/accents
  // du libellé exact de colonne, ex: "Rule" ou "Règle").
  const tables = content.querySelectorAll('table');
  let targetTable = null;
  for (const t of tables) {
    const headers = [...t.querySelectorAll('thead th')].map(th => th.textContent.trim().toLowerCase());
    // Accepte : colonne "rule" (format standard) OU "fichier yaml" / "fichier" (sandbox 01)
    if (headers.includes('rule') || headers.some(h => /^fichier(\s+yaml)?$/i.test(h))) {
      targetTable = t; break;
    }
  }
  if (!targetTable) return;
  const headers = [...targetTable.querySelectorAll('thead th')].map(th => th.textContent.trim().toLowerCase());
  // Colonne rule : priorité "rule", fallback "fichier yaml" / "fichier"
  const ruleCol = headers.indexOf('rule') !== -1
    ? headers.indexOf('rule')
    : headers.findIndex(h => /^fichier(\s+yaml)?$/i.test(h));
  const numCol  = headers.indexOf('#');
  if (ruleCol === -1) return;
  let highlightRow = null;
  targetTable.querySelectorAll('tbody tr').forEach(tr => {
    const cells = tr.querySelectorAll('td');
    const ruleCell = cells[ruleCol];
    if (!ruleCell) return;
    const name = ruleCell.textContent.trim();
    if (!name) return;
    // Même reconstruction d'id composite que côté serveur
    // (chorus/parser.js extractRuleCatalogue Format B) — nécessaire quand
    // "#" et "Rule" sont deux colonnes séparées (ex: 05-CC-3.1.4,
    // "R01" + "component-identifier-grammar") pour retomber sur le nom
    // réel du fichier YAML (R01-component-identifier-grammar.yml).
    const num = numCol !== -1 ? (cells[numCol]?.textContent.trim() || '') : '';
    // "Fichier YAML" (sandbox 01) : retirer l'extension .yml pour obtenir l'id
    const cleanName = name.replace(/\.yml$/i, '');
    const ruleId = (num && !new RegExp(`^${num}[-_]`, 'i').test(cleanName)) ? `${num}-${cleanName}` : cleanName;
    tr.style.cursor = 'pointer';
    tr.addEventListener('click', () => openRuleView(slug, ruleId));
    tr.addEventListener('mouseenter', () => { tr.style.background = 'var(--bg-hover,rgba(255,255,255,.04))'; });
    tr.addEventListener('mouseleave', () => { if (tr !== highlightRow) tr.style.background = ''; });
    if (highlightRuleId && ruleId === highlightRuleId) highlightRow = tr;
  });
  if (highlightRow) {
    highlightRow.scrollIntoView({ block: 'center' });
    highlightRow.style.outline = '2px solid var(--accent,#0A84FF)';
    highlightRow.style.outlineOffset = '-1px';
    setTimeout(() => { highlightRow.style.outline = ''; }, 2500);
  }
}

// ─── RULE VIEWER (org ↔ YAML toggle) ───────────────────────────────────
// Déclenché par un clic sur une ligne de la liste dépliable "Rule catalog"
// d'une carte Agent (sbc-agents-list). Réutilise l'overlay générique
// md-view-overlay plutôt qu'un nouveau composant — ajoute seulement un
// toggle org/yaml dans son header (caché pour tout autre usage du viewer).
let _mdvRuleCtx = null;  // { sbId, slug, ruleId, orgText, yamlText, view: 'org'|'yaml' }

// Convention de nommage confirmée 1:1 sur tous les sandboxes inspectés :
// le fichier YAML d'une règle porte exactement le même nom que son id
// (ex: règle "R02-adv-tds-design-level-sufficient" → fichier
// "R02-adv-tds-design-level-sufficient.yml"), que l'agent.org utilise le
// format table pipe ("* Rule catalog") ou l'ancien format heading
// ("** Rule: <id>") — cf. chorus/parser.js extractRuleCatalogue().
function ruleYamlFilename(ruleId) {
  return `${ruleId}.yml`;
}

async function openRuleView(slug, ruleId) {
  if (!currentSandbox) return;
  const sbId = currentSandbox.id;
  _mdvCtx = null;  // pas un rapport explain — pas de cross-check
  const crossArea = document.getElementById('mdv-cross-area');
  if (crossArea) crossArea.innerHTML = '';

  const ymlFile = ruleYamlFilename(ruleId);
  _mdvRuleCtx = { sbId, slug, ruleId, orgText: null, yamlText: null, view: 'org' };

  document.getElementById('mdv-title').textContent = ruleId;
  document.getElementById('mdv-sub').textContent = `${sbId} / agent/chorus/${slug}.org`;
  document.getElementById('mdv-content').innerHTML = 'Chargement…';
  document.getElementById('md-view-overlay').hidden = false;

  const toggle = document.getElementById('mdv-rule-toggle');
  if (toggle) toggle.hidden = false;
  mdvRuleUpdateToggleStyle();

  // WEB-043 : chorus_agent_org MCP avec fallback
  try {
    let text = null;
    try {
      const d = await mcpFetch('chorus_agent_org', { sandbox: sbId, agent_slug: slug });
      if (d.ok && d.content) text = d.content;
    } catch (mcpErr) {
      if (!mcpErr.isMcpDown) throw mcpErr;
    }
    if (!text) {
      const r = await fetch(`${API}/api/sandboxes/${sbId}/agents/${slug}/org`);
      if (!r.ok) throw new Error((await r.json().catch(()=>({error:r.statusText}))).error || r.statusText);
      text = await r.text();
    }
    _mdvRuleCtx.orgText = text;
  } catch (e) {
    document.getElementById('mdv-content').innerHTML =
      `<div style="color:var(--error);font-size:12px">Impossible de charger ${slug}.org : ${e.message}</div>`;
    return;
  }
  mdvRuleRenderOrg();
}

// ── Synthèse d'une vraie table Markdown "Rule catalog" à partir des blocs
// heading "** Rule: <id>" (format agents historiques — ex: crypto-alea.org,
// qui n'a pas de table "* Rule catalog" du tout, contrairement au format
// pipe des agents récents type 05-CC-3.1.4). Remplace chaque bloc heading
// par UNE ligne de table (`| <id> | <Intent tronqué> |`), afin que
// marked.parse produise une vraie <table> cliquable, identique en
// comportement à celle déjà présente sur les agents au format pipe
// (cf. mdvMakeRuleCatalogClickable qui cherche une colonne "Rule").
// Le détail complet de chaque règle (CHERCHER/CONDITION/...) reste
// accessible via openRuleView() au clic sur la ligne — rien n'est perdu,
// juste déplacé hors du flux de lecture linéaire du panneau Détails.
function replaceRuleHeadingsWithTable(orgText) {
  const lines = orgText.split('\n');
  // Format A (historique) : ** Rule: R01-nom-de-la-regle
  const headingReA = /^\*\*\s+Rule:\s*(.+?)\s*$/i;
  // Format B (sandbox 03) : ** R01 — Description courte  (ou ** R01 — Description ✅)
  // L'ID est le préfixe RNN, l'intent est le reste après le tiret/em-dash.
  const headingReB = /^\*\*\s+(R\d+(?:[A-Z]|bis|ter)?)\s*[—–-]+\s*(.+?)\s*$/i;
  const out = [];
  let i = 0;
  let tableRows = null;
  let currentSection = '';   // libellé de la section * Règles en cours (pour regrouper)
  const flushTable = () => {
    if (tableRows && tableRows.length) {
      out.push('| Rule | Intent |', '|---|---|', ...tableRows, '');
    }
    tableRows = null;
  };
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    const mA = trimmed.match(headingReA);
    const mB = trimmed.match(headingReB);
    if (!mA && !mB) {
      flushTable();
      out.push(lines[i]);
      i++;
      continue;
    }
    let ruleId, intent;
    if (mA) {
      ruleId = mA[1].trim();
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\*+\s/.test(lines[j].trim())) { end = j; break; }
      }
      const blockLines = lines.slice(i + 1, end);
      const fields = parseRuleFields(blockLines);
      const intentField = fields.find(f => f.label.toLowerCase() === 'intent');
      intent = (intentField?.value || '').replace(/\|/g, '\\|');
      i = end;
    } else {
      // Format B — l'ID est le premier groupe (R01), l'intent est la description
      ruleId = mB[1].trim();
      intent = mB[2].trim().replace(/\|/g, '\\|');
      // Consommer toutes les lignes de détail jusqu'au prochain heading
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\*+\s/.test(lines[j].trim())) { end = j; break; }
      }
      i = end;
    }
    tableRows = tableRows || [];
    tableRows.push(`| ${ruleId} | ${intent} |`);
  }
  flushTable();
  return out.join('\n');
}

// ── Extraction du bloc heading "** Rule: <id>" depuis le texte org brut ──
// Ne dépend pas du HTML déjà rendu par marked (qui a aplati l'indentation
// et perdu la frontière exacte des labels) — reparse directement le texte
// source, avec la même liste de labels que chorus/parser.js extractRuleCatalogue()
// (fieldRe) plus Intent qui est traité à part dans le parser.
const RULE_FIELD_LABELS = ['Intent', 'CHERCHER', 'FIND', 'CONDITION', 'EXCEPTION',
  'ACTION', 'EFFET', 'Notes', 'Signature', 'Description', 'Called by', 'Exported'];

function extractRuleHeadingBlock(orgText, ruleId) {
  const lines = orgText.split('\n');
  const escId = ruleId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingRe = new RegExp(`^\\*\\*\\s+Rule:\\s*${escId}\\s*$`, 'i');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headingRe.test(lines[i].trim())) { start = i; break; }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\*+\s/.test(lines[i].trim())) { end = i; break; }
  }
  return lines.slice(start + 1, end);
}

// Parse un bloc de lignes "** Rule: <id>" (hors heading) en une liste
// ordonnée [{ label, value }] — regroupe les lignes de continuation
// indentées (3+ espaces, sans nouveau label) sous le label précédent.
function parseRuleFields(blockLines) {
  const labelRe = new RegExp(`^\\s*(${RULE_FIELD_LABELS.join('|')})\\s*:\\s*(.*)$`, 'i');
  const fields = [];
  let current = null;
  for (const line of blockLines) {
    const m = line.match(labelRe);
    if (m) {
      if (current) fields.push(current);
      current = { label: m[1], value: m[2].trim() };
      continue;
    }
    if (current && /^\s{3,}\S/.test(line)) {
      current.value += (current.value ? ' ' : '') + line.trim();
      continue;
    }
    // Ligne hors label connu et hors continuation (ex: paragraphe de
    // commentaire libre type "⚠️ Limitation...") — rattachée au dernier
    // label en cours si elle est elle-même indentée, sinon ignorée ici
    // (reste visible uniquement dans la vue YAML/brute).
    if (current && line.trim() && /^\s+\S/.test(line)) {
      current.value += (current.value ? ' ' : '') + line.trim();
    }
  }
  if (current) fields.push(current);
  return fields;
}

// Rendu HTML structuré d'une règle : libellés en gras, valeurs des champs
// techniques (CHERCHER/FIND/CONDITION/EXCEPTION/ACTION/EFFET) en <code>,
// les champs textuels (Intent/Notes/Description/...) en paragraphe normal.
// ⚠️ Doit produire du HTML strictement flush-left (aucune ligne de sortie
// indentée de 4+ espaces) : CommonMark/marked interprète toute ligne
// indentée à 4+ espaces comme un bloc de code littéral (échappé), pas comme
// du HTML brut — d'où l'utilisation de .replace(/\n\s*/g, '') ci-dessous sur
// le résultat final plutôt que des template strings multi-lignes indentées.
const RULE_CODE_FIELDS = new Set(['CHERCHER', 'FIND', 'CONDITION', 'EXCEPTION', 'ACTION', 'EFFET']);

function renderRuleFieldsHtml(fields, ruleId) {
  const rows = fields.map(f => {
    const isCode = RULE_CODE_FIELDS.has(f.label.toUpperCase()) || RULE_CODE_FIELDS.has(f.label);
    const valueHtml = isCode
      ? `<code class="mono" style="font-size:12px;white-space:pre-wrap;word-break:break-word">${escapeHtml(f.value)}</code>`
      : `<span style="white-space:pre-wrap">${escapeHtml(f.value)}</span>`;
    return `<div style="display:flex;gap:12px;padding:8px 0;border-bottom:1px solid var(--border,#30363d)"><div style="flex:0 0 110px;font-weight:700;font-size:11px;color:var(--accent,#0A84FF);text-transform:uppercase;letter-spacing:.3px">${escapeHtml(f.label)}</div><div style="flex:1;font-size:12px;line-height:1.5">${valueHtml}</div></div>`;
  }).join('');
  return `<div style="font-size:14px;font-weight:700;margin-bottom:10px;font-family:'JetBrains Mono',monospace">${escapeHtml(ruleId)}</div><div>${rows}</div>`;
}

// Mini-parseur de table pipe org-mode — réplique volontairement
// chorus/parser.js extractOrgTable() (module Node, non disponible côté
// client navigateur) plutôt que de l'importer, pour éviter toute dépendance
// cross-bundle. Garder les deux implémentations synchronisées si l'une
// évolue (même tolérance "ligne blanche ne clôt pas la table").
function _clientExtractOrgTable(content, headingRegex) {
  const lines = content.split('\n');
  const idx = lines.findIndex(l => headingRegex.test(l.trim()));
  if (idx === -1) return [];
  const rows = [];
  for (let i = idx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('|')) {
      if (trimmed === '') continue;
      if (rows.length) break;
      if (/^\*+\s+\S/.test(trimmed)) break;
      continue;
    }
    if (/^\|[-+|]+\|?$/.test(trimmed)) continue;
    rows.push(trimmed.split('|').slice(1, -1).map(c => c.trim()));
  }
  return rows;
}

// Extrait, depuis une table pipe "* Rule catalog" (format récent — colonnes
// "# | Rule | Purpose | Corpus §/p.", où "#" porte l'id R0N et "Rule" le
// nom/slug de la règle), la ligne correspondant à `ruleId` et la restitue
// sous forme de champs structurés compatibles avec renderRuleFieldsHtml().
// `ruleId` peut être soit l'id de colonne "#" (ex: "R01"), soit le nom
// composé "R01-component-identifier-grammar" (convention de nommage YAML
// 1:1 — cf. ruleYamlFilename()) : les deux formes sont acceptées pour rester
// cohérent avec l'appelant (openRuleView() passe l'id tel qu'extrait de
// extractRuleCatalogue(), qui concatène déjà "#"-"Rule" dans certains flux).
function extractRuleCatalogTableFields(orgText, ruleId) {
  const tableRows = _clientExtractOrgTable(orgText, /^\*\s+Rule\s+catalog(ue)?\b/i);
  if (!tableRows.length) return null;
  const header = tableRows[0].map(h => h.toLowerCase());
  const numCol     = header.findIndex(h => h === '#');
  const nameCol    = header.findIndex(h => /^rule$/.test(h));
  const purposeCol = header.findIndex(h => /^purpose$/.test(h));
  const corpusCol  = header.findIndex(h => /corpus/.test(h));
  if (nameCol === -1) return null;

  const match = tableRows.slice(1).find(r => {
    const num  = numCol  !== -1 ? (r[numCol]  || '').trim() : '';
    const name = nameCol !== -1 ? (r[nameCol] || '').trim() : '';
    const composite = num && name ? `${num}-${name}` : name;
    return ruleId === num || ruleId === name || ruleId === composite;
  });
  if (!match) return null;

  const fields = [];
  if (nameCol !== -1 && match[nameCol]) fields.push({ label: 'Rule', value: match[nameCol].trim() });
  if (purposeCol !== -1 && match[purposeCol]) fields.push({ label: 'Purpose', value: match[purposeCol].trim() });
  if (corpusCol !== -1 && match[corpusCol]) fields.push({ label: 'Corpus', value: match[corpusCol].trim() });
  return fields.length ? fields : null;
}

// Rend la vue "org" d'une règle. Essaie dans l'ordre :
//  1. bloc heading "** Rule: <id>" (ancien format, ex: 03-ETSI)
//  2. ligne de la table pipe "* Rule catalog" (format récent, ex: 05-CC-3.1.4)
// Si aucun des deux n'est reconnu, retombe sur l'ancien rendu Markdown brut
// du fichier entier avec surlignage/scroll.
function mdvRuleRenderOrg() {
  if (!_mdvRuleCtx || !_mdvRuleCtx.orgText) return;
  _mdvRuleCtx.view = 'org';
  mdvRuleUpdateToggleStyle();
  const content = document.getElementById('mdv-content');
  const ruleId = _mdvRuleCtx.ruleId;

  const blockLines = extractRuleHeadingBlock(_mdvRuleCtx.orgText, ruleId);
  if (blockLines) {
    const fields = parseRuleFields(blockLines);
    if (fields.length) {
      content.innerHTML = renderRuleFieldsHtml(fields, ruleId);
      return;
    }
  }

  const tableFields = extractRuleCatalogTableFields(_mdvRuleCtx.orgText, ruleId);
  if (tableFields) {
    content.innerHTML = renderRuleFieldsHtml(tableFields, ruleId);
    return;
  }

  // Repli : rendu Markdown brut + surlignage/scroll (comportement précédent).
  const html = (typeof marked !== 'undefined')
    ? marked.parse(orgToMarkdownLite(_mdvRuleCtx.orgText))
    : `<pre>${escapeHtml(_mdvRuleCtx.orgText)}</pre>`;
  content.innerHTML = html;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_ELEMENT);
  let target = null;
  while (walker.nextNode()) {
    const el = walker.currentNode;
    if (el.children.length) continue;  // ne considérer que les feuilles
    if ((el.textContent || '').includes(ruleId)) { target = el; break; }
  }
  if (target) {
    target.scrollIntoView({ block: 'center' });
    target.style.outline = '2px solid var(--accent,#0A84FF)';
    target.style.outlineOffset = '2px';
    target.style.borderRadius = '3px';
    setTimeout(() => { target.style.outline = ''; target.style.outlineOffset = ''; }, 2500);
  }
}

// Rendu syntax-highlighted du YAML de règle via highlight.js (langage Perl).
// Choix de `perl` plutôt que `yaml` comme langage de coloration : un fichier
// de règle Chorus mélange quelques clés YAML (RULE:/FIND:/EXCEPTION:/ACTION:)
// avec du code Perl embarqué dans des blocs `|` (sigils $/@/%, ->, opérateurs,
// mots-clés my/for/unless/push...) — c'est ce code Perl qui a le plus besoin
// d'être mis en valeur, et un highlighter YAML le traiterait comme une simple
// chaîne de bloc scalaire sans aucune coloration interne. `perl` colore
// correctement tout le corps du fichier ; les quelques lignes de clés YAML
// restent en texte neutre (acceptable, déjà visuellement distinctes par leur
// position en tête de ligne).
function mdvHighlightYaml(text) {
  if (typeof hljs === 'undefined') return `<pre class="mono" style="font-size:12px;white-space:pre-wrap;word-break:break-word">${escapeHtml(text)}</pre>`;
  const html = hljs.highlight(text, { language: 'perl', ignoreIllegals: true }).value;
  return `<pre class="mono hljs" style="font-size:12px;white-space:pre-wrap;word-break:break-word;background:transparent;padding:0"><code>${html}</code></pre>`;
}

async function mdvRuleRenderYaml() {
  if (!_mdvRuleCtx) return;
  _mdvRuleCtx.view = 'yaml';
  mdvRuleUpdateToggleStyle();
  const content = document.getElementById('mdv-content');
  if (_mdvRuleCtx.yamlText != null) {
    content.innerHTML = mdvHighlightYaml(_mdvRuleCtx.yamlText);
    return;
  }
  content.innerHTML = 'Chargement…';
  const { sbId, slug, ruleId } = _mdvRuleCtx;
  const ymlFile = ruleYamlFilename(ruleId);
  // WEB-043 : chorus_rule_content MCP avec fallback /api/sandboxes/:id/rules/...
  try {
    let yamlText = null;
    try {
      const d = await mcpFetch('chorus_rule_content', { sandbox: sbId, agent: slug, rule_id: ruleId });
      if (d.content_raw) yamlText = d.content_raw;
    } catch (mcpErr) {
      if (!mcpErr.isMcpDown) throw mcpErr;
    }
    if (!yamlText) {
      const r = await fetch(`${API}/api/sandboxes/${sbId}/rules/${slug}/${ymlFile}`);
      if (!r.ok) throw new Error((await r.json().catch(()=>({error:r.statusText}))).error || r.statusText);
      yamlText = await r.text();
    }
    _mdvRuleCtx.yamlText = yamlText;
    content.innerHTML = mdvHighlightYaml(yamlText);
  } catch (e) {
    content.innerHTML =
      `<div style="color:var(--error);font-size:12px">Impossible de charger ${ymlFile} : ${e.message}<br>` +
      `<span style="color:var(--text-muted)">Cette règle n'a peut-être pas de fichier YAML propre (ex: générée inline, ou nommage non conforme à la convention R&lt;NN&gt;-slug.yml).</span></div>`;
  }
}

function mdvRuleToggleView(view) {
  if (!_mdvRuleCtx) return;
  if (view === 'yaml') mdvRuleRenderYaml();
  else mdvRuleRenderOrg();
}

function mdvRuleUpdateToggleStyle() {
  if (!_mdvRuleCtx) return;
  const btnOrg  = document.getElementById('mdv-rule-toggle-org');
  const btnYaml = document.getElementById('mdv-rule-toggle-yaml');
  if (!btnOrg || !btnYaml) return;
  const active   = 'background:var(--accent,#0A84FF);color:#fff;cursor:pointer;font-size:11px;padding:3px 10px;line-height:1.4;border:none';
  const inactive = 'background:none;color:var(--text-secondary);cursor:pointer;font-size:11px;padding:3px 10px;line-height:1.4;border:none';
  btnOrg.style.cssText  = _mdvRuleCtx.view === 'org'  ? active : inactive;
  btnYaml.style.cssText = _mdvRuleCtx.view === 'yaml' ? active : inactive;
}

// ─── SANDBOX CORPUS MODAL ─────────────────────────────────────
// Reconnected to real KB data (agent/chorus/index.org + <slug>.org) via
// GET /api/sandboxes/:sbId/corpus — no more simulated data (SANDBOX_CORPUS
// is retained in the file but is no longer read by this function).
let _sbcCurrentTab = 'corpus';
let _sbcData = null;

// ── _parseOrgTable ────────────────────────────────────────────────────────
// Extrait une table org-mode depuis raw sous un heading matchant headingRegex.
// Retourne { headers: string[], rows: string[][] } ou null si absent.
function _parseOrgTable(raw, headingRegex) {
  const lines = raw.split('\n');
  const hi = lines.findIndex(l => headingRegex.test(l.trim()));
  if (hi === -1) return null;
  const tableLines = [];
  for (let i = hi + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('*')) break;
    if (l.startsWith('|') && !l.startsWith('|---') && !l.startsWith('|--+')) tableLines.push(l);
  }
  if (tableLines.length < 2) return null;
  const split = l => l.split('|').slice(1, -1).map(c => c.trim());
  return { headers: split(tableLines[0]), rows: tableLines.slice(1).map(split) };
}

// ── _parseIndexOrgAgents ───────────────────────────────────────────────────
// Fallback client-side : extrait les agents depuis le contenu brut de index.org
// quand le scanner serveur retourne pipeline=[] (format "* Agents" non encore
// reconnu côté serveur). Réplique la logique de scanSandboxCorpus côté serveur.
function _parseIndexOrgAgents(raw) {
  if (!raw) return [];
  const lines = raw.split('\n');
  // Trouver le heading "* Agents" ou "* Pipeline global"
  const hi = lines.findIndex(l => /^\*\s+(Agents|Pipeline)\b/i.test(l.trim()));
  if (hi === -1) return [];
  // Extraire les lignes de table (commencent par '|') jusqu'au prochain heading
  const tableLines = [];
  for (let i = hi + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('*')) break;          // heading suivant → fin de section
    if (l.startsWith('|') && !l.startsWith('|---')) tableLines.push(l);
  }
  if (tableLines.length < 2) return [];    // besoin d'au moins 1 header + 1 data
  const splitRow = l => l.split('|').slice(1, -1).map(c => c.trim());
  const header = splitRow(tableLines[0]);
  // Détecter le format : "* Agents" (nouveau) ou "* Pipeline global" (ancien)
  const isNewFmt = /slug/i.test(header[1] || '');
  return tableLines.slice(1)
    .map(splitRow)
    .filter(r => r.length >= 5 && /^\d+$/.test(r[0]))
    .map(r => isNewFmt
      ? { pos: r[0], slug: r[1], module: r[2], kb: r[2], status: r[5] || '',
          deferred: parseInt(r[6]) || 0, frames: [], rules: [], ruleFileCount: 0 }
      : { pos: r[0], module: r[1], slug: r[2], kb: r[3], status: r[4],
          deferred: 0, frames: [], rules: [], ruleFileCount: 0 }
    );
}

// ── Section Sources (corpus/sources/) — WEB-008 ──────────────────────────

const CORPUS_TOOLS = {
  '.pdf':  'chorus-pdf',
  '.docx': 'chorus-word',
  '.doc':  'chorus-word',
  '.xlsx': 'chorus-excel',
  '.csv':  'chorus-excel',
  '.xml':  'chorus-xml',
  '.md':   null,
  '.txt':  null,
};

async function renderSbcSources(sbId) {
  const countEl  = document.getElementById('sbc-sources-count');
  const bannerEl = document.getElementById('sbc-sources-kb-banner');
  const listEl   = document.getElementById('sbc-sources-list');
  const badgeEl  = document.getElementById('sbc-sources-kb-badge');
  if (!listEl) return;

  listEl.innerHTML = '<span style="color:var(--text-muted);font-size:12px">Chargement…</span>';

  // WEB-008: lire les flags directement depuis l'API REST (source de vérité fraîche)
  let sources = [], wipPresent = false, kbModeled = false;
  let corpusAddBranches = [], hasImpactReport = false;
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus/sources`);
    if (r.ok) {
      const d = await r.json();
      sources          = d.sources          || [];
      wipPresent       = d.wipPresent        || false;
      kbModeled        = d.kbModeled         || false;
      corpusAddBranches= d.corpusAddBranches || [];
      hasImpactReport  = d.hasImpactReport   || false;
    }
  } catch {}

  // Effacer le "Chargement…"
  listEl.innerHTML = '';

  // Bandeau d'état KB
  if (bannerEl) {
    if (kbModeled) {
      bannerEl.style.background = 'rgba(16,185,129,.08)';
      bannerEl.style.border = '1px solid rgba(16,185,129,.25)';
      bannerEl.innerHTML = '<strong>🟢 KB initialisée</strong> — Ajouter une source est une opération sensible. Une analyse d\'impact sera proposée après conversion.';
      if (badgeEl) badgeEl.textContent = '🟢';
    } else {
      bannerEl.style.background = 'rgba(100,116,139,.08)';
      bannerEl.style.border = '1px solid rgba(100,116,139,.25)';
      bannerEl.innerHTML = '<strong>⚪ KB non initialisée</strong> — Ajoutez vos sources, convertissez-les, puis lancez chorus-feed pour initialiser la KB (Mode A).';
      if (badgeEl) badgeEl.textContent = '⚪';
    }
  }

  // WIP guard
  if (wipPresent) {
    listEl.insertAdjacentHTML('afterbegin', `
      <div style="padding:10px 12px;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.3);
        border-radius:6px;font-size:12px;color:var(--red,#ef4444);margin-bottom:8px">
        ⚠️ <strong>.chorus-wip.md présent</strong> — une opération est en cours sur ce sandbox.
        Les boutons "Analyser l'impact" et "Confirmer et intégrer" sont bloqués jusqu'à sa résolution.
      </div>`);
  }

  // Rapport d'impact disponible
  if (hasImpactReport) {
    listEl.insertAdjacentHTML('afterbegin', `
      <div style="padding:9px 12px;background:rgba(56,189,248,.06);border:1px solid rgba(56,189,248,.25);
        border-radius:6px;font-size:12px;display:flex;align-items:center;gap:10px;margin-bottom:8px">
        <span>📋 Un rapport d'impact est disponible.</span>
        <button class="btn btn-ghost btn-sm" style="font-size:11px;color:var(--accent)"
          onclick="sbcOpenImpactPanel('${sbId}', '')">Voir le rapport</button>
      </div>`);
  }

  // Branches corpus-add/* actives — rollback / merge
  if (corpusAddBranches.length) {
    const branchHtml = corpusAddBranches.map(b => `
      <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;
        background:rgba(16,185,129,.06);border:1px solid rgba(16,185,129,.2);border-radius:6px;font-size:12px">
        <span style="color:var(--green,#10b981);flex:1">🌿 Branche active : <code>${b.branch}</code></span>
        <button class="btn btn-ghost btn-sm" style="font-size:11px"
          onclick="sbcRollback('${sbId}','${b.nnn}','${b.slug}')">↩ Annuler</button>
        <button class="btn btn-primary btn-sm" style="font-size:11px"
          onclick="sbcMerge('${sbId}','${b.nnn}')">✅ Merger</button>
      </div>`).join('');
    listEl.insertAdjacentHTML('beforeend', `<div style="margin-top:8px">${branchHtml}</div>`);
  }

  if (countEl) countEl.textContent = sources.length ? `(${sources.length})` : '';

  if (!sources.length) {
    if (!wipPresent && !hasImpactReport && !corpusAddBranches.length) {
      listEl.innerHTML = '<span style="color:var(--text-muted);font-size:12px">Aucun fichier source déposé.</span>';
    }
    return;
  }

  const statusLabel = { integrated: '✅ intégré', converted: '✅ converti', raw: '⏳ brut' };
  const statusColor = { integrated: 'var(--green,#10b981)', converted: 'var(--accent,#38bdf8)', raw: 'var(--text-muted)' };

  const sourcesHtml = sources.map(src => {
    const tool = CORPUS_TOOLS[src.ext] ?? null;
    const isPassthrough = src.ext === '.md' || src.ext === '.txt';
    const canConvert = src.status === 'raw' && (tool || isPassthrough);
    const canAnalyze = src.status === 'converted' && kbModeled && !wipPresent;

    let actions = '';
    if (canConvert && !isPassthrough && tool) {
      actions = `<button class="btn btn-ghost btn-sm" style="font-size:12px"
        onclick="sbcSourceConvert('${sbId}','${src.filename}','${tool}')">Convertir ▶</button>`;
    } else if (canConvert && isPassthrough) {
      actions = `<button class="btn btn-ghost btn-sm" style="font-size:12px"
        onclick="sbcSourcePassthrough('${sbId}','${src.filename}')">Ajouter au corpus ▶</button>`;
    }
    if (canAnalyze) {
      actions += `<button class="btn btn-ghost btn-sm" style="font-size:12px;color:var(--accent)"
        onclick="sbcSourceAnalyze('${sbId}','${src.filename}')">🔬 Analyser l'impact</button>`;
    }
    if (src.status === 'raw' && !kbModeled && !canConvert) {
      actions = `<span style="font-size:11px;color:var(--text-muted)">dépôt brut</span>`;
    }

    return `<div style="display:flex;align-items:center;gap:8px;padding:7px 10px;
      background:var(--surface-2,#1e293b);border-radius:6px;font-size:13px">
      <span style="color:${statusColor[src.status]};min-width:88px;font-size:12px">${statusLabel[src.status]}</span>
      <span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${src.filename}">📄 ${src.filename}</span>
      ${src.mdFile ? `<span style="font-size:11px;color:var(--text-muted)">→ ${src.mdFile}</span>` : ''}
      <div style="display:flex;gap:4px;flex-shrink:0">${actions}</div>
    </div>`;
  }).join('');

  listEl.insertAdjacentHTML('beforeend', sourcesHtml);

  // Bouton global "Initialiser la KB" si KB vierge et au moins 1 fichier converti
  if (!kbModeled && sources.some(s => s.status === 'converted')) {
    listEl.insertAdjacentHTML('beforeend', `
      <div style="margin-top:10px">
        <button class="btn btn-primary btn-sm"
          onclick="sbcLaunchFeedInit('${sbId}')">🚀 Initialiser la KB (chorus-feed)</button>
      </div>`);
  }
}

async function sbcSourceAdd(evt) {
  if (!currentSandbox) return;
  const files = evt.target.files;
  if (!files.length) return;
  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  try {
    const r = await fetch(`${API}/api/sandboxes/${currentSandbox.id}/corpus/sources`, { method: 'POST', body: fd });
    const d = await r.json();
    if (d.ok) await renderSbcSources(currentSandbox.id);
    else showNotification({ type: 'error', message: 'Erreur upload.', detail: d.error });
  } catch (e) { showNotification({ type: 'error', message: 'Erreur réseau lors de l\'upload.', detail: e.message }); }
  evt.target.value = '';
}

function sbcSourceConvert(sbId, filename, tool) {
  // WEB-038 fix: pass command as 3rd arg (autoCmd) — not as initialPrompt in
  // the context object, which openLevelTerminal never reads for auto-execution.
  const cmd = `${tool} ${sbId} corpus/sources/${filename}`;
  openLevelTerminal('sandbox', { sbId }, cmd);
}

async function sbcSourcePassthrough(sbId, filename) {
  // WEB-008: copie .md/.txt depuis corpus/sources/ vers corpus/NNN-<slug>.md via backend
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus/passthrough`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename }),
    });
    const d = await r.json();
    if (!d.ok) {
      showNotification({ type: 'error', message: 'Passthrough échoué', detail: d.error || '' });
      return;
    }
    showNotification({ type: 'success', message: `✅ ${filename} → corpus/${d.mdFile}` });
    renderSbcSources(sbId);
  } catch (e) {
    showNotification({ type: 'error', message: 'Erreur réseau passthrough', detail: e.message });
  }
}

function sbcSourceAnalyze(sbId, filename) {
  // WEB-008 Phase 2: chorus-corpus-add --dry-run ; affiche rapport d'impact après DONE
  // Guard WIP
  _pendingCorpusAddDone = async () => {
    await renderSbcSources(sbId);
    sbcOpenImpactPanel(sbId, filename);
  };
  const cmd = `chorus-corpus-add ${sbId} corpus/sources/${filename} --dry-run`;
  openLevelTerminal('sandbox', { sbId }, cmd);
}

function sbcLaunchFeedInit(sbId) {
  // WEB-038 fix: same fix
  const cmd = `chorus-feed ${sbId} corpus/`;
  openLevelTerminal('sandbox', { sbId }, cmd);
}

// ── Panneau d'impact corpus-corpus-add — WEB-008 Phase 2 ─────────────────

// État partagé panneau/confirmation
let _sbcCurrentSbId   = null;
let _sbcCurrentFile   = null;
let _sbcStructChange  = false;

async function sbcOpenImpactPanel(sbId, filename) {
  _sbcCurrentSbId  = sbId;
  _sbcCurrentFile  = filename;
  _sbcStructChange = false;

  const overlay  = document.getElementById('corpus-impact-panel-overlay');
  const titleEl  = document.getElementById('corpus-impact-title');
  const contentEl= document.getElementById('corpus-impact-content');
  const flagsEl  = document.getElementById('corpus-impact-flags');
  const scEl     = document.getElementById('corpus-impact-structure-change');
  const confirmBtn = document.getElementById('corpus-impact-confirm-btn');
  if (!overlay || !contentEl) return;

  titleEl.textContent = filename ? `Analyse d'impact — ${filename}` : 'Rapport d\'impact';
  contentEl.innerHTML = '<span style="color:var(--text-muted);font-size:12px">Chargement du rapport…</span>';
  flagsEl.style.display = 'none';
  scEl.style.display = 'none';
  confirmBtn.disabled = false;
  overlay.hidden = false;

  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus/impact-report`);
    const d = await r.json();
    if (!d.ok) {
      contentEl.innerHTML = `<span style="color:var(--red,#ef4444)">${d.error}</span>`;
      return;
    }
    // Rendre le markdown via renderMarkdownInline sur un conteneur
    const div = document.createElement('div');
    div.dataset.rawText = d.content;
    renderMarkdownInline(div);
    contentEl.innerHTML = '';
    contentEl.appendChild(div);

    // Détecter STRUCTURE-CHANGE dans le contenu
    _sbcStructChange = /STRUCTURE.CHANGE.*oui|STRUCTURE.CHANGE.*yes/i.test(d.content);
    if (_sbcStructChange) {
      scEl.style.display = 'block';
      confirmBtn.disabled = true;
      confirmBtn.title = 'STRUCTURE-CHANGE — un re-scoping est requis avant l\'intégration.';
    }

    // Extraire flags présents
    const flags = [];
    if (/STRUCTURE.CHANGE.*oui|STRUCTURE.CHANGE.*yes/i.test(d.content)) flags.push({ label: '🚩 STRUCTURE-CHANGE', color: 'var(--red,#ef4444)' });
    if (/UNKNOWN.VERSION.*oui|UNKNOWN.VERSION.*yes/i.test(d.content))    flags.push({ label: '⚠️ UNKNOWN-VERSION', color: 'var(--orange,#f59e0b)' });
    if (/UNKNOWN.DATE.*oui|UNKNOWN.DATE.*yes/i.test(d.content))          flags.push({ label: '⚠️ UNKNOWN-DATE', color: 'var(--orange,#f59e0b)' });
    if (/XREF.MISSING.*oui|XREF.MISSING.*yes/i.test(d.content))          flags.push({ label: 'ℹ️ XREF-MISSING', color: 'var(--text-secondary)' });
    if (flags.length) {
      flagsEl.style.display = 'flex';
      flagsEl.innerHTML = 'Drapeaux : ' + flags.map(f =>
        `<span style="color:${f.color};font-weight:600;margin-right:8px">${f.label}</span>`).join('');
    }

    // Extraire la classification proposée (pour pré-remplir la confirmation)
    const classMatch = d.content.match(/Classification\s*:\s*(amendment|new-source|context)/i);
    if (classMatch) {
      const sel = document.getElementById('corpus-confirm-kind');
      if (sel) sel.value = classMatch[1].toLowerCase();
      sbcConfirmKindChanged();
    }
  } catch (e) {
    contentEl.innerHTML = `<span style="color:var(--red,#ef4444)">Erreur : ${e.message}</span>`;
  }
}

function sbcCloseImpactPanel() {
  const overlay = document.getElementById('corpus-impact-panel-overlay');
  if (overlay) overlay.hidden = true;
}

function sbcOpenConfirmAdd() {
  if (_sbcStructChange) return;
  const overlay = document.getElementById('corpus-confirm-add-overlay');
  const fileEl  = document.getElementById('corpus-confirm-file');
  const errEl   = document.getElementById('corpus-confirm-error');
  const wipWarn = document.getElementById('corpus-confirm-wip-warn');
  if (!overlay) return;
  if (fileEl) fileEl.textContent = `Fichier : ${_sbcCurrentFile || '(rapport existant)'}`;
  if (errEl)  errEl.textContent = '';
  if (wipWarn) wipWarn.style.display = 'none';
  sbcConfirmKindChanged();
  sbcCloseImpactPanel();
  overlay.hidden = false;
}

function sbcCloseConfirmAdd() {
  const overlay = document.getElementById('corpus-confirm-add-overlay');
  if (overlay) overlay.hidden = true;
}

function sbcConfirmKindChanged() {
  const sel         = document.getElementById('corpus-confirm-kind');
  const srcRow      = document.getElementById('corpus-confirm-source-row');
  const ctxNotice   = document.getElementById('corpus-confirm-context-notice');
  if (!sel) return;
  const val = sel.value;
  if (srcRow)    srcRow.hidden    = (val !== 'amendment');
  if (ctxNotice) ctxNotice.style.display = (val === 'context') ? 'block' : 'none';
}

async function sbcConfirmAdd(force = false) {
  if (!_sbcCurrentSbId) return;
  const sel     = document.getElementById('corpus-confirm-kind');
  const srcId   = document.getElementById('corpus-confirm-source-id');
  const errEl   = document.getElementById('corpus-confirm-error');
  const btn     = document.getElementById('corpus-confirm-submit');
  const wipWarn = document.getElementById('corpus-confirm-wip-warn');

  const kind = sel?.value || 'context';
  const sourceId = (kind === 'amendment' && srcId?.value.trim()) ? srcId.value.trim() : null;

  if (errEl) errEl.textContent = '';

  // Guard WIP
  try {
    const r = await fetch(`${API}/api/sandboxes/${_sbcCurrentSbId}/corpus/sources`);
    if (r.ok) {
      const d = await r.json();
      if (d.wipPresent && !force) {
        if (wipWarn) wipWarn.style.display = 'block';
        return;
      }
    }
  } catch {}

  btn.disabled = true; btn.textContent = '⏳ Lancement…';
  sbcCloseConfirmAdd();

  // Lancer chorus-corpus-add
  _pendingCorpusAddDone = async () => {
    if (_sbcCurrentSbId) renderSbcSources(_sbcCurrentSbId);
  };
  let cmd = `chorus-corpus-add ${_sbcCurrentSbId}`;
  if (_sbcCurrentFile) cmd += ` corpus/sources/${_sbcCurrentFile}`;
  cmd += ` --kind ${kind}`;
  if (sourceId) cmd += ` --source ${sourceId}`;

  openLevelTerminal('sandbox', { sbId: _sbcCurrentSbId }, cmd);
  btn.disabled = false; btn.textContent = '🚀 Lancer chorus-corpus-add';
}

function sbcConfirmAddForce() {
  sbcConfirmAdd(true);
}

async function sbcRollback(sbId, nnn, slug) {
  const ok = await confirmDialog({
    title: `Annuler l'ajout ${nnn} ?`,
    consequence: `La branche corpus-add/${nnn}-${slug} sera abandonnée. Cette action est irréversible pour la branche.`,
    destructive: true,
  });
  if (!ok) return;
  const cmd = `chorus-corpus-add ${sbId} --rollback ${nnn}`;
  _pendingCorpusAddDone = () => renderSbcSources(sbId);
  openLevelTerminal('sandbox', { sbId }, cmd);
}

async function sbcMerge(sbId, nnn) {
  const ok = await confirmDialog({
    title: `Fusionner l'ajout ${nnn} dans la branche courante ?`,
    consequence: `La branche corpus-add/${nnn}-* sera fusionnée dans la branche courante du dépôt du sandbox.`,
  });
  if (!ok) return;
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus/merge/${nnn}`, { method: 'POST' });
    const d = await r.json();
    if (d.ok) {
      showNotification({ type: 'success', message: `✅ ${d.message}` });
    } else {
      showNotification({ type: 'error', message: 'Merge échoué', detail: d.error || '' });
    }
  } catch (e) {
    showNotification({ type: 'error', message: 'Erreur réseau merge', detail: e.message });
  }
  renderSbcSources(sbId);
}

// ── Modal "Ajouter une source corpus" — WEB-008 ───────────────────────────

function openAddSourceModal() {
  document.getElementById('add-source-filename').textContent = 'Cliquez pour choisir un fichier…';
  document.getElementById('add-source-file').value = '';
  document.getElementById('add-source-slug').value = '';
  document.getElementById('add-source-tool-name').textContent = '—';
  document.getElementById('add-source-conv-yes').checked = true;
  document.getElementById('add-source-error').textContent = '';
  document.getElementById('add-source-modal-overlay').hidden = false;
}

function closeAddSourceModal() {
  document.getElementById('add-source-modal-overlay').hidden = true;
}

function addSourceFileSelected(input) {
  const file = input.files[0];
  if (!file) return;

  document.getElementById('add-source-filename').textContent = file.name;

  // Slug automatique depuis le nom de fichier
  const ext  = file.name.match(/\.[^.]+$/) ? file.name.match(/\.[^.]+$/)[0].toLowerCase() : '';
  const base = file.name.slice(0, file.name.length - ext.length);
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  document.getElementById('add-source-slug').value = slug;

  // Pré-sélection du toggle selon l'extension
  const tool = CORPUS_TOOLS[ext] ?? null;
  const isPassthrough = ext === '.md' || ext === '.txt';
  const canConvert = !!tool || isPassthrough;
  document.getElementById('add-source-conv-yes').checked = canConvert;
  document.getElementById('add-source-conv-no').checked  = !canConvert;
  document.getElementById('add-source-tool-name').textContent =
    tool ? tool : (isPassthrough ? 'passthrough (copie directe)' : 'aucun (dépôt brut uniquement)');
  document.getElementById('add-source-conv-yes').disabled = !canConvert;
}

async function addSourceSubmit() {
  if (!currentSandbox) return;
  const fileInput = document.getElementById('add-source-file');
  const file = fileInput.files[0];
  const errEl = document.getElementById('add-source-error');
  errEl.textContent = '';

  if (!file) { errEl.textContent = 'Veuillez sélectionner un fichier.'; return; }

  // T03 — Détection de doublons (comparaison sur nom de base)
  const ext   = file.name.match(/\.[^.]+$/) ? file.name.match(/\.[^.]+$/)[0].toLowerCase() : '';
  const base  = file.name.slice(0, file.name.length - ext.length);
  const slug  = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  try {
    const srcResp = await fetch(`${API}/api/sandboxes/${currentSandbox.id}/corpus/sources`);
    if (srcResp.ok) {
      const srcData = await srcResp.json();
      const dup = (srcData.sources || []).find(s => s.slug === slug || s.filename === file.name);
      if (dup) {
        errEl.textContent = `⚠️ Doublon détecté : "${dup.filename}" (slug "${slug}") est déjà dans corpus/sources/. Veuillez utiliser un nom différent ou supprimer l'existant.`;
        return;
      }
    }
  } catch {}

  const convertYes = document.getElementById('add-source-conv-yes').checked;
  const tool = CORPUS_TOOLS[ext] ?? null;

  const btn = document.getElementById('add-source-submit');
  btn.disabled = true; btn.textContent = '⏳ Dépôt…';

  const fd = new FormData();
  fd.append('files', file);

  try {
    const r = await fetch(`${API}/api/sandboxes/${currentSandbox.id}/corpus/sources`, { method: 'POST', body: fd });
    const d = await r.json();
    if (!d.ok) { errEl.textContent = d.error || 'Erreur lors du dépôt.'; return; }

    closeAddSourceModal();
    await renderSbcSources(currentSandbox.id);

    // Chemin B : lancer la conversion immédiatement si toggle Oui
    if (convertYes && tool) {
      sbcSourceConvert(currentSandbox.id, d.files[0].filename, tool);
    } else if (convertYes && (ext === '.md' || ext === '.txt')) {
      sbcSourcePassthrough(currentSandbox.id, d.files[0].filename);
    }
  } catch (e) {
    errEl.textContent = 'Erreur réseau : ' + e.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Déposer';
  }
}

async function openSandboxCorpus() {
  if (!currentSandbox) return;
  const sb = currentSandbox;
  const entities = ENTITIES[sb.id] || [];
  const projects = PROJECTS[sb.id] || [];
  const imported = projects.filter(p => p.state === 'imported').length;

  // ── Skeleton immédiat (< 500ms, WEB-043 T09) ─────────────────────────────
  const _skeletonLine = '<div style="height:12px;background:var(--bg-hover,rgba(255,255,255,.06));border-radius:3px;margin:6px 0;animation:pulse 1.4s ease-in-out infinite"></div>';
  const _skeleton3    = _skeletonLine.repeat(3);
  document.getElementById('sbc-title').textContent = `Corpus — ${sb.name}`;
  document.getElementById('sbc-subtitle').textContent = `${sb.standard} · ${sb.desc}`;
  document.getElementById('sbc-stats').innerHTML = `<div style="color:var(--text-muted);font-size:11px">⏳ Chargement…</div>`;
  document.getElementById('sbc-overview-content').innerHTML = `<div style="padding:12px 0">${_skeleton3}</div>`;
  document.getElementById('sbc-corpus-list').innerHTML = `<div style="padding:12px 0">${_skeleton3}</div>`;
  document.getElementById('sbc-agents-list').innerHTML = `<div style="padding:12px 0">${_skeleton3}</div>`;
  switchSbcTab('corpus');
  document.getElementById('sb-corpus-overlay').hidden = false;
  renderSbcSources(sb.id);  // Section Sources (corpus/sources/) — WEB-008

  // ── 2 appels MCP parallèles (WEB-043 T10) ─────────────────────────────────
  // chorus_sandbox_index → pipeline (agents + order)
  // chorus_coverage_report → Deferred/Coverage/SP
  // Lancés en parallèle avec l'appel corpus complet pour ne pas bloquer.
  let mcpIndex    = null;
  let mcpCoverage = null;
  const [mcpIdxResult, mcpCovResult] = await Promise.allSettled([
    mcpFetch('chorus_sandbox_index',   { sandbox: sb.id }),
    mcpFetch('chorus_coverage_report', { sandbox: sb.id }),
  ]);
  if (mcpIdxResult.status === 'fulfilled') mcpIndex    = mcpIdxResult.value;
  if (mcpCovResult.status === 'fulfilled') mcpCoverage = mcpCovResult.value;

  // ── Corpus complet (corpusFiles, integratedCorpus, thesaurus, full pipeline) ─
  let data = null;
  try {
    const r = await fetch(`${API}/api/sandboxes/${sb.id}/corpus`);
    if (r.ok) ({ corpus: data } = await r.json());
  } catch { /* backend indisponible — géré par les messages vides ci-dessous */ }
  _sbcData = data;

  // Merge : MCP data prime sur corpus data pour pipeline + coverage
  let pipeline          = data?.pipeline || [];
  const integratedCorpus  = data?.integratedCorpus || [];
  const corpusFilesAll    = data?.corpusFiles || [];
  const corpusFiles       = corpusFilesAll.filter(f => !f.isPreSplit);
  const corpusPreSplit    = corpusFilesAll.filter(f => f.isPreSplit);
  const thesaurus         = data?.thesaurus || [];

  // Pipeline : MCP index prime si corpus pipeline vide (fix * Agents WEB-042)
  if (!pipeline.length && mcpIndex?.agents?.length) {
    pipeline = (mcpIndex.pipeline_order || mcpIndex.agents.map((s, i) => ({ pos: i + 1, slug: s })))
      .map(p => ({ pos: p.pos, slug: p.slug, frames: [], rules: [], ruleFileCount: 0,
                   module: p.slug, kb: '', status: '', deferred: 0 }));
  }

  // README : construit depuis mcpCoverage si corpus readme absent
  const readme = data?.readme || (mcpCoverage ? {
    title:       sb.name,
    status:      mcpCoverage.sp2 ? 'SP2 atteint' : mcpCoverage.sp1 ? 'SP1 atteint' : null,
    date:        null,
    corpusTable: [],
    deferred_c:  mcpCoverage.deferred_c,
    deferred_s:  mcpCoverage.deferred_s,
    coverage_pct: mcpCoverage.coverage_pct,
    sp1:          mcpCoverage.sp1,
    sp2:          mcpCoverage.sp2,
  } : null);

  // ── Fallback client-side : si pipeline vide mais kbModeled, parser index.org ──
  if (!pipeline.length && sb.kbModeled) {
    try {
      const ri = await fetch(`${API}/api/sandboxes/${sb.id}/agents/index/org`);
      if (ri.ok) {
        const raw = await ri.text();
        pipeline = _parseIndexOrgAgents(raw);
      }
    } catch { /* silencieux */ }
  }

  const totalFrames       = pipeline.reduce((s, a) => s + (a.frames?.length || 0), 0);
  const totalRules        = pipeline.reduce((s, a) => s + (a.ruleFileCount || 0), 0);

  // Stats bar — le compteur "Fichiers corpus" ne retient que les documents
  // real sources (excluding Phase 2 pre-split files, which are derived
  // excerpts of those same documents, not independent corpus elements).
  document.getElementById('sbc-stats').innerHTML = `
    <div class="cm-stat"><div class="cm-stat-val">${pipeline.length}</div><div class="cm-stat-key">Agents</div></div>
    <div class="cm-stat"><div class="cm-stat-val">${totalFrames}</div><div class="cm-stat-key">Frames</div></div>
    <div class="cm-stat"><div class="cm-stat-val">${totalRules}</div><div class="cm-stat-key">Règles YAML</div></div>
    <div class="cm-stat"><div class="cm-stat-val">${corpusFiles.length}</div><div class="cm-stat-key">Fichiers corpus</div></div>
    <div class="cm-stat"><div class="cm-stat-val">${entities.length}</div><div class="cm-stat-key">Entities</div></div>
    <div class="cm-stat"><div class="cm-stat-val">${imported}/${projects.length}</div><div class="cm-stat-key">Projets importés</div></div>
  `;

  // ── Overview panel: structural summary from README.org (no LLM) ─────────
  if (!readme && !pipeline.length) {
    document.getElementById('sbc-overview-content').innerHTML =
      '<div style="color:var(--text-muted);font-size:13px;padding:20px 0">Aucune KB trouvée pour ce sandbox (README.org et agent/chorus/index.org absents).</div>';
  } else {
    // ── rendering helpers ────────────────────────────────────────────────
    const hdr = (label) =>
      `<div style="font-size:10px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.1em;margin-bottom:8px">${label}</div>`;

    // ── IDENTITY + PIPELINE ──────────────────────────────────────────────
    const identiteHtml = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:18px">
        <div>
          ${hdr('Identité')}
          <div style="font-size:13px;font-weight:600;color:var(--text-primary);margin-bottom:4px">${readme?.title || sb.name}</div>
          <div style="font-size:11px;color:var(--text-muted)">
            Statut : <strong style="color:var(--text-secondary)">${readme?.status || '?'}</strong>
            &nbsp;·&nbsp; Date init : ${readme?.date || '?'}
          </div>
        </div>
        <div>
          ${hdr('Pipeline — ' + pipeline.length + ' agent(s)')}
          ${pipeline.length
            ? `<div style="font-size:12px;color:var(--text-secondary);line-height:1.8">${
                pipeline.map(a => `<span class="sbc-pipeline-agent-row" style="cursor:pointer" onclick="openAgentOrgView('${a.slug}')" title="Voir ${a.slug}.org (KB agent)"><span style="font-family:'JetBrains Mono',monospace;font-size:11px">#${a.pos}</span>
                  <strong>${a.slug}</strong>
                  <span style="color:var(--text-muted)">${a.ruleFileCount ? '· ' + a.ruleFileCount + ' règles' : ''}</span></span><br>`).join('')
              }</div>`
            : '<div style="color:var(--text-muted);font-size:12px">Aucun agent.</div>'}
        </div>
      </div>`;

    // ── CORPUS COVERAGE ──────────────────────────────────────────────────
    const covEntries = readme?.coverageEntries || [];
    const nInt   = covEntries.filter(e => e.kind === 'integrated').length;
    const nDef   = covEntries.filter(e => e.kind === 'deferred').length;
    const nOos   = covEntries.filter(e => e.kind === 'out_of_scope').length;
    const nProm  = covEntries.filter(e => e.kind === 'promoted').length;
    // 'promoted': accent colour (neither permanently green like Integrated,
    // nor neutral grey like OOS) — signals a transient delta from the last
    // chorus-feed --enrich pass (sections that just moved from Deferred to
    // Integrated), not a permanent coverage category.
    const kindStyle = { integrated: 'color:var(--success)', deferred: 'color:var(--warn)', out_of_scope: 'color:var(--text-muted)', promoted: 'color:var(--accent)' };
    // Each Coverage row is expandable (native <tr> accordion, no extra
    // JS or modal): click → shows the detailed sub-table
    // (Corpus Section/Rule → Generated rules | Reason) extracted from the
    // README.org sous le heading **. Replié par défaut — layout inchangé
    // tant que l'utilisateur ne clique pas. Un badge "▸ N" indique le
    // nombre de lignes de détail disponibles ; pas de badge si aucun détail.
    const covTableHtml = covEntries.length
      ? `<div style="overflow-x:auto;margin-top:8px">
          <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead><tr style="border-bottom:1px solid var(--border)">
              <th style="text-align:left;padding:3px 8px;color:var(--text-muted);font-weight:600">Statut</th>
              <th style="text-align:left;padding:3px 8px;color:var(--text-muted);font-weight:600">Agent / Source</th>
              <th style="text-align:left;padding:3px 8px;color:var(--text-muted);font-weight:600">Détail</th>
              <th style="width:28px"></th>
            </tr></thead>
            <tbody>${covEntries.map((e, i) => {
              const hasDetail = e.detailRows && e.detailRows.length;
              const rowId = `cov-detail-${i}`;
              const toggle = hasDetail
                ? ` onclick="document.getElementById('${rowId}').classList.toggle('hidden');this.querySelector('.cov-chevron').classList.toggle('open')" style="cursor:pointer"`
                : '';
              const detailBlock = hasDetail
                ? `<tr id="${rowId}" class="hidden">
                    <td colspan="4" style="padding:4px 8px 10px 24px;background:var(--bg-surface)">
                      ${e.corpusRef ? `<div style="font-size:10px;color:var(--text-muted);margin-bottom:4px;font-family:'JetBrains Mono',monospace">${e.corpusRef}</div>` : ''}
                      <table style="width:100%;border-collapse:collapse;font-size:10px">
                        ${e.detailHeaders ? `<thead><tr style="border-bottom:1px solid var(--border-light)">
                          ${e.detailHeaders.map(h => `<th style="text-align:left;padding:2px 6px;color:var(--text-muted);font-weight:600">${h}</th>`).join('')}
                        </tr></thead>` : ''}
                        <tbody>${e.detailRows.map(r => `
                          <tr style="border-bottom:1px solid var(--border-light)">
                            ${r.map(c => `<td style="padding:2px 6px;color:var(--text-secondary);vertical-align:top">${c}</td>`).join('')}
                          </tr>`).join('')}
                        </tbody>
                      </table>
                    </td>
                  </tr>`
                : '';
              return `
              <tr style="border-bottom:1px solid var(--border-light)"${toggle}>
                <td style="padding:3px 8px;white-space:nowrap;${kindStyle[e.kind]||''}">${e.status} ${e.kind === 'integrated' ? 'Integrated' : e.kind === 'deferred' ? 'Deferred' : e.kind === 'promoted' ? 'Promoted' : 'OOS'}</td>
                <td style="padding:3px 8px;color:var(--text-secondary);max-width:260px;word-break:break-word">${e.label || '—'}</td>
                <td style="padding:3px 8px;color:var(--text-muted);font-size:10px;font-family:'JetBrains Mono',monospace">${e.detail || ''}</td>
                <td style="padding:3px 8px;text-align:center;color:var(--text-muted);font-size:9px">${hasDetail ? `<span class="cov-chevron">▸</span> ${e.detailRows.length}` : ''}</td>
              </tr>${detailBlock}`;
            }).join('')}
            </tbody>
          </table>
        </div>`
      : '<div style="color:var(--text-muted);font-size:12px;margin-top:6px">Aucune entrée Coverage trouvée dans README.org.</div>';

    const coverageHtml = `
      <div style="margin-bottom:18px">
        ${hdr('Couverture corpus (README.org § Coverage)')}
        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
          ${readme?.coverageLastUpdate
            ? `<span style="font-size:11px;color:var(--text-muted)">📅 MAJ : ${readme.coverageLastUpdate.slice(0, 80)}</span>`
            : ''}
          <span style="background:var(--success-dim);color:var(--success);border-radius:4px;padding:2px 8px;font-size:11px;font-weight:600">✅ ${nInt} Integrated</span>
          ${nProm ? `<span style="background:var(--accent-dim);color:var(--accent);border-radius:4px;padding:2px 8px;font-size:11px;font-weight:600">✅ ${nProm} Promoted (last pass)</span>` : ''}
          ${nDef ? `<span style="background:var(--warn-dim);color:var(--warn);border-radius:4px;padding:2px 8px;font-size:11px;font-weight:600">⏭ ${nDef} Deferred</span>` : ''}
          ${nOos ? `<span style="background:var(--bg-elevated);color:var(--text-muted);border-radius:4px;padding:2px 8px;font-size:11px">⛔ ${nOos} OOS</span>` : ''}
        </div>
        ${covTableHtml}
      </div>`;

    // ── KB HEALTH — Agent status ─────────────────────────────────────────
    const agentStatus = readme?.agentStatusTable || [];
    const agentStatusHtml = agentStatus.length
      ? `<div style="overflow-x:auto;margin-top:8px">
          <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead><tr style="border-bottom:1px solid var(--border)">
              <th style="text-align:left;padding:3px 8px;color:var(--text-muted);font-weight:600">Agent</th>
              <th style="text-align:left;padding:3px 8px;color:var(--text-muted);font-weight:600">KB</th>
              <th style="text-align:left;padding:3px 8px;color:var(--text-muted);font-weight:600">YAML</th>
              <th style="text-align:left;padding:3px 8px;color:var(--text-muted);font-weight:600">Helpers</th>
              <th style="text-align:center;padding:3px 8px;color:var(--text-muted);font-weight:600">Enrichiss.</th>
            </tr></thead>
            <tbody>${agentStatus.map(a => `
              <tr style="border-bottom:1px solid var(--border-light)">
                <td style="padding:3px 8px;font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--accent)">${a.agent}</td>
                <td style="padding:3px 8px;color:${a.kb === '✓' ? 'var(--success)' : 'var(--error)'};text-align:center">${a.kb}</td>
                <td style="padding:3px 8px;color:var(--text-secondary);font-size:10px">${a.yaml}</td>
                <td style="padding:3px 8px;color:var(--text-muted);font-size:10px">${a.helpers || '—'}</td>
                <td style="padding:3px 8px;text-align:center;font-family:'JetBrains Mono',monospace;font-weight:600;color:var(--info)">${a.enrichissements || '0'}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>`
      : '<div style="color:var(--text-muted);font-size:12px;margin-top:6px">Table * Agent status absente du README.org.</div>';

    const sbKbHtml = `
      <div style="margin-bottom:18px">
        ${hdr('Santé KB (README.org § Agent status)')}
        ${agentStatusHtml}
      </div>`;

    // ── SESSION — enrichissements + validation ────────────────────────────


    // Helper — renders an expandable detail table for a bug/gap section.
    // domId must be unique across the two categories (infra vs kbgaps).
    const _bugDetailBlock = (tbl, domId) => {
      if (!tbl?.rows?.length) return '';
      return `
        <div id="${domId}" class="hidden" style="margin-top:8px;overflow-x:auto">
          <table style="width:100%;border-collapse:collapse;font-size:10px">
            ${tbl.headers?.length ? `<thead><tr style="border-bottom:1px solid var(--border-light)">
              ${tbl.headers.map(h => `<th style="text-align:left;padding:2px 6px;color:var(--text-muted);font-weight:600">${h}</th>`).join('')}
            </tr></thead>` : ''}
            <tbody>${tbl.rows.map(r => `
              <tr style="border-bottom:1px solid var(--border-light)">
                ${r.map(c => `<td style="padding:2px 6px;color:var(--text-secondary);vertical-align:top">${c}</td>`).join('')}
              </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    };

    // Type 1 — infrastructure bugs (YAML/Perl, found during chorus-check)
    const infraTbl   = readme?.infraBugsTable;
    const infraToggle = infraTbl?.rows?.length
      ? ` style="cursor:pointer" onclick="document.getElementById('kb-infra-bugs-detail').classList.toggle('hidden');this.querySelector('.cov-chevron').classList.toggle('open')"`
      : '';
    const infraHtml = (readme?.infraBugsFixed || 0) > 0
      ? `<span${infraToggle} title="${infraTbl ? 'Cliquer pour voir le détail' : 'Bugs Perl/YAML qui empêchaient le pipeline de tourner'}"
           style="font-size:12px;color:var(--text-secondary)${infraTbl ? ';cursor:pointer' : ''}">
           🔧 <strong>${readme.infraBugsFixed}</strong> bug${readme.infraBugsFixed > 1 ? 's' : ''} infrastructure
           <span style="font-size:10px;color:var(--text-muted)">(implémentation YAML/Perl)</span>
           ${infraTbl ? `<span class="cov-chevron">▸</span>` : ''}
         </span>`
      : '';

    // Type 2 — KB semantic gaps (found by chorus-strengthen / chorus-fix)
    const kbTbl    = readme?.kbGapsTable;
    const kbToggle = kbTbl?.rows?.length
      ? ` style="cursor:pointer" onclick="document.getElementById('kb-gaps-detail').classList.toggle('hidden');this.querySelector('.cov-chevron').classList.toggle('open')"`
      : '';
    const kbGapsHtml = (readme?.kbGapsFixed || 0) > 0
      ? `<span${kbToggle} title="${kbTbl ? 'Cliquer pour voir le détail' : 'Gaps sémantiques dans les règles YAML'}"
           style="font-size:12px;color:var(--text-secondary)${kbTbl ? ';cursor:pointer' : ''}">
           🎯 <strong>${readme.kbGapsFixed}</strong> gap${readme.kbGapsFixed > 1 ? 's' : ''} KB résolus
           <span style="font-size:10px;color:var(--text-muted)">(strengthen / fix)</span>
           ${kbTbl ? `<span class="cov-chevron">▸</span>` : ''}
         </span>`
      : '';

    const sessionHtml = `
      <div>
        ${hdr('Session (README.org § Session notes)')}
        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center">
          ${readme?.enrichmentCount
            ? `<span style="font-size:12px;color:var(--text-secondary)">📝 <strong>${readme.enrichmentCount}</strong> enrichissement(s)
               ${readme.enrichmentLastDate ? `<span style="color:var(--text-muted)">· dernier : ${readme.enrichmentLastDate}</span>` : ''}</span>`
            : ''}
          ${infraHtml}
          ${kbGapsHtml}
        </div>
        ${_bugDetailBlock(infraTbl, 'kb-infra-bugs-detail')}
        ${_bugDetailBlock(kbTbl,   'kb-gaps-detail')}
      </div>`;

    document.getElementById('sbc-overview-content').innerHTML =
      identiteHtml + coverageHtml + sbKbHtml + sessionHtml;
  }

  // ── Panel Corpus : fichiers sources + mapping vers les agents ──────────
  if (!data) {
    document.getElementById('sbc-corpus-list').innerHTML =
      '<div style="color:var(--text-muted);font-size:13px;padding:20px 0">Backend indisponible ou aucune KB trouvée (agent/chorus/index.org absent) pour ce sandbox.</div>';
  } else if (!corpusFilesAll.length) {
    document.getElementById('sbc-corpus-list').innerHTML =
      '<div style="color:var(--text-muted);font-size:13px;padding:20px 0">Aucun fichier dans corpus/.</div>';
  } else {
    const fileToAgents = {};
    integratedCorpus.forEach(r => { fileToAgents[(r.file || '').replace(/^corpus\//, '')] = r.agents; });
    const renderFileRow = f => {
      const agents = fileToAgents[f.name];
      const sizeKb = f.size != null ? `${Math.round(f.size / 1024)} Ko` : '?';
      const meta = [f.date, f.version].filter(Boolean);
      return `
        <div class="corpus-node" style="margin-bottom:4px;align-items:flex-start">
          <span class="cn-key" style="min-width:280px;max-width:280px;white-space:normal;word-break:break-all">${f.name}</span>
          <span style="font-size:10px;color:var(--text-muted);min-width:55px;flex-shrink:0">${sizeKb}</span>
          <span style="flex:1;font-size:11px;color:${agents ? 'var(--text-secondary)' : 'var(--text-muted)'}">
            ${f.source ? `<div>${f.source}</div>` : ''}
            ${agents ? `<div style="color:var(--text-muted);margin-top:1px">→ ${agents}</div>` : '<div style="color:var(--text-muted);margin-top:1px">(non référencé dans index.org)</div>'}
            ${meta.length ? `<div style="color:var(--accent);margin-top:1px;font-size:10px">${meta.map(m=>`📅 ${m}`).join(' · ')}</div>` : ''}
          </span>
        </div>`;
    };
    document.getElementById('sbc-corpus-list').innerHTML = `
      <div style="font-size:10px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.1em;margin-bottom:10px">
        Documents sources (${corpusFiles.length}) — mapping vers les agents, version/date (README.org, CORPUS-DIRECTIVES.md)
      </div>
      ${corpusFiles.length ? corpusFiles.map(renderFileRow).join('') : '<div style="color:var(--text-muted);font-size:12px">Aucun document source identifié.</div>'}
      ${corpusPreSplit.length ? `
        <details style="margin-top:16px">
          <summary style="cursor:pointer;font-size:10px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.1em">
            Fichiers dérivés — pré-split agent, Phase 2 (${corpusPreSplit.length}, non comptés comme éléments de corpus)
          </summary>
          <div style="margin-top:8px">${corpusPreSplit.map(renderFileRow).join('')}</div>
        </details>` : ''}
    `;
  }

  // ── Panel Agents : vue légère, une carte par agent ──────────────────────
  if (!data || !pipeline.length) {
    document.getElementById('sbc-agents-list').innerHTML =
      '<div style="color:var(--text-muted);font-size:13px;padding:20px 0">Aucun agent/pipeline trouvé pour ce sandbox (agent/chorus/index.org absent ou vide).</div>';
  } else {
    document.getElementById('sbc-agents-list').innerHTML = pipeline.map(ag => {
      const rules = ag.rules || [];
      // Liste dépliable des règles individuelles — chaque ligne cliquable
      // ouvre le panneau Détails de l'agent (vraie table org "Rule catalog"),
      // scrollé/surligné sur la ligne de cette règle. Le viewer org/YAML
      // (openRuleView) ne s'ouvre jamais depuis ici directement — uniquement
      // par un clic sur la ligne du tableau dans ce panneau Détails
      // (cf. mdvMakeRuleCatalogClickable).
      const rulesDetail = rules.length ? `
        <details style="margin-bottom:6px">
          <summary style="cursor:pointer;font-size:11px;color:var(--text-secondary);list-style:none;display:flex;align-items:center;gap:4px">
            <span class="sbc-rule-chevron" style="font-size:9px">▸</span>
            📜 ${rules.length} règle${rules.length!==1?'s':''}
          </summary>
          <div style="margin-top:4px;display:flex;flex-direction:column;gap:2px">
            ${rules.map(r => `
              <div class="sbc-rule-row" style="display:flex;align-items:baseline;gap:6px;padding:2px 4px;border-radius:3px;cursor:pointer"
                   onclick="openAgentOrgView('${ag.slug}','${escapeHtml(r.id)}')"
                   title="${escapeHtml(r.intent || '')}">
                <span class="mono" style="font-size:10px;color:var(--accent);flex-shrink:0">${escapeHtml(r.id)}</span>
                <span style="font-size:10px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(r.intent || r.corpus || '')}</span>
              </div>
            `).join('')}
          </div>
        </details>` : `<div style="font-size:11px;color:var(--text-secondary);margin-bottom:6px">📜 ${ag.ruleFileCount} règle${ag.ruleFileCount!==1?'s':''}</div>`;
      return `
      <div class="sbc-agent-card">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
          <span class="mono" style="font-size:11px;color:var(--accent);font-weight:700">#${ag.pos}</span>
          <span style="font-size:13px;font-weight:600;color:var(--text-primary)">${ag.slug}</span>
        </div>
        <div class="mono" style="font-size:10px;color:var(--text-muted);margin-bottom:6px">${ag.module}</div>
        <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px">${ag.status || ''}</div>
        ${ag.corpusFile ? `<div style="font-size:10px;color:var(--text-muted);font-family:'JetBrains Mono',monospace;margin-bottom:6px">📄 ${ag.corpusFile}</div>` : ''}
        <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px">🧩 ${(ag.frames||[]).length} frame${(ag.frames||[]).length!==1?'s':''}</div>
        ${rulesDetail}
        <div style="display:flex;align-items:center;gap:10px;font-size:11px">
          <span style="flex:1"></span>
          <button class="btn btn-ghost btn-sm" style="padding:2px 9px;font-size:10px" title="Voir ${ag.slug}.org (KB agent)" onclick="openAgentOrgView('${ag.slug}')">👁️ Détails</button>
        </div>
      </div>
    `; }).join('');
  }

  // ── Thesaurus panel — removed from the sandbox-level Corpus modal (the
  // info is now available, filtered by project, in the "Thesaurus" tab of
  // the Project view — see renderPvThesaurusTab()). `thesaurus` is still
  // loaded in `data` (used by renderPvThesaurusTab via the same endpoint
  // /api/sandboxes/:sbId/corpus) but is no longer rendered here.
}

function closeSandboxCorpus() {
  document.getElementById('sb-corpus-overlay').hidden = true;
}

function switchSbcTab(tab) {
  _sbcCurrentTab = tab;
  ['overview', 'corpus', 'agents'].forEach(t => {
    const btn   = document.getElementById(`sbc-tab-${t}`);
    const panel = document.getElementById(`sbc-panel-${t}`);
    const active = t === tab;
    if (btn)   { btn.style.borderBottomColor = active ? 'var(--accent)' : 'transparent'; btn.classList.toggle('active', active); }
    if (panel) panel.style.display = active ? '' : 'none';
  });
}

// ─── CORPUS MODAL ─────────────────────────────────────────────
let corpusFilter = 'all';
let _corpusProj = null;

function openCorpusModal(projId) {
  const sbId = currentSandbox ? currentSandbox.id : null;
  const proj = (PROJECTS[sbId]||[]).find(p=>p.id===projId);
  if (!proj) return;
  corpusFilter = 'all';
  _corpusProj = proj;

  document.getElementById('cm-proj-name').textContent = proj.name;
  const ctx = (ENTITIES[sbId]||[]).find(c=>c.id===proj.entity)||(ENTITIES[sbId]||[])[0];
  const ctxPath = ctx ? `$workspace/${sbId}/${ctx.path}/project-${projId}.json` : `$workspace/${sbId}/.../project-${projId}.json`;
  document.getElementById('cm-proj-path').textContent = ctxPath;

  renderCorpusModal(proj);
  openDialog('corpus-modal-overlay'); // WEB-050
}

function renderCorpusModal(proj) {
  const frames = proj.corpus || [];
  const total = proj.frames || frames.length;
  const evidence = proj.evidence || 0;

  // Stats bar
  const resolved = frames.filter(f=>f.status==='resolved').length;
  const pending = frames.filter(f=>f.status==='pending').length;
  const unresolved = frames.filter(f=>f.status==='unresolved').length;
  document.getElementById('cm-stats').innerHTML = `
    <div class="cm-stat"><span class="cm-stat-val">${total}</span> frames</div>
    <div class="cm-stat"><span class="cm-stat-val" style="color:var(--success)">${resolved}</span> résolus</div>
    <div class="cm-stat"><span class="cm-stat-val" style="color:var(--warn)">${pending}</span> en attente</div>
    <div class="cm-stat"><span class="cm-stat-val" style="color:var(--error)">${unresolved}</span> non conformes</div>
    <div class="cm-stat"><span class="cm-stat-val">${evidence}</span> evidence</div>
  `;

  // Filter bar
  document.getElementById('cm-filter-bar').innerHTML = `
    <button class="cm-filter-btn ${corpusFilter==='all'?'active':''}" onclick="setCorpusFilter('all',this)">Tous (${frames.length||total})</button>
    ${resolved?`<button class="cm-filter-btn ${corpusFilter==='resolved'?'active':''}" onclick="setCorpusFilter('resolved',this)">✓ Résolus (${resolved})</button>`:''}
    ${pending?`<button class="cm-filter-btn ${corpusFilter==='pending'?'active':''}" onclick="setCorpusFilter('pending',this)">⏳ En attente (${pending})</button>`:''}
    ${unresolved?`<button class="cm-filter-btn ${corpusFilter==='unresolved'?'active':''}" onclick="setCorpusFilter('unresolved',this)">✗ Non conformes (${unresolved})</button>`:''}
  `;

  const body = document.getElementById('cm-body');

  if (frames.length === 0) {
    // Generic placeholder frames
    let ph = `<div style="font-size:11px;color:var(--text-muted);margin-bottom:10px">${total} frames indexés — données détaillées non disponibles dans ce PoC.</div>`;
    for (let i=1; i<=Math.min(total,8); i++) {
      ph += `<div class="cm-placeholder-frame">
        <div class="cm-placeholder-line" style="width:${40+Math.floor(Math.random()*30)}%"></div>
        <div class="cm-placeholder-line" style="width:${60+Math.floor(Math.random()*30)}%;height:7px;opacity:.5"></div>
      </div>`;
    }
    if (total > 8) ph += `<div style="text-align:center;font-size:11px;color:var(--text-muted);padding:8px">… et ${total-8} frames supplémentaires</div>`;
    body.innerHTML = ph;
    return;
  }

  const visible = corpusFilter==='all' ? frames : frames.filter(f=>f.status===corpusFilter);
  body.innerHTML = visible.map(f=>`
    <div class="cm-frame">
      <div class="cm-frame-header">
        <span class="cm-frame-id">${f.id}</span>
        ${f.section?`<span class="cm-frame-section">§ ${f.section}</span>`:''}
        <span class="cm-frame-status ${f.status}">${f.status==='resolved'?'✓ RÉSOLU':f.status==='pending'?'⏳ EN ATTENTE':'✗ NON CONFORME'}</span>
      </div>
      <div class="cm-frame-text">${f.text}</div>
      ${f.tags&&f.tags.length?`<div class="cm-frame-tags">${f.tags.map(t=>`<span class="cm-frame-tag">${t}</span>`).join('')}</div>`:''}
      ${f.evidence?`<div class="cm-frame-ev">📎 ${f.evidence} pièce${f.evidence>1?'s':''} jointe${f.evidence>1?'s':''}</div>`:''}
    </div>
  `).join('') || `<div style="text-align:center;padding:24px;color:var(--text-muted);font-size:13px">Aucun frame pour ce filtre.</div>`;
}

function setCorpusFilter(filter, btn) {
  corpusFilter = filter;
  document.querySelectorAll('.cm-filter-btn').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  renderCorpusModal(_corpusProj);
}

function closeCorpusModal() {
  closeDialog('corpus-modal-overlay'); // WEB-050
}

function openImportModal(reimportProjId) {
  const modal = document.getElementById('modal-overlay');
  modal.hidden = false;

  const nameGroup      = document.getElementById('import-name-group');
  const nameLabel      = document.getElementById('import-name-label');
  const pathGroup      = document.getElementById('import-path-group');
  const contextGroup   = document.getElementById('import-context-group');

  if (reimportProjId) {
    // Replace mode — the existing project is overwritten in place.
    // No new name, no new entity, no new source file: just confirm and go.
    const sbId = currentSandbox ? currentSandbox.id : null;
    const proj = (PROJECTS[sbId]||[]).find(p=>p.id===reimportProjId);
    modal.dataset.reimportId      = reimportProjId;
    modal.dataset.reimportEntity  = proj ? proj.entity : '';
    modal.dataset.reimportReplace = 'true';

    const titleEl = modal.querySelector('h2');
    if (titleEl) titleEl.textContent = 'Ré-importer — remplacer le projet';

    // Hide all form fields (no user input required)
    nameGroup.hidden    = true;
    pathGroup.hidden    = true;
    contextGroup.hidden = true;

    // Confirmation block (created once, reused on subsequent calls)
    let infoEl = document.getElementById('reimport-replace-info');
    if (!infoEl) {
      infoEl = document.createElement('div');
      infoEl.id = 'reimport-replace-info';
      nameGroup.parentNode.insertBefore(infoEl, nameGroup);
    }
    infoEl.hidden = false;
    const srcFile  = proj ? (proj.sourceFile || proj.sourcePath || proj.path || '') : '';
    const srcLabel = (proj?.sourceBasename && proj.sourceBasename + (srcFile.match(/\.[^./]+$/) || [''])[0])
                   || srcFile.split('/').pop()
                   || '(source inconnue)';
    infoEl.innerHTML = `
      <div style="padding:14px;background:var(--bg-elevated);border:1px solid var(--border);
                  border-radius:8px">
        <div style="font-size:13px;color:var(--text-primary);margin-bottom:10px">
          Le projet <strong>${escapeHtml(proj?.name || reimportProjId)}</strong>
          sera <strong>remplacé</strong> par un ré-import depuis la même source.
        </div>
        <div style="font-size:11px;color:var(--text-secondary);display:flex;flex-direction:column;gap:4px">
          <div>📄 Source : <code>${escapeHtml(srcLabel)}</code></div>
          <div>🏢 Entity : <code>${escapeHtml(proj?.entity || '—')}</code></div>
          <div style="color:var(--text-muted);margin-top:6px;font-size:10.5px">
            ℹ️ Le fichier <code>${escapeHtml(reimportProjId)}.json</code> sera écrasé.
            Les rapports existants restent disponibles jusqu'au prochain chorus-check.
          </div>
        </div>
      </div>`;

    // Freeze source fields for startImport() compat (never displayed)
    document.getElementById('import-source').value = proj ? (proj.type || 'pdf') : 'pdf';
    document.getElementById('import-path').value   = srcFile;

    // No user input → button enabled immediately
    validateImportName();
  } else {
    delete modal.dataset.reimportId;
    delete modal.dataset.reimportEntity;
    delete modal.dataset.reimportReplace;
    const infoEl = document.getElementById('reimport-replace-info');
    if (infoEl) infoEl.hidden = true;
    const titleEl = modal.querySelector('h2');
    if (titleEl) titleEl.textContent = 'Importer un projet';

    nameLabel.textContent = 'Project name';
    pathGroup.hidden      = false;
    contextGroup.hidden   = false;

    document.getElementById('import-name').value = '';
    const fileInputReset = document.getElementById('import-file');
    if (fileInputReset) fileInputReset.value = '';
    updateImportFileHint();

    // Normal import flow: no specific name constraint (the slug is
    // computed/validated only on re-import) — empty hint, button active.
    const hintEl = document.getElementById('import-name-hint');
    if (hintEl) hintEl.textContent = '';
    const btnEl = document.getElementById('import-start-btn');
    if (btnEl) { btnEl.disabled = false; btnEl.title = ''; }
  }

  // Populate context dropdown for current sandbox — pre-selects the
  // currently scoped entity if there is one (currentEntityId), otherwise
  // leaves the dropdown on its first option (no scope selected — the
  // button is now visible as soon as the sandbox has at least one entity,
  // scoped or not, see renderProjectsTab() § import-project-btn-wrap).
  // Unnecessary on re-import (group hidden) but the internal value is kept
  // for startImport() compat.
  const entitySel = document.getElementById('import-context');
  const entities = currentSandbox ? (ENTITIES[currentSandbox.id] || []) : [];
  const preselectId = reimportProjId
    ? ((PROJECTS[currentSandbox?.id]||[]).find(p=>p.id===reimportProjId)?.entity)
    : currentEntityId;
  // "➕ Nouveau groupe…" option toujours proposée en dernière position
  // (même s'il existe déjà des entities) — ouvre le sous-formulaire inline
  // géré par handleEntitySelectChange()/confirmCreateEntity() ci-dessous.
  entitySel.innerHTML = entities.map(c =>
    `<option value="${c.id}"${c.id === preselectId ? ' selected' : ''}>${c.label} — ${c.path}</option>`
  ).join('') + '<option value="__new_entity__">➕ Nouveau groupe…</option>';
  if (!entities.length) {
    // Aucun niveau 'default' : pas d'entity ⇒ seule l'option de création
    // reste disponible, pré-sélectionnée pour guider l'utilisateur.
    entitySel.innerHTML = '<option value="__new_entity__" selected>➕ Nouveau groupe…</option>';
  }
  // Toujours repartir d'un sous-formulaire fermé à l'ouverture de la modal
  // (sauf si on vient de forcer la sélection ci-dessus faute d'entity —
  // dans ce cas on l'ouvre directement pour gagner un clic).
  document.getElementById('new-entity-name').value = '';
  document.getElementById('new-entity-error').textContent = '';
  document.getElementById('new-entity-inline').hidden = !!entities.length;
}

// Affiche/masque le sous-formulaire inline de création d'entity selon la
// sélection courante du <select id="import-context"> — voir openImportModal()
// pour l'injection de l'option "__new_entity__".
function handleEntitySelectChange() {
  const sel = document.getElementById('import-context');
  const inline = document.getElementById('new-entity-inline');
  inline.hidden = sel.value !== '__new_entity__';
  if (!inline.hidden) document.getElementById('new-entity-name').focus();
}

// Annule la création en cours : referme le sous-formulaire et retombe sur
// l'entity actuellement scopée (ou la première disponible) si elle existe,
// sinon laisse "__new_entity__" sélectionné (aucune autre option valide).
function cancelCreateEntity() {
  document.getElementById('new-entity-inline').hidden = true;
  const sel = document.getElementById('import-context');
  const entities = currentSandbox ? (ENTITIES[currentSandbox.id] || []) : [];
  if (entities.length) {
    sel.value = entities.some(c => c.id === currentEntityId) ? currentEntityId : entities[0].id;
  }
}

// Crée une nouvelle entity via POST /sandboxes/:sbId/entities
// (server/routes/scan.js — déjà implémenté côté serveur, jusqu'ici jamais
// invoqué par aucun contrôle UI) puis rafraîchit ENTITIES[sbId] et
// re-sélectionne la nouvelle entity dans le <select> du formulaire d'import,
// sans fermer ni réinitialiser le reste de la modal (fichier déjà choisi
// par l'utilisateur conservé).
async function confirmCreateEntity() {
  if (!currentSandbox) return;
  const nameInput = document.getElementById('new-entity-name');
  const errEl     = document.getElementById('new-entity-error');
  const label     = nameInput.value.trim();
  if (!label) { errEl.textContent = 'Nom requis.'; nameInput.focus(); return; }

  const btn = document.getElementById('new-entity-confirm-btn');
  btn.disabled = true;
  errEl.textContent = '';
  try {
    const res = await fetch(`${API}/api/sandboxes/${currentSandbox.id}/entities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    const data = await res.json();
    if (!data.ok) { errEl.textContent = data.error || 'Échec de la création.'; return; }

    await refreshSandboxReports(currentSandbox.id);

    const entitySel = document.getElementById('import-context');
    const entities = ENTITIES[currentSandbox.id] || [];
    entitySel.innerHTML = entities.map(c =>
      `<option value="${c.id}"${c.id === data.entity.id ? ' selected' : ''}>${c.label} — ${c.path}</option>`
    ).join('') + '<option value="__new_entity__">➕ Nouveau groupe…</option>';

    document.getElementById('new-entity-inline').hidden = true;
  } catch (e) {
    errEl.textContent = 'Erreur réseau — réessayez.';
  } finally {
    btn.disabled = false;
  }
}

function closeModal() {
  document.getElementById('modal-overlay').hidden = true;
}

function quickImport(projId) {

  if (!currentSandbox) return;
  const proj = (PROJECTS[currentSandbox.id] || []).find(p => p.id === projId);
  if (!proj) return;
  proj.state = 'importing';
  proj.progress = 5;
  renderProjectsTab();

  // Simulate import progress
  const interval = setInterval(() => {
    proj.progress = Math.min(proj.progress + Math.random() * 12 + 3, 99);
    renderProjectsTab();
    if (proj.progress >= 99) {
      clearInterval(interval);
      setTimeout(() => {
        proj.state = 'imported';
        proj.frames = Math.floor(Math.random() * 20) + 15;
        proj.evidence = Math.floor(Math.random() * 8) + 5;
        proj.compliance = Math.floor(Math.random() * 20) + 75;
        proj.lastRun = new Date().toISOString().slice(0, 10);
        renderProjectsTab();
        renderGlobalDashboard();
        renderSidebar();
      }, 800);
    }
  }, 600);
}

// ─── Project name validation (re-import mode) ─────────────────
// Rules required on the re-import panel:
//  1. Name cannot be empty.
//  2. Name must differ from the original project (otherwise silent
//     ambiguity server-side — cf. scanEntity which indexes by slug).
//  3. The derived slug (project-<slug>.json convention, the only one
//     recognised by chorus.js § scanEntity) must not collide with an
//     already existing project in this sandbox.
//  4. The slug must not be empty after normalisation (e.g. a name made
//     up entirely of special characters) — otherwise the produced file
//     would be named "project-.json", invalid/unambiguous and must be
//     fixed before even launching the import.
// Returns { ok: true, slug, id } or { ok: false, reason }.
function computeReimportSlug(newName, sbId, existingProj) {
  const trimmed = (newName || '').trim();
  if (!trimmed) return { ok: false, reason: 'Le nom du nouveau projet est obligatoire.' };
  if (existingProj && trimmed === existingProj.name) {
    return { ok: false, reason: 'Le nouveau projet doit porter un nom différent du projet d\'origine.' };
  }
  let slug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
  // Le nom affiché provient souvent du slug de fichier d'origine dérivé via
  // scanFlatProject() (ex: "Projet Import Cbom 005 KAFKA", cf. chorus.js —
  // slug.replace(/[-_]/g,' ').replace(/\b\w/g, toUpperCase)), qui porte déjà
  // the prefix "Projet "/"Project ". Without removal, we would get a doubled
  // id "project-projet-...json" once prefixed below. This prefix is only
  // stripped once, at the head of the slug.
  slug = slug.replace(/^(projet|project)-/, '');
  if (!slug) {
    return { ok: false, reason: 'Ce nom ne produit aucun identifiant de fichier valide — utilisez au moins une lettre ou un chiffre.' };
  }
  const id = `project-${slug}`;
  if ((PROJECTS[sbId]||[]).some(p => p.id === id)) {
    return { ok: false, reason: `Un projet nommé "${trimmed}" existe déjà dans ce sandbox — choisissez un autre nom.` };
  }
  return { ok: true, slug, id };
}

// Infers the import-source hidden-field value from a File's extension.
// Returns one of: 'pdf' | 'docx' | 'xlsx' | 'md' | 'json'
function inferImportSourceFromFilename(filename) {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf')              return 'pdf';
  if (ext === 'docx')             return 'docx';
  if (ext === 'xlsx' || ext === 'csv') return 'xlsx';
  if (ext === 'md'   || ext === 'txt') return 'md';
  if (ext === 'json')             return 'json';
  return 'pdf'; // fallback
}

// Returns a short human-readable label for the auto-detected source type.
// 'conv. auto' signals that chorus-import-project will run a conversion
// skill (chorus-pdf / chorus-word / chorus-excel) before alignment.
function _importSourceLabel(source) {
  return {
    pdf:  '📄 PDF — conv. auto',
    docx: '📝 Word — conv. auto',
    xlsx: '📊 Excel/CSV — conv. auto',
    md:   '✍️ Markdown/texte — direct',
    json: '🔧 JSON — direct',
  }[source] || source;
}

// Called on file picker change — updates the inline hint (filename + size +
// auto-detected type) and keeps import-source hidden field in sync.
function updateImportFileHint() {
  const input     = document.getElementById('import-file');
  const hint      = document.getElementById('import-file-hint');
  const sourceHid = document.getElementById('import-source');
  if (!input || !hint) return;
  const files = input.files ? Array.from(input.files) : [];
  if (!files.length) {
    hint.innerHTML = '<span>Aucun fichier — ou plusieurs (Ctrl/⌘+clic) pour Mode Fusion</span>';
    hint.style.color = 'var(--text-muted)';
    return;
  }
  if (files.length === 1) {
    const src    = inferImportSourceFromFilename(files[0].name);
    const sizeKb = Math.round(files[0].size / 1024);
    if (sourceHid) sourceHid.value = src;
    hint.innerHTML =
      `<span style="color:var(--success,#10B981)">✓ ${escapeHtml(files[0].name)} (${sizeKb} Ko)</span>` +
      `<span style="margin-left:10px;color:var(--text-muted);font-size:10px">${_importSourceLabel(src)}</span>`;
    hint.style.color = '';
  } else {
    // Mode Fusion — type dérivé du premier fichier (informatif uniquement)
    const src      = inferImportSourceFromFilename(files[0].name);
    const totalKb  = Math.round(files.reduce((s, f) => s + f.size, 0) / 1024);
    if (sourceHid) sourceHid.value = src;
    const labels = files.map(f => {
      const s = inferImportSourceFromFilename(f.name);
      return `${escapeHtml(f.name)} <span style="color:var(--text-muted);font-size:10px">${_importSourceLabel(s)}</span>`;
    }).join('<br>');
    hint.innerHTML =
      `<span style="color:var(--success,#10B981)">✓ Mode Fusion — ${files.length} fichiers (${totalKb} Ko)</span>` +
      `<div style="margin-top:4px;line-height:1.7">${labels}</div>`;
    hint.style.color = '';
  }
}

// Live validation (called on every keystroke + at modal open in re-import
// mode): disables "Start import" and shows the error inline as long as the
// entered name is not compatible with the server convention — prevents a
// re-import from "succeeding" on the UI side while producing a file never
// detected by the scan (cf. incident sandbox 08 / entity Apache,
// import-<ts>.json file invisible — root cause documented in the previous
// fix session).
function validateImportName() {
  const modal = document.getElementById('modal-overlay');
  const reimportId = modal.dataset.reimportId || null;
  const btn  = document.getElementById('import-start-btn');
  const hint = document.getElementById('import-name-hint');
  if (!btn || !hint) return;

  // Replace mode — no name field, button always enabled
  if (modal.dataset.reimportReplace === 'true') {
    btn.disabled = false; btn.title = ''; hint.textContent = ''; return;
  }

  if (!reimportId) { btn.disabled = false; btn.title = ''; hint.textContent = ''; return; }
  if (!currentSandbox) return;

  const sbId = currentSandbox.id;
  const existingProj = (PROJECTS[sbId]||[]).find(p=>p.id===reimportId);
  const newName = document.getElementById('import-name').value;
  const result = computeReimportSlug(newName, sbId, existingProj);

  if (result.ok) {
    btn.disabled = false;
    btn.title = '';
    hint.style.color = 'var(--success, #10B981)';
    hint.textContent = `✓ → ${result.id}.json`;
  } else {
    btn.disabled = true;
    btn.title = result.reason;
    hint.style.color = 'var(--error, #EF4444)';
    hint.textContent = `✗ ${result.reason}`;
  }
}

function startImport() {
  const modal = document.getElementById('modal-overlay');
  const reimportId = modal.dataset.reimportId || null;

  // Re-import mode: replace the existing project in place (same JSON file,
  // same entity, same source — content is overwritten by chorus-import-project).
  if (reimportId) {
    if (!currentSandbox) return;
    const sbId = currentSandbox.id;
    const existingProj = (PROJECTS[sbId]||[]).find(p=>p.id===reimportId);
    if (!existingProj) return;

    closeModal();

    const entityId   = modal.dataset.reimportEntity || existingProj.entity;
    const sourceFile = existingProj.sourceFile || existingProj.sourcePath || existingProj.path || '';
    // --out points to the SAME file → overwrites the existing project JSON.
    // Resolved as workspace/<entityId>/<existingProj.id>.json (the flat
    // convention recognised by scanEntity, cf. scanner.js § scanFlatProject).
    const outFile = `workspace/${entityId}/${existingProj.id}.json`;
    // Même projId réutilisé pour --out → le fichier Niveau 2 associé porte
    // nécessairement ce nom exact (cf. chorus-import-project.md § "proj_id
    // dans _meta doit correspondre exactement au stem du fichier JSON produit").
    const projThesaurusFile = `workspace/${entityId}/${existingProj.id}.thesaurus.json`;
    const entityThesaurusFile = `workspace/${entityId}/thesaurus.org`;

    // Mark existing project as "re-importing" in place — no new entry.
    existingProj.state    = 'importing';
    existingProj.progress = 2;
    renderProjectsTab();

    // ⛔ Rappel explicite des 2 niveaux de thésaurus existants — sans cette
    // directive, le re-import peut silencieusement ignorer des décisions
    // déjà actées (Niveau 2 projet ET Niveau 3 entity), voire ne jamais
    // recréer le fichier Niveau 2 si celui-ci a été supprimé entre-temps
    // (incident : sandbox 08-ANSSI-PG-083-CENTRIC, entity Apache, reset
    // manuel 2026-11-20 — .thesaurus.json absent après re-import malgré
    // 2 nouvelles entrées _a_confirmer).
    const cmd = `chorus-import-project ${sbId} ${sourceFile} --context ${entityId} --out ${outFile}\n`
      + `ℹ️ REMPLACEMENT de "${existingProj.name}" — source et entity inchangées.\n`
      + `⚠️ Ne pas redemander la source : réutilise le document ci-dessus.\n`
      + `✅ Écrire dans ${outFile} (écrase le fichier existant).\n`
      + `⛔ Thésaurus — consulter OBLIGATOIREMENT les 2 niveaux avant Phase 3 (§ "How the thesaurus is used in Phase 3") :\n`
      + `   • Niveau 2 (projet) : ${projThesaurusFile} — lire en priorité, même s'il n'existe pas encore (dans ce cas le créer).\n`
      + `   • Niveau 3 (entity) : ${entityThesaurusFile} — toujours consulté, quel que soit le projId.\n`
      + `⛔ Tout terme ⚠️ _a_confirmer nouvellement vu DOIT être écrit dans ${projThesaurusFile} § "pending" ` +
      `(créer ce fichier s'il n'existe pas) — ne jamais le laisser uniquement dans _import.a_confirmer du JSON projet.`;

    openLevelTerminal('project', {
      sbId,
      entityId,
      projId:   existingProj.id,
      projName: existingProj.name,
      kind:     'reimport-replace',
    }, cmd);
    return;
  }

  const name = document.getElementById('import-name').value.trim();
  const fileInput = document.getElementById('import-file');
  const files = fileInput && fileInput.files ? Array.from(fileInput.files) : [];
  const source = document.getElementById('import-source').value;
  const context = document.getElementById('import-context').value;
  if (!name) {
    document.getElementById('import-name').focus();
    return;
  }
  if (!files.length) {
    fileInput.focus();
    showNotification({ type: 'warning', message: 'Sélectionnez un ou plusieurs fichiers à importer.' });
    return;
  }
  if (!context || context === '__new_entity__') {
    // Soit aucune entity sélectionnée, soit "➕ Nouveau groupe…" choisi
    // mais jamais confirmé via confirmCreateEntity() — on ne laisse jamais
    // partir un import avec cette valeur de contrôle interne.
    document.getElementById('new-entity-inline').hidden = false;
    document.getElementById('new-entity-name').focus();
    document.getElementById('new-entity-error').textContent =
      'Créez d\'abord le nouveau groupe (bouton "Créer") avant de lancer l\'import.';
    return;
  }
  closeModal();
  if (!currentSandbox) return;

  const id = 'import-' + Date.now();
  const newProj = {
    id, name,
    type: source,
    entity: context,
    frames: 0, evidence: 0,
    state: 'importing',
    progress: 2,
    imports: [],
    reports: [],
  };
  const sbId = currentSandbox.id;
  PROJECTS[sbId] = PROJECTS[sbId] || [];
  PROJECTS[sbId].push(newProj);
  renderProjectsTab();

  // Unified with the re-import flow (startImport() § reimportId branch
  // above): upload the file server-side first (no ECA session triggered
  // by the upload itself — see server/routes/projects.js §
  // '/projects/upload'), then open a precontextualised, real interactive
  // ECA terminal running the actual chorus-import-project command —
  // instead of the former custom "ISP" preview panel (openImportSession()
  // / #import-session-overlay), which ran a real headless session behind
  // the scenes but was mislabelled "APERÇU SIMULÉ" in its own UI and gave
  // no genuine interactive terminal access, unlike re-import.
  // Upload each file individually to sources/<projId>/ (server /upload
  // accepts single files — projId groups them in the same directory).
  // 1 fichier → import standard ; N fichiers → Merge mode
  // (chorus-import-project auto-détecte : N > 1 sources → fusion).
  const uploadOne = (f) => {
    const form = new FormData();
    form.append('file', f);
    form.append('projId', id);
    if (name) form.append('name', name);   // WEB-026 — nom saisi dans le formulaire
    return fetch(`${API}/api/sandboxes/${sbId}/entities/${context}/projects/upload`, {
      method: 'POST', body: form,
    }).then(async (r) => {
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error || `HTTP ${r.status}`);
      }
      return r.json();
    });
  };

  Promise.all(files.map(uploadOne))
    .then((results) => {
      const destFiles = results.map(r => r.path);
      const { outFile } = results[0];
      newProj.sourceFile = destFiles[0];

      // Single file → standard import ; multiple files → Merge mode
      const cmd = `chorus-import-project ${sbId} ${destFiles.join(' ')} --context ${context} --out ${outFile}`;

      openLevelTerminal('project', {
        sbId,
        entityId: context,
        projId:   id,
        projName: name,
      }, cmd);
    })
    .catch((err) => {
      newProj.state = 'error';
      renderProjectsTab();
      showNotification({ type: 'error', message: "Échec de l'upload du fichier source.", detail: err.message });
    });
}

// Suggère le prochain préfixe NN- si les sandboxes existants suivent cette convention.
// Ex : sandboxes 01-PMR, 02-construction, 04-erp → retourne '05-'
// Retourne '' si aucun sandbox ne suit le pattern.
function suggestNextSbPrefix() {
  const nums = SANDBOXES
    .map(sb => { const m = sb.id.match(/^(\d+)-/); return m ? parseInt(m[1], 10) : null; })
    .filter(n => n !== null);
  if (!nums.length) return '';
  const next = Math.max(...nums) + 1;
  return String(next).padStart(2, '0') + '-';
}

function openNewSandboxModal() {
  const prefix = suggestNextSbPrefix();
  const nameEl = document.getElementById('newsb-name');
  nameEl.value = prefix;
  document.getElementById('newsb-standard').value = '';
  document.getElementById('newsb-ctx-name').value = '';
  document.getElementById('newsb-icon').value = '📋';
  document.getElementById('newsb-model').value = 'opus';
  document.getElementById('newsb-entity-path-preview').textContent = '';
  document.getElementById('newsb-error').textContent = '';
  openDialog('newsb-modal-overlay'); // WEB-050
  // Positionner le curseur après le préfixe suggéré
  nameEl.focus();
  nameEl.setSelectionRange(prefix.length, prefix.length);
}

function closeNewSbModal() {
  closeDialog('newsb-modal-overlay'); // WEB-050
}

// ── Bannière post-création : proposition d'ajout de sources corpus ────────
// Appelée juste après selectSandbox() lors d'une création de sandbox.
// Affiche un callout dans la vue sandbox invitant à déposer des fichiers sources.
function openCorpusUploadPrompt(sbId) {
  // La bannière est injectée dans #sb-corpus-upload-prompt (voir HTML sandbox view)
  const el = document.getElementById('sb-corpus-upload-prompt');
  if (!el) return;
  el.hidden = false;
  el.innerHTML = `
    <div class="corpus-upload-banner" style="
      display:flex;align-items:flex-start;gap:12px;padding:14px 16px;
      background:var(--surface-2,#1e293b);border:1px solid var(--border,#334155);
      border-radius:8px;margin-bottom:16px">
      <span style="font-size:22px;line-height:1">📂</span>
      <div style="flex:1">
        <div style="font-weight:600;margin-bottom:4px">Sandbox créé — ajoutez vos documents sources</div>
        <div style="font-size:13px;color:var(--text-muted)">
          Déposez vos fichiers PDF, DOCX, XLSX… dans <code>corpus/sources/</code>
          pour alimenter le pipeline chorus-feed.
        </div>
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
          <label class="btn btn-primary btn-sm" style="cursor:pointer">
            📤 Ajouter des fichiers
            <input type="file" multiple accept=".pdf,.docx,.xlsx,.csv,.xml,.md,.txt"
              style="display:none" onchange="corpusPromptUpload(event,'${sbId}')">
          </label>
          <button class="btn btn-ghost btn-sm" onclick="
            document.getElementById('sb-corpus-upload-prompt').hidden=true">
            Plus tard ×
          </button>
        </div>
        <div id="corpus-prompt-status" style="font-size:12px;margin-top:8px;color:var(--text-muted)"></div>
      </div>
    </div>`;
}

async function corpusPromptUpload(evt, sbId) {
  const files = evt.target.files;
  if (!files || !files.length) return;
  const statusEl = document.getElementById('corpus-prompt-status');
  if (statusEl) statusEl.textContent = `⏳ Envoi de ${files.length} fichier(s)…`;

  const fd = new FormData();
  for (const f of files) fd.append('files', f);

  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus/sources`, { method: 'POST', body: fd });
    const d = await r.json();
    if (d.ok) {
      if (statusEl) statusEl.textContent = `✅ ${d.files.length} fichier(s) déposé(s) dans corpus/sources/`;
      // Masquer la bannière après 3s
      setTimeout(() => { const el = document.getElementById('sb-corpus-upload-prompt'); if (el) el.hidden = true; }, 3000);
    } else {
      if (statusEl) statusEl.textContent = `❌ ${d.error}`;
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `❌ Erreur réseau : ${err.message}`;
  }
}

// ── Terminal ECA : scroll listener (bouton "Aller en bas") + Ctrl+F global ──
(function() {
  function setup() {
    const out = document.getElementById('lvl-term-output');
    if (out) out.addEventListener('scroll', lvlTermCheckScrollToBottom);
    const overlay = document.getElementById('level-terminal-overlay');
    if (overlay) overlay.addEventListener('keydown', (e) => {
      if (e.ctrlKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        lvlTermSearchOpen();
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
})();

// Live-preview context path slug as user types
(function() {
  function setup() {
    const ctxInput = document.getElementById('newsb-ctx-name');
    if (!ctxInput) return;
    ctxInput.addEventListener('input', function() {
      const slug = this.value.trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || '…';
      document.getElementById('newsb-entity-path-preview').textContent = slug;
    });
    // WEB-050: backdrop click handled by openDialog() — no manual listener needed
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
})();

async function createSandbox() {
  const name       = document.getElementById('newsb-name').value.trim();
  const standard   = document.getElementById('newsb-standard').value.trim();
  const icon       = document.getElementById('newsb-icon').value;
  const entityName = document.getElementById('newsb-ctx-name').value.trim();
  const model      = document.getElementById('newsb-model').value;
  const errEl      = document.getElementById('newsb-error');

  errEl.textContent = '';
  if (!name)       { document.getElementById('newsb-name').focus(); return; }
  if (!entityName) { document.getElementById('newsb-ctx-name').focus(); return; }

  // Spinner pendant la création
  const btn = document.getElementById('newsb-submit');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Création…'; }

  try {
    const res  = await fetch(`${API}/api/sandboxes`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ name, standard, icon, entityName, model }),
    });
    const data = await res.json();

    if (!data.ok) {
      errEl.textContent = data.error || 'Erreur lors de la création du sandbox.';
      return;
    }

    closeNewSbModal();
    // Re-scan complet depuis le filesystem — le sandbox persiste désormais sur disque
    await refreshSandboxReports(data.sandbox.id);
    if (!SANDBOXES.find(s => s.id === data.sandbox.id)) {
      // Fallback : re-scan global si le sandbox n'est pas encore dans la liste
      try {
        const r2 = await fetch(`${API}/api/scan`);
        const { sandboxes } = await r2.json();
        sandboxes.forEach(sb => {
          const entry = buildSandboxEntry(sb, SANDBOXES.length);
          if (!SANDBOXES.find(s => s.id === sb.id)) SANDBOXES.push(entry.sandbox);
          ENTITIES[sb.id] = entry.entities;
          PROJECTS[sb.id] = entry.projects;
        });
        renderSidebar();
        renderGlobalDashboard();
      } catch {}
    }
    selectSandbox(data.sandbox.id);
    // Proposer d'ajouter des fichiers sources au corpus (WEB-008)
    openCorpusUploadPrompt(data.sandbox.id);
  } catch (err) {
    errEl.textContent = 'Erreur réseau : ' + err.message;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Créer le sandbox'; }
  }
}

// ─── NEW ENTITY MODAL ──────────────────────────────────────────
// Close modal on overlay click
document.getElementById('modal-overlay').addEventListener('click', function(e) {
  if (e.target === this) closeModal();
});

// ─── ECA LOGIN FLOW ──────────────────────────────────────────
let _ecaLoginSession = null;
let _ecaLoginWaitReq = null;

function ecaLoginShow(visible) {
  document.getElementById('sd-auth-login-box').style.display = visible ? 'block' : 'none';
}
function ecaLoginStep(urlVisible, spinnerVisible) {
  document.getElementById('sd-auth-login-url-step').style.display  = urlVisible     ? 'block' : 'none';
  document.getElementById('sd-auth-login-spinner').style.display   = spinnerVisible ? 'block' : 'none';
}
function ecaLoginSpinner(msg) { ecaLoginStep(false, true); document.getElementById('sd-auth-login-spinner').textContent = '⏳ ' + msg; }

async function ecaLoginFlow(provider) {
  const labels = { anthropic: 'Anthropic', 'github-copilot': 'GitHub Copilot' };
  document.getElementById('sd-auth-login-title').textContent = '🔐 Connexion — ' + (labels[provider] || provider);
  document.getElementById('sd-auth-login-code-block').style.display  = 'none';
  document.getElementById('sd-auth-login-input-block').style.display = 'none';
  ecaLoginShow(true);
  ecaLoginSpinner('Démarrage du subprocess ECA…');
  showAuthMsg('muted', '');

  try {
    const r    = await fetch(`${API}/api/auth/eca-login/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider }),
    });
    const data = await r.json();
    if (!data.ok) { ecaLoginShow(false); showAuthMsg('error', '✗ ' + data.error); return; }

    _ecaLoginSession = data.sessionId;

    if (data.action === 'done') {
      ecaLoginShow(false);
      showAuthMsg('ok', '✓ Déjà authentifié');
      await refreshAuthStatus();
      return;
    }

    // Afficher l'URL
    ecaLoginStep(true, false);
    const urlEl  = document.getElementById('sd-auth-login-url');
    const msgEl  = document.getElementById('sd-auth-login-msg');
    msgEl.textContent = data.message || '1. Ouvrez ce lien dans votre navigateur :';
    if (data.url) { urlEl.href = data.url; urlEl.textContent = data.url; }

    if (data.action === 'device-code') {
      // GitHub Copilot : afficher le code, attendre providers/updated
      document.getElementById('sd-auth-login-code-block').style.display = 'block';
      document.getElementById('sd-auth-login-code').textContent = data.userCode || '';
      _ecaWaitDeviceCode();

    } else if (data.action === 'authorize' || data.action === 'input') {
      // Anthropic : afficher le champ de saisie du code retour
      document.getElementById('sd-auth-login-input-block').style.display = 'block';
      const fields = data.fields || [];
      if (fields.length) {
        const f = fields[0];
        document.getElementById('sd-auth-login-field-label').textContent = (f.label || 'Code') + ' :';
        const inp = document.getElementById('sd-auth-login-field-input');
        inp.type = (f.type === 'secret') ? 'password' : 'text';
        inp.placeholder = 'Collez le code ici…';
        inp.value = '';
        inp.focus();
      }

    } else if (data.action === 'choose-method') {
      // Rare — on prend la première méthode disponible automatiquement
      const methods = data.methods || [];
      if (methods.length) {
        ecaLoginSpinner(`Méthode sélectionnée : ${methods[0].label}…`);
        const r2 = await fetch(`${API}/api/auth/eca-login/start`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider, method: methods[0].key }),
        });
        const d2 = await r2.json();
        if (!d2.ok) { ecaLoginShow(false); showAuthMsg('error', '✗ ' + d2.error); return; }
        _ecaLoginSession = d2.sessionId;
        // Re-enter flow with new session (simplified: reload)
        await ecaLoginFlow(provider);
      }
    }

  } catch (e) {
    ecaLoginShow(false);
    showAuthMsg('error', '✗ ' + e.message);
  }
}

function _ecaWaitDeviceCode() {
  if (!_ecaLoginSession) return;
  const es = new EventSource(`${API}/api/auth/eca-login/${_ecaLoginSession}/wait`);
  _ecaLoginWaitReq = es;
  es.addEventListener('done', async () => {
    es.close(); _ecaLoginWaitReq = null;
    ecaLoginShow(false);
    showAuthMsg('ok', '✓ Authentifié avec succès — eca-server redémarré');
    await refreshAuthStatus();
    setTimeout(refreshEcaStatus, 7000);
  });
  es.addEventListener('error', (e) => {
    es.close(); _ecaLoginWaitReq = null;
    let msg = 'Erreur pendant l\'attente';
    try { msg = JSON.parse(e.data).message; } catch {}
    ecaLoginShow(false);
    showAuthMsg('error', '✗ ' + msg);
  });
}

async function ecaLoginSubmit() {
  if (!_ecaLoginSession) return;
  const code = document.getElementById('sd-auth-login-field-input').value.trim();
  if (!code) return;
  ecaLoginSpinner('Validation du code…');
  try {
    const r = await fetch(`${API}/api/auth/eca-login/${_ecaLoginSession}/submit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { code } }),
    });
    const d = await r.json();
    if (d.ok && d.done) {
      ecaLoginShow(false);
      showAuthMsg('ok', '✓ Authentifié avec succès — eca-server redémarré');
      await refreshAuthStatus();
      setTimeout(refreshEcaStatus, 7000);
    } else if (!d.ok) {
      ecaLoginStep(true, false);
      document.getElementById('sd-auth-login-input-block').style.display = 'block';
      showAuthMsg('error', '✗ ' + (d.error || 'Code invalide'));
      if (d.detail) {
        const msgEl = document.getElementById('sd-auth-msg');
        if (msgEl) {
          const pre = document.createElement('pre');
          pre.style.cssText = 'margin:6px 0 0;font-size:11px;opacity:.75;white-space:pre-wrap;word-break:break-all;text-align:left;';
          pre.textContent = 'Détail Anthropic : ' + (typeof d.detail === 'object' ? JSON.stringify(d.detail, null, 2) : String(d.detail));
          msgEl.appendChild(pre);
        }
      }
    }
  } catch (e) {
    ecaLoginStep(true, false);
    showAuthMsg('error', '✗ ' + e.message);
  }
}

function ecaLoginCancel() {
  if (_ecaLoginWaitReq) { _ecaLoginWaitReq.close(); _ecaLoginWaitReq = null; }
  if (_ecaLoginSession) {
    fetch(`${API}/api/auth/eca-login/${_ecaLoginSession}`, { method: 'DELETE' }).catch(() => {});
    _ecaLoginSession = null;
  }
  ecaLoginShow(false);
}

// ─── AUTH STATUS ─────────────────────────────────────────────
async function refreshAuthStatus() {
  const grid   = document.getElementById('sd-auth-status-grid');
  const navDot = document.getElementById('sd-auth-nav-dot');
  const pill   = document.getElementById('svc-auth');
  if (!grid) return;
  try {
    const r    = await fetch(`${API}/api/auth/status`);
    const data = await r.json();

    if (!data.ok || !data.sources || data.sources.length === 0) {
      grid.innerHTML = '<div style="color:var(--error);font-size:11px">⚠ Aucun credential configuré — renseignez une clé API ci-dessous.</div>';
      if (navDot) navDot.style.background = 'var(--error)';
      if (pill) { pill.hidden = false; pill.querySelector('span').textContent = '🔑 Non authentifié'; }
      return;
    }
    if (pill) pill.hidden = true;

    let hasActive = false;
    const now = Date.now() / 1000;
    grid.innerHTML = data.sources.map(s => {
      const expired = s.expiresAt && s.expiresAt < now;
      const expireSoon = s.expiresAt && !expired && (s.expiresAt - now) < 3600;
      const color = expired ? 'var(--error)' : expireSoon ? 'var(--warn)' : '#28C840';
      if (s.active && !expired) hasActive = true;
      const expStr = s.expiresAt
        ? new Date(s.expiresAt * 1000).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
        : null;
      const sourceLabel = s.source === 'eca-native' ? 'OAuth ECA (Emacs)' : s.source === 'webapp' ? 'Clé webapp' : 'Variable env';
      return `<div class="sd-toggle-row" style="margin:0;padding:8px 10px;background:var(--surface-2);border-radius:6px">
        <div style="min-width:0">
          <div class="sd-toggle-label" style="font-size:12px">${s.provider}</div>
          <div class="sd-toggle-sub">${sourceLabel} · mode : <code style="font-size:10px">${s.mode}</code>${expStr ? ` · expire ${expStr}` : ''}</div>
        </div>
        <span style="width:10px;height:10px;border-radius:50%;background:${color};flex-shrink:0"></span>
      </div>`;
    }).join('');

    if (navDot) navDot.style.background = hasActive ? '#28C840' : '#FEBC2E';
    if (pill) {
      if (!hasActive) {
        pill.hidden = false;
        pill.querySelector('span').textContent = '🔑 Credential expiré';
      } else {
        pill.hidden = true;
      }
    }
  } catch (e) {
    if (grid) grid.innerHTML = `<div style="color:var(--error);font-size:11px">Erreur /api/auth/status : ${e.message}</div>`;
  }
}

async function saveAuthApiKey() {
  const provider = document.getElementById('sd-auth-provider').value;
  const apiKey   = (document.getElementById('sd-auth-apikey').value || '').trim();
  const msg      = document.getElementById('sd-auth-msg');
  if (!apiKey) {
    showAuthMsg('error', '✗ Clé API vide');
    return;
  }
  showAuthMsg('muted', '⏳ Enregistrement en cours…');
  try {
    const r    = await fetch(`${API}/api/auth/apikey`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, apiKey }),
    });
    const data = await r.json();
    if (data.ok) {
      const reloadOk = data.reload && data.reload.ok;
      const reloadMsg = reloadOk ? '✓ eca-server redémarré' : `⚠ reload : ${(data.reload && data.reload.body) || 'socket Docker indisponible'}`;
      showAuthMsg('ok', `✓ Clé ${provider} enregistrée. ${reloadMsg}`);
      document.getElementById('sd-auth-apikey').value = '';
      await refreshAuthStatus();
    } else {
      showAuthMsg('error', `✗ ${data.error || 'Erreur inconnue'}`);
    }
  } catch (e) {
    showAuthMsg('error', `✗ ${e.message}`);
  }
}

async function reloadEcaServer() {
  showAuthMsg('muted', '⟳ Redémarrage eca-server en cours…');
  try {
    const r    = await fetch(`${API}/api/auth/reload-eca`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const data = await r.json();
    if (data.ok) {
      showAuthMsg('ok', `✓ eca-server redémarré (${data.container})`);
      // Re-check health after restart (delay ~5s)
      setTimeout(refreshEcaStatus, 6000);
    } else {
      showAuthMsg('warn', `⚠ ${data.result && data.result.body ? data.result.body : 'Vérifiez que /var/run/docker.sock est monté dans le conteneur chorus-web.'}`);
    }
  } catch (e) {
    showAuthMsg('error', `✗ ${e.message}`);
  }
}

function showAuthMsg(level, text) {
  const msg = document.getElementById('sd-auth-msg');
  if (!msg) return;
  const colors = { ok: '#28C840', warn: 'var(--warn)', error: 'var(--error)', muted: 'var(--text-muted)' };
  msg.style.display = 'block';
  msg.style.color   = colors[level] || 'var(--text-muted)';
  msg.textContent   = text;
}

// ─── ECA SERVICE STATUS — real ping (replaces the old simulation) ─────
async function bootServices() {
  await Promise.all([refreshEcaStatus(), refreshAuthStatus(), refreshEngineBadge()]);
  // Re-checks periodically (detects an eca-server going down/coming back).
  setInterval(refreshEcaStatus, 30000);
  setInterval(refreshEngineBadge, 30000);
  // "Active ECA sessions" badge — lightweight polling, independent of the
  // server online/offline status (purely informational, modifies nothing).
  refreshActiveTerminals();
  setInterval(refreshActiveTerminals, 8000);
}

// ─── ENGINE BADGE — version réelle Chorus::Engine + statut dérivé ──────
// Source : GET /api/eca/version (perl -MChorus / -MChorus::Engine, voir
// server/routes/eca.js) + GET /api/eca/health (déjà utilisé par svc-eca).
// États : LIVE (module OK + eca-server joignable) · DEGRADED (module OK,
// eca-server injoignable) · OFFLINE (module Chorus::Engine en échec).
async function refreshEngineBadge() {
  const badge = document.getElementById('engine-badge');
  if (!badge) return;
  try {
    const [vRes, hRes] = await Promise.all([
      fetch(`${API}/api/eca/version`).then(r => r.json()).catch(() => ({ ok: false })),
      fetch(`${API}/api/eca/health`).then(r => r.json()).catch(() => ({ ok: false })),
    ]);

    const version = vRes.version || null;
    const verLabel = version ? ` v${version}` : '';
    let state, label;
    if (!vRes.engineOk) {
      state = 'offline'; label = `engine${verLabel} · OFFLINE`;
    } else if (!hRes.ok) {
      state = 'degraded'; label = `engine${verLabel} · DEGRADED`;
    } else {
      state = ''; label = `engine${verLabel} · LIVE`;
    }

    badge.className = 'engine-badge' + (state ? ' ' + state : '');
    badge.textContent = label;
    badge.title = [
      version ? `Chorus::Engine ${version}` : 'Chorus::Engine (version inconnue)',
      vRes.installedAt ? `installé le ${new Date(vRes.installedAt).toLocaleString('fr-FR')}` : null,
      vRes.error ? `⚠ ${vRes.error}` : null,
      !hRes.ok ? 'eca-server injoignable' : null,
    ].filter(Boolean).join(' · ');
    _updateServiceStatusDetail(state, vRes, hRes, null);
  } catch (e) {
    badge.className = 'engine-badge offline';
    badge.textContent = 'engine · OFFLINE';
    badge.title = `Erreur de vérification : ${e.message}`;
    _updateServiceStatusDetail('offline', null, null, e.message);
  }
}

// Populates the diagnostic section of the services modal when a service is degraded/offline.
function _updateServiceStatusDetail(state, vRes, hRes, errorMsg) {
  const container = document.getElementById('svc-status-detail');
  if (!container) return;
  if (!state) { container.hidden = true; return; }
  const cause = !vRes || !vRes.engineOk
    ? (vRes && vRes.error ? vRes.error : 'Module Chorus::Engine inaccessible')
    : !hRes || !hRes.ok
      ? 'ECA Server injoignable (port 7777)'
      : errorMsg || 'Erreur réseau';
  const action = !vRes || !vRes.engineOk
    ? 'Vérifier l\'installation Perl : <code>perl -MChorus::Engine -e1</code>'
    : 'Vérifier que le conteneur <code>eca-server</code> est démarré';
  container.hidden = false;
  container.innerHTML = `
    <div class="svc-section-title" style="color:var(--warn,#FF9F0A);margin-bottom:6px">⚠ Diagnostic</div>
    <div class="svc-status-row">
      <div class="service-cause">${escapeHtml(cause)}</div>
      <div class="service-action">${action}
        <button class="btn btn-ghost btn-sm" style="margin-top:6px;display:block"
                onclick="reloadEcaServerFromServices()">⟳ Redémarrer ECA Server</button>
      </div>
    </div>`;
}

let _activeTerminalsCache = [];

async function refreshActiveTerminals() {
  try {
    const r = await fetch(`${API}/api/terminals/active`);
    const data = await r.json();
    _activeTerminalsCache = (data && data.sessions) || [];
  } catch { _activeTerminalsCache = []; }

  const badge = document.getElementById('eca-active-terminals-badge');
  const count = document.getElementById('eca-active-terminals-count');
  if (!badge || !count) return;
  const n = _activeTerminalsCache.length;
  badge.hidden = n === 0;
  count.textContent = n === 1 ? '1 session active' : `${n} sessions actives`;

  // If the panel is open, keep it live-synced.
  const panel = document.getElementById('eca-active-terminals-panel');
  if (panel && !panel.hidden) renderActiveTerminalsPanel();
}

function toggleActiveTerminalsPanel() {
  const panel = document.getElementById('eca-active-terminals-panel');
  if (!panel) return;
  panel.hidden = !panel.hidden;
  if (!panel.hidden) {
    renderActiveTerminalsPanel();
    setTimeout(() => document.addEventListener('click', _eatOutsideClickHandler), 0);
  } else {
    document.removeEventListener('click', _eatOutsideClickHandler);
  }
}

function _eatOutsideClickHandler(e) {
  const panel = document.getElementById('eca-active-terminals-panel');
  const badge = document.getElementById('eca-active-terminals-badge');
  if (!panel || panel.hidden) return;
  if (panel.contains(e.target) || badge.contains(e.target)) return;
  panel.hidden = true;
  document.removeEventListener('click', _eatOutsideClickHandler);
}

function fmtElapsed(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m${String(s % 60).padStart(2, '0')}`;
}

/**
 * Renders the list of active ECA sessions. Each entry opens, on click,
 * an ECA terminal at the exact level/context of the session (sandbox / entity /
 * project / report) via goToActiveTerminal() — it is NOT possible to attach to
 * the SSE stream already in progress elsewhere (it is an HTTP streamed request
 * belonging to the tab/window that opened it, not an independent pub/sub channel):
 * a new terminal/session is therefore opened on that same context, rather than
 * simply navigating to the project page.
 */
function renderActiveTerminalsPanel() {
  const panel = document.getElementById('eca-active-terminals-panel');
  if (!panel) return;
  const sessions = _activeTerminalsCache;

  if (!sessions.length) {
    panel.innerHTML = `<div class="eat-header">Sessions ECA actives</div><div class="eat-empty">Aucune session en cours.</div>`;
    return;
  }

  const levelLabel = { sandbox: 'sandbox', entity: 'entity', project: 'projet', report: 'rapport' };
  const items = sessions.map((s, i) => {
    const target = s.entityId ? `${s.sbId}/${s.entityId}${s.projId ? '/' + s.projId : ''}` : s.sbId;
    return `
      <div class="eat-item" onclick="goToActiveTerminal(${i})">
        <div class="eat-item-top">
          <span class="eat-item-level">${levelLabel[s.level] || s.level}</span>
          <span class="eat-item-sb">${target}</span>
          <span class="eat-item-elapsed">${fmtElapsed(s.elapsedMs)}</span>
        </div>
        ${s.lastMessage ? `<div class="eat-item-msg">${escapeHtml(s.lastMessage)}</div>` : ''}
      </div>`;
  }).join('');

  panel.innerHTML = `<div class="eat-header">Sessions ECA actives (${sessions.length})</div>${items}`;
}

/** Opens the ECA terminal at the exact level/context of the clicked active
 * session (sandbox / entity / project / report), rather than simply
 * navigating to the project page. It is not possible to "attach" to the SSE
 * stream already in progress server-side (an HTTP streamed request belonging
 * to the tab/window that opened it — see note in renderActiveTerminalsPanel):
 * a new terminal is opened for the same context, with its own session, but
 * displayed directly in the correct terminal window rather than redirecting
 * to the project list/card. */
function goToActiveTerminal(sessionIndex) {
  document.getElementById('eca-active-terminals-panel').hidden = true;
  const s = _activeTerminalsCache[sessionIndex];
  if (!s) return;

  // Ensure the sandbox (and therefore PROJECTS/ENTITIES) is loaded
  // before opening the terminal, so that the project/entity level
  // welcome message has the correct data (names, frames, etc.).
  if (currentSandbox?.id !== s.sbId) selectSandbox(s.sbId);

  const level = s.level || 'sandbox';
  if (level === 'sandbox') {
    openLevelTerminal('sandbox', { sbId: s.sbId });
  } else if (level === 'entity') {
    openLevelTerminal('entity', { sbId: s.sbId, entityId: s.entityId });
  } else if (level === 'project') {
    const proj = (PROJECTS[s.sbId] || []).find(p => p.id === s.projId);
    openLevelTerminal('project', {
      sbId: s.sbId, entityId: s.entityId, projId: s.projId,
      projName: proj ? proj.name : s.projId,
    });
  } else if (level === 'report') {
    openLevelTerminal('report', {
      sbId: s.sbId, entityId: s.entityId, projId: s.projId,
      reportFile: s.reportFile,
    });
  } else {
    selectSandbox(s.sbId);
  }
}

async function refreshEcaStatus() {
  const eca   = document.getElementById('svc-eca');
  const mdEca = document.getElementById('svc-modal-eca');
  try {
    const r = await fetch(`${API}/api/eca/health`);
    const data = await r.json();
    const cls = data.ok ? 'svc-pill online' : 'svc-pill offline';
    eca.className = cls;
    eca.title = data.ok ? `eca-server OK (${data.latencyMs}ms)` : `eca-server injoignable : ${data.error}`;
    if (mdEca) mdEca.className = cls;
  } catch (e) {
    eca.className = 'svc-pill offline';
    eca.title = `Health-check /api/eca/health en échec : ${e.message}`;
    if (mdEca) mdEca.className = 'svc-pill offline';
  }
}

// ─── SERVICES MODAL ───────────────────────────────────────────
function openServicesModal() {
  document.getElementById('services-modal-overlay').hidden = false;
  refreshServicesModalData();
  refreshServicesModalAuth();
}
function closeServicesModal() {
  document.getElementById('services-modal-overlay').hidden = true;
}

// Indicateur "Authentifié oui/non" dans la modale Services — réutilise
// GET /api/auth/status (même source que le panneau Config § Authentification
// et la pill topbar #svc-auth), affiché ici en complément du statut
// online/offline du service ECA Server lui-même.
async function refreshServicesModalAuth() {
  const pill   = document.getElementById('svc-modal-auth');
  const detail = document.getElementById('svc-modal-auth-detail');
  if (!pill) return;
  try {
    const r    = await fetch(`${API}/api/auth/status`);
    const data = await r.json();
    const now  = Date.now() / 1000;
    const hasActive = data.ok && Array.isArray(data.sources) && data.sources.some(
      (s) => s.active && !(s.expiresAt && s.expiresAt < now)
    );
    pill.className = 'svc-pill ' + (hasActive ? 'online' : 'offline');
    pill.innerHTML = `<div class="svc-dot"></div>${hasActive ? 'authentifié' : 'non authentifié'}`;
    if (detail) {
      detail.textContent = hasActive
        ? (data.sources || []).map((s) => `${s.provider} (${s.source === 'eca-native' ? 'OAuth ECA' : s.source === 'webapp' ? 'webapp' : 'env'})`).join(', ')
        : 'Aucun credential actif — voir ⚙️ Configuration › Authentification';
    }
  } catch (e) {
    pill.className = 'svc-pill offline';
    pill.innerHTML = `<div class="svc-dot"></div>erreur`;
    if (detail) detail.textContent = e.message;
  }
}

function showServicesModalMsg(level, text) {
  const msg = document.getElementById('svc-modal-msg');
  if (!msg) return;
  const colors = { ok: '#28C840', warn: 'var(--warn)', error: 'var(--error)', muted: 'var(--text-muted)' };
  msg.style.display = 'block';
  msg.style.color   = colors[level] || 'var(--text-muted)';
  msg.textContent   = text;
}

// Bouton "Redémarrer" de la modale Services — même route que l'onglet
// Config § Authentification (reloadEcaServer/showAuthMsg), mais affiché
// dans #svc-modal-msg (propre à cette modale) pour ne pas dépendre du
// panneau Config, potentiellement fermé pendant ce redémarrage.
async function reloadEcaServerFromServices() {
  showServicesModalMsg('muted', '⟳ Redémarrage eca-server en cours…');
  try {
    const r    = await fetch(`${API}/api/auth/reload-eca`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const data = await r.json();
    if (data.ok) {
      showServicesModalMsg('ok', `✓ eca-server redémarré (${data.container})`);
      setTimeout(() => { refreshEcaStatus(); refreshServicesModalAuth(); }, 6000);
    } else {
      showServicesModalMsg('warn', `⚠ ${data.result && data.result.body ? data.result.body : 'Vérifiez que /var/run/docker.sock est monté dans le conteneur chorus-web.'}`);
    }
  } catch (e) {
    showServicesModalMsg('error', `✗ ${e.message}`);
  }
}

// ─── Services modal — données réelles (config + latence) ──────
async function refreshServicesModalData() {
  try {
    const r = await fetch(`${API}/api/eca/info`);
    const info = await r.json();
    const cfgEl = document.getElementById('svc-real-config');
    if (cfgEl) {
      cfgEl.innerHTML =
        `<span class="yml-head">provider:</span>\n` +
        `  <span class="yml-key">type</span>: <span class="yml-val">${info.providerType || '—'}</span>\n\n` +
        `<span class="yml-head">models:</span>\n` +
        `  <span class="yml-key">default</span>: <span class="yml-val">${info.defaultModel || '—'}</span>\n` +
        `  <span class="yml-key">architect</span>: <span class="yml-val">${info.modelArchitect || '—'}</span>\n` +
        `  <span class="yml-key">code</span>: <span class="yml-val">${info.modelCode || '—'}</span>\n` +
        `  <span class="yml-key">fast</span>: <span class="yml-val">${info.modelFast || '—'}</span>\n\n` +
        `<span class="yml-head">server:</span>\n` +
        `  <span class="yml-key">url</span>: <span class="yml-val">${info.serverUrl}</span>\n` +
        `  <span class="yml-key">binary</span>: <span class="yml-val">${info.binary}</span>  <span class="yml-cmt"># pas de JVM, pas de JAR</span>`;
    }
  } catch (e) {
    const cfgEl = document.getElementById('svc-real-config');
    if (cfgEl) cfgEl.innerHTML = `<span class="yml-cmt"># indisponible : ${e.message}</span>`;
  }

  try {
    const r2 = await fetch(`${API}/api/eca/health`);
    const h  = await r2.json();
    drawLatencySparkline(h.history || []);
    const label = document.getElementById('svc-latency-label');
    if (label) label.textContent = h.history && h.history.length ? `(dernière : ${h.latencyMs}ms, ${h.history.length} mesures)` : '';
  } catch { /* sparkline laissée vide si health-check indisponible */ }
}

function drawLatencySparkline(history) {
  const canvas = document.getElementById('svc-latency-sparkline');
  if (!canvas || !history || !history.length) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const max = Math.max(...history, 1);
  const step = w / Math.max(history.length - 1, 1);
  ctx.strokeStyle = '#4E9BF5';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  history.forEach((v, i) => {
    const x = i * step;
    const y = h - (v / max) * (h - 6) - 3;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  // Dernier point
  const lastX = (history.length - 1) * step;
  const lastY = h - (history[history.length - 1] / max) * (h - 6) - 3;
  ctx.fillStyle = '#4E9BF5';
  ctx.beginPath();
  ctx.arc(lastX, lastY, 2.5, 0, Math.PI * 2);
  ctx.fill();
}
document.getElementById('services-modal-overlay').addEventListener('click', function(e) {
  if (e.target === this) closeServicesModal();
});

// ─── PIPELINE ECA-DISPATCH LOGS ──────────────────────────────
// Wrap runPipeline to add ECA dispatch prefix logs
const _origEcaShowCmd = ecaShowCmd;
function ecaShowDispatch(cmd, isEcaSkill) {
  if (isEcaSkill) {
    // Show ECA dispatch trace before the actual command
    const log = document.getElementById('pipeline-log');
    const dispatch = document.createElement('div');
    dispatch.className = 'eca-line';
    dispatch.innerHTML = `<span class="eca-ts">${ecaTs()}</span><span style="color:#2A5A8A">[Chorus::ECA::Client] dispatch → ws://localhost:7777</span>`;
    log.appendChild(dispatch);
    const route = document.createElement('div');
    route.className = 'eca-line';
    route.innerHTML = `<span class="eca-ts">${ecaTs()}</span><span style="color:#1E4A6A">[ECA] skill: <span style="color:#5A9ED4">${cmd.split(' ')[0]}</span> · session: eca-${Math.random().toString(36).slice(2,6)}</span>`;
    log.appendChild(route);
    log.scrollTop = log.scrollHeight;
  }
  ecaShowCmd(cmd);
}

// ─── SETTINGS ─────────────────────────────────────────────────
function openSettings(tabId) {
  document.getElementById('settings-overlay').hidden = false;
  document.getElementById('settings-drawer').hidden = false;
  if (tabId) switchSettingsTab(tabId, document.querySelector(`.sd-nav-item[onclick*="${tabId}"]`));
}

function closeSettings() {
  document.getElementById('settings-overlay').hidden = true;
  document.getElementById('settings-drawer').hidden = true;
}

function switchSettingsTab(id, el) {
  document.querySelectorAll('.sd-section').forEach(s=>s.classList.remove('active'));
  document.querySelectorAll('.sd-nav-item').forEach(n=>n.classList.remove('active'));
  const sec = document.getElementById('sd-'+id);
  if (sec) sec.classList.add('active');
  if (el) el.classList.add('active');
}

async function pingEcaServer() {
  const dot = document.getElementById('sd-eca-dot');
  const txt = document.getElementById('sd-eca-status-text');
  dot.className = 'sd-status-dot'; dot.style.background = 'var(--warn)';
  txt.textContent = 'Test en cours…';
  try {
    const r = await fetch(`${API}/api/eca/health`);
    const data = await r.json();
    if (data.ok) {
      dot.className = 'sd-status-dot connected';
      txt.textContent = `Connecté · https://eca-server:7777 (${data.latencyMs}ms)`;
    } else {
      dot.className = 'sd-status-dot';
      dot.style.background = 'var(--error)';
      txt.textContent = `Injoignable : ${data.error}`;
    }
  } catch (e) {
    dot.className = 'sd-status-dot';
    dot.style.background = 'var(--error)';
    txt.textContent = `Erreur : ${e.message}`;
  }
}

// Populates the read-only fields in the LLM Models tab with the
// real active values (same data as the Services panel).
async function refreshModelsReadonly() {
  try {
    const r = await fetch(`${API}/api/eca/info`);
    const info = await r.json();
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || '—'; };
    set('sd-m-provider-ro', info.providerType);
    set('sd-m-architect-ro', info.modelArchitect);
    set('sd-m-code-ro', info.modelCode);
    set('sd-m-fast-ro', info.modelFast);
  } catch (e) { console.warn('Impossible de charger /api/eca/info :', e.message); }
}

function applyThemeFromSettings(val) {
  if (val==='dark') document.documentElement.setAttribute('data-theme','dark');
  else if (val==='light') document.documentElement.setAttribute('data-theme','light');
  else document.documentElement.removeAttribute('data-theme');
}

function applyDensityFromSettings(val) {
  if (val === 'compact') document.documentElement.setAttribute('data-density', 'compact');
  else document.documentElement.removeAttribute('data-density');
}

// Triggers a real browser notification (Notification API) if the user has
// enabled "Browser notifications" in Settings > Interface and granted
// permission. Requests permission silently if it has never been requested
// (without blocking the current call — the notification will only appear
// on subsequent calls in that case, standard behaviour of the asynchronous
// Notification API which requires a prior user gesture).
function notifyBrowser(title, body) {
  if (!SETTINGS.ui.notifications) return;
  if (!window.Notification) return;
  if (Notification.permission === 'granted') {
    try { new Notification(title, { body, icon: undefined }); } catch { /* ignore */ }
  } else if (Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

function saveSettings() {
  SETTINGS.ui.theme = document.getElementById('sd-ui-theme').value;
  SETTINGS.ui.language = document.getElementById('sd-ui-lang').value;
  SETTINGS.ui.density = document.getElementById('sd-ui-density').value;
  SETTINGS.ui.notifications = document.getElementById('sd-ui-notif').checked;
  applyThemeFromSettings(SETTINGS.ui.theme);
  applyDensityFromSettings(SETTINGS.ui.density);
  if (SETTINGS.ui.notifications && window.Notification && Notification.permission === 'default') {
    Notification.requestPermission();
  }
  try {
    localStorage.setItem('chorus-web-settings-ui', JSON.stringify(SETTINGS.ui));
  } catch (e) { console.warn('Impossible de sauvegarder les préférences UI :', e.message); }
  closeSettings();
}

// Sauvegarde du timeout terminal (panneau Config § ECA Server) — séparé de
// saveSettings() (bouton "Enregistrer" global) car ce champ a son propre
// onchange, pour un effet immédiat sans attendre la fermeture du panneau.
function saveEcaTimeoutSetting() {
  const input = document.getElementById('sd-eca-timeout');
  if (!input) return;
  let minutes = parseInt(input.value, 10);
  if (!Number.isFinite(minutes) || minutes < 1) minutes = 60;
  if (minutes > 240) minutes = 240;
  input.value = minutes;
  SETTINGS.eca.terminalTimeoutMinutes = minutes;
  try {
    localStorage.setItem('chorus-web-settings-eca', JSON.stringify(SETTINGS.eca));
  } catch (e) { console.warn('Impossible de sauvegarder le timeout terminal :', e.message); }
}

// Loads persisted UI preferences (localStorage) at boot — only the
// preferences actually applied in JS (theme/density/notifications) are
// concerned. "Language" is kept in SETTINGS/localStorage to not lose the
// user's choice, but has no effect (no i18n — see "next version" badge in
// the select). Other sections (Workspace, ECA Server, Models, Pipeline) are
// read-only: their values come from the server environment
// (docker-compose.yml/.env), never from this localStorage.
function loadSettingsFromStorage() {
  try {
    const raw = localStorage.getItem('chorus-web-settings-ui');
    if (!raw) return;
    const saved = JSON.parse(raw);
    Object.assign(SETTINGS.ui, saved);
    applyThemeFromSettings(SETTINGS.ui.theme);
    applyDensityFromSettings(SETTINGS.ui.density);
    const themeSel = document.getElementById('sd-ui-theme');
    const langSel  = document.getElementById('sd-ui-lang');
    const densSel  = document.getElementById('sd-ui-density');
    const notifChk = document.getElementById('sd-ui-notif');
    if (themeSel) themeSel.value = SETTINGS.ui.theme;
    if (langSel)  langSel.value  = SETTINGS.ui.language;
    if (densSel)  densSel.value  = SETTINGS.ui.density;
    if (notifChk) notifChk.checked = !!SETTINGS.ui.notifications;
  } catch (e) { console.warn('Préférences UI corrompues, ignorées :', e.message); }

  try {
    const rawEca = localStorage.getItem('chorus-web-settings-eca');
    if (rawEca) Object.assign(SETTINGS.eca, JSON.parse(rawEca));
  } catch (e) { console.warn('Préférence timeout ECA corrompue, ignorée :', e.message); }
  const timeoutInput = document.getElementById('sd-eca-timeout');
  if (timeoutInput) timeoutInput.value = SETTINGS.eca.terminalTimeoutMinutes;
}

function exportSettingsJSON() {
  const blob = new Blob([JSON.stringify(SETTINGS, null, 2)], {type:'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'chorus-settings.json';
  a.click();
}

// ─── WEB-047 : ACCESSIBILITÉ — aria-label auto-patch ─────────
// Pour chaque bouton avec text emoji-only et pas d'aria-label :
// copier le title, ou appliquer un fallback sémantique.
(function _a11yAriaLabelPatch() {
  const EMOJI_RE = /^\p{Emoji}(\p{Emoji}|\p{Emoji_Modifier}|\uFE0F|\u20E3|\u200D)*/u;

  function isEmojiOnly(text) {
    // Supprimer les variations de sélecteur emoji et ZWJ, puis vérifier s'il reste autre chose
    const stripped = text.replace(/[\uFE0F\u20E3\u200D\uFE0E]/g, '').trim();
    return stripped.length > 0 && /^\p{Emoji}+$/u.test(stripped);
  }

  function patch() {
    document.querySelectorAll('button').forEach(btn => {
      if (btn.getAttribute('aria-label')) return; // déjà présent
      const text = btn.textContent.trim();
      if (!isEmojiOnly(text)) return; // pas emoji-only
      // Prioriser title, sinon aria-label vide (sera visible dans T03 comme ok)
      const label = btn.getAttribute('title') || text;
      btn.setAttribute('aria-label', label);
    });
  }

  // Patcher au boot et ré-appliquer après les renders dynamiques
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', patch);
  } else {
    patch();
  }
  // Observer les mutations DOM pour patcher les nouveaux boutons
  const obs = new MutationObserver(mutations => {
    let needsPatch = false;
    for (const m of mutations) {
      if (m.addedNodes.length) { needsPatch = true; break; }
    }
    if (needsPatch) requestAnimationFrame(patch);
  });
  document.addEventListener('DOMContentLoaded', () => {
    obs.observe(document.body, { childList: true, subtree: true });
  });
})();

// ─── WEB-048 : HAMBURGER + SIDEBAR DRAWER ────────────────────
function toggleSidebarDrawer() {
  const sidebar  = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const hamburger = document.getElementById('menu-hamburger');
  if (!sidebar) return;
  const isOpen = sidebar.classList.contains('sidebar-open');
  if (isOpen) closeSidebarDrawer();
  else {
    sidebar.classList.add('sidebar-open');
    backdrop?.classList.add('open');
    hamburger?.setAttribute('aria-expanded', 'true');
  }
}

function closeSidebarDrawer() {
  const sidebar  = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const hamburger = document.getElementById('menu-hamburger');
  sidebar?.classList.remove('sidebar-open');
  backdrop?.classList.remove('open');
  hamburger?.setAttribute('aria-expanded', 'false');
}

// Fermer le tiroir quand un sandbox est sélectionné (mobile UX)
const _origSelectSandbox = typeof selectSandbox !== 'undefined' ? selectSandbox : null;
(function _patchSelectSandboxForDrawer() {
  document.addEventListener('DOMContentLoaded', () => {
    // fermer le drawer sur clic sidebar-item (mobile)
    document.getElementById('sidebar')?.addEventListener('click', (e) => {
      if (e.target.closest('.sidebar-item, .sandbox-item')) {
        closeSidebarDrawer();
      }
    });
  });
})();

// ─── WEB-046 : visibilitychange — refresh projet courant ──────
(function _registerVisibilityRefresh() {
  const DEBOUNCE_MS = 5000; // 5 secondes
  let _visibilityTimer = null;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (_visibilityTimer) clearTimeout(_visibilityTimer);
    _visibilityTimer = setTimeout(async () => {
      _visibilityTimer = null;
      if (!currentProject || !currentSandbox) return;
      // Page projet visible → recharger les données
      const sbId   = currentSandbox.id;
      const projId = currentProject.id;
      const entity = currentProject.entity;
      if (!entity) return;

      const ts = document.getElementById('pv-refresh-timestamp');
      if (ts) ts.classList.add('refreshing');

      const fresh = await loadProjectDetail(sbId, entity, projId);
      if (fresh) {
        // Refresh sans perdre l'onglet actif
        const activeTab = document.querySelector('.pv-tab-btn.active')?.dataset?.tab
          || document.querySelector('.pv-tab-panel.active')?.id?.replace('pv-tab-', '');
        const ents = (ENTITIES[sbId] || []);
        const ent  = ents.find(e => e.id === entity);
        renderProjectPage(fresh, ent ? ent.label : entity);
        if (activeTab) pvSwitchTab(activeTab);
        _updateRefreshTimestamp();
      } else if (ts) {
        ts.classList.remove('refreshing');
      }
    }, DEBOUNCE_MS);
  });
})();

// ─── BOOT ─────────────────────────────────────────────────────
init();
bootServices();
loadSettingsFromStorage();
initFromServer(); // surcharge avec les données réelles si le serveur MVP0 répond
