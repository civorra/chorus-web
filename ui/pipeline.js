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

// ─── STOPPED_MAX_PASSES — Cas A/B/C/D (ENG-078) ──────────────────────────
// Détermine le cas applicable à partir du checkpoint feedStatus.
// Priorité : A (deferred_c>0) → B (new_rules>0) → D (unchanged≥3) → C (résiduel).
function feedStoppedCase(feedStatus) {
  if ((feedStatus.deferredC || 0) > 0)             return 'A';
  if ((feedStatus.newRulesThisPass || 0) > 0)      return 'B';
  if ((feedStatus.deferredUnchangedPasses || 0) >= 3) return 'D';
  return 'C';
}

// Génère le texte de diagnostic pour l'infobulle (data-feed-diagnostic).
function feedStoppedDiagnosticTitle(feedStatus) {
  const cas   = feedStoppedCase(feedStatus);
  const passes = `${feedStatus.passesDone}/${feedStatus.maxPasses} passes`;
  const dc   = feedStatus.deferredC || 0;
  const nrtp = feedStatus.newRulesThisPass || 0;
  const dup  = feedStatus.deferredUnchangedPasses || 0;
  const notes = feedStatus.unresolvedDeferredNotes || [];
  switch (cas) {
    case 'A': {
      const details = notes.length > 0
        ? ` · ${notes.slice(0, 2).map(x => `${x.item} (${x.reason})`).join(', ')}`
        : '';
      return `[Cas A] Dépendances inter-agents non résolues (deferred_c=${dc})${details} — ${passes} · Enrichissement ciblé recommandé`;
    }
    case 'B':
      return `[Cas B] Génération encore active (${nrtp} règle(s) ajoutée(s)) — budget épuisé · ${passes} · relancer avec +4 passes`;
    case 'D':
      return `[Cas D] Stagnation confirmée (${dup} passes sans progrès) — SP1 sera atteint à la prochaine passe · ${passes} · relancer avec +1 passe`;
    default:
      return `[Cas C] Passe de confirmation manquante — ${passes} · relancer avec +1 passe`;
  }
}

// Cas A : ouvre terminal avec chorus-feed --enrich <agent-bloquant>
function launchCasAFeedEnrich(feedStatus) {
  if (!currentSandbox) return;
  const sbId = currentSandbox.id;
  const notes = feedStatus.unresolvedDeferredNotes || [];
  // item = section/corpus file référencée par le Deferred-C bloquant
  const targetFile = notes.length > 0 ? notes[0].item : null;
  const details    = notes.length > 0
    ? notes.map(x => `  - ${x.item} (${x.reason})`).join('\n')
    : '  (non déterminé automatiquement)';
  const cmd =
    (targetFile
      ? `Lance : chorus-feed ${sbId} ${targetFile} --enrich\n\n`
      : `Lance : chorus-feed ${sbId} --unattended\n\n`) +
    `Contexte : stopped_max_passes Cas A — dépendances inter-agents non résolues.\n` +
    `Deferred-C bloquants (${feedStatus.deferredC || '?'}) :\n${details}\n` +
    (feedStatus.nextAction ? `\nContexte session précédente :\n"${feedStatus.nextAction}"` : '');
  openLevelTerminal('sandbox', { sbId, kind: 'pipeline-feed' }, cmd);
  updateConfirmFeedBtn({ status: 'running', passesDone: 0, maxPasses: 0, coveragePct: 0, pendingA: 0, pendingB: 0 }, true);
  startFeedStatusPolling(sbId, { status: 'running' });
}

