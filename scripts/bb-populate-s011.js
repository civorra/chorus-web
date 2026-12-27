'use strict';
/**
 * scripts/bb-populate-s011.js — Capitalisation S-011/S-013 dans le blackboard
 *
 * Peuple le blackboard avec les décisions architecturales, quickstart,
 * pitfalls et pattern conducteur issus de l'implémentation S-011/S-013.
 *
 * Usage : node scripts/bb-populate-s011.js
 * Prérequis : mcp-blackboard actif sur localhost:3006
 */

const { execSync } = require('child_process');

const BB_URL = process.env.BB_URL || 'http://localhost:3006/mcp';
const SESSION = 'eca-populate-s011';

let ok = 0, failed = 0;

function bbSet(key, value, type, tags = []) {
  try {
    const args = { key, value, session: SESSION, type,
      tags: ['story:S-011', 'capitalization', ...tags] };
    const body = JSON.stringify({ jsonrpc:'2.0', method:'tools/call', id:1,
      params: { name:'bb_set', arguments: args } });
    const out = execSync(
      `curl -sf --max-time 10 -X POST "${BB_URL}" ` +
      `-H "Content-Type: application/json" ` +
      `-H "Accept: application/json, text/event-stream" ` +
      `-H "X-Chorus-Client: eca-populate-s011" ` +
      `-d '${body.replace(/'/g, "'\\''")}'`,
      { encoding: 'utf8', timeout: 12000 }
    );
    const dataLine = out.split('\n').find(l => l.startsWith('data:'));
    const parsed = JSON.parse(dataLine ? dataLine.slice(5).trim() : out);
    const result = JSON.parse(parsed.result?.content?.[0]?.text || '{}');
    if (result.ok) {
      console.log(`  ✅ ${key}`);
      ok++;
    } else {
      console.log(`  ❌ ${key} — ${JSON.stringify(result)}`);
      failed++;
    }
  } catch (err) {
    console.log(`  ❌ ${key} — ${err.message}`);
    failed++;
  }
}

console.log('\n[BB-POPULATE] Capitalisation S-011/S-013\n');

// ── 1. Quickstart ─────────────────────────────────────────────────────────

bbSet('global/doc/bb-quickstart',
`# Blackboard MCP — Quickstart

## Service
- Host Emacs  : http://localhost:3006/mcp  (chorus-mcp dans ~/.config/eca/config.json)
- Docker      : http://mcp-blackboard:3006/mcp
- Données     : /chorus/eca/bb/chorus/*.org  (org-mode, persistant, BB_ROOT env)

## 5 appels fondamentaux

  bb                        → snapshot global (état, verrous, 10 dernières ops)
  bb <key>                  → lire un slot
  bb set <key> <value>      → écrire un slot
  bb lock <resource>        → verrou TTL 60 min
  bb unlock <resource>      → libérer verrou

## Namespaces standards

  global/decision/*         → décisions architecturales (permanent)
  global/doc/*              → documentation consultable (permanent)
  global/story/*            → rétrospectives story (permanent)
  session/eca-N/status      → statut session courante
  ticket/ENG-NNN/phase      → phase courante d'un ticket
  sandbox/<slug>/*          → contexte sandbox
  handoff/eca-N/*           → passation de contexte inter-sessions
  discovery/*               → pitfalls et découvertes

## Protocole session (IN_PROGRESS → DONE)

  DÉBUT    : bb snapshot + bb query session/eca-N + bb set session/status=working
  FIN OK   : bb unlock <ressources> + bb set session/status=done
  FIN KO   : bb set handoff/eca-N/context + handoff/eca-N/next + handoff/eca-N/locks

## Types sémantiques

  json       → objets/tableaux structurés (slot machine-lisible)
  string     → texte court
  decision   → texte libre narratif, permanent (décision architecturale)
  discovery  → pitfall ou découverte technique
  handoff    → passation de contexte inter-sessions`,
'decision', ['doc', 'quickstart']);

// ── 2. Décision : naming bb_* vs chorus_bb_* ──────────────────────────────

bbSet('global/decision/bb-naming',
`# Décision : bb_* (sans préfixe chorus_) pour le service autonome

## Contexte
S-011 a embarqué le blackboard dans chorus-mcp avec des tools préfixés chorus_bb_*.
S-013 a créé un service autonome mcp-blackboard:3006.

## Décision
Le service autonome expose bb_set / bb_get / bb_query / bb_delete /
bb_lock / bb_unlock / bb_snapshot / bb_clear — SANS préfixe chorus_.

## Raisons
1. Généricité : bb_* peut être utilisé par n'importe quel projet, pas seulement Chorus.
2. Accessibilité host : chorus_bb_* n'existe que dans chorus-mcp (Docker interne).
   bb_* existe dans mcp-blackboard:3006, accessible depuis Emacs host.
3. Vision S-013 Phase 2 : package npm @mcp-tools/blackboard aura des tools bb_*.
4. ENG-118 : les skills Chorus utilisent bb_* (pas chorus_bb_*) pour fonctionner
   dans les deux contextes (host Emacs + Docker webapp).

## Coexistence
chorus_bb_* restent dans chorus-mcp pour compatibilité webapp existante.
bb_* dans mcp-blackboard:3006 est la référence going forward.

## Date : 2026-12-20`,
'decision', ['naming', 'architecture']);

