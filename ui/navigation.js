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
            title="Terminal AI — sandbox ${sb.id}"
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
        <button class="btn btn-ghost btn-sm" title="Terminal AI — entity ${label}" onclick="openLevelTerminal('entity', {sbId:'${sbId}', entityId:'${currentEntityId}', entityLabel:'${label}'})">🖥️</button>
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
    // Masquer le bouton "+ Import project" en haut à droite — redondant avec
    // le gros bouton CTA central affiché ci-dessous dans l'état vide.
    if (importBtnWrap) importBtnWrap.style.display = 'none';
    const ctx0 = entities[0];
    const entityPathEx = ctx0 ? `$workspace/${sbId}/${ctx0.path}/` : `$workspace/${sbId}/workspace/default/`;
    document.getElementById('imported-list').innerHTML = `
      <div class="empty-state es-onboarding" style="padding:36px 0 20px">
        <div class="es-icon">📭</div>
        <div class="es-title">Sandbox vide</div>
        <div class="es-sub">Commencez par importer votre corpus et configurer la base de connaissances.</div>
        <button class="btn btn-primary btn-primary-action" style="margin-top:16px"
                onclick="openImportModal()">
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
          <button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:10px" title="Terminal AI — entity ${label}" onclick="event.stopPropagation(); openLevelTerminal('entity', {sbId:'${sbId}', entityId:'${entityId}', entityLabel:'${label}'})">🖥️</button>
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

