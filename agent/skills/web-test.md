# Skill : web-test

**Trigger :** `web-test WEB-NNN [--unit|--e2e|--all] [--headed] [--run-only]`
**Trigger :** `web-test --regression` — lance uniquement la suite de régression générique
**Agent :** `code`
**Usage :** gate d'acceptance finale avant `DONE` sur tout ticket WEB.
Sans flag, génère **et** exécute les deux types si applicables.
Avec `--all` : exécute les tests ticket **puis** la suite de régression générique (Phase 3.5).

---

## Phase 0 — Lecture KB + ticket

### 0.0 — Lecture KB webapp (prérequis obligatoire)

Avant toute génération de tests, lire les fichiers KB webapp pertinents pour le ticket :

| Domaine du ticket | Fichiers KB à lire |
|---|---|
| Module `ui/*.js` | `agent/kb/components.org` (section du module) · `agent/kb/pitfalls.org` |
| `server/routes/*.js` ou `server/services/` | `agent/kb/components.org` (section backend) · `agent/kb/pitfalls.org` |
| `mcp/tools/*.js` | `agent/kb/components.org` (section MCP) · `agent/kb/architecture.org` |
| Cross-layer ou impact multiple | `agent/kb/components.org` · `agent/kb/pitfalls.org` · `agent/kb/architecture.org` |

```
eca__read_file agent/kb/components.org  # → section pertinente
eca__read_file agent/kb/pitfalls.org    # toujours
```

> Vérifier `#+LAST_COMMIT:` en tête de chaque KB lue et comparer avec
> `git log --oneline <fichier-source> -3` pour détecter un éventuel drift.

---

### 0.1 — Lecture du ticket

`eca__read_file` sur `$WIP/webapp/WEB-NNN.org` (ou entrée dans `webapp.org` si pas de fichier dédié).

### 0.2 — Extraction du plan `** Acceptance tests`

Chercher la section `** Acceptance tests` dans le contenu lu.

**Format attendu :**
```
** Acceptance tests
   - [unit] T01 — <description> → <comportement attendu>
   - [E2E]  T02 — <description>
                  assert: evaluate(() => …)
   - [E2E]  T03 — <description>
                  assert: waitForFunction(…)
```

**Parser chaque ligne** commençant par `- [unit]` ou `- [E2E]` :

| Champ extrait | Source |
|---|---|
| `type` | `unit` ou `E2E` |
| `id` | `TNN` (ex. `T01`, `T12`) |
| `description` | texte après le tiret |
| `assert` | ligne `assert:` suivante si présente (optionnel) |

Construire la **liste ordonnée des cas** :
```
plan = [
  { id: 'T01', type: 'unit', desc: '…', assert: null },
  { id: 'T02', type: 'E2E',  desc: '…', assert: 'evaluate(() => …)' },
  …
]
```

> **Si la section `** Acceptance tests` est absente** : fallback — inférer le type depuis la
> description du ticket (Backend → unit, Frontend/UI → E2E, les deux → les deux).
> Signaler : `⚠️ Aucun plan Acceptance tests — génération par inférence.`

### 0.3 — Vérifications préalables

- **`--run-only`** : ne pas créer de fichier, exécuter les fichiers existants et aller directement en Phase 3.
- Vérifier qu'aucun fichier `test/WEB-NNN-<slug>.unit.js` / `.e2e.js` n'existe déjà — si oui, demander confirmation avant écrasement.
- Déduire `<slug>` depuis le titre du ticket (minuscules, tirets, max 4 mots).

---

## Phase 1 — Unit test (`test/WEB-NNN-<slug>.unit.js`)

Modèle de base — copier/adapter selon le domaine :

```javascript
'use strict';
// test/WEB-NNN-<slug>.unit.js — Tests unitaires WEB-NNN
// Usage : node test/WEB-NNN-<slug>.unit.js
const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

// ── Fixtures ──────────────────────────────────────────────────────────────
const TMP = '/tmp/chorus-test-WEB-NNN';
function setup()    { fs.mkdirSync(TMP, { recursive: true }); }
function teardown() { fs.rmSync(TMP, { recursive: true, force: true }); }

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
async function testAsync(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

// ── Tests ─────────────────────────────────────────────────────────────────
async function run() {
  setup();
  console.log('\n── WEB-NNN : <titre court> ─────────────────────────────────');

  // T01 — description courte
  test('T01 — <cas normal>', () => {
    // …
  });

  // T02 — cas d'erreur
  test('T02 — <erreur attendue>', () => {
    // …
  });

  // ── Résumé ───────────────────────────────────────────────────────────
  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
```

