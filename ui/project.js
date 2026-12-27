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
    title="Terminal AI — ${r.label}"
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

  // KPI "Non évalués" — NON_CONTROLE (ENG-119 / WEB-077)
  const nNC       = proj.nonControle ?? null;
  const ncEl      = document.getElementById('pv-kpi-noncontrole');
  const ncSub     = document.getElementById('pv-kpi-noncontrole-sub');
  if (ncEl) {
    if (nNC != null) {
      ncEl.textContent   = nNC || '0';
      ncEl.style.color   = nNC > 0 ? 'var(--text-secondary)' : 'var(--success)';
      ncSub.textContent  = nNC === 0 ? 'aucun ✓' : `aucune règle applicable`;
    } else {
      ncEl.textContent   = '0';
      ncEl.style.color   = 'var(--text-muted)';
      ncSub.textContent  = 'Lancer ▶ Pipeline';
    }
  }

  // KPI "Dernier run" — date + verdict SOLVED/FAILED — [0] = most recent (sorted desc)
  const kpiLastRun = runReports[0];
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

  // Compliance bar — ENG-120: taux corrigé 4 catégories
  if (proj.compliance != null) {
    // Use corrected formula if individual counts are available (new run-reports)
    // Otherwise fall back to proj.compliance (old run-reports or scan without individual counts)
    let displayRate = proj.compliance;
    let rateDetail  = '';
    const hasIndividualCounts = (proj.nonConformes != null || proj.aConfirmer != null);
    if (hasIndividualCounts) {
      // ENG-120 : utiliser reportData.conformes directement pour le taux (pas de back-calcul)
      const conformeForRate = proj.reportData?.conformes
        ?? ((proj.frames ?? 0) - (proj.nonConformes ?? 0) - (proj.aConfirmer ?? 0) - (proj.nonControle ?? 0));
      const { rate, evaluated, displayed } = computeConformityRate({
        conforme:     conformeForRate,
        non_conforme: proj.nonConformes  ?? 0,
        a_confirmer:  proj.aConfirmer    ?? 0,
        non_controle: proj.nonControle   ?? 0,
      });
      if (rate != null) {
        displayRate = rate;
        rateDetail  = ` (${Math.round(rate / 100 * evaluated)}/${evaluated} évalués)`;
      }
    } else {
      const conform = Math.round(proj.compliance / 100 * (proj.frames || 0));
      rateDetail = ` · ${conform} / ${proj.frames || '?'} frames conformes`;
    }
    const _compFailed  = proj.verdict === 'FAILED';
    const _failedBadge = _compFailed
      ? `<span style="font-size:10px;background:var(--error,#EF4444);color:#fff;border-radius:3px;padding:1px 6px;margin-left:6px;vertical-align:middle;font-family:'JetBrains Mono',monospace">⚠ run FAILED</span>`
      : '';

    // Build 4-category breakdown if individual counts are available
    let fourCats = '';
    if (hasIndividualCounts) {
      // ENG-120 : utiliser les valeurs directes depuis reportData (pas de back-calcul)
      // Note: nAConf peut chevaucher nConf/nNonConf (_a_confirmer s'applique aux deux)
      const nConf    = proj.reportData?.conformes  ?? (proj.frames ?? 0) - (proj.nonConformes ?? 0) - (proj.aConfirmer ?? 0) - (proj.nonControle ?? 0);
      const nNonConf = proj.nonConformes ?? 0;
      const nAConf   = proj.aConfirmer   ?? 0;
      const nNC      = proj.nonControle  ?? 0;
      fourCats = `<div style="font-size:11px;color:var(--text-secondary);margin-top:4px;display:flex;gap:12px;flex-wrap:wrap">` +
        `<span>✅ ${nConf > 0 ? nConf : '0'} conformes</span>` +
        (nNonConf > 0 ? `<span style="color:var(--error)">❌ ${nNonConf} non conformes</span>` : '') +
        (nAConf   > 0 ? `<span style="color:var(--warn)">⚠️ ${nAConf} sous réserve</span>` : '') +
        (nNC      > 0 ? `<span style="color:var(--text-muted)">⬜ ${nNC} non évalués</span>` : '') +
        `</div>`;
    }

    apercuHtml += `
      <div class="pv-comp-bar-wrap">
        <div class="pv-comp-bar-label">
          <span class="pv-comp-pct" style="color:${compColor}">${displayRate}%</span>
          ${_failedBadge}
          <span class="pv-comp-detail">${rateDetail} · last run ${proj.lastRun || '—'}</span>
        </div>
        <div class="pv-comp-bar"${_compFailed ? ' style="opacity:0.45"' : ''}>
          <div class="bar" style="width:${Math.min(displayRate, 100)}%;background:${compColor}"></div>
        </div>
        ${fourCats}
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
    // ENG-120: utiliser reportData.conformes directement (pas de back-calcul depuis %)
    const conform = proj.reportData?.conformes
      ?? (proj.compliance != null && proj.frames
          ? Math.round(proj.compliance / 100 * proj.frames)
          : null);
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
        <span class="pv-li-val">${conform} / ${proj.reportData?.nEvaluated ?? proj.frames} ${proj.reportData?.nEvaluated != null ? 'évalués' : 'frames'}</span>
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
        <button class="btn btn-ghost" style="font-size:11px" title="Terminal AI — projet ${p.id}" onclick="${sp}openLevelTerminal('project', {sbId: currentSandbox.id, entityId: '${p.entity}', projId: '${p.id}', projName: '${(p.name||'').replace(/'/g,"\\'")}'})">🖥️</button>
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
        <button class="btn btn-ghost btn-sm" title="Terminal AI — projet ${p.id}" onclick="${sp}openLevelTerminal('project', {sbId: currentSandbox.id, entityId: '${p.entity}', projId: '${p.id}', projName: '${(p.name||'').replace(/'/g,"\\'")}'})">🖥️</button>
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

