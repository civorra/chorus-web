// ui/notifications.js — Notification service + confirmDialog (WEB-050)
// Provides non-blocking toast notifications and <dialog>-based confirmations.
'use strict';

// ── Notification container ────────────────────────────────────────────────
let _notifContainer = null;

function _getContainer() {
  if (_notifContainer && document.body.contains(_notifContainer)) return _notifContainer;
  _notifContainer = document.createElement('div');
  _notifContainer.id = 'notification-container';
  document.body.appendChild(_notifContainer);
  return _notifContainer;
}

function _escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Show a non-blocking toast notification.
 * @param {Object} opts
 * @param {'success'|'info'|'warning'|'error'} [opts.type='info']
 * @param {string} opts.message - main message (HTML-escaped automatically)
 * @param {string} [opts.detail] - optional expandable detail
 * @param {number} [opts.duration=4000] - ms before auto-dismiss (0 = persistent)
 * @returns {HTMLElement} the toast element
 */
function showNotification({ type = 'info', message, detail, duration = 4000 }) {
  const container = _getContainer();
  const toast = document.createElement('div');
  toast.className = `notification notification-${type}`;
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.setAttribute('aria-atomic', 'true');

  const icons = { success: '✅', info: 'ℹ️', warning: '⚠️', error: '❌' };
  const icon = icons[type] || icons.info;

  toast.innerHTML = `
    <div class="notif-body">
      <span class="notif-icon" aria-hidden="true">${icon}</span>
      <span class="notif-message">${_escHtml(message)}</span>
      ${detail
        ? `<details class="notif-detail"><summary>Détail</summary><pre class="notif-detail-pre">${_escHtml(detail)}</pre></details>`
        : ''}
    </div>
    <button class="notif-close" aria-label="Fermer la notification">✕</button>
  `;

  toast.querySelector('.notif-close').addEventListener('click', () => _dismissToast(toast));
  container.appendChild(toast);

  if (duration > 0) {
    setTimeout(() => _dismissToast(toast), duration);
  }

  return toast;
}

function _dismissToast(toast) {
  if (!toast.parentNode) return;
  toast.classList.add('notif-fade-out');
  setTimeout(() => toast.remove(), 300);
}

/**
 * Show a confirmation dialog using a native <dialog> element.
 * Returns a Promise<boolean>: true if confirmed, false if cancelled/Escape.
 * @param {Object} opts
 * @param {string} opts.title - dialog title
 * @param {string} [opts.consequence] - description of the action consequence
 * @param {boolean} [opts.destructive=false] - red confirm button style
 * @returns {Promise<boolean>}
 */
function confirmDialog({ title, consequence, destructive = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'confirm-dialog';
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'confirm-dlg-title');

    dlg.innerHTML = `
      <div class="confirm-dialog-inner">
        <h3 class="confirm-dialog-title" id="confirm-dlg-title">${_escHtml(title)}</h3>
        ${consequence
          ? `<p class="confirm-dialog-consequence">${_escHtml(consequence)}</p>`
          : ''}
        <div class="confirm-dialog-actions">
          <button class="btn btn-ghost confirm-cancel-btn">Annuler</button>
          <button class="btn ${destructive ? 'btn-danger' : 'btn-primary'} confirm-ok-btn">Confirmer</button>
        </div>
      </div>
    `;

    document.body.appendChild(dlg);

    let resolved = false;
    function cleanup(result) {
      if (resolved) return;
      resolved = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      resolve(result);
    }

    dlg.querySelector('.confirm-ok-btn').addEventListener('click', () => cleanup(true));
    dlg.querySelector('.confirm-cancel-btn').addEventListener('click', () => cleanup(false));
    dlg.addEventListener('close', () => cleanup(false)); // Escape
    dlg.addEventListener('click', (e) => { if (e.target === dlg) cleanup(false); }); // backdrop

    dlg.showModal();

    // Focus confirm button
    requestAnimationFrame(() => dlg.querySelector('.confirm-ok-btn')?.focus());
  });
}
