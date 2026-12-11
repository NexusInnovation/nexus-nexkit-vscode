# Suivi en direct des skills — conception

- Date : 2026-12-11
- Statut : approuvé (2026-12-11)
- Dépôt : `nexus-nexkit-vscode`
- Fonctionnalité existante touchée : `src/features/skills-usage/` et l'onglet « Skills usage » du panneau Nexkit

## 1. Intention

Pendant qu'il travaille avec Copilot, un développeur veut **voir en direct quels skills sont chargés** pour vérifier
que ce sont les bons. Deux cas l'intéressent :

- **explicite** : il a tapé `/nom-du-skill` dans son prompt ;
- **implicite** : l'agent a choisi le skill tout seul à partir du prompt.

Cela doit marcher dans **Copilot Chat (VS Code)** et dans **Copilot CLI**. Le développeur juge lui-même si le skill
est le bon ; l'outil ne fait que lui montrer, sans délai perceptible, ce qui a été chargé.

L'onglet « Skills usage » actuel est un **historique** : il couvre tous les projets, se rafraîchit à la main et relit
tous les journaux à chaque fois. Il ne répond pas au besoin « en direct ». De plus, il ne voit pas la majorité des
chargements faits dans VS Code (voir section 4).

## 2. Objectifs, non-objectifs, anti-objectifs

### Objectifs

