# acp-patchbay — Architecture

How the product surface becomes a VS Code extension. Inputs: [the PRD](prd.md)
(why) and [the Features doc](features.md) (what); on any conflict, they win. This
document decides mechanisms and records the reasoning. Stack is fixed by rule: TypeScript
for all extension-host code, esbuild, npm.

---

## Vocabulary

Terms are contracts — one meaning each, held everywhere (docs, code, UI copy):

- **Orchestrator** — everything the window's work runs on that needs no VS Code,
  composed in one place, in the extension host's Node process. Single source of
  truth for sessions, capability tables, permission rules, secrets,
  configuration; it decides who answers an agent's traffic. It reaches the
  editor only through its ports.
- **Orchestrator host** — the VS Code side of the window: it builds the
  orchestrator from this editor's storage and answers its ports — the webviews
  and their actions, the editor's state and open documents, dialogs,
  notifications, the status bar, the browser. *(Decided 2026-10-15: whether a
  piece needs VS Code is the one key for which side it lives on. The webviews'
  action router still lives in the host — its arms call VS Code throughout —
  and moves by the same key, its VS Code arms becoming ports.)*
- **Agent View** — the one blended webview: agents + sessions + chat. Not three panels.
- **Known sessions** — the sessions store's index of the sessions this
  window knows, repopulated from the agent's own `session/list` every
  connect: patchbay's id for each, its agent, and the agent's own id for it
  — its `sessionId` ([session ids](store-architecture.md#sessions)). Patchbay
  persists no session index: the durable continuity row is per-session
  state, never a list source. Nothing the view shows lives here — title,
  activity stamp, liveness, the unseen mark have one home, the Agent View's
  canonical row; the store reads such a fact through a hook when it needs
  one, never a copy.
- **Decision audit** — append-only record of events that happened *in patchbay*:
  permissions granted, tools approved, routing chosen.
- **Render cache** — disposable render state, rebuilt wholesale from `session/load`
  replay. Never merged, never reconciled.
- **Declared / used** — the two capability states: claimed at `initialize` vs.
  observed firing on the wire.
- **Brokered** — routed through the permission broker.
- **MCP server** — the *record*: a configured MCP-server connection (curated or
  custom) with its credential, env and headers, routing, and the workspaces it
  is on in — a row of the
  MCP-servers store (`McpServerConfig` stored, `McpServerView` on screen). Not
  the ACP SDK's `McpServer`, which is the *wire entry* an attach composes from
  a record into a session's `mcpServers` — two different things, told apart by
  their type names. Lifecycle is two-state: on or off in a workspace (its
  scope — everything kept, nothing given there) and disconnect = full clear
  (credential + env + headers + config; the catalog entry stays). One catalog entry can be connected more than once —
  two accounts, two servers, each with a minted id and a name of its own: the
  name rides the wire as the server's name, so no two servers share one, and
  it is given once, at the add, cut to the characters agents keep — they build
  tool ids and keep "always allow" rules under it, so it never changes.
  Nothing is stored until it can work — a cancelled OAuth consent adds
  nothing.
- **Fork** — the session menu's Fork, named for the protocol method
  `session/fork`: a new session the agent seeds with another's context (§ Fork).
  Only the agent's native fork; patchbay emulates none.
- **Routing** — the user's per-agent selection of which MCP servers that agent
  receives.

## Core principle

**ACP answers where the agent lives** — sessions, prompts, permissions, file
operations, terminal. **MCP answers what the agent reaches** — tools, resources,
context. Everything ACP doesn't model (live editor state, the user's MCP servers)
reaches the agent through `mcpServers` on `session/new` — chiefly a **local MCP
server the orchestrator owns**. This is the generic version of the pattern vendor extensions build
privately — it works for any ACP agent by construction, with zero per-vendor code.

## Architecture

```mermaid
flowchart TD
    AV["Agent View webview<br/><small>render only</small>"]
    SET["Settings webview<br/><small>render only</small>"]

    subgraph ORCH["Orchestrator — Node, extension host<br/><small>single source of truth</small>"]
        STATE["State & stores<br/><small>capability tables,<br/>decision audit, config</small>"]
        POOL["ACP client pool<br/><small>stdio JSON-RPC per agent process</small>"]
        BROKER["Permission broker<br/><small>one rule set, one surface</small>"]
        MCP["Local MCP server<br/><small>editor state, adapters</small>"]
    end

    AGENTS["ACP agent processes"]
    WORLD["Editor state · GitHub · custom MCP servers"]

    AV -- actions --> ORCH
    SET -- actions --> ORCH
    ORCH -- "snapshots + patches" --> AV
    ORCH -- "snapshots + patches" --> SET
    POOL <--> AGENTS
    MCP <--> WORLD
```

Data flows one way: webviews send **actions**; the orchestrator sends **snapshots and
patches**. No business logic, persistence, or protocol handling in webview code —
every webview must rehydrate losslessly whenever its page loads. Settings is
disposed when hidden; the agent surfaces are kept alive while hidden, for the
turn-end chime (§ Environment), but a page still loads again on a Hide view, a
reload or a close.

## UI layer

Two webviews, a diagram page, and one near-empty native settings page:

1. **Agent View** — the single blend (the Features doc). Its layout is the owed
   design deliverable; what architecture fixes now is its information boundary: it knows
   only its current snapshot + patch stream, and can only emit actions. Anything the
   layout wants to show must arrive through that pipe — which is the whole
   rehydration guarantee. A page keeps nothing outside it, the editor's
   webview state included. An agent view opened in the editor area is an
   editor over a resource that says what it is —
   `patchbay:/session/<agent>/<the agent's id for it>/<title>`, or
   `patchbay:/view/<title>` for the whole view — written by its host. The
   editor keeps the resource with the tab across a restart and lists it
   before the tab's page has loaded: the editor restores a background tab
   unloaded, so the resource is the only way to know which session it is,
   and a tab already open is brought forward in its own group, never opened
   a second time. The title is a label only, shown until the page loads;
   identity is what comes before it, and the host looks the session up
   afresh in what the agents list. A session the agent gives a new id
   opens again under it, in its place. The tab the user is in is read from
   the same list: the host follows the editor's active tab, which names its
   session the moment the user goes to it, loaded or not. A panel hears of
   its own focus only once its page is wired up — late, or, for a tab gone
   to while it loads, never — so the list layout's session in front stayed
   on the session left behind *(decided 2026-12-15, #212)*. *(Decided 2026-12-11, #203,
   superseding 2026-11-19's tab memo, #133: the memo rode the page's
   webview state, which the editor hands back only when the tab loads, so
   a click on a session whose tab came back unloaded opened a second tab.
   The editor already records which tabs are open and where; the resource
   is that record's own key, not a second record.)* Tabs a 1.4 window kept
   as webview panels were opened again as the tab each was by 1.4.1 alone,
   once, when the editor returned them; from 1.4.2 such a tab opens blank
   and closes like any.
2. **Settings** — agents and launch config, capability matrix, MCP servers,
   routing, permission rules. Structured data, low frequency, same render-only
   contract.
3. **Diagram** — a chat's diagram opened in the editor area, where it has room:
   the rendered SVG fitted to the window, under the shared pan and zoom in
   the page's own range (a fifth to ten times, about the pointer,
   double-click to the start — chat zooms in even steps), on a channel of
   its own that holds the SVG and takes no action back. Built and opened like
   every other page — the shared component layer, the theme bridge, the one
   panel factory and its CSP, no inline script.
4. **VS Code native settings** — flat scalars only, deliberately near-empty.
   Never credentials: `settings.json` syncs.

Native surfaces — the status bar item (active session, connection health, usage),
the waiting-on-you and agent-update notifications, the Agent View's badge, and
command palette entries — are direct orchestrator consumers: same state, no webview in the path.

> Agents, sessions, and chat are one surface (the Features doc). Settings remains
> its own webview because it is genuinely a different activity, not because panels
> are cheap.

How every webview is *built* — one shared component layer (shadcn/Radix on
React, Codicons, a single VS Code-theme bridge) and the chat transcript
rendering pipeline (Streamdown markdown, the ordered block model, tool-call
cards) — is decided in
[the UI Architecture doc](ui/ui-architecture.md); the split
above is about state and lifecycle, never visual identity.

### Snapshot + patch protocol

One protocol, one shared TypeScript module (`src/shared/protocol.ts`) both sides
import. No diffing library, no CRDT, no partial hydration:

- **Actions** (webview → orchestrator): a discriminated union — `sendPrompt`, `stopTurn`,
  `switchSession`, `resolvePermission`, `connectAgent`, … Fire-and-forget; results come
  back as state, never as replies.
- **Snapshot** (orchestrator → webview): the complete view model for that webview,
  tagged with a monotonic revision. Sent on mount and whenever the webview asks.
- **Patch** (orchestrator → webview): `{ rev, events[] }` — semantically named events
  (`agentUpserted`, `permissionRequested`, `permissionResolved`, …) applied by pure
  reducers in the webview. A webview that sees a revision gap discards its state and
  requests a fresh snapshot. Recovery is always "resnapshot," never "repair."
- **Coalescing**: the orchestrator buffers high-frequency `session/update` streaming
  chunks and flushes one patch per short fixed interval (~30 ms) or turn boundary,
  concatenating text chunks per message. One knob, no adaptive machinery.

One mechanism sized to the actual problem: webviews die and must resurrect
cheaply.

### When work fails

A view's action comes in by one door (`action-door.ts`), and the door holds the
one answer to its failure, thrown or rejected: it goes to the log and, unless it
is the user's own cancellation, is said where the user is — what didn't happen,
and the reason. Each action names its words in one table, so a new kind doesn't
build until it does; a kind answers null when its own surface already states the
failure (a crash on the agent's row, an MCP add's card, the chat pane), or when
the user didn't ask for it as such (a keystroke's save).

**A failure can be reported from where it is shown** *(decided 2026-11-19,
#111 — patchbay collects nothing, so a failure reaches us only if its user
writes it up, and the one whose agent never connected is the least likely to)*.
Every surface that shows a failure names itself in one table
(`shared/failure-report.ts`: where a report says it was shown, and whose words
its text is — patchbay's, the agent's, an MCP server's) and carries one control,
which hands the host what the surface said and what it concerns. The host
builds the report (`failure-report.ts`): that text, cleaned — secrets masked by
the wire log's redaction set, the workspace's folders, the temp folder and the
home folder replaced, a home folder of any machine losing its user's name
(`scrub-paths.ts`) — beside what is read as the report is made: patchbay's
version, the agent's, the editor's, the system, the kind of host. A report
carries no destination. Where it goes is an adapter, today one: the
repository's bug form on GitHub, opened filled in through the one door a page
opens by, for the user to review and send. A filled-in form carries the report
in its link, so the text reaches GitHub when the page opens — on the user's
click of Report, never before — and a link has a length: a long report gives up
its output first, each cut saying so, the whole of it in the log. An agent's own
error is reportable like any other, by decision: the report says whose words it
is, so one filed against patchbay in error can be answered as the agent's.

Work nothing waits on answers for its failure where it starts, in the extension
host's own process: no handler there could catch it for us, since other extensions
share that process and VS Code only writes a dropped rejection to its own log. Lint
holds this — `void` is no answer in the extension host. A webview's dropped
rejection reaches its error collector, so `void` stays an answer there.

A failure costs what failed. A malformed stored record reads as absent and is
logged by its id; a line an agent or a subprocess wrote that can't be read is
dropped; a store's rewrite at open that fails is left for the next open
([the stores architecture](store-architecture.md)). A page waiting on work ends when that work ends, however it ends: the import's outcome names what
stopped it, and the Data page's secrets row says it can't be read.

## State

The agent owns the conversation (features §1): patchbay persists no session
index and no transcript — the known sessions are repopulated from the agent's
own `session/list` every connect. Agents without `session/list` show only the
sessions open now; nothing of theirs survives a reload (deliberate scope
decision), and the Sessions drawer names each such agent so the gap is never
unexplained. Everything else patchbay holds — the stores, where each fact's
truth is, the queue and gates that order work on them, and where every saved
fact lives — is [the stores architecture](store-architecture.md).

## Environment

Patchbay runs in VS Code and its forks, locally and in remote windows. The
platform was never misread — `process.platform` was right at every
host-shaped bug (#85, #93, #94, #97, #108, #115, #116); what failed was a
part not knowing what the platform meant for it. So the environment is no
store: its facts are read where they are needed, and each consequence has
one home.

**Boundaries.** VS Code runs as three parts, and patchbay's code runs in two
of them:

| Part | Runs as | Machine | Patchbay's code |
|---|---|---|---|
| VS Code host | Node: windows, native dialogs, file system, terminals, tasks | in a remote window, both: dialogs and the window on the user's machine, the file system, terminals and tasks in VS Code Server | none — reached only through the `vscode` API, which picks the machine that serves each call |
| Editor UI | the renderer | always the user's | the webviews |
| Extension host | Node | always the workspace's | the orchestrator |

Work happens in a host; the UI reflects state and sends actions back (the
render-only rule, held for every UI). Work is patchbay's own, done in the
extension host, or handed to VS Code through the API — a terminal, a task,
SecretStorage, a sign-in.

- **One process door** (process-tree.ts). Every child process the
  extension host starts is started there: agents, brokered terminals, an
  MCP server's probe, the short programs run to their exit (version checks,
  package warm-ups, an archive's extraction), and the door's own process
  reads and kills. Through it a command is found the Windows-safe way
  (`resolveSpawn`) against the env it will run with, and the child leads
  its own process tree, so a stop reaches what it shelled out to. On
  Windows a `.cmd` runs only through cmd.exe, which has no faithful way to
  pass an argument on, so npm's own — its launchers (`npx.cmd`, `npm.cmd`,
  read line for line as npm writes them) and the shims it writes for a Node
  bin (read with npm's `read-cmd-shim`, the interpreter from the script's
  shebang) — run as `node` and their script, with no shell (`npm-shims.ts`,
  decided 2026-10-31, #136, refining 2026-07-11's refusal for every
  `.cmd`). A launcher's prefix query (an npm updated under the global
  prefix) is asked as the launcher asks it, in the launch's folder and env.
  Every other `.cmd`/`.bat` runs through cmd.exe, an argument cmd would act
  on refused rather than quoted. Each command either runs exactly the
  arguments it was given or is refused, saying why. The door
  is decided by **which process starts a child**, not whose code asks: a
  terminal login (`vscode.ProcessExecution`) is a task VS Code's host runs —
  outside the door by where it runs, not as an exception; the MCP servers an
  agent spawns (patchbay's own bridge included) and the tools it runs are
  the agent's. A library running in the
  extension host is inside: the MCP SDK's stdio transport, which spawns its
  command itself, is not used — the probe starts the server through the
  door and hands the SDK's client a transport over the child's streams, as
  the pool does for ACP. A test holds it with no exception list: only the
  door imports `child_process` for more than its types, and nothing uses
  the SDK's stdio transport.
- **One network door** (net.ts). Every call the extension host makes to
  the network is made there: the ACP registry and its icons, binary and
  runtime downloads, OAuth discovery, registration and tokens, and the MCP
  probe's HTTP — a library that makes its own requests (the MCP SDK's
  transport) is handed the door's fetch. A read or request ends in one
  outcome vocabulary (body, unchanged, or a failure that says whether it
  was a status, the network, or the body), one log line per failure; a
  library handed the fetch reads its own statuses, and the door logs its
  failed connections. No timeout of patchbay's own — a slow link is not a
  broken one, and a dead connection is failed by the network stack
  itself. Every call **declares
  its class**, so none ships without one: *essential* — what the user is
  doing can't happen without it, and their own act is its control (an
  Add, an Upgrade, a download, a sign-in, a probe on connect or refresh);
  or *optional* — a feature riding alongside, naming the preference that
  switches it. The line is drawn per call site, not per kind of call: the
  same registry read is optional at startup and essential before an Add.
  The test: if the call never happened, would what the user is doing fail,
  or only something extra disappear? The door knows every call and blocks
  none — an optional feature checks its switch where it decides to run (the
  registry's moment table, today's one optional feature). What the agents
  send — their own calls, the MCP servers they spawn, patchbay's bridge
  among them — is the agent's traffic, governed by the agent's settings,
  the same line as the process door. A test holds the door over the
  extension host's code with no exception list: no `fetch` call, no Node
  HTTP client, and no MCP SDK network transport without the door's fetch.
  Settings › Preferences shows only the switches, with one sentence saying
  what they don't cover.
