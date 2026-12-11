# Monitoring de l'utilisation des Skills par les agents

Spécification technique pour réimplémenter, dans une nouvelle application, le suivi des **skills** invoqués par des
agents de code (Copilot CLI, Copilot Chat de VS Code, ou tout agent qui journalise ses appels d'outils).

Ce document est autoportant : il décrit les formats, les algorithmes, les structures de données et les règles de
calcul. L'annexe A fait le lien avec le code de neural-grid pour qui veut consulter l'implémentation d'origine.

---

## 1. Objectif et périmètre

### Ce qui est mesuré

Pour chaque skill (identifié par son nom), par session et tous agents confondus :

| Métrique             | Définition                                                         |
| -------------------- | ------------------------------------------------------------------ |
| Invocations          | nombre d'appels commencés                                          |
| En cours             | appels commencés, pas encore terminés                              |
| Échecs               | appels terminés avec `success === false` (ex. « Skill not found ») |
| Taux d'échec         | échecs ÷ appels terminés                                           |
| Durée moyenne        | somme des durées ÷ appels terminés (durée = `ts(end) − ts(start)`) |
| Dernière utilisation | horodatage du dernier événement (start ou end)                     |
| Émetteur             | sous-agent qui a fait l'appel, sinon le modèle déclaré             |

### Ce qui n'est pas mesuré (volontairement)

- Le **contenu** des skills, les arguments complets et les résultats d'outils ne sont jamais lus ni transmis :
  seules des métadonnées circulent (nom du skill, horodatages, identifiants, succès).
- Il n'y a **aucune instrumentation de l'agent** : tout est déduit de ses journaux sur disque, en lecture seule.

### Principe clé

Il n'existe pas de pipeline dédié aux skills. Un skill est **un appel d'outil comme un autre** : l'agent appelle un
outil nommé `skill` avec l'argument `skill: "<nom>"`. Le suivi des skills est donc une **catégorie** du pipeline
générique de suivi des appels d'outils. Implémenter ce pipeline proprement donne les skills presque gratuitement, et
permet d'ajouter plus tard les autres catégories (commandes, éditions, MCP, sous-agents…).

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Disque["Disque (lecture seule)"]
    A1["~/.copilot/session-state/<id>/events.jsonl"]
    A2["VS Code User/workspaceStorage/*/chatSessions/*.jsonl"]
  end
  subgraph Collecteur["Processus privilégié (Node)"]
    B["Découverte des sessions<br/>(balayage 2 s)"]
    C["LineTailer<br/>(lecture incrémentale, 300 ms)"]
    D["Normaliseur<br/>+ corrélation start/end"]
    E["Classifieur<br/>skill → {category, group}"]
  end
  subgraph UI["Interface"]
    F["Agrégateur par session<br/>ToolStat 'skill:<nom>'"]
    G["Vues : tableau, compteur,<br/>graphe, flux"]
  end
  A1 --> B
  A2 --> B
  B --> C --> D --> E
  E -- "lots de 400 événements" --> F --> G
```

| Couche            | Responsabilité                                                            | Doit tourner où                           |
| ----------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| Découverte        | trouver les journaux de session et décider lesquels suivre                | processus avec accès disque               |
| Collecteur (tail) | lire uniquement les lignes ajoutées depuis la dernière lecture            | idem                                      |
| Normaliseur       | transformer un événement brut, propre à chaque agent, en événement commun | idem                                      |
| Classifieur       | décider qu'un appel est un skill et en extraire le nom                    | idem                                      |
| Transport         | pousser des lots d'événements vers l'UI                                   | IPC, WebSocket, SSE…                      |
| Agrégation        | tenir les compteurs par session et par skill                              | côté UI (ou serveur si plusieurs clients) |
| Présentation      | tableaux, graphiques                                                      | UI                                        |

Pourquoi cette séparation : les sources sont hétérogènes (chaque agent a son format), mais tout ce qui suit le
normaliseur ne connaît qu'**un seul contrat d'événement** (section 7). Ajouter une nouvelle source = écrire un
nouveau normaliseur, rien d'autre.

---

## 3. Sources de données

### 3.1 Copilot CLI

- Racine : `$COPILOT_HOME` ou, à défaut, `~/.copilot`.
- Une session = un dossier `session-state/<sessionId>/` contenant `events.jsonl` (un objet JSON par ligne, en ajout
  seulement).
- Fichier optionnel `inuse.<pid>.lock` dans ce dossier : présent tant que le CLI est ouvert.
- `mcp-config.json` à la racine : sert seulement à reconnaître les serveurs MCP (hors périmètre skills).

Forme d'un appel de skill (format réel observé, champs non utilisés omis) :

```json
{
  "type": "tool.execution_start",
  "data": {
    "toolCallId": "toolu_0179…",
    "toolName": "skill",
    "arguments": { "skill": "writing-plans" },
    "turnId": "40",
    "model": "claude-sonnet-5.5"
  },
  "timestamp": "2026-10-19T19:33:04.972Z",
  "agentId": "…"
}
```

```json
{
  "type": "tool.execution_complete",
  "data": {
    "toolCallId": "toolu_0179…",
    "model": "claude-sonnet-5.5",
    "success": false,
    "error": { "message": "Skill not found: writing-plans", "code": "failure" }
  },
  "timestamp": "2026-10-19T19:33:04.990Z"
}
```

Champs utilisés :

| Champ                                                  | Usage                                              |
| ------------------------------------------------------ | -------------------------------------------------- |
| `type`                                                 | `tool.execution_start` / `tool.execution_complete` |
| `data.toolCallId`                                      | clé de corrélation start ↔ end                     |
| `data.toolName`                                        | `skill` (comparaison insensible à la casse)        |
| `data.arguments.skill` (repli : `data.arguments.name`) | nom du skill                                       |
| `data.model`                                           | modèle émetteur (sur le start)                     |
| `data.success`                                         | `false` = échec ; absent ou `true` = succès        |
| `timestamp`                                            | ISO 8601 ; à défaut, `Date.now()`                  |
| `agentId` (racine)                                     | présent si l'appel vient d'un sous-agent           |

Pour nommer les sous-agents, lire aussi `subagent.started` / `subagent.completed` / `subagent.failed`
(`agentId` à la racine ou `data.toolCallId`, nom dans `data.agentDisplayName` ou `data.agentName`).

> `data.error.message` est disponible sur les échecs mais n'est **pas** exploité aujourd'hui. Si vous l'affichez,
> tronquez-le et considérez qu'il peut contenir des données de l'utilisateur.

### 3.2 Copilot Chat de VS Code

- Dossiers `User` : `%APPDATA%\Code\User` (Windows), `~/Library/Application Support/Code/User` (macOS),
  `$XDG_CONFIG_HOME/Code/User` ou `~/.config/Code/User` (Linux) ; idem avec `Code - Insiders`.
- Journaux : `User/workspaceStorage/<hash>/chatSessions/*.jsonl` et
  `User/globalStorage/emptyWindowChatSessions/*.jsonl`. Dossier ouvert : `workspaceStorage/<hash>/workspace.json`.
- Identifiant de session : `vsc:<nom du fichier sans .jsonl>` (préfixe pour éviter les collisions avec le CLI).
- Format : **journal de mutations** d'un objet de session :
  - `{kind:0, v}` = instantané complet (`v.requests[]`) ;
  - `{kind:1, k:[…chemin], v}` = affectation à un chemin ;
  - `{kind:2, k:["requests"], v:[…]}` = ajout de requêtes ;
  - `{kind:2, k:[…], i, v?}` = le tableau est coupé à l'index `i`, puis `v` (s'il existe) est ajouté.
- Les appels d'outils sont les parties `response[]` de `kind` `toolInvocationSerialized` ou `toolInvocation`
  (`toolCallId`, `toolId`, `source`, `startedAt`, `completedAt`, `isComplete`, `isConfirmed`, `resultDetails.isError`).
- `success = !(isConfirmed?.type === 0) && resultDetails?.isError !== true`.
- Quand la requête se termine (`modelState.value > 0` ou `result`), tout appel resté ouvert est fermé en échec.
- **Écriture par lots** (mesuré le 2026-12-11) : Copilot Chat n'écrit pas ce journal à chaque changement. Une
  requête peut n'apparaître sur disque que 30 s ou plus après la fin de sa réponse. Copilot CLI, lui, écrit chaque
  événement dans `events.jsonl` en moins de 200 ms.

**Skills dans Nexkit** (`src/features/skills-usage/parsers.ts`, vérifié sur des journaux réels) :

- **Explicite** : un `/skill` tapé ajoute à la requête une variable `variableData.variables[]` de `kind: "promptFile"`
  dont `value.path` se termine par `/SKILL.md`, et une partie `message.parts[]` de `kind: "prompt"`. Le champ
  `automaticallyAdded` vaut `true` même pour un `/skill` tapé : il ne distingue rien. Une pièce jointe `SKILL.md`
  sans partie `prompt` est classée implicite.
- **Implicite** : une partie de réponse `copilot_readFile` ou `skill` dont une URI de `invocationMessage.uris` a
  `query === "vscodeLinkType=skill"`. Une lecture sans ce marqueur reste une lecture ordinaire.
- Nom du skill : dossier parent de `SKILL.md`.
- **Un chargement = un couple (requête, skill)** : pièce jointe, outil `skill` et lectures du même skill dans une
  même requête forment une seule entrée (`skill:<session>:<requête>:<nom>`). Un outil `skill` sans lien marqué
  garde sa propre entrée (`skill-tool:<session>:<appel>`, nom inconnu).

### 3.3 Adapter à un autre agent

Le classifieur ne dépend que de `(toolName, arguments)`. Pour une nouvelle source, il suffit de produire, pour chaque
appel, un start et un end portant le même `callId`. Exemple d'adaptation (non testée dans neural-grid) : les
transcripts de Claude Code contiennent des blocs `tool_use` `{name: "Skill", input: {skill: "…"}, id}` et des
`tool_result` `{tool_use_id, is_error}` ; la règle `/^skill$/i` les reconnaît telle quelle.

---

## 4. Découverte et suivi des sessions

Boucle de **balayage toutes les 2 s** :

1. Lister les journaux candidats (CLI + VS Code) avec leur date de modification (`mtime`) et leur taille.
2. Calculer l'état de chaque session :
   - `hidden` (choix utilisateur) : jamais suivie ;
   - `pinned` (choix utilisateur) : toujours suivie, quel que soit son âge ;
   - `auto` : si la découverte automatique est active, fait partie des **N plus récentes** (défaut 5, borné 1–50)
     dont `mtime` date de moins de la **fenêtre de rétention** (défaut 60 min, bornée 1 min–7 jours) ; les masquées
     ne comptent pas dans le quota ;
   - `off` : sinon.
3. Créer un état de suivi pour chaque session `pinned`/`auto` nouvelle ; **supprimer** celles qui ne le sont plus.
4. Calculer l'activité :
   - `active` = dernière activité < 10 min, **ou** verrou `inuse.*.lock` présent et dernière activité < 30 min ;
   - `dormant` = dernière activité ≥ 10 min.
5. Publier la liste des sessions vers l'UI **seulement si elle a changé** (comparaison du JSON sérialisé).

Tri stable : `mtime` décroissant, puis identifiant.

---

## 5. Lecture incrémentale (tail)

Une boucle de **polling toutes les 300 ms** lit chaque journal suivi. Un `fs.watch` est déconseillé : peu fiable sur
Windows et sur les disques réseau ; le polling sur `stat().size` est simple et robuste.

```ts
import { promises as fs } from "node:fs";

export class LineTailer {
  private offset = 0;
  private rest = "";
  private busy = false;

  constructor(private readonly file: string) {}

  /** Nouvelles lignes complètes depuis le dernier appel. */
  async read(): Promise<string[]> {
    if (this.busy) return []; // pas de lectures concurrentes du même fichier
    this.busy = true;
    try {
      let stat;
      try {
        stat = await fs.stat(this.file);
      } catch {
        return [];
      }
      if (stat.size < this.offset) {
        // fichier tronqué ou remplacé : on repart du début
        this.offset = 0;
        this.rest = "";
      }
      if (stat.size === this.offset) return [];
      const fh = await fs.open(this.file, "r");
      try {
        const len = stat.size - this.offset;
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, this.offset);
        this.offset += bytesRead;
        return this.feed(buf.subarray(0, bytesRead).toString("utf8"));
      } finally {
        await fh.close();
      }
    } finally {
      this.busy = false;
    }
  }

  /** Découpe en lignes ; garde la dernière ligne incomplète pour le prochain appel. */
  feed(chunk: string): string[] {
    const lines = (this.rest + chunk).split(/\r?\n/);
    this.rest = lines.pop() ?? "";
    return lines.filter((l) => l.trim().length > 0);
  }
}
```

Points importants :

- **Rejeu** : un nouveau tailer part de l'offset 0, donc tout l'historique de la session est relu à la première
  lecture. C'est voulu : les compteurs sont recalculés à partir du journal, aucune persistance n'est nécessaire.
- Le fichier est ouvert puis refermé à chaque lecture : on ne bloque jamais l'agent qui écrit.
- Les lignes JSON invalides sont ignorées sans erreur (`try { JSON.parse } catch { continue }`).
- Un caractère UTF-8 multi-octets coupé en fin de bloc peut être mal décodé. Pour un code plus strict, utilisez un
  `StringDecoder` de `node:string_decoder` au lieu de `toString('utf8')`.

---

## 6. Normalisation et classification

### 6.1 Classifieur

La règle skill est évaluée **en premier**, avant les règles des autres catégories (commande, édition, MCP…), pour
qu'un outil `skill` ne soit jamais pris pour un outil MCP ou système.

```ts
export type Category = "command" | "edit" | "read" | "skill" | "mcp" | "subagent" | "web" | "system";

