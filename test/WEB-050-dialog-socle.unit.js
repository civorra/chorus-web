'use strict';
// test/WEB-050-dialog-socle.unit.js — Tests unitaires WEB-050
// Usage : node test/WEB-050-dialog-socle.unit.js
//
// Tests :
//   T01 — openDialog / closeDialog exportés depuis ui/dialog.js
//   T02 — showNotification exporté depuis ui/notifications.js
//   T03 — confirmDialog exporté depuis ui/notifications.js

const fs   = require('fs');
const path = require('path');

let passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-050 unit : Dialog socle ─────────────────────────────');

  // ── T01 : ui/dialog.js exports ───────────────────────────────
  test('T01 — ui/dialog.js exists and exports openDialog/closeDialog', () => {
    const p = path.join(__dirname, '..', 'ui', 'dialog.js');
    if (!fs.existsSync(p)) throw new Error('ui/dialog.js introuvable');

    const src = fs.readFileSync(p, 'utf8');
    if (!src.includes('function openDialog(')) throw new Error('openDialog absent de dialog.js');
    if (!src.includes('function closeDialog(')) throw new Error('closeDialog absent de dialog.js');
    if (!src.includes('function getDialogStack(')) throw new Error('getDialogStack absent');
    if (!src.includes('function closeTopDialog(')) throw new Error('closeTopDialog absent');
    // Check stack management
    if (!src.includes('_dialogStack')) throw new Error('_dialogStack absent');
    // Check focus trap
    if (!src.includes('_trapFocus(')) throw new Error('_trapFocus absent (focus trap)');
    // Check backdrop click
    if (!src.includes('e.target === el')) throw new Error('gestion backdrop click absente');
    // Check close event / focus restore
    if (!src.includes("'close'")) throw new Error("listener 'close' pour restauration focus absent");
  });

  // ── T02 : ui/notifications.js → showNotification ─────────────
  test('T02 — ui/notifications.js exists and exports showNotification', () => {
    const p = path.join(__dirname, '..', 'ui', 'notifications.js');
    if (!fs.existsSync(p)) throw new Error('ui/notifications.js introuvable');

    const src = fs.readFileSync(p, 'utf8');
    if (!src.includes('function showNotification(')) throw new Error('showNotification absent');
    // Type signature: { type, message, detail?, duration? }
    if (!src.includes('type')) throw new Error("paramètre 'type' absent");
    if (!src.includes('message')) throw new Error("paramètre 'message' absent");
    if (!src.includes('detail')) throw new Error("paramètre 'detail' absent");
    if (!src.includes('duration')) throw new Error("paramètre 'duration' absent");
    // Should use aria for accessibility
    if (!src.includes('aria-live')) throw new Error('aria-live absent (accessibilité)');
    if (!src.includes('aria-atomic')) throw new Error('aria-atomic absent');
  });

  // ── T03 : ui/notifications.js → confirmDialog → Promise<boolean> ──
  test('T03 — ui/notifications.js exports confirmDialog returning Promise<boolean>', () => {
    const p = path.join(__dirname, '..', 'ui', 'notifications.js');
    const src = fs.readFileSync(p, 'utf8');
    if (!src.includes('function confirmDialog(')) throw new Error('confirmDialog absent');
    // Must return a Promise
    if (!src.includes('new Promise(')) throw new Error('confirmDialog ne retourne pas une Promise');
    // Must accept title, consequence, destructive
    if (!src.includes('title')) throw new Error("paramètre 'title' absent");
    if (!src.includes('consequence')) throw new Error("paramètre 'consequence' absent");
    if (!src.includes('destructive')) throw new Error("paramètre 'destructive' absent");
    // Uses <dialog> element
    if (!src.includes("createElement('dialog')")) throw new Error("ne crée pas un élément <dialog>");
    // Uses showModal()
    if (!src.includes('showModal()')) throw new Error('showModal() absent');
    // Returns true on confirm, false on cancel
    if (!src.includes('cleanup(true)')) throw new Error('resolve(true) manquant');
    if (!src.includes('cleanup(false)')) throw new Error('resolve(false) manquant');
  });

  // ── T01b : server.js routes ───────────────────────────────────
  test('T01b — server.js expose /ui/dialog.js et /ui/notifications.js', () => {
    const p = path.join(__dirname, '..', 'server.js');
    const src = fs.readFileSync(p, 'utf8');
    if (!src.includes("'/ui/dialog.js'")) throw new Error('route /ui/dialog.js absente de server.js');
    if (!src.includes("'/ui/notifications.js'")) throw new Error('route /ui/notifications.js absente');
  });

  // ── T01c : chorus-web.html chargement ─────────────────────────
  test('T01c — chorus-web.html charge dialog.js + notifications.js avant chorus-web.js', () => {
    const p = path.join(__dirname, '..', 'chorus-web.html');
    const src = fs.readFileSync(p, 'utf8');
    if (!src.includes('src="/ui/dialog.js"')) throw new Error('dialog.js non chargé dans le HTML');
    if (!src.includes('src="/ui/notifications.js"')) throw new Error('notifications.js non chargé');
    // Scripts UI doivent être avant chorus-web.js
    const idxDialog = src.indexOf('src="/ui/dialog.js"');
    const idxMain   = src.indexOf('src="/chorus-web.js"');
    if (idxDialog >= idxMain) throw new Error('dialog.js doit être chargé AVANT chorus-web.js');
  });

  // ── T01d : 3 overlays migrés en <dialog> ─────────────────────
  test('T01d — 3 overlays convertis de <div hidden> en <dialog>', () => {
    const p = path.join(__dirname, '..', 'chorus-web.html');
    const src = fs.readFileSync(p, 'utf8');

    const migrated = [
      'history-modal-overlay',
      'corpus-modal-overlay',
      'newsb-modal-overlay',
    ];
    for (const id of migrated) {
      if (!src.includes(`<dialog id="${id}`)) {
        throw new Error(`${id} n'est pas un <dialog> (toujours <div>?)`);
      }
      if (src.includes(`<div id="${id}"`)) {
        throw new Error(`${id} existe encore en tant que <div>`);
      }
    }
  });

  // ── Résumé ────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
