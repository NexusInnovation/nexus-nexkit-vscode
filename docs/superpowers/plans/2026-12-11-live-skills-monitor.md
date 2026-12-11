# Suivi en direct des skills — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** ajouter à l'onglet « Skills usage » une vue « Live » qui montre, au plus une fois par seconde, les skills
chargés (explicites ou implicites) dans les sessions Copilot CLI et Copilot Chat actives.

**Architecture :** un `SkillsLiveService` côté extension crée des watchers (`createFileSystemWatcher`) sur les
journaux, regroupe les fichiers modifiés, relit chaque fichier en entier avec les parseurs existants (au plus une
passe par seconde), calcule un diff par id d'entrée et pousse un message `skillsLiveUpdate` à la webview Preact.
`parseVSCodeChat` apprend à reconnaître les pièces jointes `/skill` et les lectures marquées, et fusionne les traces
d'un même skill dans une même requête ; l'historique en profite.

**Tech Stack :** TypeScript strict, API VS Code 1.105+, Preact, Mocha (ui `tdd`) + Sinon, pnpm.

**Spec :** [docs/superpowers/specs/2026-12-11-live-skills-monitor-design.md](../specs/2026-12-11-live-skills-monitor-design.md)

## Global Constraints

- Gestionnaire de paquets : **pnpm** uniquement (`pnpm test`, `pnpm run lint`, `pnpm run check:types`), jamais npm.
- Tests : `pnpm test` (lance `pretest` = `test-compile` + `lint`, puis toute la suite dans l'hôte VS Code). Il n'y
  a pas de filtre par test : chaque « run » ci-dessous lance la suite entière ; lire le résultat du test nommé.
- Confidentialité : `SkillUsage` ne contient ni prompt, ni contenu de skill, ni arguments, ni message d'erreur. Le
  seul texte tiré d'une conversation autorisé à sortir du parseur est le titre de session, tronqué à **80
  caractères**, jamais loggé, jamais en télémétrie, jamais dans un `SkillUsage`.
- Les logs Nexkit ne contiennent ni chemin, ni nom de fichier, ni titre : seulement des compteurs.
- Limite de lecture : **16 Mio par fichier** (`MAX_FILE_BYTES`), comme l'historique.
- Racines : `defaultSkillsRoots()` + `SettingsManager.getSkillsUsageRoots(...)`, profils et Insiders compris.
- Régulation : **au plus une passe (et un message webview) par seconde**, jamais deux passes concurrentes.
- Session active : fichier modifié dans les **30 dernières minutes**. Fil borné à **500 entrées** côté webview.
- Watchers créés seulement quand la vue « Live » est affichée ; libérés sinon.
- Langue de l'interface : anglais, comme le reste du panneau (voir décision D1).
- Webview : tout l'état dans `AppState`, messages traités seulement dans `AppStateContext.tsx`, pas de
  `dangerouslySetInnerHTML`. Settings lus seulement via `SettingsManager`. Disposables enregistrés.
- Conventions : champs privés `_nom`, types de retour explicites sur les méthodes publiques, `async/await`.

## Décisions prises en rédigeant le plan (constats sur les journaux réels, 2026-12-11)

- **D1 — Langue.** Le panneau est entièrement en anglais ; les textes de la spec (mockup, état vide) sont traduits :
  « Live | History », « All active sessions », « No skill loaded in active sessions in the last 30 minutes. »
- **D2 — `automaticallyAdded` ne distingue rien.** Les 6 pièces jointes `SKILL.md` observées (toutes issues d'un
  `/skill` tapé) ont `automaticallyAdded: true`. Le discriminant fiable est la présence, dans `request.message.parts`,
  d'une partie `kind: "prompt"` (présente dans les 6 cas, sans lire le texte du prompt). Règle : pièce jointe
  `SKILL.md` **et** partie `prompt` → explicite ; pièce jointe sans partie `prompt` → implicite (spec §9).
- **D3 — Forme de la pièce jointe.** `variable.value` est un objet URI (`{ $mid, fsPath, external, path, scheme }`) ;
  accepter aussi une chaîne `file:///…/SKILL.md` (forme utilisée par l'ancien fixture).
- **D4 — Titres.** VS Code : `state.customTitle` (présent dans 10 sessions sur 22). CLI : `name` de
  `workspace.yaml`. Heure de début : `state.creationDate` (VS Code), `timestamp` de `session.start` (CLI).
- **D5 — Outil `skill` sans skill identifiable** (pas d'URI marquée) : impossible à fusionner ; il garde une entrée
  propre d'id `skill-tool:<sessionId>:<toolCallId>` (comportement actuel conservé).
- **D6 — Contrat du message.** Ajout de `reset: boolean` (vrai au démarrage : `added` contient alors tout le fil
  connu) et `issues: string[]` (messages génériques, sans chemin) au contrat de la spec §6.5.
- **D7 — Filtre « All active sessions »** : n'affiche que les entrées des sessions actives. Choisir une session
  précise (active ou non) affiche toutes ses entrées. Un fichier supprimé n'est plus suivi et sa session passe
  inactive (ses entrées restent visibles via le filtre).
- **D8 — Visibilité.** Le panneau n'utilise pas `retainContextWhenHidden` : la webview est détruite quand elle est
  masquée. Le fournisseur appelle donc `skillsLive.stop()` sur `onDidChangeVisibility` (non visible) et
  `onDidDispose` ; la webview renvoie `skillsLiveStart` à son remontage.

## Review Focus

1. **Session VS Code copiée dans deux `workspaceStorage`** (même `sessionId`, observé localement) : une seule ligne
   par chargement, pas de doublon dans le fil. → test dans la tâche 5.
2. **Fichier en cours d'écriture** (dernière ligne JSONL tronquée) lu pendant une passe : pas d'erreur, pas de perte
   des entrées déjà émises ; la passe suivante complète. → test dans la tâche 6.
3. **Fichier de plus de 16 Mio** modifié en continu : jamais lu, signalé une seule fois dans `issues`, VS Code reste
   fluide. → test dans la tâche 6.
4. **Arrêt pendant une passe** (vue masquée alors qu'une relecture est en cours) : aucun message n'est envoyé après
   `stop()`, aucun watcher ne survit. → test dans la tâche 6.
5. **Rafale continue d'écritures** (réponse longue en streaming pendant 30 s) : une passe par seconde, pas
   d'accumulation de passes en retard. → test dans la tâche 4.

---

### Task 1 : essai de délai et de watcher (go / no-go)

Aucun code livré. Mesure exigée par la spec §8 avant tout le reste ; **elle demande une action humaine** (taper un
prompt dans Copilot Chat et dans Copilot CLI).

**Files :**

- Create (non versionné) : `<workspace du plan>/probe-latency.js` (dans `.superpowers/sdd/…`, git-ignoré)
- Create : `test/suite/skillsLiveWatcher.test.ts`

**Interfaces :**

- Produces : la décision go / no-go dans le ledger, et la valeur `vscodeDelay` : `"live"` (écriture pendant la
  réponse) ou `"end-of-response"` (écriture seulement à la fin). La tâche 7 l'utilise.

- [ ] **Step 1 : écrire le test qui vérifie `createFileSystemWatcher` hors de l'espace de travail**

```ts
suite("Integration: file watcher outside the workspace", () => {
  test("reports creation and append of a jsonl file under an absolute RelativePattern base", async () => {
    // base = fs.mkdtemp(os.tmpdir() + "/nexkit-watch-"), pattern "*/events.jsonl"
    // créer <base>/s/events.jsonl puis y ajouter une ligne
    // attendre (≤ 5 s chacun) un onDidCreate puis un onDidChange dont uri.fsPath === le fichier
  });
});
```

- [ ] **Step 2 : lancer** — Run : `pnpm test` — Expected : le test passe (il vérifie la plateforme, pas notre code).
  S'il échoue de façon répétée : **arrêter et revenir vers le demandeur** (spec §9).

- [ ] **Step 3 : écrire la sonde** `probe-latency.js` (Node, lecture seule, n'affiche aucun texte de conversation) :
  `fs.watch` récursif sur `%APPDATA%/Code/User/workspaceStorage` et sur `~/.copilot/session-state`. À chaque
  modification d'un `chatSessions/*.jsonl` : rejouer le journal (même algorithme que `replayChat`) et afficher
  l'heure, `Date.now() - dernièreRequête.timestamp`, le nombre de pièces jointes `SKILL.md` et de parties marquées
  `vscodeLinkType=skill` de la dernière requête, et `modelState`. Pour un `events.jsonl` : l'heure, le type et
  `Date.now() - timestamp` du dernier événement. S'arrêter seule après 15 minutes.

- [ ] **Step 4 : lancer la sonde en arrière-plan et demander au demandeur** de faire, dans l'ordre : (a) dans Copilot
  Chat, `/<un skill>` suivi d'une consigne courte ; (b) un prompt qui déclenche un skill sans `/` ; (c) dans Copilot
  CLI, `/<un skill>` puis un prompt implicite.

- [ ] **Step 5 : décider** selon la spec §8 et écrire dans le ledger `Task 1: GO vscodeDelay=<live|end-of-response>`
  ou `Task 1: NO-GO <constat>`.
  - Pièce jointe visible dans le fichier pendant la réponse → `live`.
  - Visible seulement à la fin de la réponse → `end-of-response` (on continue).
  - Pire (perte de focus, fermeture, minuteur long) → **NO-GO : s'arrêter et revenir vers le demandeur.**

- [ ] **Step 6 : commit**

```bash
git add test/suite/skillsLiveWatcher.test.ts
git commit -m "test(skills-usage): verify file watcher events outside the workspace"
```

---

### Task 2 : `parseVSCodeChat` — explicite, implicite, un chargement par (requête, skill)

**Files :**

- Modify : `src/features/skills-usage/models.ts` (union `evidence`)
- Modify : `src/features/skills-usage/parsers.ts` (`ParsedUsage`, `parseCopilotEvents`, `parseVSCodeChat`)
- Modify : `src/features/panel-ui/webview/components/organisms/SkillsUsageSection.tsx` (puces « Coverage and
  interpretation »)
- Modify : `docs/skills-monitoring.md`
- Test : `test/suite/skillsUsage.test.ts`

**Interfaces :**

- Produces :
  - `SkillUsage["evidence"]` = `"skill.invoked" | "skill tool" | "skill attachment" | "skill read"`.
  - `interface ParsedSession { id: string; title?: string; startedAt?: number }`
  - `interface ParsedUsage { entries: SkillUsage[]; malformed: number; session: ParsedSession }` — les deux parseurs
    remplissent `session`. `title` est brut (non tronqué) ; la tâche 5 le tronque.
  - Id d'un chargement VS Code identifié : `skill:<sessionId>:<requestId>:<nom>` (`requestId` = `request.requestId`,
    sinon `request-<index>`). Outil `skill` non identifié : `skill-tool:<sessionId>:<toolCallId>` (D5).

- [ ] **Step 1 : écrire les tests qui échouent** (fixtures dans la forme réelle : `message.parts` avec
  `{ kind: "prompt", name }`, `variableData.variables[]` avec `{ kind: "promptFile", value: { scheme: "file",
  path: "/skills/<nom>/SKILL.md" } }`, parties de réponse via le helper `skillTool()` existant)

  - `"typed /skill attachment is one explicit load"` : pièce jointe `testing` + partie `prompt` → 1 entrée,
    `invocation: "explicit"`, `evidence: "skill attachment"`, `timestamp === request.timestamp`,
    `id === "skill:chat:r1:testing"`.
  - `"SKILL.md attachment without a slash prompt part is implicit"` → `invocation: "implicit"`.
  - `"skill-marked readFile is an implicit load"` : `skillTool({ toolId: "copilot_readFile" })` → 1 entrée
    implicite, `evidence: "skill read"`, `status: "succeeded"`, `durationMs: 262`.
  - `"skill tool with a skill link is implicit"` → `invocation: "implicit"`, `evidence: "skill tool"`.
  - `"attachment and read of the same skill in one request merge"` → 1 entrée explicite, `evidence:
    "skill attachment"`, `timestamp` = la plus ancienne trace.
  - `"several reads of one skill without attachment are one implicit load"` : 3 lectures (`startedAt` 100/200/300,
    `completedAt` 150/250/400) → 1 entrée, `durationMs: 300`.
  - `"skill tool and read of the same skill merge"` → 1 entrée.
  - `"a read of another skill in the same request stays distinct"` → 2 entrées.
  - `"merged status: failed only when no trace succeeded"` : une lecture échouée + une réussie → `succeeded` ;
    deux échouées → `failed` ; une non terminée seule → `unknown`.
  - `"session metadata exposes title and start time but entries never carry the title"` : `customTitle: "T"`,
    `creationDate: 5` → `session` = `{ id: "chat", title: "T", startedAt: 5 }` ; `JSON.stringify(entries)` ne
    contient pas `"T"` (utiliser un titre sentinelle unique). CLI : `metadata.name` → `session.title`,
    `session.start.timestamp` → `session.startedAt`.
  - Adapter les tests existants que la nouvelle règle contredit :
    `"normal reads, slash text and generic prompt attachments are not invocations"` devient
    `"unmarked reads and non-skill prompt attachments are not invocations"` (lecture sans `query`, pièce jointe
    `prompt:review.prompt.md`) ; dans `"failed, denied and unfinished tools never become successful fallbacks"`,
    placer chaque outil dans sa propre requête pour garder les statuts `["failed", "failed", "unknown"]`.

- [ ] **Step 2 : lancer** — Run : `pnpm test` — Expected : les nouveaux tests échouent (entrées absentes, `evidence`
  ou `session` indéfinis) ; le reste passe.

- [ ] **Step 3 : implémenter** dans `parsers.ts`. Approche : pour chaque requête, une `Map<nom, Accumulator>` ; les
  traces (pièce jointe, outil `skill` marqué, `copilot_readFile` marqué) s'y fusionnent selon la spec §6.6 (3) ;
  l'outil `skill` non marqué suit D5. `linkedSkill()` sert pour les parties de réponse. `parseCopilotEvents` ne
  change que pour remplir `session` (`title` = `text(meta.name)`).

- [ ] **Step 4 : lancer** — Run : `pnpm test` — Expected : toute la suite passe.

- [ ] **Step 5 : mettre à jour les textes.** Puces « Coverage and interpretation » : retirer « VS Code direct
  skill-picker selections … are not counted » et « VS Code tool invocation mode is unknown » ; dire que les `/skill`
  de VS Code (pièce jointe `SKILL.md` + commande slash) sont explicites, que les lectures marquées et l'outil
  `skill` sont implicites, et que les traces d'un même skill dans une même requête comptent pour un chargement.
  Même contenu dans `docs/skills-monitoring.md`. Run : `pnpm run lint` — Expected : aucune erreur.

- [ ] **Step 6 : commit**

```bash
git add src/features/skills-usage test/suite/skillsUsage.test.ts src/features/panel-ui/webview/components/organisms/SkillsUsageSection.tsx docs/skills-monitoring.md
git commit -m "feat(skills-usage): detect explicit and implicit VS Code skill loads per request"
```

---

### Task 3 : factoriser la découverte des sessions

Refactorisation sans changement de comportement de l'historique, plus deux fonctions pour le direct.

**Files :**

- Create : `src/features/skills-usage/sessionFiles.ts`
- Modify : `src/features/skills-usage/skillsUsageService.ts` (utilise `sessionFiles.ts` ; réexporte
  `SkillsUsageRoots` et `defaultSkillsRoots` pour garder les imports existants)
- Test : `test/suite/skillsUsage.test.ts` (suite « read-only discovery »)

**Interfaces :**

- Consumes : `ParsedUsage` (tâche 2).
- Produces (dans `sessionFiles.ts`) :
  - `SkillsUsageRoots`, `defaultSkillsRoots(activeUserRoot?: string): SkillsUsageRoots` (déplacés tels quels)
  - `MAX_FILE_BYTES = 16 * 1024 * 1024`
  - `interface SessionCandidate { file: string; kind: "copilot" | "vscode"; folder?: string; project?: string; metadata?: string }`
  - `interface WatchTarget { base: string; pattern: string }`
  - `discoverSessionFiles(roots: SkillsUsageRoots, issue: (message: string) => void): Promise<{ candidates: SessionCandidate[]; watchTargets: WatchTarget[] }>`
    — mêmes limites qu'aujourd'hui (2 000 fichiers, 10 000 entrées de dossier, 20 racines par type). Cibles : une
    par `copilotHome` (`<home>/session-state`, `*/events.jsonl`), et par dossier User ou profil
    (`<user>/workspaceStorage`, `*/chatSessions/*.{jsonl,json}` ; `<user>/globalStorage/emptyWindowChatSessions`,
    `*.{jsonl,json}`).
  - `candidateFromPath(file: string, targets: WatchTarget[]): Promise<SessionCandidate | undefined>` — retrouve le
    type et, pour `workspaceStorage`, `folder`/`project` depuis `<hash>/workspace.json` ; `undefined` si le chemin
    n'est sous aucune cible ou ne correspond à aucun motif.
  - `readBounded(file: string, limit: number): Promise<string | undefined>` (déplacé)
  - `parseSessionFile(candidate: SessionCandidate, input: string, metadata?: unknown): ParsedUsage` — l'aiguillage
    CLI / VS Code et l'enveloppe `{ kind: 0, v }` des `.json`, extraits de `scan()`.

- [ ] **Step 1 : écrire les tests qui échouent**
  - `"discoverSessionFiles returns watch targets for copilot homes, profiles and empty windows"` : racines
    `{ copilotHomes: [root/copilot], userDataRoots: [data], activeUserRoot: data/User }` avec le profil
    `data/User/profiles/profile-a` → exactement **5** cibles : `root/copilot/session-state` (`*/events.jsonl`), puis
    pour `data/User` et pour `profile-a` : `workspaceStorage` (`*/chatSessions/*.{jsonl,json}`) et
    `globalStorage/emptyWindowChatSessions` (`*.{jsonl,json}`).
  - `"candidateFromPath recognises CLI, workspace and empty-window files"` : `kind` et `folder` corrects ; un
    `workspace.yaml` ou un fichier hors cible → `undefined`.
- [ ] **Step 2 : lancer** — Run : `pnpm test` — Expected : échec à la compilation (module absent).
- [ ] **Step 3 : implémenter** `sessionFiles.ts` en déplaçant le code de `scan()` ; `scan()` garde son budget de
  128 Mio et sa fusion d'entrées.
- [ ] **Step 4 : lancer** — Run : `pnpm test` — Expected : toute la suite passe, tests de découverte existants
  inchangés.
- [ ] **Step 5 : commit** — `refactor(skills-usage): extract session discovery for reuse by the live monitor`

---

### Task 4 : régulateur « au plus une passe par seconde »

**Files :**

- Create : `src/features/skills-usage/passScheduler.ts`
- Test : `test/suite/skillsLive.test.ts`

**Interfaces :**

- Produces :
  - `class PassScheduler { constructor(run: () => Promise<void>, intervalMs = 1000); request(): void; dispose(): void }`
  - Règles (spec §6.3) : `request()` après une période calme (aucune passe commencée depuis `intervalMs`) lance une
    passe tout de suite ; sinon une seule passe est planifiée à `début de la dernière passe + intervalMs` ; si une
    passe tourne encore à cette échéance, la suivante démarre à sa fin (sans jamais en lancer deux à la fois) ;
    `dispose()` annule l'échéance et ignore les `request()` suivants. Une passe qui rejette n'arrête pas le
    régulateur.

- [ ] **Step 1 : écrire les tests qui échouent** (`sinon.useFakeTimers()`, `await clock.tickAsync(...)`)
  - `"a burst of 50 requests in 300 ms gives one immediate pass and one grouped pass"` : 50 `request()` espacés de
    6 ms → 1 appel à t=0, 2 appels après `tickAsync(1000)`, toujours 2 après `tickAsync(5000)`.
  - `"never more than one pass per second under continuous requests"` : `request()` toutes les 50 ms pendant 30 s
    → au plus 31 passes, et l'écart entre deux débuts est toujours ≥ 1000 ms.
  - `"passes never overlap"` : passe de 2 500 ms (promesse résolue par le test) + requêtes pendant ce temps → nombre
    de passes en cours jamais > 1 ; la passe suivante commence à la fin de la première.
  - `"a calm request after the interval runs immediately"` et `"dispose cancels the pending pass"`.
  - `"a rejected pass does not stop later passes"`.
- [ ] **Step 2 : lancer** — Run : `pnpm test` — Expected : échec à la compilation (module absent).
- [ ] **Step 3 : implémenter** `PassScheduler` (un `setTimeout` au plus, un drapeau `_running`, un drapeau
  `_pending`, l'heure de début de la dernière passe).
- [ ] **Step 4 : lancer** — Run : `pnpm test` — Expected : tous les tests passent.
- [ ] **Step 5 : commit** — `feat(skills-usage): add one-pass-per-second scheduler for the live monitor`

---

### Task 5 : état du fil — diff par id et sessions

**Files :**

- Create : `src/features/skills-usage/liveFeed.ts`
- Test : `test/suite/skillsLive.test.ts`

**Interfaces :**

- Consumes : `ParsedUsage`, `ParsedSession` (tâche 2).
- Produces :
  - `ACTIVE_WINDOW_MS = 30 * 60 * 1000`, `TITLE_MAX_LENGTH = 80`
  - `interface LiveSession { id: string; source: "cli" | "vscode"; folder?: string; title?: string; startedAt?: number; lastActivity: number; active: boolean }`
    — `folder` = dernier segment du dossier seulement.
  - `interface LiveDelta { added: SkillUsage[]; updated: SkillUsage[] }`
  - `class LiveFeed` :
    - `applyFile(file: string, parsed: ParsedUsage, info: { source: "cli" | "vscode"; folder?: string; mtimeMs: number }): LiveDelta`
    - `removeFile(file: string): void` — D7
    - `sessions(now: number): LiveSession[]` — actives d'abord, puis `lastActivity` décroissant
    - `entries(): SkillUsage[]` — tout le fil connu (pour un `reset`)

- [ ] **Step 1 : écrire les tests qui échouent**
  - `"a new id is added, a changed status/invocation/duration is updated, an unchanged entry is not re-emitted"`.
  - `"the same session copied in two files emits each load once"` (Review Focus 1) : deux fichiers, mêmes ids →
    `added` non vide au premier, vide au second ; une seule session.
  - `"sessions are active up to 30 minutes after their last write"` : `mtimeMs = now - 30 min` → actif ;
    `now - 30 min - 1` → inactif.
  - `"a deleted file stops being tracked and its session becomes inactive while its entries remain"`.
  - `"titles are truncated to 80 characters and never copied into entries"`.
- [ ] **Step 2 : lancer** — Run : `pnpm test` — Expected : échec à la compilation (module absent).
- [ ] **Step 3 : implémenter** `LiveFeed` (une `Map<id, SkillUsage>` globale, une `Map<file, { sessionId }>`, une
  `Map<sessionId, LiveSession>` ; `lastActivity` = plus grand `mtimeMs` des fichiers de la session).
- [ ] **Step 4 : lancer** — Run : `pnpm test` — Expected : tous les tests passent.
- [ ] **Step 5 : commit** — `feat(skills-usage): track live skill loads and sessions with id-based diffs`

---

### Task 6 : `SkillsLiveService` et branchement côté extension

**Files :**

- Create : `src/features/skills-usage/skillsLiveService.ts`
- Modify : `src/core/serviceContainer.ts` (propriété `skillsLive`, instanciation, abonnement aux changements de
  `nexkit.skillsUsage` → `refreshRoots()`, disposable)
- Modify : `src/features/panel-ui/types/webviewMessages.ts`
- Modify : `src/features/panel-ui/nexkitPanelMessageHandler.ts`
- Modify : `src/features/panel-ui/nexkitPanelViewProvider.ts` (D8)
- Test : `test/suite/skillsLive.test.ts`, `test/suite/nexkitPanelMessageHandler.test.ts`

**Interfaces :**

- Consumes : `discoverSessionFiles`, `candidateFromPath`, `readBounded`, `parseSessionFile`, `MAX_FILE_BYTES`
  (tâche 3) ; `PassScheduler` (tâche 4) ; `LiveFeed`, `LiveSession`, `ACTIVE_WINDOW_MS` (tâche 5).
- Produces :
  - `interface FileWatcherLike { onDidCreate(listener: (uri: { fsPath: string }) => void): { dispose(): void }; onDidChange(...same); onDidDelete(...same); dispose(): void }`
    (compatible avec `vscode.FileSystemWatcher`)
  - `type WatcherFactory = (target: WatchTarget) => FileWatcherLike` — en production :
    `vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(target.base), target.pattern))`
  - `interface SkillsLiveUpdate { reset: boolean; added: SkillUsage[]; updated: SkillUsage[]; sessions: LiveSession[]; issues: string[] }`
  - `class SkillsLiveService` :
    `constructor(roots: () => SkillsUsageRoots, logging: { warn(message: string): void }, createWatcher: WatcherFactory, now: () => number = Date.now, intervalMs = 1000)`,
    `onDidUpdate(listener: (update: SkillsLiveUpdate) => void): { dispose(): void }`, `start(): Promise<void>`
    (idempotent ; découvre, lit les fichiers dont `mtime` ≥ `now − ACTIVE_WINDOW_MS`, crée les watchers, émet une
    mise à jour `reset: true` avec `feed.entries()`), `stop(): void` (libère watchers et régulateur, garde le fil),
    `refreshRoots(): Promise<void>` (si démarré : recrée les watchers), `dispose(): void`.
    Hôte distant : aucune lecture, aucun watcher, `issues` contient le message distant de l'historique.
  - Messages : webview → extension `{ command: "skillsLiveStart" }`, `{ command: "skillsLiveStop" }` ; extension →
    webview `{ command: "skillsLiveUpdate" } & SkillsLiveUpdate`.

- [ ] **Step 1 : écrire les tests qui échouent** (dossier temporaire comme la suite de découverte existante, fabrique
  de watchers factice qui garde les écouteurs et permet de déclencher `create/change/delete`. **Horloge réelle**
  avec `intervalMs = 200` : les fausses horloges Sinon bloquent les E/S `fs` réelles. Attendre les mises à jour
  avec une promesse résolue par `onDidUpdate`, avec délai maximal.)
  - `"start reads only sessions written in the last 30 minutes and emits one reset update"` (fixer `mtime` avec
    `fs.utimes`).
  - `"watcher changes are batched into at most one update per second"` : 20 `change` sur 2 fichiers en 300 ms →
    1 mise à jour immédiate + 1 regroupée ; chaque fichier relu au plus une fois par passe.
  - `"an unknown file reported by the watcher becomes a tracked session"`.
  - `"a truncated last line is tolerated and completed on the next pass"` (Review Focus 2).
  - `"a file over 16 MiB is never read and reported once"` (Review Focus 3 ; `issues` sans chemin).
  - `"stop during a pass sends nothing afterwards and disposes every watcher"` (Review Focus 4).
  - `"start without visible view creates no watcher"` : aucun watcher avant `start()`, aucun après `stop()`.
  - `"privacy: sentinel text never reaches entries or logs"` (spec §6.8) : sentinelle dans le texte du prompt, les
    arguments d'outil, le résultat et le message d'erreur (CLI et VS Code) → absente de `added`, `updated` et des
    `warn` ; seul `sessions[].title` peut la contenir.
  - Dans `nexkitPanelMessageHandler.test.ts` : `"live start/stop messages drive the live service and updates are
    forwarded"`.
- [ ] **Step 2 : lancer** — Run : `pnpm test` — Expected : échec à la compilation (module absent).
- [ ] **Step 3 : implémenter** le service, puis le branchement : `ServiceContainer.skillsLive`, gestionnaire de
  messages (`skillsLiveStart` → `start()`, `skillsLiveStop` → `stop()`, `onDidUpdate` → `sendToWebview`), fournisseur
  (D8). Aucun log contenant chemin ou titre ; erreurs de lecture → message générique dans `issues`.
- [ ] **Step 4 : lancer** — Run : `pnpm test` — Expected : toute la suite passe.
- [ ] **Step 5 : commit** — `feat(skills-usage): add watcher-driven live skills service`

---

### Task 7 : vue « Live » dans la webview

**Files :**

- Modify : `src/features/panel-ui/webview/types/appState.ts` (`skillsLive`), `src/features/panel-ui/webview/types/index.ts`
  (`WebviewPersistentState.skillsView?: "live" | "history"`, `skillsLiveSession?: string`)
- Create : `src/features/panel-ui/webview/utils/skillsLiveState.ts`
- Modify : `src/features/panel-ui/webview/contexts/AppStateContext.tsx`
- Create : `src/features/panel-ui/webview/hooks/useSkillsLive.ts`
- Create : `src/features/panel-ui/webview/components/organisms/SkillsLiveSection.tsx`
- Create : `src/features/panel-ui/webview/components/organisms/SkillsTab.tsx` (sélecteur Live | History)
- Modify : `src/features/panel-ui/webview/components/App.tsx` (rend `SkillsTab` au lieu de `SkillsUsageSection`)
- Modify : `src/features/panel-ui/webview/styles.css`
- Test : `test/suite/skillsLive.test.ts`

**Interfaces :**

- Consumes : `SkillsLiveUpdate`, `LiveSession` (tâches 5–6) ; `vscodeDelay` (tâche 1).
- Produces :
  - `AppState["skillsLive"] = { entries: SkillUsage[]; sessions: LiveSession[]; issues: string[] }` (initial vide)
  - `LIVE_FEED_LIMIT = 500`
  - `applySkillsLiveMessage(state: AppState, message: Extract<ExtensionMessage, { command: "skillsLiveUpdate" }>): AppState`
  - `filterLiveEntries(entries: SkillUsage[], sessions: LiveSession[], sessionId: string): SkillUsage[]` (`""` = D7)
  - `sessionLabel(session: LiveSession): string` — titre, sinon `"<CLI|VS Code> · <folder> · <HH:MM début>"`

- [ ] **Step 1 : écrire les tests qui échouent**
  - `"reset replaces the feed, newest first"`.
  - `"updates replace entries by id and additions are prepended without duplicates"`.
  - `"the feed is capped at 500 entries, dropping the oldest"`.
  - `"filtering by empty session shows only active sessions; a specific session shows all its entries"`.
  - `"session label falls back to tool, folder and start time"`.
- [ ] **Step 2 : lancer** — Run : `pnpm test` — Expected : échec à la compilation (module absent).
- [ ] **Step 3 : implémenter** l'état, le réducteur et `AppStateContext` (cas `skillsLiveUpdate` + abonnement).
- [ ] **Step 4 : lancer** — Run : `pnpm test` — Expected : tous les tests passent.
- [ ] **Step 5 : implémenter l'interface.** `useSkillsLive` envoie `skillsLiveStart` au montage et `skillsLiveStop`
  au démontage, lit et écrit le filtre via `useWebviewPersistentState`. `SkillsTab` : boutons « Live » (défaut) et
  « History », choix persistant ; « History » rend `SkillsUsageSection` inchangé. `SkillsLiveSection` : sélecteur
  « Session » (« All active sessions » puis chaque session, actives d'abord, avec `sessionLabel`), liste ordonnée
  `HH:MM:SS  <skill>  <explicit|implicit|unknown>  <CLI|VS Code> · <folder>` ; badge d'invocation visible ; échec
  en rouge « ✕ failed », sans message ; `issues` en `role="alert"` ; état vide « No skill loaded in active sessions
  in the last 30 minutes. » ; si `vscodeDelay === "end-of-response"`, ajouter la note « VS Code: shown at the end of
  each response. ». Styles avec les variables de thème VS Code déjà utilisées dans `styles.css`.
- [ ] **Step 6 : vérifier** — Run : `pnpm run package` — Expected : types, lint et bundle sans erreur.
- [ ] **Step 7 : commit** — `feat(panel-ui): add live skills view with session filter`

---

## Vérification manuelle (demandeur, après la revue finale)

Dans l'Extension Development Host (F5), spec §7 :

1. VS Code : `/<un skill>` → une ligne **explicit** en moins de 2 s (ou à la fin de la réponse si
   `vscodeDelay = end-of-response`), sans doublon.
2. VS Code : prompt qui déclenche un skill sans `/` → une ligne **implicit**.
3. CLI : `/<un skill>` puis un prompt implicite → explicit puis implicit.
4. CLI : skill inexistant → ligne « ✕ failed ».
5. Deux sessions en parallèle → le filtre isole chacune.
6. Conversation VS Code > 5 Mio : VS Code reste fluide pendant les mises à jour.