- **One platform vocabulary** (platform.ts). Node names the machine; what
  patchbay downloads is published under other names — the ACP registry's
  binary targets (`windows-x86_64`), nodejs.org's archives (`win-x64`), uv's
  Rust target triples (`x86_64-pc-windows-msvc`). One table holds the
  platforms any of them build for, each publisher's spelling beside it, and
  every name is a projection of it: a platform is added, or a spelling
  fixed, in one row. A machine outside the table has no platform — nothing
  is downloaded for it, never a guessed name. Node's own names
  (`process.platform === "win32"`) are read directly wherever a site needs
  them. A scan holds the home: no publisher's spelling appears anywhere
  else in `src`, the runtime catalog's pinned digests aside — each names
  its publisher's archive whole, and the catalog's digest test holds those
  names against the projections.
- **Host facts are read with their consumer.** VS Code tells an extension
  which editor it runs in (`appName`, `appHost`), whether the window is
  remote (`remoteName`) and desktop or web (`uiKind`). They are read on the
  VS Code side, where the `vscode` API is, and handed to the orchestrator
  through its ports; never stored — a remote switch is a new extension
  host. None is read today, by decision: nothing consumes one. The remote
  cases patchbay meets are read off reality itself — a dialog's URI
  scheme, `asExternalUri`, `openExternal` — and VS Code routes them. A
  fact lands with its first consumer.
- **Patchbay's own version** — three moments, each a notice with one
  action, and no network: decided in one pure module (self-version.ts),
  said by the VS Code side (self-version-host.ts). A **fresh install**
  offers to add the first agent (Settings › Agents); an **update** offers
  what's new — the changelog shipped inside the extension, as a Markdown
  preview, else the file (the packager lowercases its name, so it is
  found in any case); a **newer copy installed beside the running one**
  offers Reload Window, and says the reload stops the window's agents.
  Install against update is the version this copy runs (its manifest, as
  the editor loaded it) against the newest one any window on the machine
  has run (the machine store): newer is an update, and none stored is an
  install — or, with agents already configured, an update from a version
  that kept none. The version a start announces is recorded, so other
  windows starting on it say nothing; a downgrade says nothing and records
  nothing. The editor tells a running extension nothing when a newer copy
  is installed — no extension event, and the API keeps answering with the
  running copy — so the third moment reads the editor's extensions folder,
  its internal layout rather than an API: each copy in `<id>-<version>`
  (a platform build adds `-<target>`), the copies to delete at the next
  start listed `true` in `.obsolete`. An update from the window — the
  editor's auto-update, an Update or a VSIX install — marks the running
  copy there: this copy marked and a newer, unmarked copy beside it is the
  moment. `.obsolete` keeps names long after their folders are gone, and
  another extension's id can begin with this one's (`-nightly`), so a
  folder counts only by its exact shape; a layout read any other way is no
  moment. An install by another process (the `code` CLI) marks nothing,
  so it is not seen. It looks at activation — once the machine store's
  one-time recovery has landed — and on every change to the extensions
  folder (a file watch, never a poll); an installed copy only, since a
  development copy runs from a folder of its own. Each moment is said once
  per window. Reload Window, not `workbench.action.restartExtensionHost`:
  that bare restart starts the copy already loaded again. Finding a newer
  version stays the editor's: no API exposes the gallery's latest, so
  patchbay checks no gallery for itself — with auto-update off, updating
  is the Extensions view's, a deliberate scope decision. The electron
  gate runs patchbay as a user has it, installed from its package into a
  fresh extensions folder, and installs the next version beside it.
- **The turn-end chime plays in the view.** Deciding is work: the
  orchestrator decides a chime is due (a turn ended, not cancelled, or an
  answer landed with no turn open; the preference on) and picks the one surface that plays it — the Agent View's
  state (`chime`) names it, and only that page plays. Playing is
  reflection: the page is in the editor UI, on the user's machine, so the
  sound is where the user sits, local or remote alike. The sound is two
  tones made with Web Audio — no audio file, no change to the webview's
  security policy — and the preference is on or off, on by default. Every
  agent surface is kept alive while hidden (`retainContextWhenHidden`), so
  a chime plays from a minimized window, an Agent View behind another
  sidebar tab or in a collapsed sidebar, and a detached panel in a
  background tab or another window. Two facts bound who can play, both
  Chromium's: a surface must be open, and its page must have been touched
  by the user since it loaded — Chromium starts audio only then, and a
  page loaded again (Hide view, a reload) starts untouched. Each page
  reports its touch as an action; the page makes its audio context inside
  that touch, holds it suspended, and resumes it for each chime — a
  touched page can resume while hidden. Settings' ▶ plays the same sound
  in its own page, the click being its touch. The pick (`chimePlayer`): a
  touched surface, a visible one first, else the first opened. **No touched
  surface open means no chime** — no webview exists to play, and VS Code
  gives an extension no background one; the attention badge still marks
  the turn. A deliberate scope decision, revisited if VS Code adds a way to
  play from the background or one is found. A player in the extension host
  as a fallback was rejected: two players for one sound, and the host's is
  the one that is wrong in a remote window. The cost is each hidden agent
  surface's memory, accepted for the chime.

## ACP client pool & process model

- Registry: `patchbayAgentId → { process, declared, used, sessions[] }`.
- Different agents are always separate subprocesses. An agent has **one
  process per window**, and every session opened with it rides that one
  connection — the protocol's own model (`session/new`/`load`/`close` are
  session-ID-scoped on one connection; a session's `cwd` applies wherever the
  process was spawned). Workspaces are separate already: each window runs its
  own pool. Accepted trade: an agent crash ends all of its sessions in the
  window; restart plus the attach ladder below brings them back. The
  `concurrentSessions` row is information only — the user's own second session
  (or a fork) proves it, a failed second `session/new` marks it suspect. An
  agent ever reproduced failing to hold two sessions gets a curated
  wire-extension entry; the default does not turn pessimistic again.
