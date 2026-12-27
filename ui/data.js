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
        // ENG-120: utiliser n_evaluated (dénominateur corrigé) quand disponible
        desc:  `${rdata.pipeline_solved ? 'SOLVED' : (p.verdict || '?')} · ${rdata.n_conforme ?? p.reportData?.conformes ?? 0}/${rdata.n_evaluated ?? rdata.n_total ?? p.frames ?? 0} CONFORMES`,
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
      nonControle:  p.reportData?.nonControle  ?? null,  // ENG-119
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

