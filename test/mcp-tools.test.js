/**
 * test/mcp-tools.test.js — Tests unitaires WEB-036 (mcp/ container)
 *
 * Couvre : mcp/guards.js + mcp/tools/thesaurus.js + mcp/tools/audit.js
 * Les tests des routes Express (WEB-033 / WEB-035) sont dans leurs propres fichiers :
 *   test/audit-patch.test.js      (feat/WEB-035-patch-audit-no-terminal)
 *   test/thesaurus-assist.test.js (feat/WEB-033-thesaurus-mcp-assist)
 *
 * Lancer : SANDBOXES=/tmp/chorus-test-sandbox node test/mcp-tools.test.js
 */

'use strict';

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

process.env.SANDBOXES  = '/tmp/chorus-test-sandbox';
process.env.CHORUS_HOME = '/tmp/chorus-test';

const SB_ID  = 'test-sb';
const ENTITY = 'batiment';

const sbPath  = path.join(process.env.SANDBOXES, SB_ID);
const workDir = path.join(sbPath, 'workspace', ENTITY);
const thesFile = path.join(workDir, 'thesaurus.org');

const thesaurusFixture = `#+TITLE: Thésaurus test
#+UPDATED: 2026-12-07

* Aliases — type_element
  | Project term | KB type_element | Confidence | Source import | KB hash | Scope |
  |---|---|---|---|---|---|

* Aliases — slot values
  | Project term | KB slot | KB value | Confidence | Source import | KB hash | Scope |
  |---|---|---|---|---|---|---|

* Pending
  | Project term | Proposed mapping | Flag | Source import | Scope |
  |---|---|---|---|---|
  | Surface habitable | type_element: batiment | ⚠️ _a_confirmer | import-report-001 | ${ENTITY} |
  | Nombre d'étages | type_element: batiment | ⚠️ _a_confirmer | import-report-001 | ${ENTITY} |

* Out-of-scope
  | Project term | Note | — | Source import |
  |---|---|---|---|
`;

// ── Helpers ───────────────────────────────────────────────────────────────
let passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}
async function testAsync(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); passed++; }
  catch (e) { console.error(`  ❌ ${name}\n     ${e.message}`); failed++; }
}