// ── 3. Décision : org-mode storage ───────────────────────────────────────

bbSet('global/decision/bb-storage',
`# Décision : ShardedOrgStorage (org-mode) comme backend par défaut

## Alternatives évaluées
- JSON file unique : simple mais non-shardé, conflits d'écriture, pas de diff lisible
- SQLite (SqliteStorage) : performant, indexé, prévu pour S-012/production
- Redis : zéro persistence native, infrastructure lourde
- Org-mode shardé (choix retenu) : 1 fichier .org par namespace

## Avantages org-mode
1. Human-readable dans Emacs (read-only recommandé — accès via bb_* tools)
2. Diffs git propres (texte brut structuré)
3. Consistance écosystème Chorus (KB agents, thésaurus, WIP tous en org-mode)
4. Zéro dépendance externe (Node.js fs natif suffit)
5. Types sémantiques naturels : decision/discovery/handoff → texte org libre
6. Persistant par construction : bind mount CHORUS_HOME:/chorus

## Structure sur disque
BB_ROOT/chorus/
  global.org     → namespace global/
  sessions.org   → namespace session/
  locks.org      → tous les verrous (ACQUIRED_AT, EXPIRES_AT, REASON)
  history.org    → ring buffer 200 ops (table org append-only)
  ticket/ENG-NNN.org  → namespace ticket/ENG-NNN/
  sandbox/<slug>.org  → namespace sandbox/<slug>/

## Swappable
IStorage interface -> SqliteStorage (S-012) sans changer BlackboardEngine ni les tools MCP.

## Date : 2026-12-20`,
'decision', ['storage', 'architecture', 'org-mode']);

// ── 4. Décision : deux services coexistent ────────────────────────────────

bbSet('global/decision/bb-two-services',
`# Décision : chorus-mcp:3002 (chorus_bb_*) + mcp-blackboard:3006 (bb_*) coexistent

## Pourquoi deux services ?
S-011 a embarqué le blackboard dans chorus-mcp (port 3002) — décision pragmatique
pour livrer rapidement. Problème découvert : chorus-mcp est interne Docker → sessions
Emacs host ne peuvent pas appeler chorus_bb_*.

S-013 Phase 1 crée mcp-blackboard (port 3006), exposé sur le host.

## Coexistence temporaire (pas un anti-pattern)
- chorus_bb_* dans chorus-mcp : conservés pour compat webapp existante
- bb_* dans mcp-blackboard : référence going forward, accessible partout
- Les deux services lisent/écrivent dans les MÊMES fichiers .org
  (/chorus/eca/bb/chorus/ — volume partagé CHORUS_HOME:/chorus)
- Zéro risque de désynchronisation : ShardedOrgStorage + atomicWrite

## Plan de sortie
S-013 Phase 2 (future) : retirer chorus_bb_* de chorus-mcp, ne garder que bb_*.

## Accès par contexte
  Host Emacs    → ~/.config/eca/config.json "chorus-mcp" → localhost:3006 → bb_*
  Docker webapp → eca-config.json "mcp-blackboard" → mcp-blackboard:3006 → bb_*
  Docker webapp → eca-config.json "chorus" → chorus-mcp:3002 → chorus_bb_* (legacy)

## Date : 2026-12-20`,
'decision', ['architecture', 'docker', 'migration']);

// ── 5. Pattern conducteur ─────────────────────────────────────────────────

bbSet('global/doc/conductor',
`# Pattern : onglet conducteur (Controller du blackboard)

## Concept (WIP-007 §20)
Un onglet Emacs-ECA (ex: eca-1) joue le rôle de "conducteur" :
il coordonne les autres sessions (eca-2, eca-3…) via le blackboard.

## Rôles
- Conducteur : publie les objectifs, surveille l'avancement, gère les conflits
- Workers    : lisent leur mission, publient leur état, acquièrent des verrous

## Exemple concret : story multi-tickets en parallèle

  Conducteur eca-1 :
    bb set global/story/S-011/plan { tickets: [WEB-069, WEB-070, ENG-116] }
    bb lock WEB-069  → eca-2
    bb lock ENG-116  → eca-3

  Worker eca-2 (WEB-069) :
    bb set ticket/WEB-069/phase { phase: "active", step: "BlackboardEngine" }
    ... travail ...
    bb set ticket/WEB-069/phase { phase: "done" }
    bb unlock WEB-069

  Conducteur eca-1 :
    bb snapshot → voit WEB-069 done, ENG-116 en cours
    → déclenche WEB-070 (bloqué par WEB-069)

## Triggers AGENTS.md
  bb                      → état global (conducteur voit tout)
  bb query ticket/        → avancement de tous les tickets
  bb query session/       → quelles sessions sont actives
  bb handoff <to>         → passation propre si conducteur change

## Quand l'utiliser
- Story avec ≥ 3 tickets parallélisables
- Sandbox partagé entre sessions (éviter conflits chorus-feed)
- Reprise de session après rate limit (cas eca-11 → eca-13 de cette session)

## Date : 2026-12-20`,
'decision', ['conductor', 'pattern', 'multi-session']);

