// ─── TERMINAL HELPERS ─────────────────────────────────────────

function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ── Conformity rate computation (ENG-120 / WEB-078) ──────────────────────

/**
 * Computes the corrected conformity rate excluding NON_CONTROLE from the denominator.
 *
 * Formula: rate = conforme / (conforme + non_conforme + a_confirmer)
 * NON_CONTROLE elements are excluded from the denominator.
 *
 * @param {object} counts — { conforme, non_conforme, a_confirmer, non_controle }
 *   - `non_controle` is optional; if absent, falls back to old formula using n_total if provided.
 * @returns {{ rate: number|null, evaluated: number, displayed: string }}
 *   - `rate`: integer percentage (0–100), or null when denominator is 0.
 *   - `evaluated`: count of evaluated elements (denominator).
 *   - `displayed`: human-readable string ("85 %" or "N/A").
 */
function computeConformityRate({ conforme = 0, non_conforme = 0, a_confirmer = 0, non_controle }) {
  const evaluated = conforme + non_conforme + a_confirmer;
  if (evaluated === 0) {
    return { rate: null, evaluated: 0, displayed: 'N/A' };
  }
  const rate = Math.round(100 * conforme / evaluated);
  return { rate, evaluated, displayed: `${rate} %` };
}

// ── Verdict display helpers (ENG-119 / WEB-077) ───────────────────────────

/**
 * Returns the icon for a run-report element verdict.
 * @param {string} verdict — 'CONFORME' | 'NON_CONFORME' | 'NON_CONTROLE' | other
 * @returns {string} emoji icon
 */
function elementVerdictIcon(verdict) {
  switch (verdict) {
    case 'CONFORME':     return '✅';
    case 'NON_CONFORME': return '❌';
    case 'NON_CONTROLE': return '⬜';
    default:             return '⬜'; // unknown → neutral (defensive guard)
  }
}

/**
 * Returns the human-readable label for a run-report element verdict.
 * @param {string} verdict — 'CONFORME' | 'NON_CONFORME' | 'NON_CONTROLE' | other
 * @returns {string} label
 */
function elementVerdictLabel(verdict) {
  switch (verdict) {
    case 'CONFORME':     return 'Conforme';
    case 'NON_CONFORME': return 'Non conforme';
    case 'NON_CONTROLE': return 'Non évalué';
    default:             return `⬜ Inconnu (${verdict})`; // defensive guard
  }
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
            <button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px;flex-shrink:0" title="Terminal AI — rapport ${r.label}" onclick="openLevelTerminal('report', {sbId:'${sbId}', entityId:'${proj.entity}', projId:'${projId}', projName:'${(proj.name||'').replace(/'/g,"\\'")}', reportFile:'${r.label}', explainFile:${r.explain_file ? `'${r.explain_file}'` : 'null'}, syntheseFile:${r.synthese_file ? `'${r.synthese_file}'` : 'null'}})">🖥️</button>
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
            title="Terminal AI — ${r.label}"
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

// "🖥️ Agent" button in the Markdown viewer footer — visible only for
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
    title="Terminal AI — ${filename}"
    onclick="openLevelTerminal('report', {sbId:'${sbId}', entityId:'${entityId}', projId:'${projId}', projName:'${projName}', reportFile:'${filename}', explainFile:'${filename}', syntheseFile:null})">🖥️ Agent</button>`;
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

