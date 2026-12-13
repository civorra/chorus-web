// ui/dialog.js — Dialog stack manager (WEB-050)
// Manages a stack of <dialog> elements with focus-trap, Escape handling,
// backdrop-click-to-close, and trigger-focus restoration.
'use strict';

const _dialogStack = []; // ids of open dialogs, in open order

/**
 * Open a <dialog> element by id, push to stack, trap focus.
 * @param {string} id - dialog element id
 * @param {Object} [opts]
 * @param {Element} [opts.triggerEl] - element to focus on close (defaults to current activeElement)
 */
function openDialog(id, opts = {}) {
  const el = document.getElementById(id);
  if (!el || !(el instanceof HTMLDialogElement)) {
    console.warn('[dialog] openDialog: element not found or not a <dialog>:', id);
    return;
  }
  if (el.open) return; // already open

  el._dialogTrigger = opts.triggerEl || document.activeElement;

  // Backdrop click closes this dialog
  el._dialogBackdropListener = function(e) {
    if (e.target === el) closeDialog(id);
  };
  el.addEventListener('click', el._dialogBackdropListener);

  // Handle native `close` event (fired on Escape or programmatic close)
  el._dialogCloseListener = function() {
    const idx = _dialogStack.indexOf(id);
    if (idx !== -1) _dialogStack.splice(idx, 1);
    const trigger = el._dialogTrigger;
    el.removeEventListener('click', el._dialogBackdropListener);
    el.removeEventListener('close', el._dialogCloseListener);
    el._dialogTrigger = null;
    if (trigger && typeof trigger.focus === 'function') {
      // Defer slightly to let the dialog animation finish
      requestAnimationFrame(() => trigger.focus());
    }
  };
  el.addEventListener('close', el._dialogCloseListener);

  _dialogStack.push(id);
  el.showModal();
  _trapFocus(el);
}

/**
 * Close a <dialog> element by id, pop from stack, restore trigger focus.
 * @param {string} id - dialog element id
 */
function closeDialog(id) {
  const el = document.getElementById(id);
  if (!el || !(el instanceof HTMLDialogElement)) return;
  if (!el.open) return;
  el.close(); // fires 'close' event → cleanup handler in openDialog
}

/**
 * Close the topmost open dialog (useful for Escape-key fallback).
 */
function closeTopDialog() {
  if (_dialogStack.length === 0) return;
  closeDialog(_dialogStack[_dialogStack.length - 1]);
}

/**
 * Returns a read-only copy of the current dialog stack.
 * @returns {string[]}
 */
function getDialogStack() { return [..._dialogStack]; }

// ── Focus trap ────────────────────────────────────────────────────────────
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function _trapFocus(dialog) {
  function getFocusable() {
    return [...dialog.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
      el => !el.closest('[hidden]') && getComputedStyle(el).display !== 'none'
    );
  }

  const focusable = getFocusable();
  if (focusable.length > 0) {
    focusable[0].focus();
  }

  function handleTab(e) {
    if (e.key !== 'Tab') return;
    if (!dialog.open) { dialog.removeEventListener('keydown', handleTab); return; }

    const nodes = getFocusable();
    if (nodes.length === 0) return;
    const first = nodes[0];
    const last  = nodes[nodes.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first || !dialog.contains(document.activeElement)) {
        e.preventDefault(); last.focus();
      }
    } else {
      if (document.activeElement === last || !dialog.contains(document.activeElement)) {
        e.preventDefault(); first.focus();
      }
    }
  }

  dialog.addEventListener('keydown', handleTab);
  // Clean up Tab handler when dialog closes
  dialog.addEventListener('close', () => dialog.removeEventListener('keydown', handleTab), { once: true });
}