// ── 6. Pitfalls techniques S-011/S-013 ───────────────────────────────────

bbSet('discovery/impl-S011',
`# Pitfalls techniques — implémentation S-011 / S-013 (2026-12-20)

## P1 — StreamableHTTP MCP : réponse SSE, pas JSON brut
Symptôme : JSON.parse(response) échoue — réponse commence par "event: message\\n"
Cause    : MCP SDK @modelcontextprotocol StreamableHTTP retourne du SSE
Fix      : extraire la ligne data: avant JSON.parse
  const dataLine = out.split('\\n').find(l => l.startsWith('data:'));
  const parsed = JSON.parse(dataLine ? dataLine.slice(5).trim() : out);

## P2 — Docker Compose : substitution imbriquée cassée (VAR:-OTHER/subdir)
Symptôme : "Named volume CHORUS_HOME/engine not declared"
Cause    : Docker Compose (v1/v2) ne supporte pas la substitution imbriquée
Fix      : déclarer CHORUS_ENGINE_HOME et CHORUS_WEB_HOME explicitement dans .env
  CHORUS_ENGINE_HOME=/home/civ/Documents/DEV/Chorus/engine
  CHORUS_WEB_HOME=/home/civ/Documents/DEV/Chorus/web

## P3 — story/S-013 créée depuis devel : BlackboardEngine manquant
Symptôme : container mcp-blackboard crash "Cannot find module ./BlackboardEngine"
Cause    : S-013 branché depuis devel, mais BlackboardEngine est dans story/S-011
           (pas encore dans devel à ce moment)
Fix      : git merge story/S-011 dans story/S-013 avant build Docker

## P4 — zod non disponible hors Docker
Symptôme : tests unitaires échouent avec "Cannot find module zod"
Cause    : zod installé dans /app/node_modules (Docker) mais pas sur le host
Fix      : mock zod via Module._resolveFilename + require.cache dans les tests

## P5 — story/S-013 target : S-011 en premier dans devel
Règle    : toujours merger story/S-011 → devel AVANT story/S-013
           sinon mcp-blackboard crashe (BlackboardEngine manquant)`,
'discovery', ['pitfall', 'docker', 'mcp', 'testing']);

// ── 7. Rétrospective S-011 ────────────────────────────────────────────────

bbSet('global/story/S-011',
`# Rétrospective S-011 — Blackboard MCP fondations (2026-12-20)

## Prévu vs livré
✅ BlackboardEngine (moteur générique, IStorage injectable)
✅ ShardedOrgStorage (1 .org par namespace, atomicWrite)
✅ 8 tools chorus_bb_* dans chorus-mcp:3002
✅ AGENTS.md triggers bb_* + protocoles session
✅ Phase 0-bis dans chorus-feed/check/import-project (bb_* — ENG-118)
⚠️ Embarqué dans chorus-mcp → inaccessible depuis Emacs host (→ corrigé S-013)

## Découverte principale
chorus_bb_* dans chorus-mcp:3002 est interne Docker.
Les sessions Emacs (cas d'usage principal du blackboard) ne peuvent pas y accéder.
→ Déclenche S-013 immédiatement après S-011.

## Incidents de session
- eca-11 rate-limitée en plein Passe C de WEB-069 → reprise dans session courante
- eca-13 lancée pour prendre la suite → était en réalité sur chorus-feed sandbox 02
  (pas sur WEB-069) → zéro conflit

## Chiffres
- 6 tickets (WEB-069/070/071 + ENG-116/117/118)
- ~2360 lignes ajoutées (webapp) + skills engine modifiés
- Tests : 24 unit + E2E WEB-069, 4 WEB-070, 3 WEB-071, 6 ENG-116, 4 ENG-118
- Régression 15/15 ✅ à chaque merge

## Suite : S-013 Phase 2
Package npm @mcp-tools/blackboard, tools bb_* avec project dynamique,
Docker Hub, SqliteStorage (voir S-013-mcp-blackboard-opensource.md).`,
'decision', ['retrospective', 'story', 'S-011']);

// ── Bilan ─────────────────────────────────────────────────────────────────

console.log(`\n[BB-POPULATE] Résultat : ${ok} ✅  ${failed} ❌`);
if (failed > 0) process.exit(1);
