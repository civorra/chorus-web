/**
 * server/routes/terminal.js — Terminal ECA interactif (SSE) — routing only (S-006/WEB-056)
 *
 *   GET    /api/terminals/active
 *   POST   /api/sandboxes/:sbId/terminal
 *   POST   /api/sandboxes/:sbId/terminal/respond
 *   POST   /api/sandboxes/:sbId/terminal/stop
 *   DELETE /api/sandboxes/:sbId/terminal
 */
'use strict';

const { Router } = require('express');
const eca    = require('../../eca-client');
const { sseInit, sseError } = require('../helpers/sse');
const { activeTerminals } = require('../state');
const terminalService = require('../services/terminal-service');

const router = Router();

// ── GET /api/terminals/active ──────────────────────────────────────────────
router.get('/terminals/active', (req, res) => {
  res.json({ ok: true, count: 0, sessions: terminalService.getActiveTerminals(),
             count: terminalService.getActiveTerminals().length });
});

// ── POST /api/sandboxes/:sbId/terminal ────────────────────────────────────
router.post('/sandboxes/:sbId/terminal', (req, res) => {
  const { sbId } = req.params;
  const { level, entityId, projId, reportFile, sessionId, message, timeoutMinutes, kind } = req.body;

  if (!message || !sessionId) { sseInit(res); return sseError(res, 'message/sessionId manquant'); }
  if (!['sandbox', 'entity', 'project', 'report'].includes(level)) {
    sseInit(res); return sseError(res, `level invalide : ${level}`);
  }

  // Garde de concurrence — strengthen
  if (kind === 'strengthen') {
    const already = [...activeTerminals.values()]
      .find(t => t.sbId === sbId && t.kind === 'strengthen');
    if (already) {
      sseInit(res);
      return sseError(res,
        `Un chorus-strengthen est déjà en cours sur ce sandbox depuis ` +
        `${Math.round((Date.now() - (already.startedAt || Date.now())) / 60000)} min — ` +
        `attendez sa fin avant d'en relancer un.`);
    }
  }

  // Garde de concurrence — fix
  if (kind === 'fix') {
    const already = [...activeTerminals.values()]
      .find(t => t.sbId === sbId && (t.kind === 'fix' || t.kind === 'strengthen'));
    if (already) {
      sseInit(res);
      return sseError(res,
        `Un ${already.kind === 'fix' ? 'chorus-fix' : 'chorus-strengthen'} est déjà en cours — ` +
        `attendez sa fin avant de lancer chorus-fix.`);
    }
  }

  sseInit(res);
  terminalService.startTerminalSession(
    { sbId, level, entityId, projId, reportFile, sessionId, message, timeoutMinutes, kind },
    res
  );
});

// ── POST /api/sandboxes/:sbId/terminal/respond ────────────────────────────
router.post('/sandboxes/:sbId/terminal/respond', async (req, res) => {
  const { sbId } = req.params;
  const { message, sessionId } = req.body;
  if (message !== '__passer__' && !message)
    return res.status(400).json({ ok: false, error: 'message manquant' });
  if (!sessionId) return res.status(400).json({ ok: false, error: 'sessionId manquant' });
  try {
    await terminalService.respondToAskUser(sbId, sessionId, message);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// ── POST /api/sandboxes/:sbId/terminal/stop ───────────────────────────────
router.post('/sandboxes/:sbId/terminal/stop', (req, res) => {
  const { sessionId } = req.body || {};
  if (!sessionId) return res.json({ ok: true, cancelled: false });
  const cancelled = terminalService.stopTerminalSession(sessionId);
  res.json({ ok: true, cancelled });
});

// ── DELETE /api/sandboxes/:sbId/terminal ──────────────────────────────────
router.delete('/sandboxes/:sbId/terminal', async (req, res) => {
  const { sbId } = req.params;
  const { sessionId } = req.body || {};
  if (!sessionId) return res.json({ ok: true, deleted: false });
  const result = await terminalService.deleteTerminalSession(sbId, sessionId);
  res.json({ ok: true, ...result });
});

module.exports = router;
