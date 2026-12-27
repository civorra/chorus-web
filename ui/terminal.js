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
  const btnMap = { ALL:'rv-f-all', CONFORME:'rv-f-conforme', NON_CONFORME:'rv-f-nonconf', A_CONFIRMER:'rv-f-aconfirm', NON_CONTROLE:'rv-f-nonctrl' };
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
      // NON_CONTROLE a désormais son propre filtre ⬜ — plus groupé dans A_CONFIRMER
    tr.style.display = show ? '' : 'none';
    if (show) visible++;
  });
  document.getElementById('rv-count').textContent = `${visible} exigence${visible !== 1 ? 's' : ''} affichée${visible !== 1 ? 's' : ''}`;
}

function updateRvFooter(rows) {
  const conf      = rows.filter(r => r.status === 'CONFORME').length;
  const nonc      = rows.filter(r => r.status === 'NON_CONFORME').length;
  const pend      = rows.filter(r => r.status === 'A_CONFIRMER').length;
  const unproc    = rows.filter(r => r.status === 'UNPROCESSED').length;
  const nonctrl   = rows.filter(r => r.status === 'NON_CONTROLE').length; // ENG-119
  // Afficher/masquer le bouton filtre ⬜ selon présence d'éléments NON_CONTROLE
  const btnNonCtrl = document.getElementById('rv-f-nonctrl');
  if (btnNonCtrl) btnNonCtrl.style.display = nonctrl > 0 ? '' : 'none';
  document.getElementById('rv-footer-stats').textContent =
    `${conf} CONFORME · ${nonc} NON_CONFORME · ${pend} À confirmer`
    + (nonctrl ? ` · ${nonctrl} ⬜ non évalué${nonctrl > 1 ? 's' : ''} (NON_CONTROLE)` : '')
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

// ─── GARDE-FOU BACKDROP ───────────────────────────────────────────────────
// Appelé quand l'utilisateur clique EN DEHORS du panneau terminal (zone
// grisée de l'overlay). Affiche TOUJOURS une confirmation, que la session
// soit en cours de streaming ou simplement ouverte/idle — contrairement au
// bouton ✕ qui ne garde que pendant le streaming (_lvlTermAbortCtrl set).
// Si confirmé et stream actif : on arrête d'abord le stream (nullifie
// _lvlTermAbortCtrl) pour éviter un 2e confirmDialog dans closeLevelTerminal().
async function _lvlTermBackdropClick() {
  if (!_lvlTermCtx) return; // pas de terminal ouvert — normalement impossible
  const isActive = !!_lvlTermAbortCtrl;
  if (!await confirmDialog({
    title: isActive
      ? 'Fermer le terminal — session ECA en cours'
      : 'Fermer le terminal ECA ?',
    consequence: isActive
      ? 'La génération en cours sera interrompue et l\'historique perdu.\nPréférez « ➖ Réduire » pour continuer en arrière-plan.'
      : 'L\'historique de cette session sera effacé.',
    destructive: isActive,
  })) return;
  // Arrêter le stream d'abord (évite un 2e confirmDialog dans closeLevelTerminal)
  if (isActive) levelTerminalStop();
  closeLevelTerminal();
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

