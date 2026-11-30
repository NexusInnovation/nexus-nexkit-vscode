# Nexkit VS Code Extension

[![CI/CD Pipeline](https://github.com/NexusInnovation/nexus-nexkit-vscode/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/NexusInnovation/nexus-nexkit-vscode/actions/workflows/ci-cd.yml)
[![Latest Release](https://img.shields.io/github/v/release/NexusInnovation/nexus-nexkit-vscode)](https://github.com/NexusInnovation/nexus-nexkit-vscode/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Une extension VS Code complète qui optimise vos workflows de développement avec GitHub Copilot en fournissant des templates IA (agents, prompts, instructions, chatmodes), l'initialisation de workspace et la gestion des serveurs MCP.

## 🚀 Installation Rapide

### Installation Automatique (Recommandée)

**Pour Windows :**

1. **Ouvrir PowerShell en mode Administrateur**
   - Clic droit sur le menu Démarrer
   - Sélectionner "Windows PowerShell (Admin)" ou "Terminal (Admin)"

2. **Exécuter la commande d'installation**

   ```powershell
   irm https://raw.githubusercontent.com/Nexusinnovation/nexus-nexkit-vscode/develop/scripts/install-vscode-with-nexkit.ps1 | iex
   ```

3. **C'est tout !** Le script installera automatiquement :
   - VS Code (si non installé)
   - L'extension Nexkit
   - Les serveurs MCP requis (Context7 et Sequential Thinking)
   - Les configurations recommandées

> **Note** : Cette installation nécessite des droits administrateur pour installer VS Code si celui-ci n'est pas déjà présent sur votre système.

## 🎯 Modes d'Utilisation

### Historique local des skills

L'onglet **Skills usage** fonctionne aussi sans workspace. Il importe, à l'ouverture de l'onglet et sur **Refresh**,
les historiques locaux du même utilisateur OS, tous projets, fenêtres et profils confondus. Le journal est paginé
(25 éléments), avec statistiques par skill et filtres de dates UTC, projet/dossier, PR, commit initial et interface.
Les statistiques portent sur tous les résultats filtrés, pas uniquement la page affichée.

- Sources : `$COPILOT_HOME/session-state` et `~/.copilot/session-state`, ainsi que les dossiers utilisateur
  VS Code Stable/Insiders, profils et sessions de fenêtres vides. Les journaux VS Code JSONL sont rejoués comme des
  mutations ; les instantanés JSON sont également acceptés.
- Réglages : `nexkit.skillsUsage.copilotHomes` ajoute des répertoires contenant `session-state` ;
  `nexkit.skillsUsage.userDataRoots` ajoute des répertoires contenant `User` (installation portable ou `--user-data-dir`).
  Les racines standard et le profil actif restent inclus. Les hôtes d'extension distants ne sont pas pris en charge.
  Pour un workspace multi-racines, seul le chemin structuré du fichier workspace est associé au projet ;
  les dossiers qu'il contient ne sont pas déduits en lisant les fichiers du projet.
- Lecture seule, à la demande : aucun hook, aucune collecte réseau, aucune base partagée, aucune écriture dans les
  historiques. Les fichiers sont analysés localement en mémoire ; seuls les champs de métadonnées autorisés sont
  conservés dans le résultat affiché. Ni conversation, ni arguments complets, ni résultats d'outils ne sont conservés
  ou envoyés en télémétrie.
- Comptage fondé sur `skill.invoked` et les outils `skill`, dédupliqués par identité native et sources canoniques.
  La corrélation utilise les identifiants d'appel et les liens parent vers les événements de début/fin, pas
  une proximité temporelle ou un simple nom identique ; les enregistrements sans lien prouvé restent distincts.
  Les lectures ordinaires de `SKILL.md`, le texte slash et les pièces jointes génériques ne sont **pas** des preuves
  d'invocation. Certaines sélections directes dans le picker VS Code n'émettent pas d'outil et restent non couvertes.
- Explicite/implicite vient du déclencheur enregistré (`context-load` est implicite), sinon **unknown**.
  La durée mesure uniquement l'intervalle de chargement de l'outil, pas l'exécution des instructions.
  Une interface non prouvée reste inconnue : `producer: copilot-agent` ne prouve pas une exécution CLI.
  Sans chronologie de client dans les événements, les métadonnées de session donnent seulement l'interface
  déclarée / connue en dernier, pas une preuve indépendante de l'interface de chaque appel historique.
  Le nom VS Code nécessite un lien structuré typé skill ; les noms non prouvés restent inconnus.
- PR : association structurée uniquement. Commit : HEAD initial de session, **jamais** un commit supposément
  produit par le skill. Les dates absentes ne sont pas inventées et sont exclues par un filtre de dates.
- Couverture bornée : 2 000 fichiers, 10 000 entrées de découverte, 16 Mio par historique, 128 Mio par rafraîchissement,
  plus 8 Mio de métadonnées (64 Kio par fichier). Les erreurs, formats incomplets et limites atteintes sont signalés
  dans l'onglet. Le rejeu est limité à 100 000 enregistrements et les tableaux à 100 000 éléments.
  Rafraîchir après une écriture en cours. Les historiques supprimés ou non journalisés sont indisponibles.

Nexkit propose **deux modes** adaptés à différents profils d'utilisateurs :

### Mode Développeur (par défaut)

**Pour qui ?** Développeurs et équipes techniques

**Fonctionnalités complètes :**

- ✅ **Actions** : Initialisation de workspace
- ✅ **Profiles** : Sauvegarde et application de configurations de templates
- ✅ **Templates** : Navigation et installation de templates IA depuis les dépôts
- ✅ **Repositories** : Vue de toutes les sources de templates configurées
- ✅ **Footer** : Feedback et informations de version

**Cas d'usage :**

- Développement de nouvelles fonctionnalités
- Personnalisation des agents GitHub Copilot
- Gestion de multiples dépôts de templates
- Configuration avancée de l'environnement de développement

### Mode APM (Application Portfolio Management)

**Pour qui ?** Gestionnaires d'applications et analystes métier

**Interface simplifiée :**

- ✅ **Footer** : Feedback et informations de version
- 🎯 Interface épurée pour un usage ciblé

**Cas d'usage :**

- Gestion de portefeuille d'applications
- Consultation et reporting
- Workflows métier spécialisés

### Changer de Mode

**Lors de l'initialisation :**

- Nexkit vous demandera de choisir votre mode au premier démarrage

**Via la palette de commandes :**

- `Ctrl+Shift+P` (ou `Cmd+Shift+P` sur macOS)
- Tapez "Nexkit: Switch Operation Mode"
- Sélectionnez votre mode préféré

**Via les paramètres :**

- `Ctrl+,` (ou `Cmd+,` sur macOS)
- Recherchez "nexkit.mode"
- Choisissez "Developers" ou "APM"

## ✨ Fonctionnalités Principales

### Commandes Essentielles

Accédez aux commandes via la palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) :

- **Nexkit: Initialize Workspace** - Configure votre environnement avec :
  - Templates IA (agents, prompts, chatmodes) installés dans `.nexkit/` à la racine du workspace par défaut
  - Paramètres VS Code globaux pour découverte automatique des agents, prompts et skills via des chemins relatifs au workspace
  - Extensions VS Code recommandées
  - Configuration des serveurs MCP au niveau workspace
  - Possibilité d'opter explicitement pour le mode utilisateur via `nexkit.templates.deployMode`

- **Nexkit: Install User MCP Servers** - Installe les serveurs MCP requis (Context7 et Sequential Thinking)

- **Nexkit: Check for Updates** - Vérifie et installe les mises à jour de l'extension

- **Nexkit: Open Settings** - Accès rapide aux paramètres

- **Nexkit: Restore Template Backup** - Restaure les templates depuis les sauvegardes automatiques

- **Nexkit: Open AI Credit Settings** - Configure le suivi des crédits IA Copilot
  - Ajouter ou mettre à jour votre token GitHub pour la facturation
  - Affiche votre consommation mensuelle de crédits IA directement dans la barre d'état
  - Voir [Configuration du Suivi des Crédits IA](./docs/AI-CREDIT-MONITORING.md) pour le guide complet

- **Nexkit: Open Azure DevOps Builds** - Ouvre dans l'éditeur la liste des builds (pipelines) de la connexion Azure DevOps active : statut, déclencheur (CI/PR), branche, étapes, avertissements, annulation d'un run en cours et lien vers Azure DevOps. L'authentification utilise la session Microsoft de VS Code (aucun jeton à saisir). Également accessible via le bouton « View Builds » de l'onglet Projet (premier onglet du panneau latéral, disponible en modes Développeur et APM). Chaque ligne affiche le déclencheur, l'avatar et le nom de la personne à l'origine du run (l'auteur du commit est utilisé quand Azure DevOps ne fournit qu'un compte de service comme « GitHub »), la branche ou la PR et le commit. Le détail d'un build affiche le graphe des stages en chaîne horizontale selon leurs dépendances (déduites du timing du run si le YAML n'est pas accessible, par exemple pour une PR) ; chaque stage se déplie en jobs et étapes. Un clic sur un job ou une étape affiche uniquement son log dans la vue dédiée « Nexkit Build Log » du panneau inférieur, en direct tant que l'étape s'exécute, puis bascule automatiquement sur l'étape suivante dès qu'elle se termine ; cliquer une autre étape remplace le contenu. Les lignes d'erreur du log (`##[error]`, `fatal`, `failed`, `exit code` non nul, etc.) sont colorées en rouge. Dans le graphe, les liens redondants (A→C quand A→B→C existe) sont masqués ; survoler un stage met en évidence ses liens et ses dépendances déclarées (infobulle). L'onglet **Pipelines** liste les pipelines du projet avec leur dernier run et permet de démarrer un run sur la branche choisie (« Run pipeline »). Pendant qu'un build est en cours, un badge avec le nombre de builds en cours s'affiche sur l'icône Nexkit de la barre d'activités (interrogation toutes les 15 à 45 s, uniquement quand la fenêtre VS Code est active et qu'un projet Azure DevOps est connecté).

- **Nexkit: Add Azure DevOps Connection** - Ajoute un projet Azure DevOps en le choisissant parmi les organisations et projets accessibles au compte Microsoft connecté (« Browse projects… »), ou en saisissant son URL (« Enter URL… »). Le bouton « Add Project » du panneau latéral propose aussi « Browse… » à côté du champ URL.

### Panneau Latéral

Un panneau dédié dans la barre d'activité offre :

- Navigation des templates IA depuis tous les dépôts configurés
- Installation de templates individuels ou par lots
- Accès rapide aux paramètres et à l'installation MCP
- Synchronisation en temps réel des dépôts de templates
- Onglets réordonnables par glisser-déposer (ou `Alt+←` / `Alt+→` sur un onglet ayant le focus) ; l'ordre est mémorisé

### Système de Dépôts de Templates IA

L'extension récupère des templates IA depuis des dépôts GitHub :

- **Dépôt par Défaut** : [Nexus Templates](https://github.com/NexusInnovation/nexus-nexkit-templates) (toujours activé)
- **Dépôts Personnalisés** : Ajoutez vos propres dépôts via les paramètres
- **Types de Templates** :
  - **Agents** : Agents GitHub Copilot personnalisés
  - **Prompts** : Prompts IA réutilisables
  - **Instructions** : Directives de codage spécifiques par langage
  - **Chatmodes** : Modes de chat spécialisés (debug, plan, etc.)
  - **Skills** : Structures de dossiers pré-construites avec code, configurations et utilitaires installables directement dans votre projet

Les templates sont automatiquement récupérés lors de l'activation de l'extension et peuvent être actualisés lorsque les configurations de dépôt changent.

### Fonctionnalités Automatiques

- **Vérification des Mises à Jour** : Vérifie automatiquement les nouvelles versions toutes les 24 heures (configurable)
- **Notifications MCP** : Alerte lorsque les serveurs MCP requis ne sont pas installés
- **Invites d'Initialisation** : Suggère l'initialisation pour les nouveaux workspaces
- **Sauvegardes Automatiques** : Sauvegarde les templates existants avant écrasement (dans le répertoire utilisateur ou workspace selon le mode)
- **Surveillance des Configurations** : Actualise les templates lors de modifications des paramètres de dépôt

## 🚦 Démarrage Rapide

### Après Installation

1. **Ouvrir VS Code**
   - L'extension Nexkit se charge automatiquement

2. **Choisir votre Mode** (au premier lancement)
   - Mode **Développeur** : Fonctionnalités complètes
   - Mode **APM** : Interface simplifiée

3. **Initialiser votre Workspace**
   - Ouvrir la palette de commandes (`Ctrl+Shift+P`)
   - Taper "Nexkit: Initialize Workspace"
   - Confirmer l'initialisation

4. **Commencer à Coder !**
   - Les templates IA sont maintenant disponibles
   - GitHub Copilot utilise automatiquement les agents configurés
   - Les serveurs MCP enrichissent l'expérience de développement

## 📦 Installation Manuelle (Alternative)

### Depuis GitHub Releases

1. **Télécharger le package VSIX**
   - Visitez la [dernière version](https://github.com/NexusInnovation/nexus-nexkit-vscode/releases/latest)
   - Téléchargez le fichier `.vsix`
   - Ou utilisez le lien direct : [Download Latest VSIX](https://github.com/NexusInnovation/nexus-nexkit-vscode/releases/latest/download/nexkit-vscode.vsix)

2. **Installer dans VS Code**

   ```bash
   # Via VS Code CLI
   code --install-extension nexkit-vscode.vsix

   # Ou via l'interface VS Code
   # 1. Ouvrir VS Code
   # 2. Appuyer sur Ctrl+Shift+P (Cmd+Shift+P sur macOS)
   # 3. Taper "Extensions: Install from VSIX..."
   # 4. Sélectionner le fichier .vsix téléchargé
   ```

3. **Vérifier l'Installation**
   - Ouvrir la palette de commandes (`Ctrl+Shift+P` / `Cmd+Shift+P`)
   - Taper "Nexkit" pour voir les commandes disponibles
   - Exécuter "Nexkit: Initialize Workspace" pour configurer votre premier projet

### Versions Pré-release

Les versions pré-release (beta) sont disponibles depuis la branche develop :

- Recherchez les versions étiquetées `-beta.N`
- Marquées comme "Pre-release" sur GitHub
- Suivez les mêmes étapes d'installation ci-dessus

## 📋 Prérequis

- **VS Code** : Version 1.105.0 ou supérieure
- **PowerShell** : Pour l'installation automatique (inclus avec Windows)
- **Droits Administrateur** : Requis pour l'installation automatique
- **Serveurs MCP** (optionnel, mais recommandé) :
  - **Context7** : Fournit de la documentation à jour sur les bibliothèques
  - **Sequential Thinking** : Raisonnement amélioré pour les tâches complexes
  - Les deux peuvent être installés via la commande "Nexkit: Install User MCP Servers" ou automatiquement avec le script d'installation

## ⚙️ Configuration

### Configuration des Dépôts

**`nexkit.repositories`** - Configurer des dépôts de templates supplémentaires

L'extension supporte à la fois les **dépôts GitHub** et les **dossiers locaux** comme sources de templates.

Par défaut, inclut le dépôt "Awesome Copilot". Le dépôt "Nexus Templates" est toujours inclus et ne peut être supprimé.

#### Exemple de Dépôt GitHub

```json
{
  "nexkit.repositories": [
    {
      "name": "My Custom Templates",
      "type": "github",
      "url": "https://github.com/myorg/my-templates",
      "branch": "main",
      "enabled": true,
      "paths": {
        "agents": "agents",
        "prompts": "prompts",
        "skills": "skills",
        "instructions": "instructions",
        "chatmodes": "chatmodes"
      }
    }
  ]
}
```

#### Exemple de Dossier Local

Utilisez des dossiers locaux pour des templates internes personnalisés, le développement ou le travail hors ligne :

```json
{
  "nexkit.repositories": [
    {
      "name": "My Local Templates",
      "type": "local",
      "url": "./templates",
      "enabled": true,
      "paths": {
        "agents": "agents",
        "prompts": "prompts"
      }
    }
  ]
}
```

**Formats de Chemins Supportés pour les Dépôts Locaux :**

- **Relatif au workspace** : `./templates` ou `../shared-templates`
- **Chemins absolus** : `C:\CompanyAssets\ai-templates` (Windows) ou `/home/user/templates` (Unix)
- **Répertoire personnel** : `~/my-templates`

**Note** : Le champ `branch` s'applique uniquement aux dépôts GitHub et sera ignoré pour les dépôts locaux.

### Paramètres de Mise à Jour

- **`nexkit.extension.autoCheckUpdates`** - Vérifier automatiquement les mises à jour au démarrage (par défaut : `true`)
- **`nexkit.extension.updateCheckInterval`** - Heures entre vérifications de mise à jour (par défaut : `24`)

### Configuration MCP

- **`nexkit.mcpSetup.dismissed`** - Si la notification de configuration MCP a été ignorée (par défaut : `false`)

### Mode Utilisateur

- **`nexkit.userMode`** - Mode utilisateur pour Nexkit (par défaut : `notset`)
  - **Mode APM** : Templates et paramètres optimisés pour les workflows de gestion de portefeuille d'applications
  - **Mode Développeur** : Outils et templates de développement complets
  - Lors de la première activation, les utilisateurs sont invités à choisir leur mode préféré

### Télémétrie

- **`nexkit.telemetry.enabled`** - Activer la télémétrie anonyme d'utilisation (par défaut : `true`, respecte le paramètre global de télémétrie de VS Code)
- **`nexkit.telemetry.connectionString`** - Chaîne de connexion Azure Application Insights (optionnel, pour un endpoint de télémétrie personnalisé)

## 🔧 Fonctionnement

### Comment NexKit fonctionne — Stockage workspace-first

**NexKit privilégie désormais le workspace.** Par défaut, les templates IA sont installés dans `.nexkit/` à la racine du projet afin que GitHub Copilot découvre les fichiers via des chemins relatifs au workspace. Cela signifie :

- ✅ Les templates du projet vivent dans `.nexkit/`
- ✅ Les paramètres `chat.*` globaux pointent vers des chemins relatifs comme `.nexkit/agents`
- ✅ Les fichiers du projet peuvent être versionnés ou ignorés selon vos besoins
- ✅ Le comportement est cohérent entre machines pour un même repository

### Configuration Initiale

Lors de la première activation de Nexkit :

1. **Choix du Mode** : Vous devrez choisir entre :
   - **Mode APM** : Optimisé pour les workflows de gestion d'applications
   - **Mode Développeur** : Suite complète d'outils et templates de développement
2. Votre sélection est enregistrée dans `nexkit.userMode` et peut être modifiée à tout moment dans les paramètres
3. Cette invite n'apparaît qu'une seule fois - lors de la première activation

### Initialisation (Mode Workspace — par défaut)

Lorsque vous exécutez "Nexkit: Initialize Workspace" avec la configuration par défaut :

1. **Création de Sauvegarde** : Le répertoire `.nexkit` existant est automatiquement sauvegardé
2. **Déploiement de Configuration** :
   - Entrée `.gitignore` pour ignorer le dossier `.nexkit/`
   - `.vscode/extensions.json` avec extensions recommandées
   - `.vscode/mcp.json` pour la configuration MCP au niveau workspace
   - Paramètres `chat.*` globaux pointant vers `.nexkit/agents`, `.nexkit/prompts`, etc.
3. **Installation de Templates** : Templates installés dans `.nexkit/` à la racine du workspace

### Mode Utilisateur (optionnel)

Le mode utilisateur reste disponible pour compatibilité si vous le définissez explicitement :

```json
// Dans vos paramètres VS Code
{
  "nexkit.templates.deployMode": "user"
}
```

Dans ce mode, Nexkit continue d'utiliser le répertoire utilisateur `.nexkit`, mais ce n'est plus le comportement par défaut ni un flux migré automatiquement.

### Stratégie pour `copilot-instructions.md`

- Nexkit **ne déploie pas** automatiquement `.github/copilot-instructions.md`.
- Si votre projet contient déjà ce fichier, Nexkit le **conserve tel quel**.
- Ce fichier reste un fichier projet (racine `.github/`) propre à votre contexte.
- Les instructions de projet restent accessibles via `chat.instructionsFilesLocations`, pointant vers `.nexkit/instructions`.

### Structure des Templates

Les templates déployés suivent cette structure :

```
.nexkit/
├── agents/              # Agents GitHub Copilot personnalisés
├── prompts/             # Prompts IA réutilisables
├── skills/              # Définition des skills tel que défini par Anthropic (1)
├── hooks/               # Hooks d'automatisation
├── chatmodes/           # Modes de conversation personnalisés
└── instructions/        # Directives de codage (non installées automatiquement)
```

> (1) [Anthropic](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview)

Les paramètres VS Code sont configurés au niveau utilisateur (Global) avec des chemins relatifs au workspace :

```json
{
  "chat.promptFilesLocations": { ".nexkit/prompts": true },
  "chat.instructionsFilesLocations": { ".nexkit/instructions": true },
  "chat.agentFilesLocations": { ".nexkit/agents": true },
  "chat.agentSkillsLocations": { ".nexkit/skills": true },
  "chat.hookFilesLocations": { ".nexkit/hooks": true }
}
```

Ces paramètres permettent à GitHub Copilot de découvrir automatiquement vos agents, prompts et instructions sans configuration manuelle supplémentaire.

> **Note** : Le paramètre `nexkit.templates.deployMode` contrôle le mode. La valeur par défaut est `"workspace"`.

## 💡 Exemples d'Utilisation

### Configuration d'un Nouveau Projet

```bash
# 1. Ouvrir votre dossier de projet dans VS Code
code /chemin/vers/mon-projet

# 2. Ouvrir la palette de commandes (Ctrl+Shift+P / Cmd+Shift+P)
# 3. Exécuter : "Nexkit: Initialize Workspace"
# 4. Votre workspace est maintenant configuré avec les templates IA et les paramètres !
```

### Ajout de Dépôts de Templates Personnalisés

#### Dépôt GitHub

```json
// In your VS Code settings.json (File > Preferences > Settings)
{
  "nexkit.repositories": [
    {
      "name": "Company Templates",
      "type": "github",
      "url": "https://github.com/mycompany/ai-templates",
      "enabled": true,
      "paths": {
        "agents": "copilot-agents",
        "prompts": "ai-prompts",
        "skills": "skills"
      }
    }
  ]
}
```

#### Dépôt de Dossier Local

```json
// In your VS Code settings.json (File > Preferences > Settings)
{
  "nexkit.repositories": [
    {
      "name": "Local Dev Templates",
      "type": "local",
      "url": "./my-templates",
      "enabled": true,
      "paths": {
        "agents": "agents",
        "prompts": "prompts"
      }
    }
  ]
}
```

**Cas d'Usage pour les Dépôts Locaux :**

- **Développement** : Tester les templates localement avant de les commiter sur GitHub
- **Environnements d'Entreprise** : Utiliser des partages réseau internes ou chemins locaux
- **Travail Hors Ligne** : Accéder aux templates sans connexion internet
- **Templates Privés** : Garder les templates sensibles hors du contrôle de version

### Installation des Serveurs MCP

```bash
# Ouvrir la palette de commandes (Ctrl+Shift+P / Cmd+Shift+P)
# Exécuter : "Nexkit: Install User MCP Servers"
# Suivre les invites pour configurer Context7 et Sequential Thinking
```

## ⚠️ Problèmes Connus

Consultez les [GitHub Issues](https://github.com/NexusInnovation/nexus-nexkit-vscode/issues) pour les problèmes connus et les rapports de bugs.

Problèmes courants :

- **Limitation de l'API GitHub** : La récupération de templates peut être limitée avec des requêtes non authentifiées
  - **Symptômes** : Erreur `403 Forbidden` ou lenteur lors de la récupération des templates
  - **Solution** : Authentifiez-vous auprès de GitHub pour passer de 60 à 5,000 requêtes/heure
  - **Voir** : [Configuration GitHub — Guide Complet](./docs/GITHUB-AUTHENTICATION.md)
- **Téléchargement VSIX** : Certains réseaux d'entreprise peuvent bloquer les téléchargements directs d'assets GitHub

## 📝 Notes de Version

Consultez [CHANGELOG.md](CHANGELOG.md) pour l'historique détaillé des versions et notes de version.

### Version Actuelle : 0.6.0

Les dernières fonctionnalités incluent :

- Gestion multi-dépôt de templates IA
- Panneau latéral webview pour parcourir les templates
- Système automatisé de mise à jour de l'extension
- Initialisation complète de workspace
- Configuration MCP au niveau utilisateur et workspace

---

## 📚 Vie Privée et Télémétrie

Cette extension collecte des données de télémétrie anonymes pour aider à améliorer Nexkit. Les données incluent :

- Activation de l'extension et durée de session
- Commandes exécutées (sans données utilisateur ni contenu de fichiers)
- Occurrences d'erreurs (sans informations personnelles)
- Métriques de performance (temps d'exécution des commandes)
- Version de l'extension et de VS Code
- Type de système d'exploitation

### Ce qui N'EST PAS collecté

- Aucune information personnellement identifiable (PII)
- Aucun nom, chemin ou contenu de fichier
- Aucun nom de workspace ou de projet
- Aucune valeur de paramètre ou configuration utilisateur
- Aucune adresse IP (masquée par défaut)

### Désactivation

La télémétrie respecte vos préférences de confidentialité :

1. **Paramètre Global VS Code** : Si vous avez désactivé la télémétrie dans VS Code (`telemetry.telemetryLevel` sur `off`), la télémétrie Nexkit est automatiquement désactivée.

2. **Paramètre Spécifique Nexkit** : Vous pouvez désactiver la télémétrie Nexkit séparément :
   - Ouvrir Paramètres (Ctrl+, ou Cmd+,)
   - Rechercher "Nexkit Telemetry"
   - Décocher "Nexkit: Telemetry Enabled"

   Ou ajouter dans votre `settings.json` :

   ```json
   {
     "nexkit.telemetry.enabled": false
   }
   ```

Pour plus d'informations sur la collecte et le stockage des données, consultez [docs/TELEMETRY_SETUP.md](docs/TELEMETRY_SETUP.md).

## 👥 Contribution

Les contributions sont les bienvenues ! Consultez [CONTRIBUTING.md](docs/CONTRIBUTING.md) pour :

- Directives de style de code
- Conventions de messages de commit (Conventional Commits)
- Processus de pull request
- Exigences de test

## 📜 Licence

Licence MIT - Consultez le fichier [LICENSE](LICENSE) pour plus de détails.

## 👬 Support

- **Problèmes** : [GitHub Issues](https://github.com/NexusInnovation/nexus-nexkit-vscode/issues)
- **Discussions** : [GitHub Discussions](https://github.com/NexusInnovation/nexus-nexkit-vscode/discussions)

---

**Maintenu par** : Nexus Innovation  
**Dépôt** : [github.com/NexusInnovation/nexus-nexkit-vscode](https://github.com/NexusInnovation/nexus-nexkit-vscode)