export interface Classified {
  category: Category;
  /** nœud cible : ici le nom du skill */
  group: string;
  /** libellé lisible : ici aussi le nom du skill */
  label: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export function classifyTool(toolName: string, args: unknown): Classified {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const name = toolName || "unknown";

  if (/^skill$/i.test(name)) {
    const skill = str(a.skill) ?? str(a.name) ?? "skill";
    return { category: "skill", group: skill, label: skill };
  }

  // … autres catégories (commande, édition, lecture, web, sous-agent, MCP) …
  return { category: "system", group: name.toLowerCase(), label: name };
}
```

Règles :

- Comparaison du nom d'outil **insensible à la casse** (`skill`, `Skill`).
- Nom du skill : `arguments.skill`, sinon `arguments.name`, sinon la valeur générique `"skill"`.
- Le nom est conservé **tel quel** (pas de mise en minuscules) : `dataviz` et `DataViz` seraient deux skills.
  Normalisez si votre source n'est pas cohérente.
- Seul le nom est extrait : jamais les autres arguments.

### 6.2 Normaliseur et corrélation start / end

Le normaliseur garde, par session, une table `callId → métadonnées du start`. L'événement de fin ne contient
souvent que l'identifiant et le succès : on le complète avec ce qui a été vu au start.

```ts
interface PendingInfo extends Classified {
  tool: string;
  model?: string;
}

export interface NormalizeContext {
  sessionId: string;
  pending: Map<string, PendingInfo>;
}

type Raw = { type?: string; data?: any; timestamp?: string; agentId?: string };

export function normalizeTool(raw: Raw, ctx: NormalizeContext): ToolEvent | null {
  if (!raw || typeof raw.type !== "string") return null;
  const d = raw.data ?? {};
  const ts = raw.timestamp ? Date.parse(raw.timestamp) || Date.now() : Date.now();
  const agentId = typeof raw.agentId === "string" ? raw.agentId : undefined;
  const base = { kind: "tool" as const, sessionId: ctx.sessionId, ts, agentId };

  switch (raw.type) {
    case "tool.execution_start": {
      const tool = String(d.toolName ?? "");
      const callId = String(d.toolCallId ?? "");
      const info: PendingInfo = { tool, ...classifyTool(tool, d.arguments), model: d.model ? String(d.model) : undefined };
      if (callId) ctx.pending.set(callId, info);
      return { ...base, phase: "start", callId, ...info };
    }
    case "tool.execution_complete": {
      const callId = String(d.toolCallId ?? "");
      const info = ctx.pending.get(callId);
      if (!info) return null; // fin orpheline : ignorée
      ctx.pending.delete(callId);
      return { ...base, phase: "end", callId, success: d.success !== false, ...info };
    }
    default:
      return null;
  }
}
```

Règles :

- Un `end` **sans** `start` connu est ignoré (session prise en cours de route, journal tronqué).
- `success = data.success !== false` : l'absence du champ vaut succès.
- Le contexte (`pending`) est **par session** et recréé à chaque rejeu.
- Pour les sources qui n'émettent pas de fin explicite en cas d'annulation (VS Code), fermer les appels restés
  ouverts en échec à la fin de la requête, sinon ils restent « en cours » indéfiniment.

---

## 7. Contrat d'événement

Tout ce qui suit le normaliseur ne connaît que ce contrat. Gardez-le identique entre le collecteur et l'UI (un
fichier de types partagé).

```ts
interface Base {
  sessionId: string;
  ts: number;
} // ts en millisecondes epoch

export type ToolEvent = Base & {
  kind: "tool";
  phase: "start" | "end";
  callId: string;
  /** nom brut de l'outil (ex. "skill") */
  tool: string;
  category: Category;
  /** pour un skill : son nom */
  group: string;
  label: string;
  /** présent si l'appel vient d'un sous-agent */
  agentId?: string;
  /** modèle qui a émis l'appel */
  model?: string;
  /** seulement sur phase 'end' */
  success?: boolean;
};

export type SubagentEvent = Base & {
  kind: "subagent";
  phase: "start" | "end";
  agentId: string;
  name: string;
  model?: string;
};

export type MonitorEvent = ToolEvent | SubagentEvent; /* | session | model | usage … */

export interface SessionInfo {
  id: string;
  cwd: string;
  project: string; // dernier segment de cwd
  lastActivity: number;
  active: boolean;
  dormant: boolean;
}
```

**Règle de confidentialité** (à couvrir par des tests) : aucun champ du contrat ne contient de contenu de message,
d'argument complet ou de résultat d'outil.

---

## 8. Transport

- Chaque tick de polling accumule les événements de toutes les sessions, puis les envoie **par lots de 400** pour ne
  pas saturer le canal lors d'un rejeu massif.
- Deux flux suffisent pour les skills : `events(MonitorEvent[])` et `sessions(SessionInfo[])`.
- API minimale exposée à l'UI (dans neural-grid : `contextBridge` d'Electron ; ailleurs : WebSocket, SSE…) :

```ts
interface MonitorApi {
  onEvents(cb: (events: MonitorEvent[]) => void): () => void; // retourne la fonction de désabonnement
  onSessions(cb: (sessions: SessionInfo[]) => void): () => void;
  ready(): void; // l'UI est prête : renvoyer l'état complet
}
```

- **Resynchronisation** : quand l'UI (re)charge, elle appelle `ready()`. Le collecteur recrée alors, pour chaque
  session suivie, un nouveau `LineTailer` et un nouveau contexte de normalisation, puis republie la liste des
  sessions. Le prochain tick rejoue tout l'historique. L'UI, elle, repart d'un état vide.

---

## 9. Agrégation

### 9.1 Structure

Une instance d'état par session. Les statistiques d'outils sont indexées par la clé `"<category>:<group>"`, donc
`"skill:<nom>"` pour un skill.

```ts
export interface ToolStat {
  key: string; // "skill:writing-plans"
  category: Category;
  group: string; // "writing-plans"
  count: number; // starts
  fails: number; // ends avec success === false
  done: number; // ends appariés à un start (base des durées)
  totalMs: number; // somme des durées des appels terminés
  last: number; // ts du dernier événement
  running: number; // starts non terminés
  subs: Map<string, number>; // sous-libellés → nombre (pour un skill : le nom lui-même)
}

export class SessionState {
  calls = 0;
  tools = new Map<string, ToolStat>();
  pendingCalls = new Map<string, { ts: number; key: string }>();
  agents = new Map<string, string>(); // agentId → nom
  agentCalls = new Map<string, number>(); // agentId → nombre d'appels

