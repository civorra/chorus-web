/**
 * ui/labels.js — WEB-051 : dictionnaire centralisé des libellés UI
 * Interface : français — aucun libellé anglais hors termes techniques invariants.
 * Usage : window.LABELS.xxx dans chorus-web.js
 */
'use strict';
/* global window */
window.LABELS = {

  // ── Navigation & header ───────────────────────────────────────────────
  'nav.sandboxes_overview': 'Vue d\'ensemble',
  'nav.new_sandbox':        'Nouveau sandbox',
  'nav.settings':           'Configuration',
  'nav.services':           'Services',
  'nav.task_center':        'Centre de tâches',
  'nav.back':               '← Retour',

  // ── Sandboxes ─────────────────────────────────────────────────────────
  'sandbox.empty_title':    'Sandbox vide',
  'sandbox.empty_sub':      'Commencez par importer votre corpus et configurer la base de connaissances.',
  'sandbox.import_cta':     '▶ Importer un projet',
  'sandbox.create':         '+ Nouveau sandbox',
  'sandbox.unnamed':        'Sans nom',

  // ── Projets / badges état ─────────────────────────────────────────────
  'project.badge_imported':     '✓ Importé',
  'project.badge_not_imported': 'Non importé',
  'project.badge_importing':    '⏳ Importation…',
  'project.badge_available':    'Disponible',
  'project.no_run':             'Aucun run',
  'project.section_imported':   'Importés',
  'project.section_available':  'Disponibles',
  'project.section_importing':  'En cours d\'importation',

  // ── KPI ───────────────────────────────────────────────────────────────
  'kpi.frames':          'Frames corpus',
  'kpi.nonconf':         'Non conformes',
  'kpi.aconfirmer':      'À confirmer',
  'kpi.lastrun':         'Dernier run',
  'kpi.no_run':          'Lancer ▶ Pipeline',
  'kpi.never':           'Jamais',
  'kpi.all_ok':          'tout conforme ✓',
  'kpi.all_resolved':    'tout résolu ✓',

  // ── États vides ───────────────────────────────────────────────────────
  'empty.no_project':    'Aucun projet importé',
  'empty.import_hint':   'Cliquez "Import project" pour commencer',
  'empty.no_analysis':   'Aucune analyse de conformité disponible — lancez le pipeline.',
  'empty.no_run':        'Aucun run — lancez ▶ Pipeline pour produire un rapport.',
  'empty.no_reports':    'Aucun rapport disponible.',
  'empty.no_history':    'Aucun historique d\'import.',

  // ── Onboarding steps ─────────────────────────────────────────────────
  'onboarding.step1': 'Corpus — convertir vos documents via chorus-pdf / chorus-word',
  'onboarding.step2': 'Feed — modéliser la base de connaissances avec chorus-feed',
  'onboarding.step3': 'Import — aligner un projet documentaire avec chorus-import-project',
  'onboarding.step4': 'Run — lancer le pipeline de conformité avec chorus-check',

  // ── Actions / boutons ─────────────────────────────────────────────────
  'action.pipeline':     '▶ Pipeline',
  'action.reimport':     '↺ Ré-importer',
  'action.analyze':      '🔍 Analyser',
  'action.strengthen':   '🔧 Renforcer',
  'action.retry':        '↻ Retry',
  'action.stop':         '⏹ Arrêter',
  'action.close':        '✕ Fermer',
  'action.restart':      '⟳ Redémarrer',

  // ── Services ──────────────────────────────────────────────────────────
  'service.eca_server':  'ECA Server',
  'service.auth':        'Authentification',
  'service.engine_live':     '· LIVE',
  'service.engine_degraded': '· DÉGRADÉ',
  'service.engine_offline':  '· HORS LIGNE',
  'service.not_authenticated': '🔑 Non authentifié',

  // ── Glossaire termes métier ───────────────────────────────────────────
  'glossary.sandbox': 'Sandbox — espace de modélisation dédié à un corpus normatif. Contient la base de connaissances, les règles YAML et les projets.',
  'glossary.feed':    'Feed — opération de modélisation du corpus : génère la base de connaissances (KB org) et les règles YAML à partir des documents normatifs.',
  'glossary.entity':  'Entity — unité organisationnelle au sein d\'un sandbox (ex. client, projet) ; chaque entity possède son propre thésaurus et ses projets.',
  'glossary.pending': 'Pending — alignement terminologique en attente de validation par l\'ingénieur.',
  'glossary.sp1':     'SP1 — Stability Point 1 : la KB a atteint sa couverture maximale (Deferred = 0).',
  'glossary.conforme': 'CONFORME — l\'élément satisfait toutes les règles du référentiel.',

  // ── Terminal ──────────────────────────────────────────────────────────
  'terminal.done':     '✅ Terminé',
  'terminal.stopped':  '⏸ Session terminée',
  'terminal.waiting':  '⏸ En attente de réponse',
  'terminal.error':    '✖ Erreur',
  'terminal.aborted':  '⏹ Génération annulée',
};
