'use strict';
/**
 * test/WEB-071-bb-agents-triggers.unit.js — Tests unitaires convention AGENTS.md (T01–T04)
 *
 * Usage : node test/WEB-071-bb-agents-triggers.unit.js
 *
 * Vérifie statiquement que la section Blackboard MCP est correctement
 * documentée dans $CHORUS/AGENTS.md.
 *
 * T01 — Section "Blackboard MCP" présente dans AGENTS.md
 * T02 — Trigger `bb` → chorus_bb_snapshot documenté
 * T03 — Protocole handoff : 3 slots obligatoires documentés
 * T04 — [E2E] skippé (aucune interface graphique requise pour de la doc)
 */

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

// ── Helpers ────────────────────────────────────────────────────────────────

let passed = 0, failed = 0, skipped = 0;

async function test(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (err) { console.log(`  ❌ ${name}\n     ${err.message}`); failed++; }
}
function skip(name, reason) {
  console.log(`  ⏭  ${name} — ${reason}`);
  skipped++;
}

// ── Chemin AGENTS.md Chorus ───────────────────────────────────────────────

// Résolution : $CHORUS/AGENTS.md = /home/civ/Chorus/AGENTS.md
// Mais le fichier maître est dans ~/Documents/DEV/Chorus/AGENTS.md
// (les deux pointent vers le même contenu via le contexte @)
const AGENTS_PATHS = [
  path.join(process.env.HOME || '/home/civ', 'Documents/DEV/Chorus/AGENTS.md'),
  path.join(process.env.HOME || '/home/civ', 'Chorus/AGENTS.md'),
];

function readAgents() {
  for (const p of AGENTS_PATHS) {
    if (fs.existsSync(p)) return { content: fs.readFileSync(p, 'utf8'), path: p };
  }
  throw new Error(`AGENTS.md Chorus introuvable dans :\n  ${AGENTS_PATHS.join('\n  ')}`);
}

console.log('\n[WEB-071] Convention AGENTS.md Blackboard MCP\n');

(async () => {

  // ── T01 — Section Blackboard MCP présente ────────────────────────────────

  await test('T01 — Section "Blackboard MCP" présente dans AGENTS.md', async () => {
    const { content, path: p } = readAgents();
    console.log(`     (lu depuis : ${p})`);
    assert.ok(
      content.includes('## Blackboard MCP'),
      'Section "## Blackboard MCP" absente de AGENTS.md'
    );
    assert.ok(
      content.includes('chorus_bb_*'),
      'Mention "chorus_bb_*" absente de la section Blackboard'
    );
    assert.ok(
      content.includes('pré-approuvé'),
      'Marqueur "pré-approuvé" absent de la section Blackboard'
    );
  });

  // ── T02 — Trigger `bb` → chorus_bb_snapshot documenté ────────────────────

  await test('T02 — Trigger `bb` → chorus_bb_snapshot documenté', async () => {
    const { content } = readAgents();

    // Le tableau de triggers doit avoir une ligne avec `bb` → chorus_bb_snapshot
    assert.ok(
      content.includes('chorus_bb_snapshot'),
      'chorus_bb_snapshot absent de la table des triggers'
    );
    // Vérifier les autres tools essentiels dans le tableau
    const REQUIRED_TOOLS = [
      'chorus_bb_get',
      'chorus_bb_query',
      'chorus_bb_set',
      'chorus_bb_lock',
      'chorus_bb_unlock',
      'chorus_bb_clear',
    ];
    for (const tool of REQUIRED_TOOLS) {
      assert.ok(content.includes(tool),
        `Tool "${tool}" absent de la table des triggers AGENTS.md`);
    }
  });

  // ── T03 — bb handoff : 3 slots obligatoires documentés ───────────────────

  await test('T03 — Protocole handoff : 3 slots obligatoires documentés', async () => {
    const { content } = readAgents();

    assert.ok(
      content.includes('handoff/') && content.includes('obligatoires'),
      'Protocole handoff absent ou incomplet dans AGENTS.md'
    );

    // Les 3 slots obligatoires : context, next, locks
    const REQUIRED_SLOTS = ['context', 'next', 'locks'];
    for (const slot of REQUIRED_SLOTS) {
      assert.ok(
        content.includes(`handoff/eca-N/${slot}`) || content.includes(`handoff/${slot}`),
        `Slot obligatoire "handoff/.../${slot}" absent du protocole handoff`
      );
    }

    // Vérifier la présence des protocoles démarrage + fin
    assert.ok(
      content.includes('Protocole de démarrage de session'),
      'Section "Protocole de démarrage de session" absente'
    );
    assert.ok(
      content.includes('Protocole de fin de session'),
      'Section "Protocole de fin de session" absente'
    );
  });

  // ── T04 — E2E skippé ─────────────────────────────────────────────────────

  skip('T04 — E2E démarrage session simulée',
    'Pas de composant graphique — doc statique uniquement');

  // ── Bilan ─────────────────────────────────────────────────────────────────

  console.log(`\n[WEB-071] Résultat : ${passed} ✅  ${failed} ❌  ${skipped} ⏭`);
  if (failed > 0) process.exit(1);

})();