1. Un **fil en direct** des chargements de skills, toutes sessions actives confondues (CLI et VS Code).
2. Pour chaque chargement : heure, nom du skill, **explicite / implicite**, outil (CLI ou VS Code), session, et un
   marqueur d'échec le cas échéant, **sans le message d'erreur** (il peut contenir des données de l'utilisateur).
   _Choix de conception._
3. Un **filtre par session** sur ce fil.
4. Les `/skill` tapés dans VS Code et les chargements implicites de VS Code sont détectés (aujourd'hui ignorés).
5. Mise à jour **déclenchée par un watcher** sur les fichiers de journal, **au plus une mise à jour par seconde**.

### Non-objectifs

- Décider automatiquement si un skill est « le bon » (pas de skill attendu à configurer).
- Conserver le fil d'une session de VS Code à l'autre : il vit en mémoire.
- Afficher le contenu des prompts, des skills ou des résultats d'outils.
- Hooks Copilot ou plugin du marketplace : tout est déduit des journaux, comme l'historique actuel. Aucun lien avec le
  plugin Zapper.
- Hôte d'extension distant (Remote SSH, Codespaces) : non pris en charge, comme l'historique.
- Afficher le plugin d'origine d'un skill (_choix de conception, peut venir plus tard_).

### Anti-objectifs (échec même si « ça marche »)

- Ralentir VS Code ou l'agent : lectures trop fréquentes, verrous sur les journaux.
- Faire fuir du contenu de conversation dans les logs Nexkit ou la télémétrie.
- Rater les `/skill` de VS Code : c'est le cas qui motive la demande.
- Un fil bruyant où une même invocation apparaît en double (ex. pièce jointe `/skill` + lecture du même `SKILL.md`).

## 3. Contraintes

- Code dans Nexkit : TypeScript, webview Preact, tests Mocha + Sinon dans `test/suite/` (miroir de `src/`).
- Gestionnaire de paquets : **pnpm** (`pnpm-lock.yaml`), jamais npm, même si `AGENTS.md` montre encore des commandes
  `npm run …` : utiliser `pnpm run …`.
- Même règle de confidentialité que `skills-usage` : seules des métadonnées circulent (nom de skill, horodatages,
  identifiants, succès, dossier). Rien n'est écrit dans les journaux sources. Aucun contenu n'est loggé.
- Mêmes racines que l'historique : `defaultSkillsRoots()` plus les racines personnalisées des paramètres
  (`SettingsManager.getSkillsUsageRoots`), profils VS Code et Insiders compris.
- Mêmes limites de lecture que l'historique (16 Mio par fichier).

## 4. Ce que les journaux contiennent réellement

Vérifié le 2026-12-11 sur les journaux locaux d'un développeur (22 sessions VS Code).

### Copilot CLI — `~/.copilot/session-state/<id>/events.jsonl`

Déjà géré par `parseCopilotEvents` :

- outil `skill` (`tool.execution_start` / `tool.execution_complete`, nom dans `arguments.skill`) ;
- événement natif `skill.invoked` avec `data.trigger` : `user-invoked` → explicite ; `agent-invoked` ou
  `context-load` → implicite.

Rien à changer côté analyse.

### Copilot Chat — `User/workspaceStorage/<hash>/chatSessions/*.jsonl`

Journal de mutations rejoué par `replayChat`. Trois traces de skills, dont **deux ignorées aujourd'hui** :

| Trace                                                                                                            | Fréquence observée          | Sens      | Géré aujourd'hui            |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------- | --------- | --------------------------- |
| `request.variableData.variables[]` de `kind: "promptFile"` dont `value.path` se termine par `/SKILL.md`          | présent dans les 6 `/skill` | explicite | non                         |
| Partie de réponse `toolId: "copilot_readFile"` dont `invocationMessage.uris[*].query === "vscodeLinkType=skill"` | 25 lectures                 | voir 5.3  | non (« lecture ordinaire ») |
| Partie de réponse `toolId: "skill"` (même marqueur `vscodeLinkType=skill`)                                       | 2                           | implicite | oui, mais mode « unknown »  |

Les 6 prompts commençant par `/` n'ont produit **aucun** outil `skill` : sans la pièce jointe, un `/skill` tapé dans
VS Code est invisible. La pièce jointe porte aussi `automaticallyAdded` (booléen) : à exploiter si sa valeur
distingue bien un `/skill` tapé d'un ajout automatique (à confirmer, voir section 8).

Le nom du skill est le nom du dossier parent de `SKILL.md` (comme `linkedSkill()` le fait déjà).

## 5. Approches considérées

1. **Relire un fichier de session entier quand il change** — réutilise `parseCopilotEvents` / `parseVSCodeChat`
   tels quels ; une longue conversation VS Code (plusieurs Mio) est relue à chaque changement.
2. **Lire seulement les lignes ajoutées** — le plus léger, mais le journal VS Code est un journal de mutations : il
   faut garder l'état rejoué de chaque session en mémoire et l'appliquer incrémentalement. Plus complexe et fragile.
3. **Hooks Copilot** via un plugin du marketplace — précis, mais exige un plugin en plus de Nexkit, les hooks VS Code
   sont en préversion et leur visibilité sur le chargement d'un skill n'est pas confirmée.

**Choix : l'approche 1, déclenchée par un watcher de fichiers** (et non par un balayage périodique), avec **au plus
une mise à jour par seconde**. L'approche 2 reste une évolution possible si la relecture complète pose un problème de
performance mesuré.

## 6. Conception

### 6.1 Vue d'ensemble

```mermaid
flowchart LR
  W["Watchers VS Code<br/>(createFileSystemWatcher)"] --> D["File des fichiers modifiés"]
  D --> T["Régulateur<br/>≤ 1 passe / s"]
  T --> P["Relecture complète<br/>parseCopilotEvents / parseVSCodeChat"]
  P --> X["Diff par id d'entrée<br/>(nouvelles / mises à jour)"]
  X --> M["Message webview<br/>skillsLiveUpdate"]
  M --> V["Section « En direct »<br/>+ filtre par session"]
```

Nouveau service côté extension, `SkillsLiveService` (dans `src/features/skills-usage/`), enregistré dans le
`serviceContainer` à côté de `SkillsUsageService`. Il **ne remplace pas** l'historique.

### 6.2 Watchers

- Utiliser `vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(racine), motif))`,
  comme le fait déjà `marketplaceService.ts` pour des fichiers hors de l'espace de travail.
- Motifs (un watcher par racine) :
  - `<copilotHome>/session-state` → `*/events.jsonl` ;
  - `<User ou profil>/workspaceStorage` → `*/chatSessions/*.{jsonl,json}` ;
  - `<User ou profil>/globalStorage/emptyWindowChatSessions` → `*.{jsonl,json}`.
- `onDidCreate` et `onDidChange` ajoutent le chemin à la file des fichiers modifiés ; `onDidDelete` retire la session.
- Les watchers sont créés **seulement quand la section « En direct » est visible** (ou l'onglet ouvert) et libérés
  sinon, pour ne rien coûter quand personne ne regarde. _Choix de conception._
- Les racines sont recalculées si les paramètres de racines personnalisées changent.

### 6.3 Régulation : au plus une mise à jour par seconde

- Les événements du watcher alimentent un ensemble de chemins modifiés (dédoublonné).
- Un **régulateur global** lance au plus **une passe par seconde** : la première modification après une période
  calme déclenche une passe immédiate ; les modifications reçues pendant la seconde suivante sont regroupées dans une
  seule passe à la fin de cette seconde.
- Une passe relit chaque fichier modifié, calcule le diff, puis envoie **un seul** message à la webview. La webview
  reçoit donc au plus un message par seconde.
- Une passe ne démarre pas tant que la précédente n'est pas finie ; ce qui arrive entre-temps attend la passe
  suivante.

### 6.4 Sessions actives et chargement initial

- **Session active** : fichier modifié dans les 30 dernières minutes. _Choix de conception._
- À l'ouverture de la section, une découverte unique (réutiliser le code de découverte de `SkillsUsageService`) liste
  les sessions actives et les relit : le fil montre tout de suite les skills déjà chargés dans ces sessions.
- Ensuite, seuls les watchers déclenchent des relectures. Un fichier inconnu signalé par `onDidCreate` ou
  `onDidChange` devient une session suivie.
- Une session qui dépasse 30 minutes d'inactivité n'est plus relue, mais ses entrées restent dans le fil et dans le
  filtre jusqu'au rechargement de la fenêtre.

### 6.5 Diff et contrat d'événement

- Le service garde, par fichier, l'ensemble des `SkillUsage.id` déjà émis et leur dernier état.
- Après relecture : un id inconnu → **nouvelle entrée** ; un id connu dont `status`, `invocation` ou `durationMs` a
  changé → **mise à jour** (ex. un chargement passe de « en cours » à « échec »).
- Message vers la webview : `{ command: "skillsLiveUpdate", added: SkillUsage[], updated: SkillUsage[], sessions: LiveSession[] }`.
- `LiveSession` : `id`, `source` (`cli` | `vscode`), `folder`/`project` (dernier segment affiché), `title?`,
  `lastActivity`, `active`.
- Le titre de session vient des métadonnées si elles existent (titre de conversation VS Code, résumé de session CLI).
  Ces titres sont souvent tirés du prompt : c'est **accepté**, parce qu'ils servent à reconnaître ses propres sessions
  dans le filtre et ne quittent jamais la machine. Le titre est tronqué à 80 caractères, affiché seulement dans la
  webview, **jamais loggé ni envoyé en télémétrie**, et n'est **pas** ajouté au `SkillUsage` partagé avec
  l'historique. Sans titre : outil + dossier + heure de début. _Choix de conception._

### 6.6 Analyse VS Code : détecter explicite et implicite

Modifier `parseVSCodeChat` (l'historique en profite aussi) :

1. **Explicite** : pour chaque requête, chaque variable `kind: "promptFile"` dont `value.path` se termine par
   `/SKILL.md` produit une entrée `invocation: "explicit"`, `evidence: "skill attachment"` (nouvelle valeur de
   l'union `evidence`), `timestamp = request.timestamp`, nom = dossier parent. Id stable :
   `skill-attach:<sessionId>:<requestId>:<nom>`.
2. **Implicite** : chaque partie de réponse `copilot_readFile` **ou** `skill` dont un `invocationMessage.uris[*]`
   a `query === "vscodeLinkType=skill"` et un chemin `.../<nom>/SKILL.md` est une trace de chargement implicite
   (`evidence: "skill read"`, nouvelle valeur, ou `"skill tool"`).
3. **Un chargement = un couple (requête, skill)** : toutes les traces d'un même skill dans une même requête
   (pièce jointe, outil `skill`, plusieurs lectures par plages de lignes, relecture plus tard dans le tour) forment
   **une seule entrée**, d'id `skill:<sessionId>:<requestId>:<nom>`. Fusion :
   - `invocation` : explicite si la requête porte la pièce jointe de ce skill, sinon implicite ;
   - `evidence` : la pièce jointe si elle existe, sinon la première trace ;
   - `timestamp` : la plus ancienne trace ; `durationMs` : du premier début à la dernière fin mesurée ;
   - `status` : `failed` si au moins une trace a échoué et aucune n'a réussi, `succeeded` si une a réussi, sinon
     `unknown`.

   Une trace d'un **autre** skill dans la même requête donne sa propre entrée. Cette règle s'applique aussi à
   l'historique : ses compteurs comptent alors des chargements par requête, non des appels d'outils (plus fidèle).
   _Choix de conception._

4. Les lectures de fichiers sans le marqueur `vscodeLinkType=skill` restent ignorées (lecture ordinaire).

Mettre à jour les puces « Coverage and interpretation » de l'historique et `docs/skills-monitoring.md` en
conséquence.

### 6.7 Interface

Dans l'onglet « Skills usage », un sélecteur **En direct | Historique** en haut ; « En direct » est la vue par défaut.
L'historique existant est inchangé. _Choix de conception._

```text
Skills usage            [ En direct | Historique ]
Session : [ Toutes les sessions actives ▾ ]
14:32:05  writing-plans   implicite  CLI     · nexus-plugin-marketplace
14:31:40  brainstorming   explicite  VS Code · nexkit
14:30:12  tdd             implicite  CLI     · ✕ introuvable
```

- Ordre : le plus récent en haut. Fil borné à 500 entrées en mémoire (les plus anciennes sont retirées).
- Le filtre liste « Toutes les sessions actives » puis chaque session connue (actives d'abord), avec son libellé.
  Le choix du filtre est conservé dans l'état persistant de la webview (`useWebviewPersistentState`).
- Badge **explicite / implicite** bien visible ; échec marqué en rouge (« ✕ échec »), sans message d'erreur.
- État vide : « Aucun skill chargé dans les sessions actives des 30 dernières minutes. »
- Noms échappés (Preact le fait par défaut ; ne pas utiliser `dangerouslySetInnerHTML`).

### 6.8 Confidentialité

- `SkillUsage` ne contient ni texte de prompt, ni contenu de skill, ni arguments complets, ni message d'erreur.
- Seule exception : `LiveSession.title` (6.5), affiché localement, jamais loggé.
- Test dédié : un fixture contenant un texte sentinelle dans le prompt, les arguments, le résultat et le message
  d'erreur ; aucun log et aucun `SkillUsage` ne le contient. Seul `sessions[].title` peut le contenir.

## 7. Tests et vérification

Tests unitaires (Mocha + Sinon, fixtures anonymisés reproduisant les formes réelles de la section 4) :

- `parseVSCodeChat` : pièce jointe `/skill` → explicite ; lecture marquée → implicite ; outil `skill` → implicite ;
  fusion pièce jointe + lecture du même skill dans une requête ; plusieurs lectures du même skill sans pièce jointe →
  une seule entrée implicite ; outil `skill` + lecture du même skill → une entrée ; lecture d'un autre skill reste
  une entrée distincte ; lecture non marquée ignorée.
- Régulateur (horloge simulée Sinon) : rafale de 50 événements en 300 ms → une passe immédiate puis une seule passe
  regroupée ; jamais plus d'une passe par seconde ; pas de passes concurrentes.
- Diff : nouvelle entrée, mise à jour de statut, aucune réémission d'une entrée inchangée.
- Sessions : active / inactive à 30 min, suppression de fichier.
- Confidentialité (6.8).

Vérification manuelle dans l'Extension Development Host :

1. VS Code : taper `/<un skill>` → une ligne **explicite** apparaît en moins de 2 s, sans doublon.
2. VS Code : prompt qui déclenche un skill sans `/` → une ligne **implicite**.
3. CLI : `/<un skill>` puis un prompt implicite → explicite puis implicite.
4. CLI : skill inexistant → ligne en échec.
5. Deux sessions en parallèle → le filtre isole chacune.
6. Conversation VS Code longue (> 5 Mio) : VS Code reste fluide pendant les mises à jour.

## 8. Première tâche : essai de délai (go / no-go)

Avant tout le reste, mesurer sur de vrais journaux **quand Copilot Chat écrit** dans `chatSessions/*.jsonl` après un
`/skill` tapé et après un chargement implicite, ainsi que pour Copilot CLI (`events.jsonl`). Seuil approuvé par le
demandeur :

- **Écriture rapide, ou au plus tard à la fin de la réponse** : on continue. Si le délai VS Code va jusqu'à la fin
  de la réponse, l'indiquer dans la vue (ex. « VS Code : affiché à la fin de chaque réponse ») et adapter la
  vérification manuelle 1 de la section 7 en conséquence.
- **Pire que la fin de la réponse** (ex. seulement à la perte de focus, à la fermeture, sur un minuteur long) :
  **s'arrêter et revenir vers le demandeur** avant de changer d'approche.

Cet essai vérifie aussi que `createFileSystemWatcher` signale ces modifications (voir section 9).

## 9. Laissé au constructeur

- Structure interne du service et découpage des fichiers, noms exacts des types et messages.
- Comment factoriser la découverte des sessions entre `SkillsUsageService` et `SkillsLiveService`.
- Vérifier sur de vrais journaux, au début du travail :
  - que `createFileSystemWatcher` signale bien les modifications de ces fichiers hors espace de travail (CLI et
    VS Code). **S'il ne le fait pas de façon fiable, revenir vers le demandeur** avant d'ajouter un balayage
    périodique : le choix du watcher est le sien.
  - la valeur de `automaticallyAdded` sur une pièce jointe `/skill` tapée ; si une pièce jointe `SKILL.md` peut être
    ajoutée automatiquement sans `/`, la traiter comme implicite.
  - d'où tirer le titre de session de chaque outil.
- Style visuel exact de la section, dans le respect des composants et du CSS existants du panneau.
