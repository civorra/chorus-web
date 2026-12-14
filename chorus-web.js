// Version 17 — modularisé S-006
// Bootstrap SPA — modules chargés par chorus-web.html
// ui/data.js · ui/auth.js · ui/corpus.js · ui/navigation.js
// ui/pipeline.js · ui/project.js · ui/renderers.js
// ui/terminal.js · ui/tests.js · ui/thesaurus-panel.js

// ─── BOOT ─────────────────────────────────────────────────────
init();
bootServices();
loadSettingsFromStorage();
initFromServer(); // surcharge avec les données réelles si le serveur MVP0 répond