// Cas B/C/D : relance --unattended avec max-passes auto-incrémenté (+4 pour B, +1 pour C/D)
function launchCasBCDContinue(feedStatus) {
  const cas     = feedStoppedCase(feedStatus);
  const current = Number(feedStatus.maxPasses) || 0;
  const incr    = cas === 'B' ? 4 : 1;
  launchConfirmFeed(current + incr, feedStatus.nextAction);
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
      status:                  d.status                     || 'waiting',
      converged:               d.status === 'converged',
      passesDone:              d.passes_done                || 0,
      maxPasses:               d.max_passes                 || 0,
      coveragePct:             d.coverage_pct               || 0,
      pendingA:                (d.files_mode_a_pending || []).length,
      pendingB:                (d.files_mode_b_pending || []).length,
      nextAction:              d.next_action                || null,
      newRulesThisPass:        d.new_rules_this_pass        || 0,
      suggestedNextFile:       d.suggested_next_file        || null,  // WEB-073 fix (was: d.current_file)
      deferredC:               d.deferred_c                 || 0,     // WEB-073
      deferredUnchangedPasses: d.deferred_unchanged_passes  || 0,     // WEB-073 fix (was: 0)
      unresolvedDeferredNotes: d.unresolved_deferred_notes  || [],    // WEB-073
      lastUpdate:              d.last_update                || null,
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
      // WEB-073 — Deferred terminal : suggested_next_file=null + stagnation ≥ 1
      // Le skill devrait émettre stopped_max_passes (ENG-117), mais en attendant
      // le fix skill, la webapp détecte le cas terminal et adapte le label.
      const isTerminal = !feedStatus.suggestedNextFile
        && (feedStatus.deferredC || 0) > 0
        && (feedStatus.deferredUnchangedPasses || 0) >= 1;

      // Passe de confirmation SP1 : deferredC=0, suggestedNextFile=null,
      // newRulesThisPass > 0 (la passe précédente a ajouté des règles)
      // → une dernière passe "à blanc" est nécessaire pour confirmer la stabilité.
      const isSP1Confirmation = !feedStatus.suggestedNextFile
        && (feedStatus.deferredC || 0) === 0
        && (feedStatus.deferredUnchangedPasses || 0) === 0;

      if (isTerminal) {
        const notes = (feedStatus.unresolvedDeferredNotes || []);
        const reason = notes.length > 0
          ? notes.map(n => n.item).join(', ')
          : `${feedStatus.deferredC} Deferred-C fixe(s)`;
        btn.disabled    = true;
        btn.textContent = `⚠️ Feed max (${feedStatus.coveragePct}%) — Deferred fixe`;
        btn.style.color       = 'var(--warn,#FF9F0A)';
        btn.style.borderColor = 'var(--warn,#FF9F0A)';
        btn.style.opacity     = '0.75';
        btn.title = `Couverture maximale atteinte (${feedStatus.coveragePct}%) avec le corpus actuel.\n`
          + `Deferred-C terminal : ${reason}\n`
          + (feedStatus.nextAction || 'Ajouter le corpus manquant pour débloquer.');
        btn.onclick = null;
        stopFeedStatusPolling();
        break;
      }

      if (isSP1Confirmation) {
        btn.disabled    = false;
        btn.textContent = `▶ Feed SP1 (${feedStatus.passesDone + 1}/${feedStatus.maxPasses}) — confirmation (${feedStatus.coveragePct}%)`;
        btn.style.color       = 'var(--ok,#30D158)';
        btn.style.borderColor = 'var(--ok,#30D158)';
        btn.style.opacity     = '1';
        btn.title = `Passe de confirmation SP1 — ${feedStatus.coveragePct}% couverture, 0 Deferred-C.\n`
          + `Si cette passe ne génère aucune nouvelle règle, le feed converge (SP1).\n`
          + (feedStatus.nextAction || '');
        btn.onclick = () => launchConfirmFeed(undefined, feedStatus.nextAction);
        break;
      }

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
      // ENG-078 : badge distinct + diagnostic Cas A/B/C/D + bouton contextuel
      const casType    = feedStoppedCase(feedStatus);
      const diagnostic = feedStoppedDiagnosticTitle(feedStatus);
      btn.disabled    = false;
      btn.classList.add('feed-badge-blocked');
      btn.dataset.feedDiagnostic = diagnostic;
      btn.style.color       = 'var(--warn,#FF9F0A)';
      btn.style.borderColor = 'var(--warn,#FF9F0A)';
      btn.style.opacity     = '1';
      btn.title = diagnostic;
      if (casType === 'A') {
        btn.textContent = '⚠️ Feed bloqué · Enrichissement ciblé →';
        btn.onclick = () => launchCasAFeedEnrich(feedStatus);
      } else {
        btn.textContent = '⚠️ Feed bloqué · Continuer →';
        btn.onclick = () => launchCasBCDContinue(feedStatus);
      }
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
          : e.verdict === 'NON_CONTROLE' ? 'NON_CONTROLE'   // ENG-119 — aucune règle applicable
          : e.verdict === '(unprocessed)' ? 'UNPROCESSED'    // legacy (pre-ENG-119)
          : 'A_CONFIRMER';
          // NON_CONTROLE = aucune règle applicable (ENG-119) — non-conformité non établie
          // UNPROCESSED  = frame contextuel (ex: type erp, ouvrage) — non évalué structurellement
          // A_CONFIRMER  = _a_confirmer:true ou verdict inconnu — incertitude métier réelle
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
  // ENG-120: taux corrigé — NON_CONTROLE exclu du dénominateur
  const { rate: tauxConf, evaluated: nEvaluated, displayed: tauxDisplay } = computeConformityRate({
    conforme:    data.n_conforme    ?? 0,
    non_conforme: data.n_non_conforme ?? 0,
    a_confirmer: data.n_incertain   ?? 0,
    non_controle: data.n_non_controle ?? 0,
  });
  document.getElementById('rv-avg-conf').textContent = tauxConf != null
    ? `${tauxConf}% (${data.n_conforme}/${nEvaluated})`
    : 'N/A';

  const rows = rowsFromRunReport(data);
  tbody.innerHTML = rows.map(r => `
    <tr data-status="${r.status}">
      <td><code class="mono" style="font-size:11px;color:var(--accent)">${r.ref}</code></td>
      <td style="color:var(--text-primary)">${r.label}${(r.status==='A_CONFIRMER'||r.status==='UNPROCESSED'||r.status==='NON_CONTROLE') && r.rawVerdict && r.rawVerdict!=='CONFORME' && r.rawVerdict!=='NON_CONFORME' ? ` <span style="color:var(--text-muted);font-size:10px">(${r.rawVerdict})</span>` : ''}</td>
      <td><span class="rv-badge ${r.status}">${{CONFORME:'CONFORME',NON_CONFORME:'NON CONFORME',A_CONFIRMER:'À confirmer',UNPROCESSED:'Non évalué',NON_CONTROLE:'⬜ Non évalué'}[r.status]||r.status}</span></td>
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

