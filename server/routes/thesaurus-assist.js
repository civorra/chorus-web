/**
 * server/routes/thesaurus-assist.js — WEB-033 : passe LLM thésaurus sans terminal ECA
 *
 * POST /api/sandboxes/:sbId/thesaurus/mcp-assist
 *
 * Remplace le terminal "thesaurus-assistant-auto" (bloquant sur eca__ask_user) :
 *   1. Lit les termes Pending dans workspace/<entity>/thesaurus.org
 *   2. Appelle ECA en one-shot via promptAndWait (prompt structuré → JSON décisions)
 *   3. Applique chaque décision via resolveThesaurusPending
 *   4. Retourne un résumé { confirmed, out_of_scope, pending_remaining, decisions }
 *
 * Garanties :
 *   - WIP guard (.chorus-wip.md → 423)
 *   - Fallback gracieux si ECA indisponible (503)
 *   - Décisions "pending" laissées intactes (jamais forcées)
 */

'use strict';

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { Router } = require('express');

const chorus            = require('../../chorus');
const { promptAndWait } = require('../../eca-client');

const router = Router({ mergeParams: true });

// ── POST /api/sandboxes/:sbId/thesaurus/mcp-assist ───────────────────────────
router.post('/sandboxes/:sbId/thesaurus/mcp-assist', async (req, res) => {
  const { sbId }             = req.params;
  const { entityId, projId } = req.body;

  if (!entityId || !projId) {
    return res.status(400).json({ ok: false, error: 'entityId + projId requis' });
  }

  const sbPath    = path.join(chorus.SANDBOXES_DIR(), sbId);
  const thesFile  = path.join(sbPath, 'workspace', entityId, 'thesaurus.org');
  const thes2File = projId ? path.join(sbPath, 'workspace', entityId, `${projId}.thesaurus.json`) : null;

  // WIP guard
  if (fs.existsSync(path.join(sbPath, '.chorus-wip.md'))) {
    return res.status(423).json({ ok: false, error: 'WIP_LOCKED' });
  }

  // Lire le thésaurus Niveau 3 (entity — thesaurus.org)
  let thesContent = '';
  try { thesContent = fs.readFileSync(thesFile, 'utf8'); }
  catch { /* Niveau 3 absent — peut arriver sur un projet tout neuf */ }

  // Extraire Pending du Niveau 3 (thesaurus.org § * Pending)
  const pendingRowsN3 = (() => {
    if (!thesContent) return [];
    const lines  = thesContent.split('\n');
    const start  = lines.findIndex(l => /^\*\s+Pending$/i.test(l.trim()));
    if (start === -1) return [];
    const end = (() => {
      for (let i = start + 1; i < lines.length; i++) {
        if (/^\*+\s+\S/.test(lines[i])) return i;
      }
      return lines.length;
    })();
    return lines.slice(start + 1, end)
      .filter(l => l.trim().startsWith('|') && !/^\|[-+]+\|?$/.test(l.trim()))
      .map(l => l.trim().split('|').slice(1, -1).map(c => c.trim()))
      .filter(c => c[0] && c[0] !== 'Project term');
  })();

  // Extraire Pending du Niveau 2 (.thesaurus.json § pending[])
  // Les 9 Pending projet-spécifiques vivent ici (WEB-027)
  let pendingRowsN2 = [];
  if (thes2File && fs.existsSync(thes2File)) {
    try {
      const thes2 = JSON.parse(fs.readFileSync(thes2File, 'utf8'));
      pendingRowsN2 = (thes2.pending || []).map(p => [
        p.term || '', p.proposed || '—', '', p.sourceImport || '—',
      ]);
    } catch { /* JSON invalide — ignorer */ }
  }

  // Merge : N2 en priorité, N3 en complément (déduplique par terme)
  const seen = new Set();
  const pendingRows = [];
  for (const row of [...pendingRowsN2, ...pendingRowsN3]) {
    if (!seen.has(row[0])) { seen.add(row[0]); pendingRows.push(row); }
  }

  if (!pendingRows.length) {
    return res.json({
      ok: true, confirmed: 0, out_of_scope: 0, pending_remaining: 0,
      message: 'Aucun terme Pending à traiter',
    });
  }

  // Lire le contexte KB (agents org) — extrait limité pour le prompt
  let kbContext = '';
  try {
    const agentDir = path.join(sbPath, 'agent', 'chorus');
    if (fs.existsSync(agentDir)) {
      const orgFiles = fs.readdirSync(agentDir).filter(f => f.endsWith('.org')).slice(0, 3);
      for (const f of orgFiles) {
        const c = fs.readFileSync(path.join(agentDir, f), 'utf8');
        kbContext += `\n[KB: ${f}]\n${c.slice(0, 1200)}\n`;
      }
    }
  } catch { /* KB absent — continuer sans contexte */ }

  // Construire le prompt
  const pendingList = pendingRows.map((cells, i) =>
    `${i + 1}. term="${cells[0]}" | proposed="${cells[1] || '—'}" | source="${cells[3] || '—'}"`
  ).join('\n');

  const prompt = [
    `Sandbox : ${sbId}, entity : ${entityId}`,
    ``,
    `Termes thésaurus en attente (${pendingRows.length}) :`,
    pendingList,
    kbContext ? `\nContexte KB (extrait) :${kbContext}` : '',
    ``,
    `Pour chaque terme, décide en t'appuyant sur le contexte KB :`,
    `  "confirmed"    → mapping KB clair → retourne le type_element KB exact`,
    `  "out_of_scope" → aucun type_element KB pertinent`,
    `  "pending"      → ambiguïté ou info insuffisante`,
    ``,
    `Retourne UNIQUEMENT un tableau JSON (sans texte avant ni après) :`,
    `[{"term":"...","decision":"confirmed|out_of_scope|pending","alias":"<KB type_element ou null>","source_import":"<source ou null>"},...]`,
    ``,
    `⛔ N'invente jamais de types — utilise UNIQUEMENT les type_element visibles dans le contexte KB.`,
    `⛔ En cas de doute → "pending".`,
  ].join('\n');

  // Appel ECA one-shot
  const chatId = crypto.randomUUID();
  let ecaResponse;
  try {
    ecaResponse = await promptAndWait(chatId, prompt, { timeoutMs: 90000 });
  } catch (err) {
    return res.status(503).json({
      ok: false, error: 'ECA_UNAVAILABLE', message: err.message,
    });
  }

  // Parser le tableau JSON retourné
  let decisions;
  try {
    const m = ecaResponse.match(/\[[\s\S]*?\]/);
    if (!m) throw new Error('Aucun tableau JSON dans la réponse ECA');
    decisions = JSON.parse(m[0]);
    if (!Array.isArray(decisions)) throw new Error('Réponse parsée non-array');
  } catch (err) {
    return res.status(500).json({
      ok: false, error: 'PARSE_ERROR', message: err.message,
      raw: ecaResponse.slice(0, 300),
    });
  }

  // Appliquer les décisions
  const confirmed    = [];
  const outOfScope   = [];
  const pendingKept  = [];
  const errors       = [];

  for (const d of decisions) {
    if (!d.term || !d.decision || d.decision === 'pending') {
      pendingKept.push(d.term || '?');
      continue;
    }
    try {
      chorus.resolveThesaurusPending(
        sbId, entityId, d.term,
        d.source_import || null,
        d.decision === 'confirmed' ? 'confirm' : 'reject',
        d.decision === 'confirmed' ? { typeElement: d.alias, entityId } : { entityId }
      );
      if (d.decision === 'confirmed') confirmed.push(d.term);
      else                             outOfScope.push(d.term);
    } catch (err) {
      errors.push({ term: d.term, reason: err.message });
      pendingKept.push(d.term);
    }
  }

  res.json({
    ok:                true,
    confirmed:         confirmed.length,
    out_of_scope:      outOfScope.length,
    pending_remaining: pendingKept.length,
    ...(errors.length ? { errors } : {}),
    decisions: decisions.map(d => ({
      term: d.term, decision: d.decision, alias: d.alias || null,
    })),
  });
});

module.exports = router;
