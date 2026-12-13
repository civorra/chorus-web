# Skill : web-test

**Trigger :** `web-test WEB-NNN [--unit|--e2e|--all] [--headless] [--run-only]`
**Agent :** `code`
**Usage :** gate d'acceptance finale avant `DONE` sur tout ticket WEB.
Sans flag, génère **et** exécute les deux types si applicables.

---

## Phase 0 — Lecture du ticket

1. `eca__read_file` sur `$WIP/webapp/WEB-NNN.org` (ou entrée dans `webapp.org` si pas de fichier dédié).
2. Identifier le **type de changement** :
   - **Backend** (routes Express, MCP tools, parsers, scanner) → unit test obligatoire
   - **Frontend** (UI, DOM, flux SSE, terminal ECA) → E2E Playwright obligatoire
   - **Les deux** → les deux (défaut sans flag)
3. Vérifier qu'un fichier de test n'existe **pas déjà** pour ce ticket avant toute création.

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
const HEADLESS = process.argv.includes('--headless');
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
// Usage : node test/WEB-NNN-<slug>.e2e.js [--headless]
// Prérequis : webapp Chorus accessible sur http://localhost:3000
const { chromium } = require('playwright');
const assert       = require('assert');

const BRAVE    = '/snap/brave/current/opt/brave.com/brave/brave';
const HEADLESS = process.argv.includes('--headless');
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
node test/WEB-NNN-<slug>.e2e.js [--headless]

# Les deux
node test/WEB-NNN-<slug>.unit.js && node test/WEB-NNN-<slug>.e2e.js
```

Afficher le résultat complet dans la réponse ECA (lignes ✅/❌ + total).

---

## Phase 4 — Gate acceptance & mise à jour ticket

**Critères DONE obligatoires :**
- [ ] Tous les tests passent (`0 ❌`)
- [ ] Aucun `take_screenshot` dans le fichier E2E (sauf commentaire explicite)
- [ ] Teardown propre — aucun fichier `/tmp/chorus-test-WEB-NNN` résiduel
- [ ] Fichier(s) de test inclus dans le même commit que la feature

**Mise à jour `webapp.org` :**
Ajouter dans le bloc `:PROPERTIES:` du ticket :
```
:TESTS: N/N ✅ — T01 <desc> · T02 <desc> · …
```

> Si la webapp n'est **pas accessible** (`ECONNREFUSED` sur `:3000`) : signaler
> `⚠️ webapp inaccessible — tests E2E ignorés, unit tests exécutés seuls.`
> et ne pas bloquer sur les E2E.
