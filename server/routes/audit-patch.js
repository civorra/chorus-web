/**
 * server/routes/audit-patch.js — WEB-035 : patch direct des gaps comblables
 *
 * PATCH /api/sandboxes/:sbId/projects/:projId/audit/patch-comblables
 *
 * Remplace "chorus-audit-import --patch" via terminal ECA :
 *   lit _audit.gaps_comblables_detail, applique chaque correction directement
 *   dans elements[], met à jour les compteurs _audit, écriture atomique.
 *
 * Garanties :
 *   - WIP guard (.chorus-wip.md → 423)
 *   - Écriture atomique (tmp → fsync → rename)
 *   - Idempotent : re-appel après patch complet retourne patched=0
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { Router } = require('express');
const chorus = require('../../chorus');

const router = Router({ mergeParams: true });

// ── Écriture atomique POSIX ───────────────────────────────────────────────
function atomicWrite(filePath, content) {
  const tmp = `${filePath}.patch.tmp`;
  const fd  = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

// ── PATCH /api/sandboxes/:sbId/projects/:projId/audit/patch-comblables ──────
router.patch('/sandboxes/:sbId/projects/:projId/audit/patch-comblables', (req, res) => {
  const { sbId, projId } = req.params;
  const { entityId }     = req.body;

  if (!entityId) {
    return res.status(400).json({ ok: false, error: 'entityId requis' });
  }

  const sbPath = path.join(chorus.SANDBOXES_DIR(), sbId);

  // WIP guard — refuse si chorus-feed est actif
  if (fs.existsSync(path.join(sbPath, '.chorus-wip.md'))) {
    return res.status(423).json({
      ok:      false,
      error:   'WIP_LOCKED',
      message: 'Une session chorus-feed est active dans ce sandbox (.chorus-wip.md)',
    });
  }

  const projFile = path.join(sbPath, 'workspace', entityId, `${projId}.json`);
  if (!fs.existsSync(projFile)) {
    return res.status(404).json({ ok: false, error: 'Fichier projet introuvable', projFile });
  }

  let data;
  try { data = JSON.parse(fs.readFileSync(projFile, 'utf8')); }
  catch { return res.status(400).json({ ok: false, error: 'JSON invalide' }); }

  const audit = data._audit;
  if (!audit?.run) {
    return res.status(400).json({
      ok:    false,
      error: 'Bloc _audit absent — exécuter chorus-audit-import d\'abord',
    });
  }

  // Source : gaps_comblables_detail [{element, slot, valeur, justification}]
  const detail   = Array.isArray(audit.gaps_comblables_detail) ? audit.gaps_comblables_detail : [];

  // Cas : compteur > 0 mais détail vide ET patch pas encore appliqué
  // → _audit produit par une version ancienne du skill sans gaps_comblables_detail.
  // Le patch programmatique est impossible — fallback terminal ECA.
  // ⛔ Ne pas déclencher si patch_applied=true (tout déjà patché → idempotent).
  if (!detail.length && (audit.gaps_comblables ?? 0) > 0 && !audit.patch_applied) {
    return res.status(422).json({
      ok:    false,
      error: 'NO_DETAIL',
      message: `gaps_comblables=${audit.gaps_comblables} mais gaps_comblables_detail vide — ` +
        'version du skill chorus-audit-import trop ancienne. Utiliser le terminal ECA.',
    });
  }

  if (!detail.length) {
    return res.json({ ok: true, patched: 0, message: 'Aucun gap comblable à patcher' });
  }

  const elements = Array.isArray(data.elements) ? data.elements : [];
  const patched  = [];
  const errors   = [];
  const today    = new Date().toISOString().slice(0, 10);

  for (const gap of detail) {
    const { element: elementId, slot: field, valeur: value } = gap;
    if (!elementId || !field || value === undefined) {
      errors.push({ elementId, field, reason: 'champs element/slot/valeur manquants dans gaps_comblables_detail' });
      continue;
    }
    const idx = elements.findIndex(e => e.id === elementId);
    if (idx === -1) {
      errors.push({ elementId, field, reason: `élément "${elementId}" absent de elements[]` });
      continue;
    }
    data.elements[idx][field] = value;
    patched.push({ elementId, field, value });
  }

  if (!patched.length) {
    return res.status(400).json({ ok: false, error: 'Aucun gap applicable', errors });
  }

  // Mise à jour des compteurs _audit
  audit.patches_applied = (audit.patches_applied || 0) + patched.length;
  audit.patch_date      = today;
  audit.patch_applied   = audit.patches_applied >= (audit.gaps_comblables ?? detail.length);
  if (audit.patch_applied) audit.gaps_comblables_detail = [];  // vider le detail (Phase 4.3)

  // Marquer les gaps[] si présents (format nouveau avec id)
  if (Array.isArray(audit.gaps)) {
    for (const g of audit.gaps) {
      if (g.classification === 'comblable' && g.gap_status !== 'resolved') {
        g.gap_status   = 'resolved';
        g.resolved_at  = today;
        g.resolved_via = 'chorus-web:audit-patch/patch-comblables';
      }
    }
  }

  atomicWrite(projFile, JSON.stringify(data, null, 2));

  res.json({
    ok:      true,
    patched: patched.length,
    details: patched,
    ...(errors.length ? { errors } : {}),
  });
});

module.exports = router;