  apply(e: MonitorEvent) {
    if (e.kind === "subagent") {
      if (e.phase === "start") this.agents.set(e.agentId, e.name);
      return;
    }
    const key = `${e.category}:${e.group}`;
    const st = this.tools.get(key) ?? {
      key,
      category: e.category,
      group: e.group,
      count: 0,
      fails: 0,
      done: 0,
      totalMs: 0,
      last: 0,
      running: 0,
      subs: new Map(),
    };
    if (e.phase === "start") {
      this.calls++;
      st.count++;
      st.running++;
      this.pendingCalls.set(e.callId, { ts: e.ts, key });
      const sub = e.label.length > 48 ? e.label.slice(0, 47) + "…" : e.label;
      st.subs.set(sub, (st.subs.get(sub) ?? 0) + 1);
      if (st.subs.size > 60) st.subs.delete(st.subs.keys().next().value!); // borne mémoire
      if (e.agentId) this.agentCalls.set(e.agentId, (this.agentCalls.get(e.agentId) ?? 0) + 1);
    } else {
      if (e.success === false) st.fails++;
      const p = this.pendingCalls.get(e.callId);
      if (p) {
        this.pendingCalls.delete(e.callId);
        st.running = Math.max(0, st.running - 1);
        st.done++;
        st.totalMs += Math.max(0, e.ts - p.ts);
      }
    }
    st.last = e.ts;
    this.tools.set(key, st);
  }
}
```

### 9.2 Métriques dérivées

| Métrique                   | Calcul                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Taux d'échec d'un skill    | `done ? fails / done : 0` (affiché « — » s'il n'y a aucun échec)                                                                        |
| Durée moyenne              | `done ? totalMs / done : —`                                                                                                             |
| En cours                   | `running`, **en excluant les sessions dormantes** (un appel jamais terminé dans une session abandonnée ne doit pas rester « en cours ») |
| Dernière utilisation       | `now − last`                                                                                                                            |
| Compteur global « SKILLS » | somme, sur les sessions affichées, du **nombre de skills distincts** par session (nombre d'entrées `ToolStat` de catégorie `skill`)     |

> Ambiguïté à trancher dans le nouveau projet : le compteur global de neural-grid compte des couples
> (session, skill) distincts. Un même skill utilisé dans deux sessions compte deux fois. Si vous voulez le nombre de
> skills distincts toutes sessions confondues, comptez les `group` uniques ; si vous voulez le nombre d'invocations,
> sommez `count`.

### 9.3 Vue multi-session

Pour la vue globale, fusionner les `ToolStat` de toutes les sessions **par clé** : sommer `count`, `fails`, `done`,
`totalMs` et `subs` ; prendre le maximum de `last` ; sommer `running` uniquement pour les sessions non dormantes.
Pour la vue d'une session (focus), utiliser son seul `SessionState`.

### 9.4 Cycle de vie de l'état côté UI

- Créer le `SessionState` à la première rencontre d'un `sessionId`.
- À chaque liste de sessions reçue, supprimer les états dont la session n'est plus suivie.
- Réinitialiser tout l'état lors d'un changement de source (par exemple démo ↔ réel).

Point d'entrée unique de l'UI :

```ts
api.onEvents((events) => {
  for (const e of events) {
    store.get(e.sessionId).apply(e); // agrégation
    graph.handle(e); // visualisation (optionnelle)
    log.push(e); // flux d'événements
  }
});
```

---

## 10. Présentation

Le rendu est découplé de l'agrégation : les vues relisent l'état à intervalle régulier (boucle d'affichage), elles ne
réagissent pas à chaque événement.

### 10.1 Tableau des outils (« SYNAPTIC LOAD »)

- Lignes = `ToolStat` fusionnées, triées par `count` décroissant, limitées à un nombre configurable de lignes.
- Pour un skill : icône `✦`, couleur `#ff2bd6`, étiquette `SKILL` avant le nom.
- Colonnes : barre proportionnelle (`count / max(count)`), nom, `●n` si `running > 0`, appels, taux d'échec,
  durée moyenne, temps depuis la dernière utilisation.
- Une barre empilée et une légende donnent la répartition des appels par catégorie (`SKILL n · x %`).
- Échapper systématiquement les noms (`& < > "`) avant injection HTML : un nom de skill vient d'un fichier externe.

### 10.2 Indicateurs globaux

Tuile « SKILLS » = compteur global (section 9.2), à côté des tuiles MCP, agents, taux d'échec, etc.

### 10.3 Flux d'événements

- Un start de skill produit une ligne `✦ SKILL <nom>` colorée par session.
- Un end n'est affiché **que s'il échoue** : `FAIL skill <nom>`.
- Mise à jour par lot toutes les 120 ms ; lors d'un rejeu, n'afficher que les 40 dernières lignes ; nombre maximal
  de lignes configurable (défaut 120).

### 10.4 Graphe (optionnel)

- Un nœud par couple (session, skill), titré `SKILL ▸ <nom>`, placé dans une direction fixe propre à la catégorie.
- Arête entre l'**émetteur réel** et le nœud du skill : le sous-agent (`agentId`) s'il existe — créé à la volée s'il
  n'est pas encore connu —, sinon le nœud du modèle (`model`), sinon le modèle courant de la session.
- Au start : impulsion émetteur → skill. À la fin : impulsion de retour verte (succès) ou rouge (échec).
- **Animation seulement pour les événements récents** (`now − ts < 15 s`). Les événements rejoués incrémentent
  seulement le trafic de l'arête : le rejeu d'un historique ne doit pas déclencher une avalanche d'animations.
- Chaque nœud garde un court historique (`▶ <nom>`, `✓`/`✕`) affiché au survol ou à la sélection.

---

## 11. Cas limites

| Cas                                         | Comportement attendu                                                                                                                                                              |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ligne en cours d'écriture                   | conservée dans le tampon `rest`, traitée au tick suivant                                                                                                                          |
| Ligne JSON invalide                         | ignorée                                                                                                                                                                           |
| Fichier tronqué ou remplacé                 | taille < offset → relecture depuis 0                                                                                                                                              |
| Fin sans début (`end` orphelin)             | ignorée par le normaliseur                                                                                                                                                        |
| Début sans fin (crash, annulation)          | reste `running` ; masqué dans les sessions dormantes ; fermé en échec pour VS Code                                                                                                |
| Skill introuvable                           | fin avec `success: false` → compté en échec                                                                                                                                       |
| Nom absent des arguments                    | `group = "skill"` (valeur générique)                                                                                                                                              |
| Appel d'un sous-agent pas encore annoncé    | nœud d'agent créé avec le nom générique `agent` ; dans neural-grid il n'est **pas** renommé si `subagent.started` arrive ensuite (amélioration possible : mettre à jour le titre) |
| Rejeu dans le désordre (plusieurs sessions) | les compteurs sont des sommes, donc l'ordre n'importe pas ; la durée utilise le `ts` du start apparié                                                                             |
| Session retirée du suivi                    | état supprimé côté collecteur et côté UI                                                                                                                                          |
| UI rechargée                                | `ready()` → rejeu complet, l'UI repart de zéro                                                                                                                                    |

---

## 12. Tests à reprendre

Tests unitaires purs (sans disque ni UI), par exemple avec Vitest :

```ts
import { describe, expect, it } from "vitest";

describe("classifyTool : skill", () => {
  it("extrait le nom depuis arguments.skill", () => {
    expect(classifyTool("skill", { skill: "dataviz" })).toMatchObject({ category: "skill", group: "dataviz" });
  });
  it("insensible à la casse et repli sur arguments.name", () => {
    expect(classifyTool("Skill", { name: "tdd" })).toMatchObject({ category: "skill", group: "tdd" });
  });
  it("nom générique si absent", () => {
    expect(classifyTool("skill", undefined)).toMatchObject({ category: "skill", group: "skill" });
  });
});

describe("normalizeTool", () => {
  it("apparie start et end, et propage l’échec", () => {
    const ctx = { sessionId: "s", pending: new Map() };
    const start = normalizeTool(
      { type: "tool.execution_start", data: { toolCallId: "c1", toolName: "skill", arguments: { skill: "x" } } },
      ctx
    );
    const end = normalizeTool(
      { type: "tool.execution_complete", data: { toolCallId: "c1", success: false, error: { message: "SECRET" } } },
      ctx
    );
    expect(start).toMatchObject({ phase: "start", category: "skill", group: "x" });
    expect(end).toMatchObject({ phase: "end", category: "skill", group: "x", success: false });
    expect(JSON.stringify(end)).not.toContain("SECRET");
  });
  it("ignore une fin orpheline", () => {
    const ctx = { sessionId: "s", pending: new Map() };
    expect(normalizeTool({ type: "tool.execution_complete", data: { toolCallId: "zz" } }, ctx)).toBeNull();
  });
});
```

À couvrir également :

- `LineTailer.feed` : ligne partielle conservée, lignes vides filtrées, `\r\n` accepté ; troncature (taille < offset).
- `SessionState.apply` : `count`, `running`, `done`, `totalMs`, `fails` après une séquence start/end/échec ;
  un end sans start ne modifie ni `done` ni `running`.
- Sélection des sessions : quota N, fenêtre de rétention, épinglées hors fenêtre, masquées exclues du quota.

---

## 13. Checklist d'implémentation

1. Créer le fichier de types partagé : `Category`, `ToolEvent`, `SubagentEvent`, `SessionInfo` (section 7).
2. Implémenter `classifyTool` avec la règle skill en premier (section 6.1) et ses tests.
3. Implémenter `LineTailer` (section 5) et ses tests.
4. Implémenter le normaliseur de la source visée avec la table `pending` (section 6.2) et ses tests, y compris la
   non-fuite de contenu.
5. Implémenter la découverte des sessions : chemins, balayage 2 s, sélection, actif/dormant (section 4).
6. Brancher la boucle de polling 300 ms : tail → `JSON.parse` → normaliser → accumuler → envoyer par lots de 400.
7. Exposer l'API de transport et la resynchronisation `ready()` (section 8).
8. Implémenter `SessionState` et le `Store` côté UI (section 9) et leurs tests.
9. Construire les vues : tableau, tuile SKILLS, flux ; graphe en option (section 10).
10. Vérifier avec une vraie session : invoquer un skill existant et un skill inexistant ; contrôler compteurs,
    échec, durée, état « en cours », puis recharger l'UI pour valider le rejeu.

---

## Annexe A — Correspondance avec neural-grid

| Concept                                                          | Fichier                                                                                                                                                                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Types partagés (`Category`, `NeuralEvent` « tool »)              | [shared/types.ts:3](../shared/types.ts#L3), [shared/types.ts:54](../shared/types.ts#L54)                                                                                                                                              |
| Règle skill du classifieur                                       | [electron/classify.ts:141](../electron/classify.ts#L141)                                                                                                                                                                              |
| Normaliseur Copilot CLI, corrélation start/end                   | [electron/normalize.ts:98-111](../electron/normalize.ts#L98-L111)                                                                                                                                                                     |
| Lecture incrémentale                                             | [electron/tail.ts](../electron/tail.ts)                                                                                                                                                                                               |
| Découverte, sélection, polling, lots de 400, `resend()`          | [electron/watcher.ts:45](../electron/watcher.ts#L45), [electron/watcher.ts:275](../electron/watcher.ts#L275), [electron/watcher.ts:306](../electron/watcher.ts#L306), [electron/watcher.ts:369-413](../electron/watcher.ts#L369-L413) |
| Parseur VS Code (mapping d'outils, fermeture des appels ouverts) | [electron/vscodeChat.ts:114](../electron/vscodeChat.ts#L114), [electron/vscodeChat.ts:199-263](../electron/vscodeChat.ts#L199-L263)                                                                                                   |
| Pont IPC vers l'UI                                               | [electron/preload.ts](../electron/preload.ts)                                                                                                                                                                                         |
| Point d'entrée UI (`ingest`)                                     | [src/main.ts:161](../src/main.ts#L161)                                                                                                                                                                                                |
| Agrégation `ToolStat`                                            | [src/state.ts:19](../src/state.ts#L19), [src/state.ts:181-216](../src/state.ts#L181-L216)                                                                                                                                             |
| Tableau, répartition, tuile SKILLS                               | [src/hud/hud.ts:309-382](../src/hud/hud.ts#L309-L382)                                                                                                                                                                                 |
| Flux d'événements                                                | [src/hud/log.ts:61-70](../src/hud/log.ts#L61-L70)                                                                                                                                                                                     |
| Graphe (nœud « SKILL ▸ », émetteur, animation < 15 s)            | [src/net/graph.ts:412](../src/net/graph.ts#L412), [src/net/graph.ts:540](../src/net/graph.ts#L540)                                                                                                                                    |
| Tests existants                                                  | [test/core.test.ts:35](../test/core.test.ts#L35)                                                                                                                                                                                      |

Constantes : balayage 2 s, polling 300 ms, lots de 400, dormance 10 min, verrou actif 30 min, 5 sessions et 60 min
de rétention par défaut, animation si l'événement a moins de 15 s, 60 sous-libellés au maximum par `ToolStat`.
