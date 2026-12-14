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