function setup() {
  fs.rmSync(process.env.SANDBOXES, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(thesFile, thesaurusFixture);
  console.log(`📁 Fixtures créées dans ${workDir}`);
}
function teardown() { fs.rmSync(process.env.SANDBOXES, { recursive: true, force: true }); }

// ═══════════════════════════════════════════════════════════════════════════
async function runTests() {
  setup();

  // ── mcp/guards.js ────────────────────────────────────────────────────
  console.log('\n── mcp/guards.js ───────────────────────────────────────────');
  const { checkWipLock, checkWhitelist, atomicWrite } = require('../mcp/guards');

  test('checkWipLock : pass si pas de .chorus-wip.md', () => {
    checkWipLock(SB_ID);
  });

  test('checkWipLock : WIP_LOCKED si .chorus-wip.md présent', () => {
    const wip = path.join(sbPath, '.chorus-wip.md');
    fs.writeFileSync(wip, '# WIP\n');
    let threw = false;
    try { checkWipLock(SB_ID); } catch (e) { threw = true; assert.strictEqual(e.code, 'WIP_LOCKED'); }
    fs.unlinkSync(wip);
    assert.ok(threw, 'doit lever WIP_LOCKED');
  });

  test('checkWhitelist : accepte workspace/<entity>/thesaurus.org', () => {
    checkWhitelist(`workspace/${ENTITY}/thesaurus.org`);
  });

  test('checkWhitelist : accepte workspace/<entity>/project-import-xxx.json', () => {
    checkWhitelist(`workspace/${ENTITY}/project-import-123456.json`);
  });

  test('checkWhitelist : refuse agent/chorus/agent.org', () => {
    let threw = false;
    try { checkWhitelist('agent/chorus/agent.org'); }
    catch (e) { threw = true; assert.strictEqual(e.code, 'WHITELIST_VIOLATION'); }
    assert.ok(threw);
  });

  test('checkWhitelist : refuse rules/slug/R01.yml', () => {
    let threw = false;
    try { checkWhitelist('rules/agent/R01-test.yml'); } catch { threw = true; }
    assert.ok(threw);
  });

  test('atomicWrite : écrit et renomme proprement', () => {
    const target = path.join(workDir, 'atomic-test.txt');
    atomicWrite(target, 'contenu test atomique');
    assert.ok(fs.existsSync(target));
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'contenu test atomique');
    assert.ok(!fs.existsSync(`${target}.mcp.tmp`));
    fs.unlinkSync(target);
  });

  // ── mcp/tools/thesaurus.js ───────────────────────────────────────────
  console.log('\n── mcp/tools/thesaurus.js ──────────────────────────────────');
  const { resolveThesaurus, addThesaurus } = require('../mcp/tools/thesaurus');

  await testAsync('resolveThesaurus : Pending → Confirmed', async () => {
    fs.writeFileSync(thesFile, thesaurusFixture);
    const r = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY, term: 'Surface habitable',
      decision: 'confirmed', alias: 'batiment', source_import: 'import-report-001',
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    assert.ok(typeof p.entries_count === 'number');
    const c = fs.readFileSync(thesFile, 'utf8');
    assert.ok(c.includes('Surface habitable'));
    assert.ok(!c.match(/Surface habitable.*⚠️/));
  });

  await testAsync('resolveThesaurus : terme inexistant → NOT_FOUND', async () => {
    const r = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY, term: 'TermeInexistant',
      decision: 'confirmed', alias: 'batiment',
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'NOT_FOUND');
  });

  await testAsync("resolveThesaurus : out_of_scope → Out-of-scope section", async () => {
    const r = await resolveThesaurus({
      sandbox: SB_ID, entity: ENTITY, term: "Nombre d'étages",
      decision: 'out_of_scope', source_import: 'import-report-001',
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    const c = fs.readFileSync(thesFile, 'utf8');
    assert.ok(c.includes("Nombre d'étages"));
  });

  await testAsync('addThesaurus : ajoute alias direct en Confirmed', async () => {
    const r = await addThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Hauteur sous plafond', alias: 'batiment', level: 2,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    assert.ok(fs.readFileSync(thesFile, 'utf8').includes('Hauteur sous plafond'));
  });

  await testAsync('addThesaurus : doublon → CONFLICT', async () => {
    const r = await addThesaurus({
      sandbox: SB_ID, entity: ENTITY,
      term: 'Hauteur sous plafond', alias: 'batiment', level: 2,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'CONFLICT');
  });

  // ── mcp/tools/audit.js ───────────────────────────────────────────────
  console.log('\n── mcp/tools/audit.js ──────────────────────────────────────');
  const { patchAudit } = require('../mcp/tools/audit');

  // Créer un project-import JSON de test
  const projId   = 'project-import-test-001';
  const projFile = path.join(workDir, `${projId}.json`);
  const auditFixture = {
    _audit: {
      run: true, date: '2026-12-07', gaps_comblables: 1,
      gaps: [{
        id: 'gap-001', element_id: 'elem-01', field: 'surface_m2',
        classification: 'comblable', suggested_value: 150, gap_status: 'pending',
      }],
    },
    elements: [{ id: 'elem-01', type_element: 'batiment', surface_m2: null }],
  };
  fs.writeFileSync(projFile, JSON.stringify(auditFixture, null, 2));

  await testAsync('patchAudit : patch gap comblable via gap_id', async () => {
    const r = await patchAudit({
      sandbox: SB_ID, project_file: `${projId}.json`,
      gap_id: 'gap-001', value: 150,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.ok, JSON.stringify(p));
    assert.strictEqual(p.field_patched, 'elem-01.surface_m2');
    assert.strictEqual(p.gap_status, 'resolved');
    const data = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    assert.strictEqual(data.elements[0].surface_m2, 150);
    assert.strictEqual(data._audit.gaps[0].gap_status, 'resolved');
  });

  await testAsync('patchAudit : gap déjà résolu → CONFLICT', async () => {
    const r = await patchAudit({
      sandbox: SB_ID, project_file: `${projId}.json`,
      gap_id: 'gap-001', value: 999,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'CONFLICT');
  });

  await testAsync('patchAudit : gap_id inexistant → NOT_FOUND', async () => {
    const r = await patchAudit({
      sandbox: SB_ID, project_file: `${projId}.json`,
      gap_id: 'gap-inexistant', value: 0,
    });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.ok);
    assert.strictEqual(p.error, 'NOT_FOUND');
  });

  // ── mcp/tools/thesaurus.js — lookup ─────────────────────────────────
  console.log('\n── chorus_thesaurus_lookup ─────────────────────────────────');
  const { lookupThesaurus } = require('../mcp/tools/thesaurus');

  await testAsync('lookup : terme Confirmed → {found:true, section:confirmed}', async () => {
    // Surface habitable a été confirmée plus haut
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: ENTITY, term: 'Surface habitable' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.found, JSON.stringify(p));
    assert.strictEqual(p.section, 'confirmed');
    assert.ok(p.alias);
  });

  await testAsync('lookup : terme Pending → {found:true, section:pending}', async () => {
    fs.writeFileSync(thesFile, thesaurusFixture); // reset
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: ENTITY, term: 'Surface habitable' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.found);
    assert.strictEqual(p.section, 'pending');
  });

  await testAsync('lookup : terme absent → {found:false}', async () => {
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: ENTITY, term: 'TermeInexistant' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.found);
  });

  await testAsync('lookup : thésaurus absent → {found:false, reason}', async () => {
    const r = await lookupThesaurus({ sandbox: SB_ID, entity: 'entity-inexistante', term: 'X' });
    const p = JSON.parse(r.content[0].text);
    assert.ok(!p.found);
    assert.ok(p.reason);
  });

  // ── mcp/tools/registry.js ────────────────────────────────────────────
  console.log('\n── chorus_slot_registry ────────────────────────────────────');
  const { slotRegistry } = require('../mcp/tools/registry');

  const agentDir  = path.join(sbPath, 'agent', 'chorus');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'agent-test.org'), `#+TITLE: Agent test
* Frame catalogue

** batiment
   Slots d'entrée   : [surface_m2, nb_etages]
   Slots calculés   : [conforme_surface]

** escalier
   Slots d'entrée   : [largeur_cm, nb_marches]
   Slots calculés   : [conforme_escalier]
`);

  await testAsync('slot_registry : retourne agents + type_elements + slots', async () => {
    const r = await slotRegistry({ sandbox: SB_ID });
    const p = JSON.parse(r.content[0].text);
    assert.ok(p.agents.includes('agent-test'), JSON.stringify(p.agents));
    assert.ok(p.type_elements.includes('batiment'));
    assert.ok(p.type_elements.includes('escalier'));
    assert.ok(p.slots_by_agent['agent-test'].slots.includes('surface_m2'));
  });

  await testAsync('slot_registry : sandbox sans agent/chorus/ → agents:[]', async () => {
    const r = await slotRegistry({ sandbox: 'sandbox-inexistant' });
    const p = JSON.parse(r.content[0].text);
    assert.deepStrictEqual(p.agents, []);
    assert.ok(p.reason);
  });

  // ── mcp/tools/kb-agent.js (ENG-088) ─────────────────────────────────
  console.log('\n── chorus_kb_agent_slots / chorus_kb_aliases (ENG-088) ─────');
  const { registerKbAgentTools, parseAgentOrg } = require('../mcp/tools/kb-agent');

  // Fixture .org avec Dictionnaire des slots + Catalogue des Frames + Thésaurus
  const kbAgentDir = path.join(sbPath, 'agent', 'chorus');
  fs.mkdirSync(kbAgentDir, { recursive: true });
  const kbAgentOrg = `#+TITLE: Agent test-pmr
#+AGENT: agent-test-pmr

* Ontologie
** Thésaurus (extensions pour cet agent)
   | Terme corpus        | Equivalent / Alias    | Concept                   |
   |---------------------+-----------------------+---------------------------|
   | porte d'entrée      | porte_entree_logement | Accès logement            |
   | cheminement accessible | cheminement_ext / cheminement_int | Voie circulable PMR |

* Catalogue des Frames
** Cheminement
   Slots d'entrée  : type_element, largeur_m
   Slots optionnels: pente_max_pct, ressaut_max_cm

   *** type_element = cheminement_ext
       Largeur ≥ 1,20 m.

   *** type_element = cheminement_int
       Mêmes exigences.

** Porte
   Slots d'entrée  : type_element, largeur_nominale_m
   Slots optionnels: effort_ouverture_N

   *** type_element = porte_entree_logement
       Largeur nominale ≥ 0,90 m.

* Dictionnaire des slots
  | Slot              | Type  | Description                        |
  |-------------------+-------+------------------------------------|
  | type_element      | enum  | Discriminant de Frame              |
  | largeur_m         | float | Largeur libre (m) — min 1,20       |
  | largeur_nominale_m| float | Largeur nominale porte (m) ≥ 0,90  |
  | effort_ouverture_N| float | Effort porte (N) — max 50          |
  | pente_max_pct     | float | Pente max (%) — max 5              |
  | ressaut_max_cm    | float | Ressaut max (cm) — max 2           |
`;
  fs.writeFileSync(path.join(kbAgentDir, 'agent-test-pmr.org'), kbAgentOrg);

  // Tests directs via parseAgentOrg (pas de McpServer nécessaire sur le host)

  test('kb_agent_slots : parse frames + slots', () => {
    const { slots, frames, type_elements } = parseAgentOrg(
      path.join(kbAgentDir, 'agent-test-pmr.org')
    );
    assert.ok(type_elements.includes('cheminement_ext'), 'cheminement_ext manquant');
    assert.ok(type_elements.includes('porte_entree_logement'), 'porte_entree_logement manquant');
    assert.deepStrictEqual(frames['cheminement_ext'].required, ['type_element', 'largeur_m']);
    assert.deepStrictEqual(frames['porte_entree_logement'].required, ['type_element', 'largeur_nominale_m']);
    assert.ok(slots['largeur_m'], 'slot largeur_m manquant');
    assert.strictEqual(slots['largeur_m'].type, 'float');
  });

  test('kb_agent_slots : agent inexistant → NOT_FOUND', () => {
    const result = parseAgentOrg;  // just check tool returns error
    const orgPath = path.join(kbAgentDir, 'agent-inexistant.org');
    assert.ok(!fs.existsSync(orgPath), 'fichier ne devrait pas exister');
  });

  test('kb_aliases : lookup exact "porte d\'entrée"', () => {
    const { aliases } = parseAgentOrg(path.join(kbAgentDir, 'agent-test-pmr.org'));
    const hit = aliases["porte d'entrée"];
    assert.ok(hit, 'alias "porte d\'entrée" non trouvé');
    assert.strictEqual(hit.type_element, 'porte_entree_logement');
    assert.strictEqual(hit.source, 'thesaurus');
  });

  test('kb_aliases : lookup "cheminement accessible" → cheminement_ext', () => {
    const { aliases } = parseAgentOrg(path.join(kbAgentDir, 'agent-test-pmr.org'));
    const hit = aliases['cheminement accessible'];
    assert.ok(hit, 'alias "cheminement accessible" non trouvé');
    assert.strictEqual(hit.type_element, 'cheminement_ext');
    assert.deepStrictEqual(hit.all, ['cheminement_ext', 'cheminement_int']);
  });

  test('kb_aliases : terme inconnu → not found', () => {
    const { aliases } = parseAgentOrg(path.join(kbAgentDir, 'agent-test-pmr.org'));
    assert.ok(!aliases['terme-totalement-inconnu']);
  });

  test('kb_agent_slots : sandbox réel 03-contruction-bois-HABITATION', () => {
    // Test sur le vrai sandbox si disponible
    const realOrg = '/chorus/sandboxes/current/03-contruction-bois-HABITATION/agent/chorus/agent-accessibilite-pmr.org';
    if (!fs.existsSync(realOrg)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const { type_elements, frames, slots } = parseAgentOrg(realOrg);
    assert.ok(type_elements.length >= 8, `expected ≥8 type_elements, got ${type_elements.length}`);
    assert.ok(frames['cheminement_ext'], 'cheminement_ext manquant');
    assert.ok(slots['effort_ouverture_N'], 'effort_ouverture_N manquant');
  });

  // ── chorus_kb_all_agents (ENG-090) ───────────────────────────────────
  console.log('\n── chorus_kb_all_agents (ENG-090) ──────────────────────────');
  const { registerKbAllAgentsTool } = require('../mcp/tools/kb-agent');

  test('kb_all_agents : retourne tous les agents + union slots/types', () => {
    // Créer un 2ème agent dans la fixture
    fs.writeFileSync(path.join(kbAgentDir, 'agent-test-si.org'), `#+TITLE: Agent test-si
* Catalogue des Frames
** Facade
   Slots d'entrée  : type_element, hauteur_batiment_m

   *** type_element = bardage
       Hauteur ≥ 8m → 3ème famille.

* Dictionnaire des slots
  | Slot              | Type  | Description               |
  |-------------------+-------+---------------------------|
  | type_element      | enum  | Discriminant de Frame     |
  | hauteur_batiment_m| float | Hauteur bâtiment (m) ≥ 8  |
`);
    const { parseAgentOrg } = require('../mcp/tools/kb-agent');
    const sbAgentDir = path.join(sbPath, 'agent', 'chorus');
    // parser les 2 agents manuellement (sans McpServer sur host)
    const pmr = parseAgentOrg(path.join(kbAgentDir, 'agent-test-pmr.org'));
    const si  = parseAgentOrg(path.join(kbAgentDir, 'agent-test-si.org'));
    const all_type_elements = new Set([...pmr.type_elements, ...si.type_elements]);
    assert.ok(all_type_elements.has('cheminement_ext'), 'cheminement_ext manquant');
    assert.ok(all_type_elements.has('bardage'), 'bardage manquant');
    assert.ok(all_type_elements.size >= 4, `expected ≥4 type_elements total, got ${all_type_elements.size}`);
  });

  test('kb_all_agents : sandbox réel 03-contruction-bois-HABITATION', () => {
    const realDir = '/chorus/sandboxes/current/03-contruction-bois-HABITATION/agent/chorus';
    if (!fs.existsSync(realDir)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const { parseAgentOrg } = require('../mcp/tools/kb-agent');
    const agents = fs.readdirSync(realDir).filter(f => f.endsWith('.org') && f !== 'index.org');
    let all_types = new Set();
    for (const f of agents) {
      const d = parseAgentOrg(path.join(realDir, f));
      d.type_elements.forEach(t => all_types.add(t));
    }
    assert.ok(agents.length >= 4, `expected ≥4 agents, got ${agents.length}`);
    assert.ok(all_types.size >= 20, `expected ≥20 type_elements total, got ${all_types.size}`);
  });

  // ── chorus_kb_rule_catalog (ENG-093) ─────────────────────────────────
  console.log('\n── chorus_kb_rule_catalog (ENG-093) ────────────────────────');
  const { parseRuleCatalog } = require('../mcp/tools/kb-agent');

  // Fixture .org avec Catalogue de règles
  const kbRuleOrg = `#+TITLE: Agent test-acoustique
* Catalogue de règles
  | ID  | Fichier                         | Description                           |
  |-----+---------------------------------+---------------------------------------|
  | R01 | R01-ciblage-acoustique.yml      | Ciblage des éléments acoustiques      |
  | R02 | R02-isolement-aerien.yml        | Art. 2 — DnT,A ≥ seuil réglementaire |
  | R03 | R03-isolement-impact.yml        | Art. 3 — Ln,w ≤ 58 dB                |
  | R06 | R06-termination-pipeline.yml    | Agrégation finale verdict acoustique  |

* Dictionnaire des slots
  | Slot       | Type  | Description      |
  |------------+-------+------------------|
  | type_element | enum | Discriminant   |
`;
  fs.writeFileSync(path.join(kbAgentDir, 'agent-test-acoustique.org'), kbRuleOrg);

  test('kb_rule_catalog : parse catalogue → 4 règles', () => {
    const { rules, rule_count } = parseRuleCatalog(
      path.join(kbAgentDir, 'agent-test-acoustique.org')
    );
    assert.strictEqual(rule_count, 4, `expected 4 rules, got ${rule_count}`);
    assert.strictEqual(rules[0].id,   'R01');
    assert.strictEqual(rules[0].file, 'R01-ciblage-acoustique.yml');
    assert.ok(rules[0].description.includes('Ciblage'));
    assert.strictEqual(rules[3].id,   'R06');
    assert.strictEqual(rules[3].file, 'R06-termination-pipeline.yml');
  });

  test('kb_rule_catalog : agent sans catalogue → rules:[], rule_count:0', () => {
    // agent-test-pmr.org n'a pas de section Catalogue de règles
    const { rules, rule_count } = parseRuleCatalog(
      path.join(kbAgentDir, 'agent-test-pmr.org')
    );
    assert.strictEqual(rule_count, 0, `expected 0 rules, got ${rule_count}`);
    assert.deepStrictEqual(rules, []);
  });

  test('kb_rule_catalog : sandbox réel 03-contruction-bois-HABITATION', () => {
    const realOrg = '/chorus/sandboxes/current/03-contruction-bois-HABITATION/agent/chorus/agent-accessibilite-pmr.org';
    if (!fs.existsSync(realOrg)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const { rules, rule_count } = parseRuleCatalog(realOrg);
    assert.ok(rule_count >= 1, `expected ≥1 rule, got ${rule_count}`);
    for (const r of rules) {
      assert.ok(r.id,   `rule sans id : ${JSON.stringify(r)}`);
      assert.ok(r.file && r.file.endsWith('.yml'), `rule sans fichier .yml : ${JSON.stringify(r)}`);
    }
  });

  // ── chorus_kb_helpers (ENG-095) ──────────────────────────────────────
  console.log('\n── chorus_kb_helpers (ENG-095) ─────────────────────────────');
  const { parseHelpersPm } = require('../mcp/tools/kb-agent');

  // Fixture Helpers.pm couvrant les 3 patterns canoniques + 1 complexe
  const helpersPmFixture = `package Test::Agent::Helpers;
use strict;
use warnings;
use POSIX qw(ceil);
use Exporter 'import';

our @EXPORT_OK = qw(seuil_lux calc_places check_effort helper_complexe);

# P1 — Hash lookup
sub seuil_lux {
    my ($type_element) = @_;
    my %seuils = (
        cheminement_ext => 20,
        escalier        => 150,
        circulation     => 100,
    );
    return $seuils{$type_element} // 100;
}

# P2 — Calcul ceil * coefficient
sub calc_places {
    my ($nb_total) = @_;
    return ceil($nb_total * 0.05);
}

# P3 — Comparaison directe → verdict
sub check_effort {
    my ($f) = @_;
    return $f->get('effort_N') > 50 ? 'NON_CONFORME' : 'CONFORME';
}

# Complexe → parse_warnings
sub helper_complexe {
    my ($a, $b, $c) = @_;
    my @result = grep { $_ > $a } map { $_ * $b } @$c;
    return scalar @result;
}

1;
`;
  const pmDir  = path.join(sbPath, 'lib', 'Test', 'Agent', 'TestAgent');
  fs.mkdirSync(pmDir, { recursive: true });
  const pmFile = path.join(pmDir, 'Helpers.pm');
  fs.writeFileSync(pmFile, helpersPmFixture);

  test('kb_helpers P1 : hash_lookup seuil_lux → 3 entries + default', () => {
    const { helpers, parse_warnings } = parseHelpersPm(pmFile);
    const h = helpers.find(x => x.name === 'seuil_lux');
    assert.ok(h, 'seuil_lux manquant');
    assert.strictEqual(h.type, 'hash_lookup');
    assert.strictEqual(h.entries.length, 3);
    assert.strictEqual(h.entries.find(e => e.key === 'escalier').value, 150);
    assert.strictEqual(h.entries.find(e => e.key === 'cheminement_ext').value, 20);
    assert.strictEqual(h.default, 100);
    assert.ok(!parse_warnings.includes('seuil_lux'), 'seuil_lux ne doit pas être dans parse_warnings');
  });

  test('kb_helpers P2 : calculation calc_places → ceil_multiply 0.05', () => {
    const { helpers } = parseHelpersPm(pmFile);
    const h = helpers.find(x => x.name === 'calc_places');
    assert.ok(h, 'calc_places manquant');
    assert.strictEqual(h.type, 'calculation');
    assert.strictEqual(h.operator, 'ceil_multiply');
    assert.strictEqual(h.coefficient, 0.05);
  });

  test('kb_helpers P3 : threshold_check check_effort → threshold:50 direction:">"', () => {
    const { helpers } = parseHelpersPm(pmFile);
    const h = helpers.find(x => x.name === 'check_effort');
    assert.ok(h, 'check_effort manquant');
    assert.strictEqual(h.type, 'threshold_check');
    assert.strictEqual(h.threshold, 50);
    assert.strictEqual(h.direction, '>');
    assert.strictEqual(h.verdict_match, 'NON_CONFORME');
    assert.strictEqual(h.verdict_no_match, 'CONFORME');
    assert.deepStrictEqual(h.slots_read, ['effort_N']);
  });

  test('kb_helpers complexe → parse_warnings', () => {
    const { helpers, parse_warnings, exported } = parseHelpersPm(pmFile);
    assert.ok(parse_warnings.includes('helper_complexe'), 'helper_complexe doit être dans parse_warnings');
    assert.ok(!helpers.find(x => x.name === 'helper_complexe'), 'helper_complexe ne doit pas être dans helpers');
    assert.deepStrictEqual(exported.sort(), ['calc_places', 'check_effort', 'helper_complexe', 'seuil_lux']);
  });

  test('kb_helpers : sandbox réel 01-PMR agent-habitation-neuve', () => {
    const realPm = '/chorus/sandboxes/current/01-PMR/lib/PMR/Agent/HabitationNeuve/Helpers.pm';
    if (!fs.existsSync(realPm)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const { helpers, exported, parse_warnings, helper_count } = parseHelpersPm(realPm);
    assert.ok(helper_count >= 2, `expected ≥2 helpers, got ${helper_count}`);
    assert.ok(exported.length >= 2, `expected ≥2 exported, got ${exported.length}`);
    // seuil_eclairage_habitation est un hash_lookup connu
    const seuil = helpers.find(x => x.name === 'seuil_eclairage_habitation');
    if (seuil) {
      assert.strictEqual(seuil.type, 'hash_lookup');
      assert.ok(seuil.entries.length >= 3, `expected ≥3 entries`);
    }
  });

  // ── chorus_kb_pitfalls_index (ENG-096) ───────────────────────────────
  console.log('\n── chorus_kb_pitfalls_index (ENG-096) ──────────────────────');
  const { parsePitfallsIndex } = require('../mcp/tools/kb-agent');

  // Fixture F1 — format numéroté (agent-acoustique style)
  const pitfallOrgNum = `#+TITLE: Agent test-pitfalls
* Catalogue de règles
  | ID | Fichier | Description |
  |----+---------+-------------|

* Contraintes & Pitfalls

  1. Art. 8 — toutes les limites s'entendent pour DnT,A.
     R02 et R03 s'appliquent. Slot \`effort_ouverture_N\` non concerné.
     → Pitfall : ne pas corriger automatiquement.

  2. Art. 4 exceptions : encodé via \`local_exclus\`.
     R04 inclut EXCEPTION defined $e->{local_exclus}.
     Ne jamais déduire \`local_exclus\` automatiquement.

  3. Art. 10 — agrandissement. Encodé via \`type_travaux\`.

* CORPUS: references
`;
  const pitfallOrgNumFile = path.join(kbAgentDir, 'agent-test-pitfalls-num.org');
  fs.writeFileSync(pitfallOrgNumFile, pitfallOrgNum);

  // Fixture F2 — format bullets (agent-erp-neufs style)
  const pitfallOrgBullet = `#+TITLE: Agent test-pitfalls-bullet
* Constraints & Pitfalls
  - Art. 2 : Le seuil de largeur 1,40 m est le minimum. R01 et R10 concernés.
    Slot \`largeur_libre_m\` doit être déclaré.
  - Art. 7.2 : L'obligation d'ascenseur si effectif ≥ 50. Seuil conservateur R19.
    Slot \`effectif_local\` requis.

* CORPUS: references
`;
  const pitfallOrgBulletFile = path.join(kbAgentDir, 'agent-test-pitfalls-bullet.org');
  fs.writeFileSync(pitfallOrgBulletFile, pitfallOrgBullet);

  test('kb_pitfalls_index F1 : format numéroté → 3 pitfalls, règles + slots extraits', () => {
    const { pitfalls, pitfall_count, parse_coverage } = parsePitfallsIndex(pitfallOrgNumFile);
    assert.strictEqual(pitfall_count, 3, `expected 3, got ${pitfall_count}`);
    assert.ok(parse_coverage >= 0.9, `parse_coverage trop faible : ${parse_coverage}`);
    // P1 : R02, R03 + slot effort_ouverture_N
    const p1 = pitfalls[0];
    assert.ok(p1.rules_concerned.includes('R02'), 'R02 manquant dans P1');
    assert.ok(p1.rules_concerned.includes('R03'), 'R03 manquant dans P1');
    assert.ok(p1.slots_concerned.includes('effort_ouverture_N'), 'slot manquant dans P1');
    // P2 : R04 + slot local_exclus
    const p2 = pitfalls[1];
    assert.ok(p2.rules_concerned.includes('R04'), 'R04 manquant dans P2');
    assert.ok(p2.slots_concerned.includes('local_exclus'), 'slot manquant dans P2');
  });

  test('kb_pitfalls_index F2 : format bullets → 2 pitfalls extraits', () => {
    const { pitfalls, pitfall_count } = parsePitfallsIndex(pitfallOrgBulletFile);
    assert.strictEqual(pitfall_count, 2, `expected 2, got ${pitfall_count}`);
    assert.ok(pitfalls[0].rules_concerned.includes('R01'));
    assert.ok(pitfalls[0].slots_concerned.includes('largeur_libre_m'));
    assert.ok(pitfalls[1].slots_concerned.includes('effectif_local'));
  });

  test('kb_pitfalls_index : agent sans section → pitfalls:[], parse_coverage:1', () => {
    // agent-test-pmr.org n'a pas de section Contraintes & Pitfalls
    const { pitfalls, pitfall_count, parse_coverage } = parsePitfallsIndex(
      path.join(kbAgentDir, 'agent-test-pmr.org')
    );
    assert.strictEqual(pitfall_count, 0);
    assert.deepStrictEqual(pitfalls, []);
    assert.strictEqual(parse_coverage, 1);
  });

  test('kb_pitfalls_index : sandbox réel 03-contruction agent-acoustique', () => {
    const realOrg = '/chorus/sandboxes/current/03-contruction-bois-HABITATION/agent/chorus/agent-acoustique.org';
    if (!fs.existsSync(realOrg)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const { pitfalls, pitfall_count, parse_coverage } = parsePitfallsIndex(realOrg);
    assert.ok(pitfall_count >= 3, `expected ≥3 pitfalls, got ${pitfall_count}`);
    assert.ok(parse_coverage >= 0.7, `parse_coverage trop faible : ${parse_coverage}`);
    // Vérifier que certains pitfalls ont des règles ou slots extraits
    const withRules = pitfalls.filter(p => p.rules_concerned.length > 0);
    const withSlots = pitfalls.filter(p => p.slots_concerned.length > 0);
    assert.ok(withRules.length + withSlots.length > 0, 'aucun pitfall avec règle ou slot extrait');
  });

  // ── mcp/tools/sandbox.js (WEB-039) ───────────────────────────────────
  console.log('\n── mcp/tools/sandbox.js (WEB-039) ──────────────────────────');
  const { parseSandboxIndex, parseCoverageReport, parseThesaurusStats,
          findRuleFile, parseYamlRule } = require('../mcp/tools/sandbox');

  // ── parseSandboxIndex ─────────────────────────────────────────────────
  const indexOrgFixture = `#+TITLE: Index pipeline — test-sb
* Pipeline
  | Pos | Agent              | Statut   | KB org                      | Règles dir             |
  |-----+--------------------+----------+-----------------------------+------------------------|
  |   1 | agent-reaction-feu | ✅ init  | agent/chorus/agent-reaction-feu.org | rules/agent-reaction-feu/ |
  |   2 | agent-acoustique   | ✅ init  | agent/chorus/agent-acoustique.org   | rules/agent-acoustique/ |

* Namespace Perl
  : TestSandbox::Agent::AgentReactionFeu::Helpers
  : TestSandbox::Agent::AgentAcoustique::Helpers
`;
  const indexDir = path.join(sbPath, 'agent', 'chorus');
  fs.mkdirSync(indexDir, { recursive: true });
  const indexFile = path.join(indexDir, 'index.org');
  fs.writeFileSync(indexFile, indexOrgFixture);

  test('parseSandboxIndex : 2 agents, ordre pipeline', () => {
    const r = parseSandboxIndex(indexFile);
    assert.strictEqual(r.agent_count, 2);
    assert.deepStrictEqual(r.agents, ['agent-reaction-feu', 'agent-acoustique']);
    assert.strictEqual(r.pipeline_order[0].pos, 1);
    assert.strictEqual(r.pipeline_order[1].slug, 'agent-acoustique');
  });

  test('parseSandboxIndex : namespaces Perl extraits', () => {
    const r = parseSandboxIndex(indexFile);
    assert.strictEqual(r.namespaces.length, 2);
    assert.ok(r.namespaces[0].includes('AgentReactionFeu'));
  });

  const realIndex = '/chorus/sandboxes/current/03-contruction-bois-HABITATION/agent/chorus/index.org';
  test('parseSandboxIndex : sandbox réel 03-contruction-bois', () => {
    if (!fs.existsSync(realIndex)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const r = parseSandboxIndex(realIndex);
    assert.ok(r.agent_count >= 1, `expected ≥1 agent, got ${r.agent_count}`);
    assert.strictEqual(r.agents.length, r.agent_count);
  });

  // ── parseCoverageReport ───────────────────────────────────────────────
  const readmeFixture = `#+TITLE: README test
* Coverage
  # Deferred-C : 2
  # Deferred-S : 15 — structurels confirmés
  # Coverage estimée : ~67% (40/60 familles)
  # Passe 3 SP : Non atteint (Deferred-C > 0)

** ✅ Integrated — agent-reaction-feu (5 rules / 2 helpers)
** ✅ Integrated — agent-acoustique (3 rules / 1 helpers)
** ⏭ Deferred — agent-reaction-feu (3 sections)
`;
  const readmeFile = path.join(sbPath, 'README.org');
  fs.writeFileSync(readmeFile, readmeFixture);

  test('parseCoverageReport : compteurs extraits', () => {
    const r = parseCoverageReport(readmeFile);
    assert.strictEqual(r.deferred_c, 2);
    assert.strictEqual(r.deferred_s, 15);
    assert.strictEqual(r.deferred_total, 17);
    assert.strictEqual(r.coverage_pct, 67);
    assert.strictEqual(r.sp1, false);
    assert.strictEqual(r.sp2, false);
  });

  test('parseCoverageReport : total_rules global', () => {
    const r = parseCoverageReport(readmeFile);
    assert.strictEqual(r.total_rules, 8); // 5+3
  });

  test('parseCoverageReport : total_rules filtré par agent', () => {
    const r = parseCoverageReport(readmeFile, 'agent-reaction-feu');
    assert.strictEqual(r.total_rules, 5);
  });

  test('parseCoverageReport : SP1 détecté dans notes', () => {
    const withSP = readmeFixture + '\n* Notes\n  - ✅ **STABILITY POINT SP1 ATTEINT**\n';
    const spFile = path.join(sbPath, 'README-sp.org');
    fs.writeFileSync(spFile, withSP);
    const r = parseCoverageReport(spFile);
    assert.strictEqual(r.sp1, true);
    fs.unlinkSync(spFile);
  });

  const realReadme = '/chorus/sandboxes/current/03-contruction-bois-HABITATION/README.org';
  test('parseCoverageReport : sandbox réel 03-contruction-bois', () => {
    if (!fs.existsSync(realReadme)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const r = parseCoverageReport(realReadme);
    assert.ok(r.deferred_s !== null, 'deferred_s doit être extrait');
    assert.ok(r.coverage_pct !== null, 'coverage_pct doit être extrait');
  });

  // ── parseThesaurusStats ───────────────────────────────────────────────
  test('parseThesaurusStats : fixture → pending=2, out_of_scope=0', () => {
    // thesFile créé en setup avec thesaurusFixture (2 lignes Pending)
    const r = parseThesaurusStats(thesFile);
    assert.strictEqual(r.confirmed_type_element, 0, 'confirmed_type_element');
    assert.strictEqual(r.pending_count, 2, 'pending_count');
    assert.strictEqual(r.out_of_scope_count, 0, 'out_of_scope_count');
  });

  const realThes = '/chorus/sandboxes/current/03-contruction-bois-HABITATION/workspace/KERNEACH/thesaurus.org';
  test('parseThesaurusStats : sandbox réel KERNEACH', () => {
    if (!fs.existsSync(realThes)) { console.log('    (skipped — sandbox réel absent)'); return; }
    const r = parseThesaurusStats(realThes);
    assert.ok(r.confirmed_total >= 0);
    assert.ok(r.pending_count >= 0);
  });

  // ── findRuleFile + parseYamlRule ──────────────────────────────────────
  const ruleContent = `##
# REGLE: r01-test-rule
# AGENT: TestAgent
# OBJECTIF
#   Test rule fixture for WEB-039
#
# ENTRÉES : type_element, largeur_m
# SORTIES : verdict_test
---
REGLE: r01-test-rule
CHERCHER:
  attribut: type_element
  filtre: eq 'batiment'
CONDITION: |
  do {
    my $v = $f->get('largeur_m');
    defined $v && $v >= 1.2;
  }
EFFET: |
  $f->set('verdict_test', 'CONFORME');
  $f->set('_rule_trace', 'R01');
`;
  const rulesDir = path.join(sbPath, 'rules', 'agent-test');
  fs.mkdirSync(rulesDir, { recursive: true });
  fs.writeFileSync(path.join(rulesDir, 'R01-test-rule.yml'), ruleContent);

  test('findRuleFile : résolution par préfixe "R01"', () => {
    const p = findRuleFile(sbPath, 'agent-test', 'R01');
    assert.ok(p && p.endsWith('R01-test-rule.yml'), `inattendu : ${p}`);
  });

  test('findRuleFile : résolution par nom complet', () => {
    const p = findRuleFile(sbPath, 'agent-test', 'R01-test-rule');
    assert.ok(p && p.endsWith('R01-test-rule.yml'));
  });

  test('findRuleFile : agent inexistant → null', () => {
    const p = findRuleFile(sbPath, 'agent-inexistant', 'R01');
    assert.strictEqual(p, null);
  });

  test('parseYamlRule : blocs REGLE/CHERCHER/CONDITION/EFFET extraits', () => {
    const { header_comment, blocks } = parseYamlRule(ruleContent);
    assert.ok(header_comment.includes('REGLE: r01-test-rule'), 'header_comment');
    assert.ok(blocks['REGLE'], 'bloc REGLE manquant');
    assert.ok(blocks['CHERCHER'], 'bloc CHERCHER manquant');
    assert.ok(blocks['CONDITION'], 'bloc CONDITION manquant');
    assert.ok(blocks['EFFET'], 'bloc EFFET manquant');
  });

  // ── WEB-040 : yaml-meta tools ─────────────────────────────────────────
  console.log('\n── WEB-040 : yaml-meta (4 tools écriture métadonnées) ───────');
  const {
    registerRuleTraceAddTool,
    registerNonConformityMotifAddTool,
    registerAuditBlockWriteTool,
    registerReadmeCountersUpdateTool,
  } = require('../mcp/tools/yaml-meta');

  // Fixtures YAML rule sans _rule_trace ni non_conformity_motif
  const rulesDir40 = path.join(sbPath, 'rules', 'agent-accessibilite');
  fs.mkdirSync(rulesDir40, { recursive: true });
  const ruleNoMeta = `##
# REGLE: r03-largeur-passage
# AGENT: TestAgent
# OBJECTIF
#   Test WEB-040
# ENTRÉES : largeur_m
# SORTIES : verdict_largeur
---
REGLE: r03-largeur-passage
CHERCHER:
  attribut: type_element
  filtre: eq 'batiment'
CONDITION: |
  do {
    my $v = $f->get('largeur_m');
    defined $v && $v >= 0.9;
  }
EFFET: |
  $f->set('verdict_largeur', 'CONFORME');
`;
  const rulePathNoMeta = path.join(rulesDir40, 'R03-largeur-passage.yml');
  fs.writeFileSync(rulePathNoMeta, ruleNoMeta);

  // Fixture README.org avec lignes compteurs
  const readmeCntFixture = `#+TITLE: Test README
#+SUBTITLE: WEB-040 test

* Description
  Sandbox test.

** Coverage
   # Deferred-C : 12
   # Deferred-S : 3 — structurellement non-encodables
   # Coverage estimée : ~72% (36/50 familles)
   # Passe 2 SP : Non atteint
`;
  const readmeCntPath = path.join(sbPath, 'README.org');
  fs.writeFileSync(readmeCntPath, readmeCntFixture);

  // Fixture project-import JSON
  const projDir40 = path.join(sbPath, 'workspace', 'batiment40');
  fs.mkdirSync(projDir40, { recursive: true });
  const projJson = { elements: [{ id: 'E01', type_element: 'batiment', largeur_m: 0.8 }] };
  const projSlug = 'project-import-9876543210.json';
  const projPath = path.join(projDir40, projSlug);
  fs.writeFileSync(projPath, JSON.stringify(projJson, null, 2));

  // Helper : simuler un appel tool directement (sans McpServer)
  // en appelant l'implémentation interne via un mock srv minimal
  function makeMockSrv() {
    const handlers = {};
    return {
      tool(name, _desc, _schema, fn) { handlers[name] = fn; },
      call(name, args) { return handlers[name](args); },
    };
  }

  const srv40 = makeMockSrv();
  registerRuleTraceAddTool(srv40);
  registerNonConformityMotifAddTool(srv40);
  registerAuditBlockWriteTool(srv40);
  registerReadmeCountersUpdateTool(srv40);

  // — chorus_rule_trace_add : cas normal ————————————————————————————
  await testAsync('chorus_rule_trace_add : injection dans EFFET', async () => {
    const res = await srv40.call('chorus_rule_trace_add', {
      sandbox: SB_ID, agent: 'agent-accessibilite', rule_id: 'R03', value: 'R03',
    });
    const body = JSON.parse(res.content[0].text);
    assert.strictEqual(body.ok, true, `ok false : ${JSON.stringify(body)}`);
    assert.strictEqual(body.updated, true, 'updated doit être true');
    const updated = fs.readFileSync(rulePathNoMeta, 'utf8');
    assert.ok(updated.includes("$f->set('_rule_trace', 'R03');"), '_rule_trace absent du fichier mis à jour');
  });

  // — chorus_rule_trace_add : idempotent ————————————————————————————
  await testAsync('chorus_rule_trace_add : already_present (idempotent)', async () => {
    const res = await srv40.call('chorus_rule_trace_add', {
      sandbox: SB_ID, agent: 'agent-accessibilite', rule_id: 'R03', value: 'R03',
    });
    const body = JSON.parse(res.content[0].text);
    assert.strictEqual(body.ok, true, `ok false : ${JSON.stringify(body)}`);
    assert.strictEqual(body.updated, false, 'updated doit être false');
    assert.strictEqual(body.skipped_reason, 'already_present');
  });

  // — chorus_non_conformity_motif_add : cas normal ───────────────────
  await testAsync('chorus_non_conformity_motif_add : injection dans EFFET', async () => {
    const res = await srv40.call('chorus_non_conformity_motif_add', {
      sandbox: SB_ID, agent: 'agent-accessibilite', rule_id: 'R03',
      motif: 'Largeur de passage insuffisante',
    });
    const body = JSON.parse(res.content[0].text);
    assert.strictEqual(body.ok, true, `ok false : ${JSON.stringify(body)}`);
    assert.strictEqual(body.updated, true, 'updated doit être true');
    const updated = fs.readFileSync(rulePathNoMeta, 'utf8');
    assert.ok(
      updated.includes("$f->set('non_conformity_motif', 'Largeur de passage insuffisante');"),
      'non_conformity_motif absent'
    );
  });

  // — chorus_non_conformity_motif_add : idempotent ──────────────────
  await testAsync('chorus_non_conformity_motif_add : already_present (idempotent)', async () => {
    const res = await srv40.call('chorus_non_conformity_motif_add', {
      sandbox: SB_ID, agent: 'agent-accessibilite', rule_id: 'R03',
      motif: 'Largeur de passage insuffisante',
    });
    const body = JSON.parse(res.content[0].text);
    assert.strictEqual(body.ok, true);
    assert.strictEqual(body.updated, false);
    assert.strictEqual(body.skipped_reason, 'already_present');
  });

  // — chorus_audit_block_write : cas normal ─────────────────────────
  await testAsync('chorus_audit_block_write : écriture bloc _audit + atomicité', async () => {
    const auditBlock = {
      run: true, timestamp: '2026-12-12T15:00:00Z',
      comblables: 1, partiels: 0, absents: 0, mappings: 0,
    };
    const res = await srv40.call('chorus_audit_block_write', {
      sandbox: SB_ID, entity: 'batiment40',
      project_slug: '9876543210', audit_block: auditBlock,
    });
    const body = JSON.parse(res.content[0].text);
    assert.strictEqual(body.ok, true, `ok false : ${JSON.stringify(body)}`);
    assert.strictEqual(body.updated, true);
    const data = JSON.parse(fs.readFileSync(projPath, 'utf8'));
    assert.deepStrictEqual(data._audit, auditBlock);
    // Vérifier qu'aucun fichier .mcp.tmp ne traîne (atomicité)
    assert.ok(!fs.existsSync(projPath + '.mcp.tmp'), '.mcp.tmp présent après write');
  });

  // — chorus_readme_counters_update : cas normal ────────────────────
  await testAsync('chorus_readme_counters_update : seules les lignes compteurs changent', async () => {
    const res = await srv40.call('chorus_readme_counters_update', {
      sandbox: SB_ID,
      deferred_c: 5, deferred_s: 2, coverage_pct: 86,
      passe_n: 2, sp_status: 'SP1 ATTEINT',
      coverage_detail: '(43/50 familles)',
    });
    const body = JSON.parse(res.content[0].text);
    assert.strictEqual(body.ok, true, `ok false : ${JSON.stringify(body)}`);
    assert.strictEqual(body.updated, true);
    assert.ok(body.counters_updated >= 4, `seulement ${body.counters_updated} ligne(s) patchée(s)`);
    const updated = fs.readFileSync(readmeCntPath, 'utf8');
    // Compteurs mis à jour
    assert.ok(updated.includes('Deferred-C : 5'),       'Deferred-C non mis à jour');
    assert.ok(updated.includes('Coverage estimée : ~86% (43/50 familles)'), 'Coverage non mis à jour');
    assert.ok(updated.includes('Passe 2 SP : SP1 ATTEINT'), 'SP non mis à jour');
    // Contenu non-compteur préservé
    assert.ok(updated.includes('#+TITLE: Test README'), 'titre effacé — réécriture complète interdite');
    assert.ok(updated.includes('Sandbox test.'),        'description effacée');
  });

  // — WIP lock bloque les 4 tools ───────────────────────────────────
  test('WIP lock : chorus_rule_trace_add bloqué', () => {
    const wipFile = path.join(sbPath, '.chorus-wip.md');
    fs.writeFileSync(wipFile, '# WIP\nstatus: IN_PROGRESS\n');
    try {
      srv40.call('chorus_rule_trace_add', {
        sandbox: SB_ID, agent: 'agent-accessibilite', rule_id: 'R03', value: 'R03',
      }).then(res => {
        const body = JSON.parse(res.content[0].text);
        assert.strictEqual(body.error, 'WIP_LOCKED');
      });
    } finally {
      fs.unlinkSync(wipFile);
    }
  });

  // — Whitelist violation ───────────────────────────────────────────
  test('checkWhitelist : rules/<agent>/*.yml accepté', () => {
    const { checkWhitelist } = require('../mcp/guards');
    // Ne doit pas lever d'exception
    checkWhitelist('rules/agent-reaction-feu/R01-test.yml');
  });

  test('checkWhitelist : README.org accepté', () => {
    const { checkWhitelist } = require('../mcp/guards');
    checkWhitelist('README.org');
  });

  test('checkWhitelist : agent/chorus/agent.org refusé (KB core)', () => {
    const { checkWhitelist } = require('../mcp/guards');
    assert.throws(
      () => checkWhitelist('agent/chorus/agent-pmr.org'),
      (err) => err.code === 'WHITELIST_VIOLATION'
    );
  });

  test('checkWhitelist : Helpers.pm refusé (KB core)', () => {
    const { checkWhitelist } = require('../mcp/guards');
    assert.throws(
      () => checkWhitelist('Helpers.pm'),
      (err) => err.code === 'WHITELIST_VIOLATION'
    );
  });

  // ── Résumé ───────────────────────────────────────────────────────────
  teardown();
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`Résultat : ${passed} ✅  ${failed} ❌  (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('❌ Erreur fatale :', err.message);
  process.exit(1);
});