**Conventions unit :**
- Pas de dépendance externe autre que `fs`, `path`, `assert`, les modules `server/` ou `mcp/` testés.
- Variables d'environnement nécessaires définies en tête de fichier (`process.env.SANDBOXES = TMP`).
- Teardown dans un `finally` implicite (via `teardown()` avant le résumé).

---

## Phase 2 — E2E Playwright (`test/WEB-NNN-<slug>.e2e.js`)

### Config Brave snap (invariant)

```javascript
const BRAVE = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = !process.argv.includes('--headed');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';

const browser = await chromium.launch({
  executablePath: BRAVE,
  headless: HEADLESS,
  args: ['--no-sandbox'],
});
const page = await browser.newPage();
await page.goto(WEBAPP, { waitUntil: 'networkidle' });
```

### ⛔ Règle screenshots

```
⛔ playwright__browser_take_screenshot  — jamais pour vérifier un état DOM
✅ playwright__browser_evaluate         — inspection DOM, valeurs, attributs, état JS
✅ playwright__browser_find             — accessibility tree, recherche texte
✅ playwright__browser_wait_for         — attente texte visible / disparition
✅ playwright__browser_network_requests — vérifier appels API / MCP
```

> `take_screenshot` **uniquement** pour régression visuelle CSS/layout explicitement demandée.

### Patterns `evaluate()` canoniques

```javascript
// ── État d'un composant ───────────────────────────────────────────────
const sp = await page.evaluate(() =>
  document.querySelector('.sandbox-card[data-id="03"]')?.dataset.sp
);

// ── Contenu d'une liste rendue ────────────────────────────────────────
const items = await page.evaluate(() =>
  [...document.querySelectorAll('.rule-list li')].map(li => li.textContent.trim())
);

// ── JSON embarqué (dataset ou script) ────────────────────────────────
const state = await page.evaluate(() =>
  JSON.parse(document.getElementById('app-state').textContent)
);

// ── Compteur numérique affiché ────────────────────────────────────────
const count = await page.evaluate(() =>
  parseInt(document.querySelector('.badge-rules').textContent, 10)
);

// ── Flux SSE reçu dans le terminal ECA ───────────────────────────────
await page.waitForFunction(
  () => document.querySelector('#term-output')?.textContent.includes('SP1 ATTEINT'),
  { timeout: 60_000 }
);

// ── Appel MCP visible dans les network requests ───────────────────────
// (après playwright__browser_network_requests)
const mcpCall = requests.find(r => r.url.includes('/api/mcp/chorus_scan_all'));
assert.ok(mcpCall, 'chorus_scan_all non appelé');
```

### Modèle E2E de base

```javascript
'use strict';
// test/WEB-NNN-<slug>.e2e.js — Tests E2E Playwright WEB-NNN
// Usage : node test/WEB-NNN-<slug>.e2e.js [--headed]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
const { chromium } = require('playwright');
const assert       = require('assert');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = !process.argv.includes('--headed');
const WEBAPP   = process.env.WEBAPP_URL || 'http://localhost:3000';

let passed = 0, failed = 0;
async function test(name, fn) {
  try   { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  const browser = await chromium.launch({ executablePath: BRAVE, headless: HEADLESS,
                                           args: ['--no-sandbox'] });
  const page = await browser.newPage();
  try {
    await page.goto(WEBAPP, { waitUntil: 'networkidle' });
    console.log('\n── WEB-NNN E2E : <titre court> ─────────────────────────');

    // T01 — description
    await test('T01 — <cas normal>', async () => {
      // evaluate() first, never screenshot
    });

  } finally {
    await browser.close();
    console.log(`\n${'─'.repeat(55)}`);
    console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
    if (failed > 0) process.exit(1);
  }
}
run().catch(err => { console.error('❌ Erreur fatale :', err.message); process.exit(1); });
```

---

## Phase 3 — Exécution

```bash
# Unit seul
node test/WEB-NNN-<slug>.unit.js

# E2E seul (webapp doit tourner)
node test/WEB-NNN-<slug>.e2e.js [--headed]

# Les deux
node test/WEB-NNN-<slug>.unit.js && node test/WEB-NNN-<slug>.e2e.js
```

Afficher le résultat complet dans la réponse ECA (lignes ✅/❌ + total).

---

## Phase 3.5 — Suite de régression générique (déclenchée par `--all`)

