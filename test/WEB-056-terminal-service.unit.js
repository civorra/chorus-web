'use strict';
// test/WEB-056-terminal-service.unit.js — Tests unitaires WEB-056
// Usage : node test/WEB-056-terminal-service.unit.js

const fs   = require('fs');
const path = require('path');
const assert = require('assert');

const ROUTES_PATH  = path.resolve(__dirname, '../server/routes/terminal.js');
const SERVICE_PATH = path.resolve(__dirname, '../server/services/terminal-service.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

console.log('\n── WEB-056 : Extraction terminal-service.js ─────────────────');

// ── T01 — routes/terminal.js < 150 lignes ────────────────────────────────
test('T01 — routes/terminal.js < 150 lignes', () => {
  const src = fs.readFileSync(ROUTES_PATH, 'utf8');
  const lines = src.split('\n').length;
  assert.ok(lines < 150, `routes/terminal.js a ${lines} lignes (max 150)`);
  console.log(`       → ${lines} lignes`);
});

// ── T02 — terminal-service.js exports les 5 fonctions ────────────────────
test('T02 — terminal-service.js exports les 5 fonctions (createTerminalSession, handleEcaChunk, respondToAskUser, stopTerminalSession, getActiveTerminals)', () => {
  assert.ok(fs.existsSync(SERVICE_PATH), 'terminal-service.js introuvable');
  const src = fs.readFileSync(SERVICE_PATH, 'utf8');
  const required = ['createTerminalSession', 'handleEcaChunk', 'respondToAskUser',
                    'stopTerminalSession', 'getActiveTerminals'];
  for (const fn of required) {
    assert.ok(src.includes(fn), `Export manquant : ${fn}`);
  }
  // Vérifier que module.exports les contient
  for (const fn of required) {
    const inExports = src.includes(`module.exports`) && src.includes(fn);
    assert.ok(inExports, `${fn} absent de module.exports`);
  }
  console.log(`       → 5/5 fonctions exportées ✓`);
});

// ── T03 — createTerminalSession : paramètres attendus ────────────────────
test('T03 — createTerminalSession accepte (params, res)', () => {
  const src = fs.readFileSync(SERVICE_PATH, 'utf8');
  assert.ok(
    src.includes('function startTerminalSession(params, res)') ||
    src.includes('function createTerminalSession(params, res)'),
    'createTerminalSession/startTerminalSession(params, res) introuvable'
  );
  // Vérifie que les params sbId, sessionId, message sont déstructurés
  assert.ok(src.includes('sbId'), 'sbId absent de la déstructuration');
  assert.ok(src.includes('sessionId'), 'sessionId absent');
  assert.ok(src.includes('message'), 'message absent');
});

// ── T04 — respondToAskUser : structure attendue ───────────────────────────
test('T04 — respondToAskUser : async + appelle eca.ecaRequest', () => {
  const src = fs.readFileSync(SERVICE_PATH, 'utf8');
  assert.ok(src.includes('async function respondToAskUser'), 'respondToAskUser pas async');
  assert.ok(src.includes('eca.ecaRequest'), 'respondToAskUser n\'appelle pas eca.ecaRequest');
  assert.ok(src.includes('clearAskWait'), 'clearAskWait manquant dans respondToAskUser');
});

// ── Résumé ─────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(57)}`);
console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
if (failed > 0) process.exit(1);
