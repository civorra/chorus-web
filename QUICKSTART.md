# Chorus — Quickstart

> **Point d'entrée unique.** Ce fichier vous amène à la webapp en 5 minutes.
> Pour l'installation complète : [`INTEGRATION.md`](INTEGRATION.md).
> Pour le moteur Perl seul (CPAN) : [Chorus Engine sur GitHub](https://github.com/civorra/Chorus).

---

## Prérequis

| Outil | Version | Vérification |
|---|---|---|
| Docker | 24+ | `docker --version` |
| Docker Compose | v2.20+ | `docker compose version` |
| Git | 2+ | `git --version` |

---

## Installation (4 étapes)

```bash
# 1. Cloner la webapp dans le dossier de votre choix
git clone --branch devel https://github.com/civorra/chorus-web /votre/chemin/web

# 2. Bootstrap : clone engine + crée .env + guide la clé API
cd /votre/chemin/web
./setup.sh
#    Par défaut, engine/ est cloné dans ~/Chorus/engine.
#    Pour choisir un autre emplacement :
#    CHORUS_ENGINE_HOME=/votre/chemin/engine ./setup.sh

# 3. Démarrer
docker compose up --build -d

# 4. Ouvrir
open http://localhost:3000
```

`setup.sh` clone automatiquement `engine/`, crée `.env` avec les chemins résolus
et détecte la clé API Anthropic si elle existe sur l'hôte.
Le chemin de `web/` et de `engine/` sont indépendants — seul `.env` fait le lien.

---

## Authentification LLM — choisir un profil

Éditer `.env` puis `docker compose restart eca-server` (pas de rebuild).

### Profil A — Anthropic Max / Pro *(recommandé)*
Aucune clé API. ECA utilise OAuth via abonnement Anthropic.
`.env` par défaut — rien à modifier.
Authentifier depuis la webapp : **Config › Authentification › Anthropic**.

### Profil B — GitHub Copilot Enterprise
Décommenter dans `.env` :
```bash
ECA_DEFAULT_MODEL=github-copilot/claude-sonnet-5
ANTHROPIC_PROVIDER_TYPE=oauth
ECA_MODEL_ARCHITECT=github-copilot/claude-sonnet-5
ECA_MODEL_CODE=github-copilot/claude-sonnet-4-6
ECA_MODEL_FAST=github-copilot/claude-haiku-4-5
```
Authentifier depuis la webapp : **Config › Authentification › Copilot**.

### Profil C — API key Anthropic (pay-per-token)
`setup.sh` configure automatiquement ce profil si `~/.config/anthropic/api_key` existe.
Sinon, ajouter dans `.env` :
```bash
ANTHROPIC_API_KEY_FILE=~/.config/anthropic/api_key
```

---

## Opérations courantes

```bash
docker compose up -d                # démarrer
docker compose down                 # arrêter
docker compose logs -f chorus       # logs webapp
docker compose logs -f eca-server   # logs ECA
docker compose up --build -d        # rebuild après modif Dockerfile
```

---

## Structure du projet

```
<dossier de votre choix>/
  engine/      ← Chorus Engine — module Perl (CPAN), skills, KB
  web/         ← chorus-web — ce repo (interface Node.js)
  sandboxes/   ← vos données (sandboxes, KB, rapports)
```

`engine/` et `web/` peuvent être à des emplacements séparés — `.env`
définit `CHORUS_ENGINE_HOME` et `CHORUS_WEB_HOME` pour faire le lien.
Les deux repos sont montés en volumes Docker : toute modification locale
est immédiatement visible sans rebuild.

---

## Dépannage rapide

| Symptôme | Solution |
|---|---|
| Aucun sandbox affiché | Vérifier `SANDBOXES=` dans `.env` |
| Port 3000 occupé | `PORT=3001` dans `.env` |
| Erreur DNS avec VPN actif | Ne pas ajouter `dns:` dans `docker-compose.yml` — déjà corrigé |
| `make install` échoue | `docker compose logs chorus \| grep entrypoint` |
| Rebuild complet | `docker compose down -v --rmi local && docker compose up --build -d` |

→ Dépannage détaillé : [`INTEGRATION.md § Dépannage`](INTEGRATION.md#dépannage)