> ⛔ Cette phase est **automatique** après `--all` dès que les tests ticket passent à `0 ❌`.
> Elle ne s'exécute **pas** avec `--unit` ou `--e2e` seuls.
> Elle peut aussi être lancée seule via `web-test --regression`.

### Prérequis

- Webapp accessible sur `:3000` (sinon : `⚠️ régression ignorée — webapp inaccessible`).
- Fichier `test/regression-suite.e2e.js` présent dans le dépôt webapp.
  Si absent : `⚠️ test/regression-suite.e2e.js introuvable — créer via WEB-053.`

### Exécution

```bash
node test/regression-suite.e2e.js
# (toujours headless — le flag --headless est implicite dans le fichier)
```

### Comportement de la suite

La suite est **100% dynamique** : elle sélectionne automatiquement le premier sandbox
disponible dans la webapp qui possède au moins un `run-report` et un `project-import` JSON.
Si aucun sandbox éligible n'est trouvé, la suite se termine en `⏭ SKIP` — **non bloquant**.

Groupes de tests couverts :

| Groupe | Vue | Ce qui est vérifié |
|---|---|---|
| G1 | Homepage | cards count = `chorus_scan_all.length` · nom sandbox correct |
| G2 | Vue sandbox | badge `rules_count` · agents count — cohérents avec `chorus_sandbox_detail` |
| G3 | Vue corpus | onglets Règles / Agents / Tests · panneaux règle + org non vides |
| G4 | Vue entity | project count = `chorus_project_list.length` |
| G5 | Vue projet | Aperçu (compteurs `_audit`) · Rapport (table ≥1 ligne + col STATUT) · Thésaurus (entries > 0) |

### Gate

```
Si exit code ≠ 0 (au moins 1 ❌) :
  → Afficher : ❌ RÉGRESSION DÉTECTÉE — DONE bloqué.
  → NE PAS passer le ticket DONE.
  → Lister les tests ❌ et demander correction avant de relancer.

Si exit code = 0 (tout ✅ ou ⏭ SKIP) :
  → Afficher : ✅ Aucune régression détectée.
  → Continuer vers Phase 4.
```

---

## Phase 4 — Gate acceptance & mise à jour ticket

### 4.1 — Cross-check plan → tests générés

Si un plan `** Acceptance tests` a été parsé en Phase 0, vérifier que **chaque TNN du plan a une fonction de test correspondante** dans le(s) fichier(s) générés.

Algorithme :
```
pour chaque { id, type } dans plan :
  fichier_cible = (type === 'unit') ? '*.unit.js' : '*.e2e.js'
  présent = fichier contient "id + ' — '"  (ex. "T01 — ")
  si !présent → ⚠️ MANQUANT
```

Afficher le bilan avant exécution :
```
📋 Plan vs génération :
  T01 [unit] ✅ généré
  T02 [E2E]  ✅ généré
  T03 [E2E]  ⚠️ MANQUANT — ajouter avant d'exécuter
```

⛔ Ne pas déclarer DONE si un TNN du plan est manquant.

### 4.2 — Critères DONE obligatoires

- [ ] Tous les tests ticket passent (`0 ❌`)
- [ ] Tous les TNN du plan ont un test généré (cross-check 4.1 propre)
- [ ] Suite de régression générique : `0 ❌` (Phase 3.5) — ou `⏭ SKIP` si webapp sans données
- [ ] Aucun `take_screenshot` dans le fichier E2E (sauf commentaire explicite)
- [ ] Teardown propre — aucun fichier `/tmp/chorus-test-WEB-NNN` résiduel
- [ ] Fichier(s) de test inclus dans le même commit que la feature

### 4.3 — Mise à jour `webapp.org`

Ajouter dans le bloc `:PROPERTIES:` du ticket, **en remplaçant** l'éventuel `:TESTS:` existant :

```
:TESTS: N/N ✅ — T01 ✅ T02 ✅ T03 ✅ …
```

Format en cas d'échec partiel :
```
:TESTS: 4/5 ❌ — T01 ✅ T02 ✅ T03 ✅ T04 ✅ T05 ❌ (<raison courte>)
```

Puis `emacsclient revert-buffer` sur `webapp.org`.

> **Webapp inaccessible** (`ECONNREFUSED` sur `:3000`) : signaler
> `⚠️ webapp inaccessible — tests E2E ignorés, unit tests exécutés seuls.`
> Les TNN `[E2E]` sont marqués `⏭ skipped` (non bloquants si webapp down).
