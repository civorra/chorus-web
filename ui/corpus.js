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
  '.html': 'chorus-xml',   // WEB-062
  '.htm':  'chorus-xml',   // WEB-062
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
  let hasScoping = false, scopingConfirmed = false, hasCorpusDirectives = false;
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus/sources`);
    if (r.ok) {
      const d = await r.json();
      sources             = d.sources             || [];
      wipPresent          = d.wipPresent           || false;
      kbModeled           = d.kbModeled            || false;
      corpusAddBranches   = d.corpusAddBranches    || [];
      hasImpactReport     = d.hasImpactReport      || false;
      hasScoping          = d.hasScoping           || false;
      scopingConfirmed    = d.scopingConfirmed      || false;
      hasCorpusDirectives = d.hasCorpusDirectives  || false;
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

    // WEB-061 — badge + bouton split (priorité sur "Convertir ▶")
    const sc = src.split_count || 0;
    const sv = src.split_converted || 0;
    const isChaining = _splitConvertCtx?.sbId === sbId && _splitConvertCtx?.filename === src.filename;
    const isPaused   = isChaining && _splitConvertCtx.paused;

    let actions = '';
    if (sc > 0) {
      let splitBadge, splitBtn;
      if (sv === 0) {
        splitBadge = `<span style="font-size:11px;color:var(--accent);margin-right:4px">⚡ ${sc} sections</span>`;
        splitBtn   = `<button class="btn btn-ghost btn-sm" style="font-size:12px;color:var(--accent)"
          onclick="sbcSourceConvertSplit('${sbId}','${src.filename}')">⚡ Convertir le split</button>`;
      } else if (sv < sc) {
        splitBadge = `<span style="font-size:11px;color:var(--accent);margin-right:4px">⚡ ${sv}/${sc} ✅</span>`;
        if (isChaining && !isPaused) {
          splitBtn = `<button class="btn btn-ghost btn-sm" data-action="pause-split" style="font-size:12px"
            onclick="sbcSplitPauseToggle('${sbId}','${src.filename}')">⏸ Pause</button>`;
        } else if (isPaused) {
          splitBtn = `<button class="btn btn-ghost btn-sm" data-action="pause-split" style="font-size:12px;color:var(--accent)"
            onclick="sbcSplitPauseToggle('${sbId}','${src.filename}')">▶ Continuer</button>`;
        } else {
          splitBtn = `<button class="btn btn-ghost btn-sm" style="font-size:12px;color:var(--accent)"
            onclick="sbcSourceConvertSplit('${sbId}','${src.filename}')">▶ Continuer (${sc - sv} restantes)</button>`;
        }
      } else {
        splitBadge = `<span style="font-size:11px;color:var(--green,#10b981);margin-right:4px">✅ ${sc}/${sc}</span>`;
        splitBtn   = '';
      }
      actions = splitBadge + splitBtn;
    } else if (canConvert && !isPassthrough && tool) {
      actions = `<button class="btn btn-ghost btn-sm" style="font-size:12px"
        onclick="sbcSourceConvert('${sbId}','${src.filename}','${tool}')">Convertir ▶</button>`;
    } else if (canConvert && isPassthrough) {
      actions = `<button class="btn btn-ghost btn-sm" style="font-size:12px"
        onclick="sbcSourcePassthrough('${sbId}','${src.filename}')">Ajouter au corpus ▶</button>`;
    }
    if (canAnalyze && sc === 0) {
      actions += `<button class="btn btn-ghost btn-sm" style="font-size:12px;color:var(--accent)"
        onclick="sbcSourceAnalyze('${sbId}','${src.filename}')">🔬 Analyser l'impact</button>`;
    }
    if (src.status === 'raw' && !kbModeled && !canConvert && sc === 0) {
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

  // ENG-076 P2 — Re-générer le split (SCOPING.md CONFIRMED + !kbModeled)
  if (scopingConfirmed && !kbModeled) {
    listEl.insertAdjacentHTML('beforeend', `
      <div style="margin-top:8px">
        <button class="btn btn-ghost btn-sm" data-action="scoping-split"
          title="Lance chorus-corpus-scoping --split pour (re)générer les fichiers corpus par agent"
          onclick="sbcLaunchScopingSplit('${sbId}')">🔀 Re-générer le split</button>
      </div>`);
  }

  // ENG-076 P3 — Directives corpus (SCOPING.md CONFIRMED + !hasCorpusDirectives)
  if (scopingConfirmed && !hasCorpusDirectives) {
    listEl.insertAdjacentHTML('beforeend', `
      <div style="margin-top:8px">
        <button class="btn btn-ghost btn-sm" data-action="corpus-directives"
          title="Lance chorus-corpus-directives pour initialiser CORPUS-DIRECTIVES.md"
          onclick="sbcLaunchCorpusDirectives('${sbId}')">📋 Directives corpus</button>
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

// WEB-061 — Bouton ⚡ Convertir le split ─────────────────────────────────

/**
 * Lance la conversion séquentielle des sous-PDFs via chorus-pdf --convert-split.
 * Une session ECA par section ; chaînage automatique via _pendingCorpusAddDone.
 */
function sbcSourceConvertSplit(sbId, filename) {
  _splitConvertCtx = { sbId, filename, paused: false };
  const cmd = `chorus-pdf ${sbId} corpus/sources/${filename} --convert-split`;
  _pendingCorpusAddDone = async () => _splitConvertOnDone(sbId, filename);
  openLevelTerminal('sandbox', { sbId }, cmd);
}

/**
 * Callback interne appelé par terminal.js à chaque DONE d'une section split.
 * Rafraîchit le badge et ré-injecte la commande si pending > 0 et non pausé.
 */
async function _splitConvertOnDone(sbId, filename) {
  await renderSbcSources(sbId);
  if (!_splitConvertCtx || _splitConvertCtx.paused) return;
  try {
    const r = await fetch(`${API}/api/sandboxes/${sbId}/corpus/sources`);
    const d = await r.json();
    const src = (d.sources || []).find(s => s.filename === filename);
    if (src && (src.split_count || 0) > 0 && (src.split_converted || 0) < src.split_count) {
      const cmd = `chorus-pdf ${sbId} corpus/sources/${filename} --convert-split`;
      _pendingCorpusAddDone = async () => _splitConvertOnDone(sbId, filename);
      openLevelTerminal('sandbox', { sbId }, cmd);
    } else {
      // Toutes les sections converties
      _splitConvertCtx = null;
      await renderSbcSources(sbId);
    }
  } catch {}
}

/**
 * Bascule pause/reprise du chaînage --convert-split.
 * En reprise, ré-injecte la commande dans un nouveau terminal.
 */
function sbcSplitPauseToggle(sbId, filename) {
  if (!_splitConvertCtx || _splitConvertCtx.sbId !== sbId || _splitConvertCtx.filename !== filename) return;
  _splitConvertCtx.paused = !_splitConvertCtx.paused;
  renderSbcSources(sbId);
  if (!_splitConvertCtx.paused) {
    const cmd = `chorus-pdf ${sbId} corpus/sources/${filename} --convert-split`;
    _pendingCorpusAddDone = async () => _splitConvertOnDone(sbId, filename);
    openLevelTerminal('sandbox', { sbId }, cmd);
  }
}

function sbcSourceConvert(sbId, filename, tool) {
  // WEB-038 fix: pass command as 3rd arg (autoCmd) — not as initialPrompt in
  // the context object, which openLevelTerminal never reads for auto-execution.
  // Rafraîchir le panneau Sources après DONE (statut raw → converted).
  _pendingCorpusAddDone = () => renderSbcSources(sbId);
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

// ENG-076 P2 — Re-générer le split corpus par agent (chorus-corpus-scoping --split)
function sbcLaunchScopingSplit(sbId) {
  const cmd = `chorus-corpus-scoping ${sbId} --split`;
  openLevelTerminal('sandbox', { sbId }, cmd);
}

// ENG-076 P3 — Initialiser les directives corpus (chorus-corpus-directives)
function sbcLaunchCorpusDirectives(sbId) {
  const cmd = `chorus-corpus-directives ${sbId}`;
  openLevelTerminal('sandbox', { sbId }, cmd);
}

// ── Panneau d'impact corpus-corpus-add — WEB-008 Phase 2 ─────────────────

// État partagé panneau/confirmation
let _sbcCurrentSbId   = null;
let _sbcCurrentFile   = null;
let _sbcStructChange  = false;

// WEB-061 — état du chaînage --convert-split
// { sbId: string, filename: string, paused: boolean } | null
// var (non let) : accessible depuis window dans les tests E2E (evaluate).
var _splitConvertCtx = null; // eslint-disable-line no-var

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

