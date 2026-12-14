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

