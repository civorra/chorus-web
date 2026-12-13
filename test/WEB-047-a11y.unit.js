'use strict';
// test/WEB-047-a11y.unit.js — Tests unitaires WEB-047
const fs   = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-047 unit : Accessibilité ────────────────────────────');
  const html = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.html'), 'utf8');
  const src  = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.js'), 'utf8');

  test('T04-unit — <html lang="fr"> défini', () => {
    if (!html.includes('<html lang="fr">') && !html.includes("lang='fr'")) {
      throw new Error('<html lang="fr"> absent');
    }
  });

  test('T03-unit — _a11yAriaLabelPatch présent dans chorus-web.js', () => {
    if (!src.includes('_a11yAriaLabelPatch') && !src.includes('aria-label auto-patch')) {
      throw new Error('patch aria-label auto absent');
    }
    if (!src.includes('aria-label')) throw new Error('setAttributearia-label absent');
  });

  test('T01-unit — sandbox-item avec tabindex et rôle button', () => {
    if (!src.includes("tabindex=\"0\"") && !src.includes("tabindex='0'")) {
      throw new Error('tabindex="0" absent sur les éléments sidebar');
    }
    if (!src.includes('role="button"') && !src.includes("role='button'")) {
      throw new Error('role="button" absent');
    }
    if (!src.includes('onkeydown') || !src.includes("event.key==='Enter'")) {
      throw new Error('gestion clavier Enter/Space absente');
    }
  });

  test('T05-unit — focus trap dans les dialogs (via dialog.js)', () => {
    // dialog.js doit exister (WEB-050)
    const dlgJs = path.join(__dirname, '..', 'ui', 'dialog.js');
    if (!fs.existsSync(dlgJs)) throw new Error('ui/dialog.js absent (WEB-050)');
    const dlg = fs.readFileSync(dlgJs, 'utf8');
    if (!dlg.includes('_trapFocus')) throw new Error('_trapFocus absent dans dialog.js');
  });

  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
