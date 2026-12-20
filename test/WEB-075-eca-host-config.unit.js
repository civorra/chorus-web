'use strict';
/**
 * test/WEB-075-eca-host-config.unit.js — Tests WEB-075 (T01–T05)
 *
 * T01 — ~/.config/eca/config.json : section chorus-mcp url :3006
 * T02 — autoApprove contient les 7 tools bb_* (hors bb_delete)
 * T03 — AGENTS.md : triggers utilisent bb_* (plus chorus_bb_*)
 * T04 — AGENTS.md : note "Host Emacs vs Docker webapp" présente
 * T05 — [E2E] skippé
 */

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const os     = require('os');

let passed = 0, failed = 0, skipped = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch(e) { console.log(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
function skip(name, reason) { console.log(`  ⏭  ${name} — ${reason}`); skipped++; }

const HOST_CONFIG = path.join(os.homedir(), '.config/eca/config.json');
const AGENTS_PATH = path.join(os.homedir(), 'Documents/DEV/Chorus/AGENTS.md');

console.log('\n[WEB-075] Config ECA host + AGENTS.md bb_*\n');

(async () => {

  await test('T01 — ~/.config/eca/config.json : section chorus-mcp url :3006', async () => {
    const src = fs.readFileSync(HOST_CONFIG, 'utf8');
    assert.ok(src.includes('"chorus-mcp"'), 'Section chorus-mcp absente de config.json host');
    assert.ok(src.includes('localhost:3006'), 'URL localhost:3006 absente de config.json host');
  });

  await test('T02 — autoApprove : 7 tools bb_* présents (bb_delete absent)', async () => {
    const src = fs.readFileSync(HOST_CONFIG, 'utf8');
    const AUTO_APPROVE = ['bb_snapshot','bb_get','bb_query','bb_set',
                          'bb_lock','bb_unlock','bb_clear'];
    for (const t of AUTO_APPROVE)
      assert.ok(src.includes(`"${t}"`), `"${t}" absent de autoApprove`);
    // bb_delete ne doit PAS être autoApprove
    const bbDeleteIdx = src.indexOf('"bb_delete"');
    if (bbDeleteIdx >= 0) {
      // Vérifier qu'il n'est pas dans la section autoApprove de chorus-mcp
      const chorusMcpIdx = src.indexOf('"chorus-mcp"');
      const nextServerIdx = src.indexOf('"},', chorusMcpIdx + 1);
      assert.ok(bbDeleteIdx > nextServerIdx || bbDeleteIdx < chorusMcpIdx,
        'bb_delete ne doit pas être dans autoApprove de chorus-mcp');
    }
  });

  await test('T03 — AGENTS.md : triggers utilisent bb_* (plus chorus_bb_*)', async () => {
    const src = fs.readFileSync(AGENTS_PATH, 'utf8');
    // Les triggers bb doivent utiliser bb_snapshot etc., pas chorus_bb_snapshot
    assert.ok(src.includes('bb_snapshot'), 'bb_snapshot absent des triggers AGENTS.md');
    assert.ok(src.includes('bb_set'), 'bb_set absent des triggers AGENTS.md');
    // chorus_bb_snapshot ne doit plus apparaître dans les triggers (table | bb | chorus_bb_snapshot)
    assert.ok(!src.includes('chorus_bb_snapshot('),
      'chorus_bb_snapshot( encore présent dans AGENTS.md (doit être bb_snapshot)');
    assert.ok(!src.includes('chorus_bb_set('),
      'chorus_bb_set( encore présent dans AGENTS.md (doit être bb_set)');
  });

  await test('T04 — AGENTS.md : note "Host Emacs vs Docker webapp" présente', async () => {
    const src = fs.readFileSync(AGENTS_PATH, 'utf8');
    assert.ok(src.includes('Host Emacs') && src.includes('Docker webapp'),
      'Note "Host Emacs vs Docker webapp" absente de AGENTS.md');
    assert.ok(src.includes('localhost:3006'),
      'Référence localhost:3006 absente de AGENTS.md');
  });

  await test('T05 — E2E bb_snapshot via mcp-blackboard:3006 (simule session Emacs)', async () => {
    const { execSync } = require('child_process');
    const body = JSON.stringify({ jsonrpc:'2.0', method:'tools/call', id:1,
      params: { name:'bb_snapshot', arguments:{ format:'summary' } } });
    const out = execSync(
      `curl -sf --max-time 5 -X POST http://localhost:3006/mcp ` +
      `-H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" ` +
      `-H "X-Chorus-Client: eca-emacs" -d '${body.replace(/'/g, "'\\''")}'`,
      { encoding: 'utf8' });
    const dataLine = out.split('\n').find(l => l.startsWith('data:'));
    const parsed = JSON.parse(dataLine ? dataLine.slice(5).trim() : out);
    const result = JSON.parse(parsed.result?.content?.[0]?.text || '{}');
    assert.ok(result.ok === true, `bb_snapshot failed: ${JSON.stringify(result)}`);
    assert.ok('total_slots' in result || 'namespaces' in result,
      `snapshot inattendu: ${JSON.stringify(result)}`);
  });

  console.log(`\n[WEB-075] Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭`);
  if (failed > 0) process.exit(1);
})();
