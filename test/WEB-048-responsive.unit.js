'use strict';
// test/WEB-048-responsive.unit.js — Tests unitaires WEB-048
const fs   = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n── WEB-048 unit : Responsive mobile ───────────────────────');
  const src  = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.html'), 'utf8');
  const css  = fs.readFileSync(path.join(__dirname, '..', 'chorus-web.css'), 'utf8');

  test('T-unit-1 — .menu-hamburger défini dans le CSS', () => {
    if (!css.includes('.menu-hamburger')) throw new Error('.menu-hamburger absent du CSS');
  });
  test('T-unit-2 — #menu-hamburger présent dans le HTML', () => {
    if (!html.includes('id="menu-hamburger"')) throw new Error('#menu-hamburger absent du HTML');
    if (!html.includes('aria-label')) throw new Error('aria-label manquant sur hamburger');
    if (!html.includes('aria-expanded')) throw new Error('aria-expanded manquant sur hamburger');
  });
  test('T-unit-3 — #sidebar-backdrop présent dans le HTML', () => {
    if (!html.includes('id="sidebar-backdrop"')) throw new Error('#sidebar-backdrop absent du HTML');
  });
  test('T-unit-4 — toggleSidebarDrawer / closeSidebarDrawer définis dans chorus-web.js', () => {
    if (!src.includes('function toggleSidebarDrawer(')) throw new Error('toggleSidebarDrawer absent');
    if (!src.includes('function closeSidebarDrawer(')) throw new Error('closeSidebarDrawer absent');
  });
  test('T-unit-5 — CSS media max-width:640px avec tiroir sidebar', () => {
    if (!css.includes('max-width: 640px') && !css.includes('max-width:640px')) throw new Error('media 640px absent');
    if (!css.includes('sidebar-open')) throw new Error('.sidebar-open absent du CSS');
    if (!css.includes('translateX(-100%)')) throw new Error('animation tiroir translateX absent');
  });
  test('T-unit-6 — breadcrumb tronqué en mobile (text-overflow)', () => {
    if (!css.includes('text-overflow: ellipsis') && !css.includes('text-overflow:ellipsis')) throw new Error('text-overflow:ellipsis absent');
  });
  test('T-unit-7 — desktop : hamburger caché (min-width:641px)', () => {
    if (!css.includes('min-width: 641px') && !css.includes('min-width:641px')) throw new Error('media desktop absent');
  });

  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