- **What a window spawns outlives a crash only until a later start.** Every
  agent process and brokered terminal is recorded at spawn in one
  machine-wide registry — its pid, its command line as the OS reads it back,
  and its owner: the extension host that spawned it — and dropped on its
  observed exit. Once an agent answers `initialize`, what runs under its
  connection is recorded beside it, a record each: the agent behind a shell,
  a wrapper script or a package launcher, and what the agent has started.
  The host's death can end the direct child first — on Windows it always
  does — and a tree is walked only from a live root (Windows has no process
  groups), so the agent behind a dead launcher is reachable only by a record
  of its own (#205). A terminal is recorded as it spawned, not what runs
  under it: nothing marks its launch complete, and only a host that dies
  without its shutdown leaves one running — a deliberate scope decision. A
  window's shutdown ends every agent and terminal before anything else: VS
  Code cancels a workspace-state write made while its host terminates, so
  nothing the shutdown does waits on one — what the next window starts with
  was written as it changed (#209) — and closes the Output channel, so a log write is best-effort — lost then,
  never thrown into what was logging (#205). A window's start ends what gone
  windows left running: a record is a leftover only once its owner no longer
  runs (pid gone, or running another command line), and its process is
  killed only while it still runs the recorded command line. A window still
  running owns its processes; no other window ends them (#108). Erase-all
  takes only this window's records. Short programs run to their exit
  (`--version`, a package warm-up) aren't recorded: they end on their own —
  a deliberate scope decision. A record from before owners were recorded no
  longer reads as one, so it is never swept.
- Crash → visible immediately; restart is one action. After reconnect: the
  attach ladder — a never-prompted session is minted again on the agent's
  side (nothing agent-side to open; the agent hands it a fresh id, and the
  session stays itself, with what the user staged) >
  `session/load` (replay = truth) > `session/resume` (context back, seam
  notice: no visible history) > honestly not reopenable. Patchbay never
  mints a session and calls it a continuation — the zero-turn rung continues
  nothing, a new session knows it is new.

```mermaid
flowchart TD
    R(["Reconnect / reopen a session"]) --> Q0{"ever prompted?"}
    Q0 -- no --> Z["session/new again for the same session<br/><small>a fresh agent id; title, chips, held words, draft, knobs stay; the old shell retired</small>"]
    Q0 -- yes --> Q1{"declared session/load?"}
    Q1 -- yes --> L["session/load — full replay<br/><small>replay is truth</small>"]
    Q1 -- no --> Q2{"declared session/resume?"}
    Q2 -- yes --> RS["session/resume<br/><small>context back; seam notice: no visible history</small>"]
    Q2 -- no --> N["Honestly not reopenable<br/><small>never mint a session and call it a continuation</small>"]
```
- **Session lifecycle**: opening a session — drawer click, palette pick, or
  "Open in new window" — is one ceremony (`SessionGates.open`): the
  pointer moves unless the session opens apart, in a panel of its own, the ladder
  above runs, and an off agent is spawned (connect-on-demand); when an agent
  comes up, every session on view (active, or in a panel of its own — the reaper's same
  exemption set) re-runs the ladder. The drawer's order is last activity,
  one fact with one home: the reducer's row stamp (`updatedAt`), moved by
  prompt send, turn end, and the wire's own stamp — newest wins, judged
  there and nowhere else; the sessions-store reports the evidence and
  keeps no copy. Cross-window freshness is a read, not a push: the list
  (drawer or list layout) re-runs `session/list` on every running agent
  (`syncRunningAgents`) when it comes on view, when the user comes back to
  it, when a search starts — a search filters the rows held — on its
  refresh button, and every minute it stays on view, counted from its last
  read; the palette's session pick does on opening. The minute is the one
  poll, by decision (2026-11-27, #183, superseding "never polled"): an
  agent never says it gained a session — `session/list` has no
  notification — so a list left open would otherwise show another client's
  session only when the user acted. It runs only while the list's page is
  on view, which its host says (the `screen` fact names the visible
  surfaces): the browser does not tell a hidden view's page. Never per
  keystroke. The Settings
  "active today" tile is a projection of the same rows (`session-stats.ts`),
  republished from the channel's change hook like the status bar. Switching
  chats never closes anything. The idle
  reaper alone closes a session that stays — the session menu's Close is for
  agents without `session/list`, where the session leaves — and only when
  *all* hold: not new
  (`everPrompted` — a never-prompted session never closes, period; agents
  404 load/resume on zero-turn ids), nothing in flight, not unseen-completed
  (blue mark), prompt box empty (structural: the composer exists only for
  the active session, which is always exempt), idle past the auto-close time
  (a user setting, default 60 min, zero disables), and declared `session/close`
  plus `session/load` — never resume: patchbay persists no transcripts, so closing anything
  less than fully-replayable would destroy the only copy. "New session" for
  an agent with a never-prompted session focuses it instead of minting a
  sibling — a row fact (`everPrompted` on the known row, with `titled`), so
  it holds after an involuntary drop too: the dead row is still the new
  session, and its next use by any door (new-session focus, drawer click,
  a prompt) re-mints it. A second ask while the first new session is still
  on the wire gets that same session.
- **Launcher health** (launcher-health.ts — one central module, used by
  every launch of a launcher package, an agent's connect and an MCP
  server's probe alike, never inlined): npx/uvx stay the installers — a
  patchbay-owned install store was **considered and rejected** (it fixes
  cache corruption by owning atomicity, but the price is reimplementing the
  package manager's lifecycle: GC with in-use guards, single-flight,
  stale-fallback policy, bin resolution; the price exceeds the defect).
  Instead: (a) **the package is made ready before it runs, judged by state,
  never by how a launch died.** npm never rolls back a killed install, and
  every npm reads the half-written `_npx` entry as installed — npm 10 then
  dies on a bin that was never linked, npm ≥ 11.2 on the entry's missing
  package.json. So before each launch the entry npm itself would use (its
  own naming: sha512 of the package spec) is read by the marker arborist
  writes after everything else an install does, the hidden lockfile
  `node_modules/.package-lock.json` — present whatever the user's npm
  config. An entry without it is removed; one whose npm `concurrency.lock`
  is held is waited out the way npm waits (released, or stale by npm's own
  one-minute rule). **A finished entry can still be short:** npm skips any
  optional package whose install fails, whatever failed it (a download cut
  mid-stream — fetched once, never retried, never resumed — or a scanner
  holding the file), logs it at verbose level only, exits 0, writes the
  marker, and no later `npx` fetches it again; an agent shipping its
  platform binary as an optional package then fails at its first session
  (the field case: claude-agent-acp on a 4G link that drops). So a finished
  entry is also read against what npm meant it to hold
  (`droppedOptionals`): each installed package's declared optional
  dependencies (the hidden lockfile) that resolve to nothing on disk,
  judged by npm's own platform rule (`npm-install-checks`) against the
  platform npm installs for — its own node's, asked of the node the
  launch's env finds, since it is not always the editor's (an x64 node
  under Rosetta or on Windows ARM) — on each one's
  platform facts — from the full `package-lock.json` npm writes beside the
  install, or from npm's cache (`npm view <spec> --json --offline`) where
  that lacks them (`package-lock=false` writes none; npm 10 omits `libc`,
  which only Linux reads). What neither can describe stays unjudged. A
  short entry is removed like an unfinished one; npm's cache keeps every
  package that did land, so reinstalling fetches only what's missing. Then
  the registry-shaped package is installed as a labeled phase
  (`npx -y --package <pkg> node --version`), run to its exit, and an
  install that doesn't complete — the launcher fails, or npm finishes
  short — is healed and tried again, three times, the retry named in the
  same label; there is no clock between tries (a link that is down fails
  npm's own request retries, which wait). The last failure fails the
  connect: in the launcher's own words, shown in the card's output tail,
  or naming the packages npm left out, with the likely cause (an unstable
  connection) said as likely. **No clock bounds a download or a launch** — a
  slow link is a working one, and cutting the install is exactly what
  poisons the cache (the field case: a 112 MB Windows package on a slow
  link, cut by limits patchbay used to set). `initialize` waits for the
  agent's answer or its exit; an agent that writes something other than
  ACP before answering is named on its card (most likely a CLI asking for
  first-run setup); Stop ends any of these waits. (b) The binary installer, where
  patchbay *does* own the disk, prevents rather than repairs: staging dir +
  rename-on-success, so nothing ever exists at the installed-check path
  unless the whole install succeeded. (c) **Two installs, one memory**: a
  PATH-installed sibling CLI shares the agent's per-user state store with
  the copy patchbay runs (by design — never a second history); a
  major-version divergence between the two writers gets a one-time warning,
  never a gate. The comparison is like-with-like via a table keyed by
  registry id (`PATH_SIBLINGS`): the bundled CLI's version, not the adapter's — entries
  earned by verifying that mapping (claude-acp absent: its adapter bundles
  the SDK, no honest comparison exists). Patchbay never mutates PATH or
  installs globally — a user who wants the CLI in their terminal owns that
  install and its update channel.
- **Launch prerequisites** (runtime-resolver.ts, the pool's one launch-phase
  seam, ahead of warmup and spawn alike — every download an agent needs
  happens here, as a labeled phase on the agent's own card, behind one modal
  confirmation, never as part of adding it). A registry `binary` agent's
  archive is the first prerequisite: the config persists at the click with
  the registry's recipe for the version (below), and the connect resolves
  `command` to the cached path,
  downloading when this version isn't cached — always confirmed first, and
  held to the archive's SHA-256 when its registry entry publishes one
  (optional per target in the registry format). The digest is pinned with
  the version and replaced whole with it, because the registry
  lists only each agent's latest version — and for the same reason every
  registry agent keeps the recipe it was added or upgraded from, exactly
  as the registry published it for this platform: npx/uvx's package, args
  and env, or the binary target's archive, cmd, args, env and digest.
  Written whole with the link it belongs to, never edited;
  an agent stored while only the archive was kept has its args and env
  unknown, never assumed empty. The recipe's env seeds the agent's env at
  Add and never again: the env is the user's, so a move of the version
  leaves it as it is and says what differs between the two recipes'
  env (against the user's own env, values unshown, when there is no old
  recipe — an edited agent's Reset, a record from before recipes were
  kept). At launch a `~` in the env is the home folder, as a shell reads
  an assignment — a value starting with `~` or `~/`, and outside Windows
  each `:`-separated entry (`spawn-resolve.ts:homeExpanded`, applied where
  the launch is assembled): no shell starts the agent or its login, and the
  two start in different folders, so a literal `~` would have each keep its
  sign-in in a folder of that name inside its own (#199). The values stay
  as written everywhere else. The registry is read right before
  the download; its word wins while it still lists that version, the pinned
  copy after it moves on — and the prompt says only what is known: checked,
  none published, or the registry couldn't be read. It is checked on the downloaded bytes before anything
  touches disk. A malformed digest refuses before the prompt; a mismatch
  re-reads the registry and downloads once more; a second mismatch fails
  the connect naming both digests — no run-anyway (a user who wants those
  bytes regardless adds them as a custom command). No digest: the prompt
  says the download can't be checked. A cached binary is never re-judged:
  what the cache holds passed the check on its way in. Then **runtime
  resolution**: a launch by `node`, `npm` or `npx` needs Node.js, one by
  `uv` or `uvx` needs uv (which provisions its own Python) — neither is
  guaranteed on the machine, and Windows is where the gap bites. A bare
  `python` is out by decision: it needs an interpreter with the server's
  packages already installed, which a fresh one is not — a Python server
  runs through `uvx` or `uv run`.
  **Detect-first, sandbox-fallback**, decided over always-sandboxing (Zed
  manages its own Node unconditionally): a working system runtime *is*
  reality, and shadowing it would fork behavior from the user's terminal.
  The gate is a real `--version` round-trip through the same spawn rules as
  the launch (presence on PATH proves nothing — the declared≠used instinct
  applied to interpreters), plus a version floor for node; re-run fresh
  every connect, never persisted, and waited on until the program answers
  (a first-touch node.exe under a virus scan is slow, not missing — reading
  it as missing would download a runtime over a working one). Only a failed
  gate downloads a
  pin-versioned runtime (curated catalog: nodejs.org / uv release CDN) into
  the same bin-cache as binary agents — same staging+rename integrity, same
  explicit-confirmation-before-download ethos, and held to its publisher's
  SHA-256, pinned in the catalog beside the version (keyed by archive name,
  so a version bump without new digests fails the catalog's test; the same
  check and one retry as agent binaries, no run-anyway), then re-gated itself before
  use (a glibc build on musl fails the connect with a real reason). The
  applied decision is PATH-prepending into that one agent's spawn env —
  the command is never rewritten, so every downstream spelling (warmup,
  Windows .cmd shim handling, the cache check) works unchanged, and nothing
  is installed system-wide. A terminal login runs from the launch the
  running agent was spawned from, so it gets the same PATH: on a machine
  with no Node, its `npx` exists only there. Deliberate pairing with the data stance:
  **runtime = ours when needed, state = always the agent's own** — the
  managed runtime changes which interpreter runs, never where the agent
  keeps sessions, auth, or config, so terminal and patchbay copies stay
  one history.
  **Stdio MCP servers** pass the same gate, cache and confirmation — but
  the agent spawns them, not patchbay, so the managed dir rides the
  server's mcpServers entry: a `PATH` in its own `env` (the managed dir
  over the agent's spawn environment), never stored, the one thing that
  reaches the server whatever environment the agent hands its children.
  Patchbay's own check of a server — every add, edit and probe, the user
  acting on it — may ask for the download; a session's attach never does
  (a background probe opens sessions too): with no runtime there, the
  server is withheld and the session says why.
- **An agent's version** — one model, three facts and nothing between
  them. An agent added from the registry has an **origin** (the registry
  id, kept for good) and a **link** (the pinned version and the
  registry's recipe for it); an edited agent has its origin only; a custom
  command has neither. The facts: the link's recipe, the registry's latest
  (the CDN serves only `latest`), and the version the agent reports in
  `initialize` (`lastSeenVersion`). A version between pin and latest is
  unknown — a version list from npm or PyPI would be a guessed recipe.
  The pin and the report are two naming schemes (a pinned `0.36.0` reports
  `0.36.0 (commit 7c61e5bb)`), so they are shown side by side and never
  compared. **One version chip**, shared by the Settings card and the
  Agent View's agent chip: the pin for a registry agent, the report
  otherwise, both in its tooltip; while an update exists the same chip is
  the upgrade (`0.36.0 → 0.37.0`).
- **Agent updates** — one fact, worked out where it is read
  (agent-updates.ts): a linked config whose pinned version is behind the
  registry's latest, weighed by number — an entry that moves back is no
  update. Nothing else bears on it — what the agent reports is
  another scheme. Never stored: it rides each agent's row, re-sent
  whenever a registry read or a config write moves it; the version chip
  and the notice read it, none derives it. A
  registry read landing (never the cached copy loaded at start) announces
  each newer version once per window. A version moves only by the user's
  click, through **one path** for its three moves — Upgrade (the chip),
  and Reset to ACP registry and Back to previous (the card's menu). A
  registry move reads the registry (an essential read: the user started
  it) and resolves the version like a first add — before anything stops,
  so a registry that no longer lists the agent, or whose fresh read no
  longer holds a newer version for an Upgrade, leaves it running and says
  so — and every move asks before a stop that would disconnect open
  conversations. The new launch starts before it is saved, and is saved
  only once the new version answered `initialize`: one that doesn't start
  (an install the user's registry policy refuses, a crash) leaves the
  agent as it was, says why, and reconnects the old version if it was
  running; a Stop cancels it the same way, without the reconnect. A Save
  doesn't wait behind a move, so the move's save bears only on the launch
  it was resolved from — a launch edited while the new version started
  keeps the edit. The env is never written by a move: what the new
  recipe's env sets differently is said, as above.
  **Back to previous** is a one-level undo: Upgrade keeps the link it
  replaces (when its recipe rebuilds the launch), so going back is exact —
  the npx/uvx line, or the binary's archive checked against the digest
  kept with it; a source that stopped serving it fails visibly. Going back
  clears it, as does an edit, and the next Upgrade replaces it; after it,
  the chip offers the latest again. Registry history isn't kept — it is
  the registry repo's git log, not a contract; revisit if the registry
  publishes version history or a user asks for a specific version. An
  import drops a binary's way back: it names another machine's build.
  A registry agent whose command line the user edits
  stops following the registry: Save takes a line only when one was typed
  (a knob or toggle save never rewrites the command), and a changed line
  drops the link and the way back — no update is offered, no Upgrade
  writes the registry's line over the one typed, a binary has no download
  phase. Its origin, name, env and defaults stay. An agent edited while an
  edit still kept its link is found by its recipe — an npx/uvx line that
  isn't the recipe's, a binary command that isn't the archive's executable
  under any cache root — and unlinked before any agent starts, and before
  an import re-resolves it. **Reset to ACP registry** is its way back
  (decided 2026-10-29, #129, superseding "the way back is adding it again;
  a reset path earns its place only once a need shows" — the need showed,
  and what made a reset look impossible was rebuilding an old line, which
  it never does): the registry's current entry for its origin, through the
  same path. An
  agent edited before origin and link were two fields lost its origin with
  the edit and stays custom — never guessed back from its config id, which
  can predate the registry's naming; its way back is adding it again.
- **Agent operations take turns** — one line per agent, a repeat joining,
  Stop and Remove cutting in, and one question before a connection ends:
  [the stores architecture](store-architecture.md#agents).
- **Session operations take turns too** — two lines per session, each
  session's work behind its agent's, Stop, Reload, Delete and Close ending a
  turn:
  [the stores architecture](store-architecture.md#sessions).

## Message readers

An agent's messages are read once, by one reader per message type, at the
pool's chokepoint where they arrive, and what leaves the pool is the
reader's fact. The rules, the tests that hold them, and how readers split by
protocol version: [the ACP architecture](acp-architecture.md#message-readers).

## Agent capability matrix

Two states per capability, per agent — **declared** (from `initialize`, refreshed
every connect) and **used** (set only after the path actually fires on the wire —
whether that's real usage or patchbay's own free connectivity probe; "used" over
"verified" because a single success proves the path fired, not that it's
certified correct). Used is **version-keyed**, not connect-keyed
(`stores/used-capabilities.ts`): a reconnect at the *same* `agentInfo.version`
restores what was already proven immediately, from the persisted cache — it does
not re-run the check. Only an actual version change earns a fresh,
honestly-unused matrix. The matrix is a view of what was collected about an
agent, and decides nothing: every feature follows what the agent declares.
What it shows is worth seeing because real bridges have been observed
silently dropping `mcpServers`, collapsing stop reasons, and reporting
rejected mode changes as succeeded.
Four honest states per row: not declared / declared-but-not-used / used /
**suspect** — declared, not used, and implicated in at least one failed
request (a wire fact that would have proven the row rode a request that
rejected). Suspicion, not conviction: the failure may not be the row's fault,
so it renders as a warning triangle, never an error, and gates nothing.
First success acquits (used drops the
flag); `auth_required` never indicts (it's the honest pre-login state, with
its own surface: pool.ts's wire chokepoint raises `needsAuth` on any -32000 —
probe, connect, or a mid-session prompt after credentials expired — one
writer for the spec's "prompt the user to authenticate again"); only
outgoing agent RPCs can indict — a client-side handler
throwing is patchbay's own gate rejecting, never the agent failing — and a
call cut off by its connection's own stop indicts nothing either: patchbay
ended it, the agent didn't fail it. Suspect
persists version-keyed exactly like used: a broken bridge must not look clean
after a restart.

Marking a row used is centralized in one **proof table**
(`CAPABILITY_PROOFS`, capabilities.ts) — the single place that knows which wire
fact proves which row. `pool.ts` — the sole channel that talks to an agent on
the wire — consults it at three chokepoints: an outgoing agent RPC resolving,
an incoming client request handled, and a `session/update` kind tag
arriving. Which row each fact proves, and on what condition, is the table's
to say. For example, `session/fork` proves `session.fork` and
`concurrentSessions`; `session/new` proves `concurrentSessions` only when
the connection already served a session; `session/prompt` proves
`prompt.image` only when the prompt actually carried an image;
`fs/write_text_file` proves its row; `usage_update` proves `usage`. A
`logout` round trip proves `auth.logout`, which only a declaring agent can
earn: the agents store refuses a logout the agent doesn't declare, and the
card offers Log out on the same reading (`src/shared/agent-offers.ts`), so
the spec's "Clients MUST NOT call it" holds at the writer.
One source sits off the wire: the auth authority reports a lock it cleared,
with the evidence it cleared it on, to the same table (`lockCleared` → `auth`
on the affirmative actions below).
The same table serves both verdicts: a fact riding a successful call marks its
rows used; the same fact riding a failed call marks them suspect. For an
incoming client request, success means patchbay answered: a deliberate refusal
(a rejected write or command, a missing file) is the path working and marks
used, a fault marks nothing, and suspect is never raised — the failing side
is patchbay, not the agent. No call site
anywhere names a row; adding a `CapabilityRowId` forces a table entry (the
Record is exhaustive) and nothing else. One `onCapabilityEvidence` hook
carries every hit, called synchronously and never awaited so it can't block
the RPC it's reporting on. `capability-tracker.ts` only decides *when* to run
the synthetic probe below and persists whatever pool.ts reports — it does not
mark anything itself. session-stream.ts, which turns `session/update` facts into
the transcript, marks nothing either; the wire-level fact and the render-level
interpretation are two different concerns living at two different layers.

```mermaid
flowchart LR
    C1["agent RPC settled"] --> PT
    C2["incoming client request handled"] --> PT
    C3["session/update kind tag"] --> PT
    PT["CAPABILITY_PROOFS<br/><small>which wire fact proves which row</small>"] --> H{"rode a success or a failure?"}
    H -- success --> U["used<br/><small>gates UI affordances</small>"]
    H -- failure --> S["suspect<br/><small>warning only; gates nothing</small>"]
    U -. "first success clears" .-> S
```

Rows (`CapabilityRowId`, protocol.ts) are **hand-picked** against the ACP spec's
declared capability surface, not derived automatically — the client's own
offers (file system, terminal, elicitation), the prompt's content kinds, the
session lifecycle, MCP transports, auth, usage reporting and concurrent
sessions. A new row is named in the union, and the proof table and the matrix's
row table don't build until it has its entry in each. A new ACP capability needs a row added before it can show up
at all — a deliberate scope decision (ACP's capability surface is still
settling, and rows need human-curated meaning and a check strategy anyway, so a
schema-driven dynamic list wouldn't remove the manual step), not a limitation.

Verification cost splits the triggers:

| Trigger | Protocol-level (free RPC) | Behavior-level (costs real LLM turns) |
|---|---|---|
| Connect/reconnect: `session/new`, then its `session/close` where declared | Automatic | Opportunistic only — used when naturally exercised |
| Background schedule | Fine, cheap | Never |

Connect therefore always implies one throwaway probe session — an accepted
behavioral contract, not an accident: `session/new` is free, and the close
proof falls out of the same round-trip; a close that fails fails nothing
else. Fork, rename and delete are not tried: a never-prompted session is no
fair subject for any of them (Claude's adapter knows a session only after its
first message), so real use proves them, like every other row. (The Settings defaults editor opens its own throwaway
session on the same standing probe directory — see § Session model — but
only while a card's knob editor is expanded, never at connect.) (Auth proof deliberately does
NOT — see § Auth evidence below: `session/new` succeeding is non-bearing on
lazy-auth agents.) The probe session's root is the
agent's **standing probe workspace** (`globalStorage/probe/<patchbayAgentId>` — never
the user's workspace roots), created idempotently per probe and deleted only
with the agent's config: a workspace-aware agent may validate or index that
root *after* replying to `session/new` (observed: Auggie, where a vanished
root is CLI-fatal), so the root's lifetime must cover the agent's use of it,
not patchbay's RPCs — an ephemeral per-probe temp dir was a promise patchbay
deleted while the other process still held it.

Synthetic behavior probes run in an **ephemeral session scoped to a temp directory**
— never the user's workspace roots, never silently.

### Auth evidence — the same discipline, applied to a two-state fact

`needsAuth` is the capability matrix's sibling problem: a fact with multiple
would-be writers where the wire offers no query to re-read the truth. The
answer is the same shape — an authority table (`auth-evidence.ts`, the auth
sibling of `CAPABILITY_PROOFS`) that alone decides which evidence may move
the locked/unlocked state, consulted by one writer (the agents store's
`noteAuthEvidence`, agents-store.ts); no call site anywhere decides what a
wire fact means for auth.

- **Locks** carry their provenance: a wire `auth_required` records the method
  that raised it; a successful `logout` round-trip is itself the strongest
  lock (the user's witnessed action, never a clear).
- **Clears** require bearing evidence: an `authenticate` success, a terminal
  login exiting 0, or a completed prompt (the one wire fact even a lazy-auth
  agent cannot produce while logged out) clear any lock; any other method's
  success clears only a lock that same method raised (a strict agent's
  `session/new` failure is honestly contradicted by a later `session/new`
  success). A bare connect, and a lazy-auth agent's `session/new` passing,
  bear nothing — the transitions that used to launder a logout. And a
  success bears only on a lock older than its call: evidence is earned when
  the RPC leaves, so a prompt that left on valid credentials and finished
  after the lock was raised — a sibling session's `auth_required`, a
  witnessed logout — contradicts nothing. Every lock carries its `at`;
  every success carries when it started; the table orders the two.
- **The agent's own word** (`auth/status`, #195): an agent declaring
  `auth.status` is asked once it runs (`pool.ts:askAuthStatus`), and every
  `auth/status_update` after is read the same way (`readers/auth-status.ts`).
  It is evidence, never a verdict — `authenticated` says credentials are
  there, not that they work. `unauthenticated` locks where nothing stands,
  under a local key (`agent-report`) no wire success can same-method-clear;
  `authenticated` or `not_required` clears only where it reports a sign-in:
  the agent's previous word on this connection was `unauthenticated`, the
  lock was its own word, or the lock is a witnessed logout (credentials
  present again since). A lock a real request's `auth_required` raised
  stays. `unknown` bears nothing; a word earned before the lock bears
  nothing on it. Clearing on it proves no row. The agent's last word and its
  accounts live in the agents store's memory per connection — display only,
  never written, never logged.
- **A lock is its env profile's** (#200): the agent's default keeps the key
  a lock always had (its id), another profile the agent's id with the
  profile's (`auth-locks.ts:lockKeyOf`) — an expired token on one account
  never locks the agent on another. The writer reads the profile this
  window runs the agent with; removing a profile takes its lock.
- **Locks persist** (machine store, `stores/auth-locks.ts`): reload +
  autoConnect cannot launder a witnessed logout. Not a cache of readable
  reality — for most agents the wire has no auth query; the witnessed event
  is the only record there is (and where an agent can be asked, its answer
  is weighed against it, above). Cleared with the agent's config, wiped by
  erase-all.
- The matrix `auth` row is proven only by the affirmative auth actions (the
  proof table's `lockCleared` entries, reported by the writer): an
  `authenticate` round-trip (declared methods only) or a terminal login
  exiting 0. Other clears — a completed prompt, a same-method contradiction
  — honestly end the lock without marking the row: clearing ≠ proving, and
  a transient -32000 healing itself must not fabricate a proof. Never by
  `session/new` succeeding.
- One thing the writer refuses on its own: evidence for an agent whose
  config no longer exists (a terminal login left open across a Remove).
- **A sign-out is a turn-start precondition; no other lock is** — the
  consumer side of the authority, decided by the same table
  (`holdsPrompts`). A witnessed logout holds prompts: the one adjudication
  every prompt passes (the session gates' `prompt`, ahead of any
  transcript write or wire call; the drain re-checks the same conditions
  before taking the next words) treats it as a running turn's peer — the
  words queue as visible held rows, never a fabricated user message fired
  into a wire the user signed out of, never a silent drop. A turn releases
  them when it ends; the sign-out giving way — cleared, or replaced by a
  lock that holds nothing — drains the held words, as any lock clearing
  does for words held behind a turn it refused (`promptsReleased`, poked
  by the one writer). The idle reaper spares sessions holding words.
  The composer's disabled state is the courtesy telling the user why; the
  door holds the words, and the store's turn refuses to start after a
  sign-out whatever reaches it — the invariant at the writer.
  Every other lock — a request's `auth_required`, a failed or cancelled
  terminal login, the agent's own `unauthenticated` — holds nothing
  *(decided 2026-12-10, #202, superseding "a standing lock is a turn-start
  precondition")*. Each is a word about credentials patchbay cannot read:
  they may live in the agent's own config, or be fixed outside patchbay,
  and a prompt is the one thing that reads them — it completes and clears
  the lock, or fails and raises it again. Holding prompts under such a
  lock left an agent whose credentials work no way to show it; a clear
  button would be a conclusion, not evidence, and would hide a true lock
  until the next prompt failed anyway. The composer stays open with the
  login pointer beside the words; the card keeps the note and its sign-in.

The generalized rule (state-authority, `.dotagent/rules/`): centralized
transport is not centralized authority — every fact with more than one
writer gets its transition rules declared as data at one site, and callers
report what they witnessed, never conclusions.

## Wire log — the opt-in raw-frame tap

Settings › Audit can stream every ACP JSON-RPC frame (the stdio ndjson wire —
there is no gRPC anywhere in this stack) to a dedicated Output channel.
Decisions, recorded:

- **Redaction at the seam, not consent alone.** `session/new`'s `mcpServers`
  array carries the env values patchbay injected for custom-stdio servers —
  real secrets on the wire. Every value patchbay reads out of SecretStorage on
  its way to a session is registered with the wire log and masked before a
  byte reaches the channel (`wire-log.ts`); over-redaction of plumbing values
  is accepted as the safe direction. What an agent echoes back on its own
  initiative cannot be masked — the disclosure prompt says so instead of
  pretending otherwise. One shape is masked by what it is: the accounts an
  agent reports (`auth/status`) — their `name`, `email` and `organization`,
  which ACP asks a client never to log — masked wherever such a list rides a
  frame, since a frame is logged before any reader sees it.
- **Never persisted; TTL-bounded.** Debugging is a session act, not
  configuration: a reload always starts clean, and the log turns itself off
  after 30 minutes unless deliberately extended. While on, a warning-tinted
  status-bar pill shows the countdown; its existence *is* the state. Click →
  stop (fast path) or extend.
- **Tap lives in pool.ts** — the sole channel on the wire — line-assembled so
  redaction always sees whole frames, and zero-cost while off (chunks dropped
  before decode). Frames over 8 KB are truncated with an honest marker.
- **Non-protocol output is named, never shown, outside the log.** An agent
  that writes lines to its protocol channel that aren't messages (a banner,
  a debug print) gets one line in the Patchbay log per connection — the
  agent's name, never the content, which may carry anything — pointing at
  the wire log for the full case. The SDK answers each such line with a
  JSON-RPC parse error and the session goes on. So the incoming direction is
  always line-assembled until that note fires; the check is the line's first
  character (a message opens a JSON object or array), so malformed JSON that
  opens one is left to the wire log.

## Protocol extensions (`_meta`)

ACP reserves `_meta` fields on every type and underscore-prefixed methods for
implementation extensions — a spec-sanctioned mechanism, not a dialect. Adapters
carry real surface there beyond core protocol; observed in `claude-agent-acp`:
`_claude/sdkMessage` (tunnel of the raw Claude Agent SDK stream),
`_claude/rateLimit` (subscription rate-limit windows), `_claude/askUserQuestionOption`
(richer permission options), and a terminal-output `_meta` channel shared as a
convention with `codex-acp` for live command output — adopted, and declared as
`terminal_output_delta`: codex-acp's command output rides nowhere else, and
claude-agent-acp sends a command's output live, with its exit code, only to a
client that declares it. The observed pattern:
extensions enrich standard updates in place — `_claude/rateLimit` rides the
standard `usage_update` notification's `_meta` while `used`/`size` stay
protocol-shaped — they don't fork the stream. Token and context reporting is
standard; only the vendor-specific remainder is extension.

Stance: **core ACP is the floor; extensions are per-agent adapter knowledge**,
recorded in code tables (meta.ts) and consumed only when a features bullet requires what
core ACP cannot carry. A consumed extension becomes a capability row — present by
observation, used like everything else. Vendor depth that never reaches the
wire (hooks, subagent definitions, skills, rules, commands) is files in `cwd`
the agent reads itself — patchbay has no surface for them and no protocol is
involved (§ Rules, skills, commands).

### Wire-extension modules

The spec-pure-core rule, generalizing meta.ts's discipline from the `_meta`
site to every out-of-spec adoption (extra response fields, undeclared
methods, removed-draft surfaces, behavioral quirk workarounds):

- **Core stays spec-pure.** No core file (pool, sessions-store,
  session-stream, knobs, capability-tracker, orchestrator) may contain a deviation's shape, wire
  method name, or display policy — and never a vendor name; adoption is
  always shape-gated, like everything else in patchbay.
- **One deviation = one module** under `orchestrator/extensions/`, owning:
  the zod schema (trust boundary, degrade-to-absent), the method string,
  the policy decisions the quirk forces, the adoption date, and a **retire
  condition** in its header. Retirement is mechanical: delete the module
  and its one compose line.
- **Core exposes declared doors, not interception points:**
  `pool.unstableRequest(patchbayAgentId, method, params)` — the one untracked
  escape hatch (extension-owned methods bear on no capability row);
  `normalizeKnobs(..., extras?)` where an extra is `{ knob, execute }` —
  knobs.ts applies one generic rule (extras append unless a spec-surface
  knob owns the id) and knows nothing of any shape; `performKnobSet`
  (knobs.ts) runs extension routes through one generic branch forever (the
  route executes itself and returns the next state to publish, or null to
  wait for a notification) — the one place a routed set meets the wire,
  shared by the user set, seeding, and the defaults editor; the session
  response readers hand the raw response to the extension doors at the one
  place it is read, so a new surface never ripples a hook signature; the
  session stream passes an agent's prose through `createProseRewriter` and
  its tool-call facts through `createToolCallRewriter` — opaque filters that
  may hold something back, and are flushed (prose, at the run's close) or
  released (tool calls, at the turn-end sweep) so nothing held vanishes.
- **Shape-gated wherever shape exists; id-keyed only where it can't.** A
  silent behavioral quirk (nothing on the wire announces it before it bites
  — e.g. Auggie's first-session mcpServers latch) cannot be shape-gated, so
  its extension module carries an id-keyed curated entry, the
  META_EXTENSIONS discipline: earned by reproduction, version-stamped,
  dated. Core still never names the vendor — the id lives in the module.
- **Deliberately NOT a hook/plugin framework.** Function-extension systems
  (Odoo-style inheritance, hook buses) earn their complexity from third-party
  module ecosystems; patchbay's deviations are first-party and curated —
  the `_meta` table (meta.ts) plus the modules in `orchestrator/extensions/`
  (removed-draft models surface, first-session mcpServers latch, render
  directive rewriter, turn-time auth failure code, to-do list read as the
  plan at this writing).
  Retirement is the same mechanism in reverse: the typed auth-method module
  left when its RFD landed in the published schema — its parse moved into
  core (capabilities.ts), where the spec's own surface belongs. Free interception
  would dissolve the one-door discipline (knobs.ts, CAPABILITY_PROOFS) that
  this codebase is built on. None of them demand shared machinery yet — each
  composes by hand-named export through `extensions/index.ts`; a registry
  earns itself when they do — extension point visible, not filled
  prematurely.

The pilot is Auggie's removed-draft models surface (the Auggie dossier),
refactored into `extensions/session-models-field.ts` — precisely the shape this
rule exists to keep out of core files.

## Fork

**The agent's native fork, nothing emulated.** The session menu offers Fork
where the agent declares `session/fork` (`src/shared/session-offers.ts`).
A fork takes the session as the window shows it, complete (#208): one
reading (`forkRefusal`, the same file) says when it can be forked — its
agent offers it, its conversation is loaded in this window, and no turn is
underway on it — for the menu, which disables Fork otherwise, for Edit,
which is offered only then, and for the gates, which refuse with it. The
fork runs on the original's attachment line, behind its agent's work — no
turn starts while it is there — and the original attaches first, so its
agent holds the context it forks. The cut is read then, from the cursors
the agent announced on that attachment: Fork sends the cursor after the
last entity the transcript holds, where the agent announced one, and none
otherwise, leaving the cut to
the agent. The new session rides the one attach
chokepoint like any other (its own token, MCP servers, the original's roots),
takes a title naming the original until its agent names it, and opens. No
list or session info carries a fork's original, so the link is a saved fact
of the fork's own (its original's agent id), named to the original's row
again after every list read; the session row shows it as "Forked from
‹original›". Its
earlier messages are the agent's to show: where the agent declares
`session/load` the fork is read back from it; where it can't, the fork says
so. Patchbay copies no transcript — an emulated branch would be a cache
presented as a conversation.

**Edit: a fork before a sent prompt** (#185, #91, the session-cursors RFD).
An agent names the positions it can fork at with cursors (`cursor_update`,
behind `session.cursors`, declared). The stream places each one, when first
announced, on the block of the entity its anchor names — it records which
blocks each message became — and never by a guess: an anchor it can't read,
or one naming an entity the transcript doesn't hold, is never placed. Later
updates change only whether the agent forks there; a replay rebuilds them;
a fork the agent refuses as invalid (-32602) takes the cursor out of the
offer. The fork place is the prompt alone, by decision (2026-12-09): a
cursor before it, or — ACP v1 not reporting a prompt sent live — after the
last entity before it; cursors elsewhere are held, not offered, until the
feature matures. One rule (`src/shared/prompt-edit.ts`) says where, for the
view's Edit and the gates' fork, which reads the cursor from what the
agent announced on the session's attachment, never from the view. Edit forks
at the cursor (`session/fork` with `cursorId`; the store refuses a cursor
not announced and forking now) and puts the prompt's words in the fork's composer through
the view state's `composerPrefill` — waiting until a view showing the fork
takes it, a tab that opens later included, and gone once taken, so no box is
filled twice — its files staged again from the session it was sent in;
nothing is sent. A first prompt has nothing to fork at: its
Edit opens a new session. Deleting a message stays out — ACP has no way to
remove history.

## Rename

**The agent's title, set by the user** (#194). The session menu offers
Rename where the agent declares `sessionCapabilities.title`
(`src/shared/session-offers.ts`); the title is typed where it shows, a
webview field whose text lives only until Enter, Escape or leaving it. The
request (`session/set_title`) rides the session's attachment line, behind
its agent's work and never behind its turn — ACP lets it land mid-turn — so
a load's replay, which may carry the agent's earlier title, never lands
after it. The agent stores the title; the title shown is the one its answer
carries (it may trim or cut it), and the session is marked titled, so the
first prompt's derived title never replaces it. Patchbay keeps no title of
its own: an agent that declares none offers no Rename, and its titles stay
its own, through its list and its info updates.

## Prompt suggestions

**The agent's prediction, offered — never sent** (#187, the prompt-suggestions
RFD). Declaring `session.promptSuggestions` makes an agent spend a model call per
turn, so it is the one client claim the user decides: `capabilities.ts:ClientChoices`,
read from Preferences when an agent starts (the pool's `clientChoices`), a change
reaching each agent at its next start. The list is session state, not transcript —
the agent's latest whole, an empty one withdrawing it — and not history: one read
before a load answered goes no further, and a transcript rebuild clears it. The
agent owns the list; patchbay takes only the client's MAY to stop offering it: the
prompt door spends it at the user's send, before the agent's withdrawal arrives.
Both writes are the sessions store's (`offerSuggestions`, `spendSuggestions`). The
composer offers it in the empty box and a pick only fills the box, through the
same undoable write a reused prompt takes.

## Sub-agents

**A child of its session, never a session of the list** (#60, decided
2026-11-02, against the merged subagents RFD and claude-agent-acp 0.100.0).
An agent that delegates may announce the sessions it starts with
`subagent_update`; patchbay declares `subagents` and takes each as the RFD
frames it — a restricted session the user watches, and may cancel only where
the agent grants it.

- **Where a child lives.** On its root session's attachment
  (`sessions-store.ts`, `LiveSession.children`), keyed by the agent's id for
  it, with its parent — the session, or another child for a nested one. It
  is no row: not in the list, not prompted, loaded, closed or set. Patchbay's
  id for it is the root's id with the agent's appended, so a child
  re-announced after a resume lands on the row it had.
- **Attribution.** Every update and request naming a child's id is read
  against the attached sessions' children (`session-owner.ts`): its updates
  feed its own transcript (keyed by its id, sharing its root's replay
  window), its configuration is shown and never set, its commands are never
  offered. Its requests are its session's — one `Requester`
  (`asks-store.ts`) carries the session and the child to the broker and the
  client host: cards in the session's chat, labelled with the child's title;
  the session's rules and write scope; the child's own root set
  (`subagentRoots` — its reported `cwd` and `additionalDirectories`, each
  inherited from its parent while unreported), classed by the write scope as
  the workspace's where it lies inside a workspace folder; an omitted
  terminal `cwd` is the child's.
- **History and live.** What was read before a `session/load` answered is
  history: a child's titles and places stand, but no work is confirmed and
  no grant holds. The boundary is the wire's order, not the moment a handler
  runs — the SDK resolves a response the instant it reads it while the
  updates read before it may still be on their way to their handler, so the
  pool counts the updates read when each load or resume answer is read
  (`pool.ts:answeredBefore`), and an update is history exactly when its
  place is below the count. Before a resume answers, reports are current but
  Cancel waits for the answer.
- **The one mutation.** `cancelSubagent` sends `session/cancel` with the
  child's id where its current grant allows, and answers its pending
  permissions cancelled; anything else is refused at the writer. A child's
  asks belong to it, never to its session's turn: the parent's Stop leaves
  them; the child reporting itself cancelled answers them.
- **Teardown.** A child rides the attachment and goes with it, through the
  shared drop helper: a dropped attachment leaves the roster as history
  (`subagentsUnconfirmed` — nothing confirmed, nothing cancellable); a
  closed session takes its roster and the children's transcripts with it
  (the reducer's `sessionClosed`); a load's reset rebuilds them from the
  replay. A child at work keeps its session from the idle reaper, counts as
  work a stop would cut off, and refuses a release.
- **A turn its agent holds for a child.** A turn ends when `session/prompt`
  answers, and an agent may keep that answer back while a background child
  the turn set going is alive. Where the agent reports the answer's end
  (`extensions/answer-end-report.ts`, the `answerEnd` of a usage update), the
  turn ends there if a child it set going is at work (`Child.setGoingBy`):
  the normal end, with no usage, and the late response only logged. The next
  prompt goes out as a plain `session/prompt`. An answer the agent then gives
  unprompted lands with no turn open (`answerLanded`): latest activity, the
  unseen mark, the chime. A child at work counts as the session running
  (`sessionMark`).
- **The view.** The roster is the orchestrator's (`subagentUpserted`, each
  row whole); the webview renders two chips in the read-out strip, the
  roster and those at work, each opening its rows in a Radix panel; and a
  child's transcript inside its session's chat — a view of that pane only. Marks are the session marks
  (waiting on you, running), plus a hollowed last-known look for work no
  longer confirmed; the gates are pure functions (`subagent-controls.ts`).
  Messages between sessions are one block per message
  (`SessionMessageBlock`). The transcript pass (`view-model.ts`) arranges
  those with the transcript's own sub-agents into one card per delegation,
  stored nowhere: a "To" opens a card where it arrived, and a "From" joins
  that sub-agent's latest card by who sent it and when, because the wire links
  a reply to nothing the spec lets a client read; a resume is a new "To", so a
  new card. Only the latest card shows state, which comes from the roster
  alone: a child can restart with no message at all. What a running child is on
  is read from its own transcript, and what it asks of the user from the
  session's chat, where every ask is — neither is stored, and how long it ran,
  how many calls it made and what kind it is show nowhere: nothing reports the
  first or the last, and its transcript here may be partial. Any other
  message stays where it arrived. One head (`subagent-head.tsx`) serves the
  card, the roster row and the bar above a child's transcript.
- **Results stay with the session.** The agent replays its children's
  history through the session's own load, so patchbay stores nothing of
  theirs.

## Session model, mode, effort

Knobs (model, mode, effort, thinking, …), each existing only if the agent offers
it — model is the only one observed everywhere; the rest are frequent but
optional. The knob set is per-agent reality, not a patchbay form to fill.

**One knob processor.** `knobs.ts` is the knob sibling of `capabilities.ts`: the
only module that reads the wire's modes/configOptions relationship. Every
knob-bearing wire fact (create/load/fork responses, `config_option_update`,
`current_mode_update`, set responses) passes through it and comes out as one
normalized knob list; every knob set goes back through it to be routed
(`session/set_config_option`, or `session/set_mode` on the fallback surface).
No other file — and no webview — may distinguish the two surfaces
(render-only-webview: the UI renders knobs and sends `setSessionKnob`, nothing
else).

- **Exclusivity, per spec**: ACP v1 declares config options the successor —
  clients "SHOULD use `configOptions` exclusively and ignore `modes`", and v2
  drops `session/set_mode` entirely. So any non-empty `configOptions` wins the
  whole surface; `modes` alone synthesizes a single fallback knob
  (`MODE_KNOB_ID`). Category is UX-only ("MUST NOT be required for
  correctness"), so it is never a dedup key; under exclusivity the dup-pill
  class of bug is unrepresentable.
- **`current_mode_update` on the config surface is dropped** (visible in the
  wire log, never guessed at): mapping it onto an option would need category as
  a correctness key. The spec's transition duty ("keep both in sync") means a
  config-surface agent confirms mode changes via `config_option_update`; a
  bridge that doesn't earns a quirk entry in knobs.ts — the designated place —
  never a standing heuristic at a UI leaf.
- **Selections are knob-id-keyed everywhere** (defaults, confirmed
  combinations): one flat record, the modes-fallback knob under `MODE_KNOB_ID`.
  An agent's defaults saved before that, with a `mode` field of its own, are
  rewritten under `MODE_KNOB_ID` once, when the config store is built.

**Offerings are read, never stored; selections are stored, never inferred.**
ACP has no session-independent "list the knobs" call — `initialize` carries
capabilities only; the option surface rides `session/new`/`load`/`fork`
*responses* and `session/update` notifications, deliberately per-session state.
And offerings are provider inventory, not build behavior: a provider adds or
removes a model without `agentInfo.version` moving, so no persisted copy can be
keyed honestly. Therefore:

- **Offerings** are read by the Settings defaults editor from its own
  throwaway session, for the defaults being edited. A surface is conditioned on
  its selections — OpenCode offers `effort` only for models with variants, with
  values per model; effort lists vary per model on Claude too — so a surface
  read at agent defaults cannot show the knobs a saved default reveals, and no
  cached union could state their values (option lists come from remote
  providers and move without the agent's version moving). The editor
  (`defaults-editor.ts`) therefore opens one session per expanded card on the
  standing probe directory (no MCP servers, never an LLM turn), seeds it with
  the stored defaults to a fixed point, publishes the surface the agent answers
  with, re-reads after every edit (`set_config_option` is a free read), and
  ends the session on collapse, panel close, or disconnect. The session
  holds no truth — the store does — so a dead or stale one is thrown away and
  recomputed, never reconciled. Live sessions never feed the form: their
  surfaces track whichever session last touched a knob. Settings renders
  offerings only while the agent is connected; stopped agents show stored
  selections as text. A latched agent (first-session MCP latch) states that
  its defaults open after its first real session rather than spending the
  latch on the editor.
- **Seeds apply to a fixed point** (`applySeedToFixedPoint`, knobs.ts): an
  entry the surface doesn't offer yet may be revealed by an earlier entry's
  set, so passes repeat until a pass lands nothing — `{effort, model}` lands
  regardless of key order, for the editor's session and real sessions alike.
- **Selections** (per-agent defaults, part of the agent's config record; and
  per-session confirmed state, below) are the only persisted artifacts — bare
  ids/values, never lists.
- Patchbay never invents entries, never renders a knob the agent didn't offer.
- Displayed values update only from the agent's subsequent state notifications,
  never from the set-request's success response — bridges have returned success
  for rejected mode changes. What the user sees is the last agent-confirmed
  state, which is the honest one.

**Two knob holders, one seeding rule.** A knob combination lives in exactly
two places, and every attach decides between them by one question — *did the
user just do something, or did plumbing?*

- **Session knobs** — the session's own agent-confirmed combination,
  saved per publish on the session's continuity row (below), its one
  home. An **involuntary re-attach** — window reload, connection death,
  idle release, the roots re-apply — must re-seed it after the wire attach:
  agents reset knob state to their defaults on `session/load` (observed:
  claude-agent-acp rebuilds session config), and the user asked to change
  nothing — so honoring the agent's load-time reset would force its
  cache-miss over the user's reality. A restored window is in this arm: the
  row is read again when `session/list` names the session (the first
  persisted copy of this fact was lost with the removed session index — its
  rationale was orphaned by that pivot, not superseded).
- **Composer knobs** — the user's current working combination *per agent*
  (`stores/composer-knobs.ts`, machine store), written only when the user sets
  a knob and the agent confirms it (config surface: off the set response;
  modes surface: off the agent's own `current_mode_update` — set responses
  are never trusted). Never written at attach time — that would make "last
  used" mean "last attached", overwriting the record with agent defaults
  whenever an old session opens.

**Seeding at session birth/attach** — one policy (`reseedAfterAttach`):

| Attach | Seed applied |
|---|---|
| Fresh `session/new` | Entry seed: per-agent defaults, or the composer combination, by the `knobSource` preference — once, via set requests, skipped silently where the option isn't offered |
| Involuntary re-attach (window reload, connection death, idle release, roots re-apply) — the session's combination is in hand (its continuity row) | The session's own combination, re-seeded over the agent's load-time reset |
| Deliberate entry from history — nothing in hand (never steered, or its durable row already pruned) | Entry seed, same as fresh. This knowingly overrides an agent that honestly restores per-session knob state on load: entry is deliberate, the user's current combination wins |

```mermaid
flowchart TD
    A(["Session attach"]) --> Q{"did the user just act, or did plumbing?"}
    Q -- "fresh session/new" --> E["Entry seed<br/><small>defaults or composer combo, by knobSource</small>"]
    Q -- "deliberate entry from history" --> E
    Q -- "involuntary re-attach (reload, death, idle, roots)" --> W["Re-seed the window's held combination<br/><small>over the agent's load-time reset</small>"]
```

Per-agent defaults themselves are written only by the Settings save path —
read-only to the session layer, the seed's fallback, never its record.

**Session continuity — what the user staged and steered.** One durable row
per session (`stores/session-continuity.ts`, machine store) carries
everything the wire cannot report again: the
agent-confirmed **knob combination** (agents reset knobs on load), user-added
**context roots** (the list this client intends to send at the next open —
every open re-sends the whole list, so losing it would overwrite the
agent's own copy; a `session/list` row that reports the session's roots
replaces it, see the roots bullet under the local MCP server), the **held
prompt queue**, prepared **context chips**
(an image's or a dropped file's bytes live in the session's own folder, the
row carrying the path, and a chip whose file is gone drops honestly on
rehydration — see [where saved facts live](store-architecture.md#where-saved-facts-live)),
the **composer draft**, and the user's **pin**. Not a cache of readable
reality — the same justification as the auth locks. The row is these facts'
one home, in the window as across a reload: the sessions store reads it
whenever it needs one (`saved`) and keeps no copy, and every change writes
it field by field before the view hears of it — so every session has one,
whatever its agent declares, and a chip staged while its session is
detached waits there for the next prompt. When `session/list` names a
session the window didn't know, the row's pin, roots, held words and draft go
to the view at once and its chips once their image bytes are read back
from the session's folder; of one it does know, a pin another window moved
goes too. Each row carries its workspace cwd, since `session/list` is
read per cwd: after every complete walk the agent's rows for that
workspace are reconciled against what the walk reported (live sessions
exempt), which also reclaims a session deleted while no window was open;
an agent that cannot list is reconciled at its connect against the
sessions this window holds — no list will name an earlier window's again.
A row without a cwd on record was written before the field existed — the
first walk that names it stamps it, one that does not drops it. Rows leave
with their session: delete or close, reconcile, agent removal (every workspace),
erase-all; a zero-turn re-mint moves the row to the session's new agent
id. Held words rehydrated behind a sign-out stay held;
opening the session (or the sign-out giving way) is their release, and a new
prompt sent while held words wait joins the queue *behind* them — order is
part of the contract. Held words also survive an involuntary drop (crash,
connection death): only the user discards words — Stop, the row's ×, a delete or close
(a reload keeps them and re-drains after its re-attach). Held rows render in
their own band between the read-out strip and the composer (messages
already written, not this message's context); every row copies its text,
and the tail — the one row whose place a resend keeps — takes back into the
composer: the row leaves the queue and its own editor state (carried on the
row from the send) becomes the session draft, honored only into an empty
draft, which the composer flushes on blur so the click reads truth. A
non-tail row is edited by hand: copy, ×, paste. The drain rides
success: it fires one held prompt per completed turn (plus login, open, and
reload's re-attach), holds while the agent isn't running, and never
auto-retries after a failure — a send that never started, drained or sent
straight from the composer, re-holds the words at the front (unless Stop,
Delete or Close ended it, which ends its words too); a send the wire settled is
spent, visible as a user message with its error turn. A send its agent's
death cut off — the connection gone under a call patchbay didn't stop
(`ConnectionLost`, read at the pool's request chokepoint) — is neither: the
agent may or may not have the words, and no stop reason says which. They go
back to the front of the queue marked cut, with the chips they were sent
with, and wait on the user — the row says why and sends only by its own
Send; × drops them and releases the words behind, which waited on them.
Never fired on its own: the agent may already have acted. A `session/load`
replay rebuilds the transcript from what the agent kept, so a notice closes
it saying the turn was cut. The agent's own error answer is not a cut. A
window reload mid-turn is the user's own act and no cut (a deliberate scope
decision; a remote reconnect's reload is the known gap). The composer **draft** is per-session state owned
here, not by the webview (render-only): the composer edits the live buffer,
saves debounced, and reads the durable copy only when switching sessions —
its own echoes never fight the keyboard. A new chat in flight leaves no
session active: the connect pane is up, the previous session's row is
gone, and the box is locked with the same word until the new session
lands — nothing typed in that window can reach the previous session's
draft. Type-ahead for the session about to land was weighed and declined
(scope decision): it needs a pre-session buffer and a pre-session queue
for Enter, two concepts for a few seconds of waiting.

## Local MCP server — editor depth

The differentiator (the PRD's current-release scope), shipped complete:

- **Tools/resources**: active selection, current file, diagnostics (live, not
  stale), open editors. Explicit user gestures ("add selection to context",
  right-click) inject the same data into the prompt directly. "Current" is
  the text editor the user was last in, not VS Code's `activeTextEditor`
  alone: that read goes undefined whenever a webview — a detached Patchbay
  panel, Settings, a preview — is the active editor, which is exactly when
  the composer's adders and the tools ask. The editor-state host remembers
  the last text editor from the change event and validates on read: the
  file counts while its document is open, the selection only while its tab
  is on screen. "The selection" is that one editor's, and all of it: every
  selection holding text, read down the file — several cursors make several.
  Another editor's selection is never reported: every editor keeps what was
  last selected in it, and only one is what the user points at *(decided
  2026-11-19, #174)*.
- **One socket, admitted by token.** The subprocesses an agent spawns from a
  session's `mcpServers` — the local server, the bridge — reach the editor
  and patchbay's facts over one local socket, which every process of the
  user can reach. Each attach mints a context token (a UUID) and spawns its
  servers with it; the sessions store records what the attach was given —
  its agent, its session, and each configured server with how it was
  delivered — and the socket answers through that record only. A request
  whose token no attach minted gets nothing. A token is good from the mint
  (an agent may start the servers before it answers `session/new`) until
  its agent's connection ends, which ends those subprocesses too — it
  outlives its session's close, since an agent that keeps one server for
  all its sessions keeps calling with the first one's token; the
  session-scoped answers (roots, a form) need the session still there. A
  credential goes only to a bridge for a server given under that token,
  and only while the server is connected, switched on and routed to that
  agent (#72).
- **What a session knows of its servers' health** *(decided 2026-11-19,
  #175)*. Three deliveries, three kinds of knowledge. A server the agent
  connects to itself — a stdio one it spawns, an HTTP one passed through —
  is the agent's client's: ACP gives the agent no message to say a server
  failed, so patchbay knows nothing of it, and the chip marks it "by agent"
  so that no mark is never read as working. A server on the bridge is seen:
  the bridge tells the orchestrator over the same socket as a request to
  the server fails (the reason, the HTTP status with it) and as one gets
  through again — once per change, a fresh bridge's first success
  included — heard only from a bridge the server was given to under its
  token; the session holds it (`sessions-store.ts`, one writer) until a
  request gets through or the session opens again. And patchbay's own
  last check of a server, the one Settings shows, rides the chip's list.
  The chip shows the nearer fact where both hold, each with the control
  that reports it.
- **Context roots**: a session's roots are the workspace folders plus user-added
  external folders (multi-repo work). Delivered protocol-native: the first
  workspace folder is the session `cwd`; every other folder and every user-added
  root rides as `additionalDirectories` — one composition in the sessions
  store feeds `session/new` and every re-apply, and the roots chip counts the
  same two facts, so display and wire cannot disagree. The list has two
  readers. The agent reads it through the protocol, and the field crosses the
  wire **only when the agent advertises
  `sessionCapabilities.additionalDirectories`** (the spec's MUST for clients —
  the pool holds it; a non-advertising agent gets no field, and the matrix
  row is the fact). After the first turn the one re-apply rung is
  `session/resume` (real memory, no replay; it sets the complete list) —
  `session/load` is never used for a re-apply, a full replay being too high a
  price — so on an agent without resume the agent's copy waits for the next
  open (the reload the chip's note offers, where `session/load` exists; never,
  where neither rung does); a zero-turn session re-mints itself for free. The
  store re-applies and the chip speaks by one reading of that ladder
  (`src/shared/root-delivery.ts`), over the store's own fact of whether the
  session has had a turn, which rides the session's row. A
  change during a live turn applies at turn end, before the held queue drains.
  The session's MCP servers read the same list through patchbay's own channel,
  at once and whatever the agent's rung (the local server's `get_roots` tool,
  and MCP's own client-side roots on the bridge path — see the adapters table
  below), so a root is always accepted at the writer, and the chip's one gate
  states per row who holds it: the servers always; the agent now, at the next
  open, or never. Workspace folders are read from reality at each composition, never
  stored; only user-added roots persist. A folder added or removed at runtime
  re-applies to every live session. **Saved roots** (Settings: one list in
  the machine store, each folder saved for every workspace, these, or every
  one but these — the scope grammar of MCP servers, § MCP servers) seed a
  session at birth in a workspace they are saved for — composed into its `session/new` list, minus the
  cwd, the workspace folders, and duplicates, then recorded as its own
  user-added roots, so an agent with no re-apply rung still takes them. A
  preference, not a session fact: the store is read at birth and never
  after, and nothing in it reaches an open session. A save stores an
  absolute path to an existing folder — a relative one resolves against the
  workspace at save, anything else is refused with a message. Every
  lifecycle request and every server read checks each root is a folder on
  disk right now: one that is gone is skipped (the user's list is kept), the
  session gets a notice naming it, and Settings marks a saved one as needing
  action — reality read at each publish, never a stored flag. A `session/new`'s
  servers start before the agent names the session, so any early read of
  the list finds nothing; they are told once the session exists, the same
  push a root change sends. The last lifecycle request wins, whole
  list, whichever client sent it — so a `session/list` row that reports the
  session's roots (`SessionInfo.additionalDirectories`, the complete list the
  last writer set) **replaces** the intended user-added list, never merges
  with it (the spec's MUST NOT), minus the workspace folders read from
  reality; adopted only for sessions not open here, since for an open one
  patchbay is the last writer and the report can only echo or trail a
  re-apply in flight. An **omitted field changes nothing**: the report is a
  MAY, so silence cannot tell "no roots" from "not implemented", and the spec
  lets the client's list differ from any reported list — a deliberate
  departure from its "omitted and empty are equivalent" line, which the two
  agents that declare the field (claude-agent-acp, codex-acp) contradict by
  omitting it on every row. A malformed report degrades to not reported at
  the response boundary, so a bad row can never clear a session's roots.
  Patchbay passes roots and never indexes — retrieval depth is the agent's own
  engine, and the UI never implies otherwise.
- **File operations go through ACP, not MCP**: the orchestrator advertises the `fs`
  capability, so `fs/read_text_file` serves live unsaved buffers and
  `fs/write_text_file` lands as a native diff the user accepts or rejects before
  disk is touched. Permission rules (file-write scope) can auto-accept; the diff
  remains visible either way. The scope is judged by where a write lands — the
  deepest existing ancestor resolved through symlinks and `..`, the rest
  appended; a relative path or a link to nowhere names no place and asks —
  against every place the scope has on: the workspace's folders (a fallback
  cwd with no folder open is not one), the roots added to the session, the
  temp dir, folders the user added. An agent's own edit
  request is judged by every file it names — its locations and each diff's
  path; one outside asks. Its own read request is judged the same way, by
  its locations: a place a write goes unasked is one a read does too. The gate
  holds its pending slot before it reads the disk, so a turn stopped mid-judge
  still answers the request. Every "no" on the client side — a rejected write
  or command, a turn stopped under an open card, a missing file — is answered
  from one place (`client-replies.ts`) with the code that says what happened;
  a refusal still proves the capability used, since the path fired.
- **Terminal**: orchestrator advertises `terminal`; commands run in a visible
  pseudoterminal, output streams live, gated by the same broker rules as everything
  else. The gate is handed the run itself — the params the runner then spawns — so
  the card shows everything that will run: the command line (one formatter, the
  inverse of the launch-line parser, so argument boundaries survive as text), the
  cwd, and each env var the agent sets, values patchbay handed out masked by the
  wire log's own redaction. **A command rule trusts the command** (decided
  2026-09-27): it matches the commands the line runs alone, and the cwd and env the agent
  picks ride that trust — with the workspace in the write scope (the
  default) the agent can already change what an allowed command runs by editing workspace
  files, so they add nothing a rule guards. Accepted edge: under Always ask,
  env still can
  (`NODE_OPTIONS=--import=data:…` needs no file) — the rule is the user's own,
  and an unruled command always asks. The audit records env names, never values.
  The run is resolved as an agent's launch is (`spawn-resolve.ts`, decided
  2026-10-17, #116): on Windows a bare name is found through PATH × PATHEXT —
  never in the command's own directory, where an opened repo could plant a
  `git.exe` — npm's `.cmd` files run as node and their script, and any other
  `.cmd`/`.bat` runs through cmd.exe only when no argument is one cmd would
  act on, so what runs is exactly the program and arguments the rules
  judged; an argument cmd would act on is refused, said in the terminal's
  own output. Every way a command fails to start — refused, or
  rejected by the system on the spot — ends as that output, never as an
  error to the agent's request.
  A command that names no cwd runs in its session's — the cwd the pool sent when
  that connection opened the session, the directory the agent was told it works
  in; a relative cwd (the spec requires absolute) or a session the connection
  never opened is answered as invalid params before anything is asked.
- **Adapters for uneven MCP client support** — every capability the local server
  uses has a protocol-native path and a tool-call fallback, chosen per connection at
  handshake:

| Capability | Native path | Fallback |
|---|---|---|
| `elicitation` | Elicitation request | Tool `request_user_input(schema)`; orchestrator renders the form, returns the answer as a tool result |
| `resources.subscribe` | Live push | `get_workspace_state` tool; one turn of staleness accepted |

Roots take this table's direction in reverse: MCP's own roots flow has the
*server* ask the *client* (`roots/list`, `notifications/roots/list_changed`),
and the client on every MCP wire here is the agent, which holds no root list —
patchbay does. So the local server reads the session's list from the
orchestrator and hands it to the agent as a tool (`get_roots`); and on the
bridge path, where patchbay's stdio-to-HTTP bridge sits between the agent and
a remote server, the bridge declares the `roots` capability on top of the
agent's `initialize`, answers `roots/list` from the orchestrator with `file://`
URIs (the spec's MUST), and sends `list_changed` when the list moves — the
agent never sees the exchange. Both read one composition
(`sessions-store.ts:rootsOf`: cwd first, then the wire list) and hear of
changes over the IPC socket (`watchRoots`, then a `rootsChanged` push per
change; the subscriber re-reads, never holds a copy). Servers the agent
connects to itself (`type: "http"` passthrough, custom stdio) learn roots only
from the agent's own MCP client, which no agent surveyed forwards today.
Whether a remote server can use a local path is its own business: patchbay
delivers what the spec allows and does not guess at what a server will do
with it.

An agent that does not take `additionalDirectories` is not handed the folders
at session open: the local server's tool is the only way it learns them, and
it calls a tool at the model's discretion. So the tool's description says
when to call it, not only what it returns — the user's own words for the
question, and that a shell command's directory is one directory and never the
list; `get_workspace_state` carries the same list, for the agent that reads
the snapshot; and the server sends `instructions` at connect saying the
editor's state is read from its tools, not inferred from a shell's directory
or from disk (a client that does not pass instructions to the model loses
nothing). None of it can make an agent call the tool.

- **Image paste is never disabled**: `promptCapabilities.image` →
  `ContentBlock::Image`; otherwise the image is written to the session's own folder
  and sent as a `ResourceLink`. Same data, best form the agent accepts (features §1).
- **One attachment admission table** (shared/attachment-policy.ts): every byte
  that becomes a chip passes one decision — the webview ingress
  (composer/ingress.ts: paste and external drop), the one place bytes enter
  (a picked file is linked, never read). The table owns the size cap
  (Preferences, default 10MB), the image pass-through set {png, jpeg, gif,
  webp} (the set every major LLM API accepts — an industry constant, not any
  agent's quirk table), the re-encode verdict for other image types, and every
  refusal message. The webview re-encodes decodable non-wire images to PNG
  (decodable = Chromium's `createImageBitmap`: bmp/ico/avif in practice; svg
  blobs notably fail it). An image the platform can't re-encode degrades to the
  file lane — original bytes, original type, attached as a resource_link the
  agent reads itself — so refusal is size-only. Nothing is ever guessed: the
  image chip's `mimeType` is a required field with no defaults anywhere
  downstream, because the platform that produced the bytes is the only honest
  source (the spec requires the field to *describe the payload*). Motivating incident: auggie 0.32.0 declares `prompt.image` but 400s
  the whole turn on formats outside that set (the Auggie dossier).
- **Every attachment has a place in the prompt** *(decided 2026-11-17, #163,
  superseding "chips ride ahead of the user's words")*: a staged chip —
  selection, current file, problems, image, file, folder — is a token in the
  prompt box where the user put it, and its block goes on the wire at that
  place (`PromptPart` `chip`, beside `text` and `fileRef`). The chip stays
  what it was — staged on the session's row, sent in its kind's form — and
  the token carries only its id: the store holds what is sent. The box gives
  each chip its token once, at the caret, and the chip is told (`placed`,
  kept on its row) — so a token the user deleted is not handed out again by
  another view or after a reload; a chip the words don't place when
  they are sent or held (its token was deleted) leaves the session then and
  goes nowhere — not at the deletion, so an undo finds it. A token copied
  out of the box names itself in the clipboard's HTML, and pasted back is a
  token again where its chip is staged; anywhere else it is its text.
  Measured on Claude's adapter 0.108.0 and OpenCode 2.3.0: an embedded
  resource keeps its place on both; OpenCode gathers links and images into
  a file list of its own, their place among the words lost — the agent's
  handling, not patched here.
- **File attach** (paste, OS drop, or picker): a picked file or folder has a
  host path, so nothing crosses the webview and nothing is read — each rides
  as a `ResourceLink` to its real path, the agent reading it itself, an image
  included *(decided 2026-11-09, #147: a pick is always a link; paste or drop
  is how an image's bytes are sent — superseding the picked image chip)*. Two
  picks, files and folder, because the platform's dialog selects one or the
  other. A picked file is at rest, hence a link;
  the inline text chip is for the editor buffer, which may be dirty. Paste and
  drop carry bytes only (browsers hide paths; a client path means nothing to a
  remote host), so non-images are written to the session's own folder at add
  time and linked from there. A dropped or pasted folder is refused, by
  name, pointing to **Attach folder…** — a deliberate scope decision: these
  lanes carry bytes, and a folder's are a tree to expand, which is policy
  (depth, excludes), not a default; the picker links the folder instead. A
  drop is told a folder by the entry API; a paste only by its read failing,
  so any item that can't be read is refused the same way and the rest of
  the batch is attached (#172). What a
  webview can receive, as observed 2026-09-19 on VS Code 1.10x–1.138 and
  verified in its sources: an OS file drop reaches the composer only while
  **Shift** is held — without it the webview host page hands a file drag to
  the workbench, which opens the file as an editor (editor area) or drops it
  on nothing (sidebar); accepted as a limitation. Drags that start inside
  the VS Code window (editor tabs, Explorer entries) never reach any
  webview: the workbench blocks every webview iframe for the drag's
  duration, and upstream closed the request for webview drop events as out
  of scope. `@` in the prompt covers open editors and workspace files.

## MCP servers

The auth mechanisms, the curated set, and the transport-selection rules are the
[MCP Servers Architecture doc](mcp-architecture.md); this section is how a
configured MCP server reaches an agent. Curated and custom are the same
mechanism — MCP servers routed to agents:

- **The catalog is shipped data from day one** (`data/mcp-catalog.json`). The
  PRD decides this: GitHub ships "proving the catalog pattern," and a hardcoded
  server proves no pattern. One data file of vendor facts, plus one
  reviewable mark per entry beside it (`data/icons/<id>.svg`, folded into the
  catalog at build behind a gate); every field earned by what a real vendor
  demonstrably needs — nothing speculative. Adding a curated server is a data
  change, not code; the files are the record, no doc restates them.
- **The agent list is NOT shipped data**: the official ACP registry is the one
  agent source (identity, launch, icon, live-fetched + disk-cached), and the
  registry store is its one holder — nothing else keeps a copy — and the
  one way to the registry. It is read at named moments, never on a clock,
  and the moments are one list (`shared/registry-reads.ts`): those that
  exist for update notices alone name the switch that turns them off
  (*check for agent updates automatically*), and every other is the
  user's own act on the registry, read right before it acts on what the
  registry says — essential. The store takes each read's class and log
  line from that list, and Preferences › Network says the reads from it,
  so a moment added there is read, logged and told with no other edit.
  One read at a time,
  conditionally by its ETag (an unchanged registry costs a
  bodiless 304). Between reads the copy is shown with the date it was last
  confirmed, and a read that failed says so beside it — when, and why —
  until a read confirms the registry current (decided 2026-11-14, #156: a
  failed Refresh used to change nothing on screen, the old date reading
  as a fresh check). The failure is held in memory only — the window's
  first read says it again — and moves only that line: no update notice
  rides it. A moment switched off reads nothing and so fails nothing. A
  read on its way is the store's fact too, told when it starts and cleared
  before its outcome is: Refresh spins for any read. A moment for update
  notices joins the read on its way; a user's act never does — a read that
  left before the act holds the registry from before it — and waits for
  the read after, which acts arriving meanwhile share *(decided 2026-11-18,
  superseding "a click joins it": an Upgrade joined a new session's read,
  and asked to stop an agent for a version the registry no longer
  listed)*. The disk cache holds
  the registry *as served*, never patchbay's parse of it: a build that
  reads more of the format sees everything, where a parsed copy would keep
  what an older build dropped. Each agent entry is read on its own (many
  vendors write the file): one that doesn't fit is left out and named in
  the log with why, its neighbours read as ever; only a file that isn't a
  registry at all fails the read. A failed read is logged with its reason and
  the store keeps its copy — it never passes a failure off as current.
  Each read, and the icons it fetches, goes through the network door
  (§ Environment) under its moment's class. And
  patchbay's own per-agent curation lives in code tables where every other house
  knowledge does — `META_EXTENSIONS` (meta.ts), knob quirks (knobs.ts). The
  custom-command escape hatch covers anything the registry omits.
- **Your own server, in the shape other clients write.** The MCP spec defines
  no client config; the convention clients share is a map of named entries —
  `mcpServers` (Claude Code's `.mcp.json`, Copilot CLI) or `servers` (VS
  Code's `mcp.json`) — each `{type: "stdio", command, args, env}` or `{type:
  "http", url, headers}`. Patchbay reads both maps and writes `mcpServers`,
  the type always, every field of the type (an unfilled list empty), from one
  module the add card's live JSON view and the store both use
  (`shared/mcp-config.ts`); a record keeps the command and args or the URL,
  the env and header values live in SecretStorage. `${NAME}`,
  `${NAME:-default}` and `${env:NAME}` are kept as typed and filled where the
  server is handed over — from the extension host's environment (the
  workspace machine's in a remote window) with the agent's own env over it
  — and where an add is checked, the same way, as the hand-off to the first
  of its agents whose env fills every variable; never stored filled in. A
  server with a variable unset and no default isn't given, and the session
  says which variable. VS Code's own variables (`${input:…}`,
  `${workspaceFolder}`) and the transport MCP deprecated (`type: "sse"`) are
  refused at add with the reason. *(Supersedes the custom server's own auth
  fields, 2026-11-01, #130.)* Out of scope, by decision: reading VS Code's
  own `mcp.json` files as a source, and the `oauth` object that pins a
  pre-registered client (#73 is its extension point).
- **Every add is checked before it is stored** — patchbay's own handshake
  (below) against the draft, not a stored record: a refused key, a failing
  command or an unset variable stores nothing and the add card keeps the
  reason; a remote server that answers 401 is offered its sign-in (MCP's own
  discovery), and the add runs again signed in. The sign-in's callback comes
  back through VS Code, which picks the window: the window holding it by
  `state` takes it, any other says so and offers the link to copy, and the
  waiting card takes the link pasted — through the same handler, nothing
  routed between windows ([MCP architecture](mcp-architecture.md), flow
  step 5). An edit is checked the same way. A stdio server added where it is off is not checked here — its
  command never runs in a workspace it is off in — and is stored unchecked.
- **Capability-conditional transport**: an agent declaring `mcp.http` gets the
  remote server passed through as a real `type: "http"` entry — its own MCP
  client connects, upstream-maintained transport, the declared path actually
  exercised. Everything else rides the stdio-to-HTTP bridge, a pipe between two
  `@modelcontextprotocol/sdk` transports: the guaranteed floor for non-declaring
  agents, plus the per-server `transport: "bridge"` escape hatch for an
  agent whose declared http support is broken in practice. Routing around an
  agent's declared capability would never let the claim be tested, so a declaring
  agent exercises it. Passthrough traffic is agent↔provider direct (dark to
  patchbay); bridge traffic passes through us. Custom-stdio is handed through
  as-is, both worlds.

```mermaid
flowchart TD
    S(["Configured MCP server"]) --> Q0{"custom stdio?"}
    Q0 -- yes --> ST["handed through as-is"]
    Q0 -- "no — remote HTTP" --> Q1{"transport pinned bridge?"}
    Q1 -- yes --> BR
    Q1 -- no --> Q2{"agent declares mcp.http?"}
    Q2 -- yes --> HP["http passthrough<br/><small>agent↔provider direct, dark to patchbay</small>"]
    Q2 -- no --> BR["stdio-to-HTTP bridge<br/><small>through patchbay; per-request token, redaction</small>"]
```
- **Connect-time tool probe**: the orchestrator runs its own MCP handshake
  (initialize + tools/list — a free read, no agent, no LLM turn) on connect,
  power-on, and manual refresh — and for the built-in editor server, the first
  time Settings opens its page in a window; the card shows "N tools" expandable, timestamped,
  or the failure reason. Provider-side truth only — "reachable, these tools
  exist", never "working in an agent's session"; the same declared≠used
  discipline one layer down. Session-lived cache, never persisted: a fresh window
  re-reads reality. A custom-stdio probe executes the command in the workspace
  cwd — the one directory agents are launched in, which the servers they spawn
  inherit — so the probe sees what the agent's own spawn will (a server reading
  project-local config finds it in both places or neither); a failure names the
  directory tried. No per-server cwd exists, by construction: the ACP
  `mcpServers` entry carries none, so a probe-only cwd could pass where the real
  run fails. A stdio server run by npx/uvx has its package made ready first
  (launcher health, above), and the handshake has no limit of patchbay's own: it
  ends with the server's answer, its exit, a network failure, or Stop. A
  remote server is reached through the network door (§ Environment) — the
  SDK's HTTP transport is handed its fetch — and every remote probe is the
  user's act, so its class is essential. A stdio
  server starts through the process door (§ Environment), so its command is
  found as an agent's is, and the SDK's client talks over the child's streams;
  at the end it is shut down as MCP's stdio lifecycle says — input closed, then
  SIGTERM, then SIGKILL, each after a grace — to its whole tree, so a
  launcher's server goes with its launcher. The
  built-in server is probed through the very launch an attach hands an agent,
  under a context token no attach minted: initialize and tools/list never reach
  the IPC socket, so the probe proves the spawn and the tool list, and a tool
  call under that token would be refused. Its version is the extension's.
- **Who gets it: workspaces, then agents, both.** Two selections in one
  grammar (`shared/reach.ts`) — every one, these, or every one but these —
  combined with AND: the workspaces a server is on in, and the agents it is
  routed to. Routing is reach, not consent: which servers an agent receives
  is separate from whether a given tool call is allowed — consent rides the
  permission broker per call, for every request_permission-routing agent.
  A workspace is named by the URI VS Code opened — the `.code-workspace` file,
  else the folder, the remote host included — a storage key fixed once
  (`shared/workspace.ts`); a window with no workspace is reached only by
  every workspace and every-but. Records stay global and visible in every
  window; scope decides only what new sessions start with, and lives in the
  machine store so any window shows and changes it: a workspace joins a
  scope from inside it (a new server is on where it was added — in a window
  with none, the add preselects nothing and the user picks), and any window
  takes one out. No list of workspaces is kept beside the scopes. An
  untitled multi-root workspace's URI changes when it is saved, and its
  scopes don't follow — a deliberate scope decision. *(Supersedes
  global-only, 2026-11-01, #70; the incident it guarded — a
  production-access server following a user between repos — is held by a
  new server being on only where it was added.)* The stdio tool probe runs
  only where its server is on.
- **A session's own servers — the MCP chip.** Beside the roots chip, the
  chip shows what the session's last open gave and adds a configured server
  to that session alone, kept on its continuity row and sent at its every
  open, wherever the server is on and whoever it is routed to; its Save
  makes it stick for this workspace or every one. ACP hands `mcpServers`
  only on `session/new`, `load` and `resume`, so a change waits for the next
  open, which the chip offers where the agent can load or resume.
- **MCP-server operations take turns too** — a line per server, a connect
  line, and the credential's own refresh rule:
  [the stores architecture](store-architecture.md#mcp-servers).

## Rules, skills, commands

Not a patchbay surface. The files live in each agent's **own native locations**
(`.claude/`, `CLAUDE.md`, `.augment/`, …) and the agent reads them from `cwd`
itself; users already manage them per agent, or generalize across agents with a
tool built for that (the [dotagent](https://github.com/solutionsunity/dotagent)
pattern). The intended feature is delivery — the user authors once and patchbay
supplies each agent in its own standard — and ACP carries no channel for it
(roadmap: Rules, skills, commands delivery).

- Commands the agent advertises back (`available_commands_update`) appear in the
  chat input as autocomplete and are sent as ordinary prompts. This is also the
  only compaction lever besides a fresh session: an advertised `/compact` is just
  one of these commands.

## Permission broker

- **One approval path, one judge per request** — ACP `session/request_permission`,
  local MCP tool calls, and terminal execution all route through the same
  broker, card and audit. A second, differently-scrutinized approval surface is
  exactly what a malicious prompt would target. Each request has one judge,
  chosen by what the request is, never by a verdict (a judge's "ask" never
  falls through to another). An agent's own edit or read is judged by the
  file-write scope over every file it names: the locations it reports and the
  path of each diff it carries, the write's own target (decided 2026-11-22,
  #177: a read is judged as a write would be — reads are never asked about
  where writes are not, and never freer than writes elsewhere). Patchbay's own
  `terminal/create` is judged by the command rules (workspace rules, then
  machine rules) and the two choices around them, below. **Every other
  request the agent sends is answered by its kind** *(decided 2026-12-07,
  #192, refining 2026-10-17's #95 "an agent's own execute request always
  asks")*: its `toolKind` — every kind ACP names but edit and read
  (`PERMISSION_KINDS`, held to the kind list by the compiler); a request with
  no kind, or one outside the list, is other — gets the answer set
  for that kind on Permissions: ask, allow or reject, per machine and per
  workspace, the workspace's answer where it gives one, in patchbay's own
  storage, never a repository file and never an export
  (`stores/permission-policy.ts`). An answer picks the agent's own option by
  its ACP kind — allow_once, reject_once — never an `_always` one: ACP has the
  agent remember those itself, out of patchbay's sight and reach, and the
  agent then stops asking, so the setting would stop being the control. An
  agent that offers no such option is asked. The answer trusts the agent's
  labels: which kind a request is, and what each option does, is the agent's
  to say (Claude's plan approval, for one, offers its strictest mode as the
  allow_once and every raise as allow_always). It answers only what the agent
  asks: a call its own mode or allowlist lets through never reaches it.
  **Command rules never judge an agent's own execute request in ACP v1**
  (decided 2026-10-17, #95): v1 gives a permission request no structure for a
  command — what an agent sends sits in `rawInput`, whose shape each agent
  defines (a string, an argv array, nothing), and that is the agent's data,
  never a basis for a decision. The adoption trigger is ACP v2's `command`
  subject on permission requests: a shell line the same judge reads, so its
  arrival is wiring only.
- **Command rules judge every command a line runs** (decided 2026-10-17,
  #104, superseding whole-line patterns where the first match in list order
  won). A run is read into the commands it runs (`shell-reading.ts`): plain
  argv is one command, no shell between; a shell handed a script
  is transparent — the script's commands are what run, read by tree-sitter
  as WebAssembly (`@vscode/tree-sitter-wasm`, the parser Gemini
  CLI and Codex use for this) wherever they sit: chains, pipelines, loops,
  subshells, functions, a shell further along (`sudo bash -c …`). The
  grammar is that of the shell handed the script, known only from the
  program named: bash's for bash, sh and dash; zsh's own for zsh
  *(decided 2026-11-19, #165 — zsh is macOS's default shell, and a script
  no grammar reads always asks, whatever the rules say)* — so zsh's forms
  are read as zsh reads them (`for f (a b) cmd`, `repeat`, `{ } always { }`,
  `=name` as the program `name`). A rule names no shell. A part whose
  commands can't be seen from its text asks: a computed command name, `eval`,
  a command substitution, a shell reading its input, a script only known when
  it runs, a script for a shell with no grammar here (fish, PowerShell,
  cmd). Two kinds of rule
  (`command-judge.ts`): a **command** pattern over one command's whole text,
  `*` matching anything, and a **word** — one word wherever it sits in a
  command, the program by its own name too (`/usr/bin/sudo` holds `sudo`),
  `*` matching within the word. A word denies or asks, never allows: a word
  anywhere says nothing of what the command does with it (`rm -rf logs` holds
  `logs`). Each command is judged by the workspace layer where it has an
  answer, else the machine's, else it gets the answer chosen for a command
  no rule decides — ask, unless the user chose otherwise; within a layer,
  list order decides nothing — deny beats ask beats allow. The line takes
  its most severe command's verdict; a part that can't be seen is something
  no rule decided, and so is a line that runs nothing: each gets that same
  answer. **Two choices stand around the rules** *(decided 2026-11-19,
  #165 — a long unattended run must not wait on a card, and a `*` allow
  rule can't say so: no rule matches what isn't read)*, each at both
  layers, in patchbay's own storage, never a repository file and never an
  export (`stores/command-policy.ts`): *When no rule decides* — ask, allow
  or deny, the workspace's answer where it gives one, else the machine's —
  which makes the rules a blacklist (allow, with deny rules) or a whitelist
  (deny, with allow rules); and *Always allow terminal commands*, on where either
  layer has it on, which allows every line with no rule consulted — the
  rules and the other choice kept, not applied. Under allow a deny rule
  stops only what is read: a command inside a part that can't be seen runs,
  and the change says so before it is made. Either choice that lets
  commands run unasked is made on a second, explicit click, and shows in
  the Agent View's header while it holds; a decision made this way goes
  through the same card, audit and history as a rule's. A refusal with no
  rule behind it tells the agent that no rule allows the command. Both
  apply to `terminal/create` only. A rule matches the command's words; its
  assignments and redirects ride the trust as cwd and env do.  The
  shell that reads a line is only ever known from a program: the one the run
  starts, a shell the user picks in the Terminal commands page's tester, or — when an
  agent's request names one — that. The tester turns a typed line into the
  run the gate would receive (`typedRun`: no shell, or `bash -c`) and judges
  it with the gate's own judge (`PermissionBroker.judgeRun`), the rule being
  typed counted as added at its layer.
- **A rule's verdict on a command shows its card** (decided 2026-10-17,
  #95, closing the gap where a rule's allow or deny reached only the audit
  log): settled by the rule, naming each command that set the verdict and
  the rule that decided it with its layer; a line that asks says why — no
  rule matched, an ask rule, a part that can't be seen. Always allow saves
  an allow rule for each command no rule answered, exactly as it reads, and
  is offered only where that says it: none for a part that can't be seen, a
  command an ask rule holds (the user's own rule says ask), or a `*` a
  pattern would read as a wildcard.
- **A rule and a write answer may name the agents they are for** *(decided
  2026-11-18, #154, superseding one rule set for every agent)*: a reach
  over the agents (`shared/agent-scope.ts`, the grammar an MCP server's
  routing uses) — all, only these, all except these; naming none is every
  agent, as every rule stored before is. The broker reads each layer as
  the asking agent meets it (`broker.ts:layersFor`, the agent derived from
  the ask's session): a rule for other agents isn't in its layer, so the
  precedence above is unchanged — this workspace, then this machine, the
  most severe match, else ask — and a workspace rule for one agent leaves
  the machine's rule standing for the others. A write place is read the
  same way (`write-scope.ts:writeScopeRows`): a layer's answer counts for
  the agents it names, the mute too; any other agent goes by the next
  layer, then the default. Settings filters "the rules an agent is judged
  by" with the judge's own reading, so the page can't disagree with what
  is enforced. Deliberate scope: one rule per kind and pattern in a layer,
  one answer per place — the same command can't be allow for one agent and
  deny for another in one layer (the two layers cover that); a card
  therefore offers no "always" for a command the workspace already answers
  otherwise for another agent. **The card's "always" says whose grant it
  is**: saved for the asking agent — the click is made in its session, on
  its command — and, where the host holds other agents, a second answer
  beside it saves for every agent (*Always for Hermes*, *Always for all
  agents*, narrow before wide); a grant for one agent joins a rule that
  already allows the command for others, never replaces it. A removed
  agent is named nowhere: a rule for it alone goes with it. The three
  records moved to new keys with this (`storage-keys.ts`): a window on
  the version before reads a rule for one agent as a rule for every agent
  — it keeps its keys, and these are filled from them once. An export
  carries the agents by id, and an import lands them on the ids those
  agents take here, as it does a server's routing. The agent's reply names the rule too
  (refined 2026-11-14, #157): a deny reaches it as "A rule denies the
  command `fortune -s` (rule: `fortune *`)", each deciding rule once and
  without its layer, which means nothing to an agent — told which rule
  stopped it, an agent can say so and stop retrying what the rule matches.
  The user's Reject on the card stays "The user rejected the command …".
- **A rule answers as the user; the mode is the agent's** (decided
  2026-10-08; refined 2026-11-14, #157: a rule keeps the user's authority,
  but the agent is told a rule answered, not the user — see the bullet
  above). An agent's mode decides when it asks — Codex's
  approval presets, Claude's Default vs Accept Edits. Whether the user
  answers that ask by hand or by a rule they set is patchbay's side, and a
  rule wins: it is what the user configured. The workspace stays in the
  scope by default — an opened workspace is one the agent may edit, and agents
  that write through `fs/write_text_file` after asking would otherwise
  show two cards per edit. Under it, an agent's "ask before edits" mode
  (Claude's Default) behaves as its accept-edits one inside the workspace; the
  Settings Edits page says so, and Always ask is how a user hands every
  ask to the agent's mode.
- **The write scope is a list of places, in two layers** (decided
  2026-10-14, #102, superseding one per-workspace choice of workspace /
  workspace + temp / always ask). Each place — the workspace's folders, the
  roots added to a session, the temp dir, a folder the user adds — is
  switched on or off, under a mute (Always
  ask) that sets every place aside without forgetting it. The machine layer
  (`write-scope.ts`, the machine store) holds each place's answer for every
  workspace; the workspace layer (beside the command rules, workspaceState)
  overrides it for that workspace alone, either way — the command rules'
  order. A folder belongs to the layer it was added at: the machine's reach
  every workspace, one a workspace added is its own and the machine never
  lists it; removing one clears that layer's answer and nothing else. A
  switch the machine never set answers by its default: the workspace on,
  everything else off. The workspace and the added roots are two places,
  not one: a root added to a session is most often source to read — a
  framework's code beside the modules being written — so it asks by
  default, which changes the earlier scope, where the added roots rode the
  workspace's approval. One judge reads both (`writeScopeRows`): the broker
  allows a write landing under a place that holds on, and the Settings
  cards show the same rows. Approved folders are not roots: a root widens what
  the agent is told it works in, a write place only answers asks. The
  scope approves; it never protects — outside it a write asks, and the
  agent's mode then decides. Home is deliberately no preset: it holds the
  workspace and the files that keep an edit's effect past the session
  (shell profiles, `~/.ssh`); a folder under it is added by name.
- **A card shows what it approves.** An agent's request asks about a tool
  call, read by the same reader as the session's stream and shown over what
  the transcript already holds for that call (an absent field is unchanged):
  the change it carries to each file, its files, what the call produced, and
  the input it will run with — open while the decision is pending, unless a
  change is there to read instead. A change shows on the card whole or not
  at all: every hunk with three unchanged lines each side when that fits in
  twelve rows of ordinary length (2,000 characters in all), else only its counts — a card that showed part of a change
  would ask for a decision on what it hid. Patchbay's write gate and an
  agent's request render the change alike, and both lead their answers with
  Open diff: the whole change in VS Code's diff editor, from texts the asks
  store holds only while the ask is open; the tabs close when it ends, found
  by reading the open tabs, not remembered. A request a rule decides shows its card too, settled by the rule:
  a rule changes who answers, never what can be read *(decided 2026-12-15,
  #210, refining "never what is visible")*. A settled permission, command or
  write card — one the asks store no longer waits on — folds to one line:
  what was asked and how it ended, which the store hands the card as a fact
  (decided, by you or by a rule with the reasons it gave; stopped;
  withdrawn), never as words; one click opens it whole. A question's card
  keeps its size and carries its ending the same way: one no one answered
  is stopped, apart from one the user cancelled, though the agent is
  answered `cancel` for both. Agent text on a card is masked for values patchbay handed out. A
  request the agent takes back — a permission request, a question, a write
  or a command — settles its card as withdrawn, runs nothing it asked for,
  and is answered request-cancelled; no later click answers it.
  Taken back after the decision, it stays decided and is answered so: what
  the decision allowed may already have run. A closed connection is no
  withdrawal: the cards it leaves read stopped. Patchbay's own write gate
  diffs against what the write replaces — the open editor's buffer, unsaved
  edits included, where one holds the file.
- **The asks store holds every ask** (`asks-store.ts`) from the moment it is
  asked until it ends, and its one writer resolves the card, writes the
  decision audit, and only then answers the agent — an action never runs
  ahead of its record. Which end may move an ask — a rule, the user, a stop,
  the agent's withdrawal, a page reported done — is one declared table; an
  answer that doesn't fit its ask moves nothing. An ask ends with its owner:
  the turn running when it was asked (every turn end answers what that turn
  left open — no card stays clickable after its turn), else its session,
  else — for a question asked on no session, a login's page — its agent's
  connection, its card then on the agent's card in Settings. The broker
  judges: the rules, the write scope, and one small policy per kind of ask
  ([the stores architecture](store-architecture.md#asks)).
- **Whose session an agent names is read once** (`session-owner.ts`): the
  probe's throwaway, the defaults editor's, the user's, or none patchbay
  holds — for a session's updates, its permission requests and its
  questions alike. Only the user's session shows an ask; a throwaway's
  permission is declined (recorded), its question cancelled, and an ask on a
  session patchbay doesn't hold is cancelled and logged.
- **Rules never ride the repo.** Agent and MCP server configs are global,
  developer-owned stores — nothing config-shaped lives in the repo at all, so
  no repo-authored launch command exists to adopt.
- **No aggregate fidelity verdict.** The per-row matrix carries the honest
  data-plane facts (e.g. `fs.writeTextFile` used ⇒ live diff cards work);
  nothing aggregates them into a conduct label. An aggregate would read
  used=false ("hasn't crossed the wire yet") as "acts outside" — false for the
  entire SDK-CLI class, which does fs/terminal internally while routing
  *consent* through `request_permission` faithfully. If a summary ever returns
  it must be born as a data-plane *visibility* read-out ("patchbay sees this
  agent's edits"), never a gate.
- Protocol fact, load-bearing: an agent can route around `fs/write_text_file` via a
  shell command, and at least one bridge does file I/O invisibly regardless of
  client capabilities. `fs/*` is therefore **not a security boundary** — terminal
  gating carries equal rigor, and the matrix shows each agent's actual wire
  conduct row by row rather than silently trusting any of it.
- Allow-once / allow-always / reject inline in chat; when no visible surface shows
  the asking session, the same request surfaces as a native notification. One
  approval surface, wherever the user is looking — and a notification answers
  only when its one line shows everything the card does; otherwise it offers
  Open, and the decision is made at the card (`shared/ask-notice.ts`). The
  strip above the composer, for a card the chat on screen has scrolled away,
  follows the same rule from the same place.
- "Waiting on the user" is one derived fact: the open asks (permission, write,
  terminal, question cards not yet answered) in the canonical transcripts —
  cards only the asks store writes, so none reads open after its ask ended. The
  view badge, the header read-out of the other sessions and the drawer's marks
  read it, so an answer anywhere clears them all. The native notification is
  raised from it — every ask that starts off screen raises one, whatever its
  kind — never by a call each ask site remembers to make. A card a rule
  answers goes out already settled, in the same change that shows it, so it
  never reads as waiting and raises nothing. It cannot follow the
  fact back: VS Code gives an extension no way to close its own notification,
  so one whose ask is answered elsewhere stays until dismissed, and its
  buttons check the ask when pressed — an answer to a settled ask does
  nothing, Open still brings the session up. A deliberate scope decision: the
  one notification an extension can close, a progress notification, carries
  no buttons, so it would drop Open and the inline answers. An ask
  never outlives its connection: when the process it was asked on stops,
  crashes or reconnects, every ask still open on it settles as cancelled —
  otherwise a dead card would hold its session as waiting forever. "On
  screen" is one fact too: the view hosts report each surface's visibility (the
  sidebar and the full-view panel follow the active-session pointer; a
  session's own panel shows that session), and the unseen mark follows it — a turn that
  ends, or an answer that lands with no turn open, where no visible surface
  shows it is unseen until one does.

## Context usage

Visibility only, not control — compaction is internal to each agent. `usage_update`
is **stable in schema v2**: `used` (tokens currently in context) and `size` (window
size) required, `cost` optional — the numerator and denominator of a context gauge.
Emitting it remains optional per agent, so population is uneven in practice: show
what is reported, omit cleanly when absent, never fake it. claude-agent-acp emits
it live mid-stream, so the gauge is a real-time affordance there, not per-turn.
The only guaranteed reset lever is a new session — which is why
concurrent sessions are load-bearing (the PRD's current-release scope), not a luxury.

## Code layout

Atoms first; each directory is one responsibility:

```
src/
  extension.ts    activation entry
  orchestrator/   agents store, sessions store and its transcript stream, MCP-servers store, queue, gates, client pool, broker, stores, extensions
  mcp/            local MCP server + its client-capability adapters, and the stdio-to-HTTP bridge for remote MCP servers
  webview/        agent-view/, settings/ — render only
  shared/         protocol.ts (actions, snapshots, patches), types
```
