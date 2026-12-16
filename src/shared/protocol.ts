// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The one protocol both sides import.
// Webviews are render-only: they send actions, receive snapshots + patches, and
// apply patches with the pure reducers defined here. The orchestrator applies the
// same reducers to its canonical state, so a snapshot is always replay-consistent.

import type { ShownFailure } from "./failure-report";
import type { PatchbayAgentId, PatchbayAskId, PatchbayMcpServerId, PatchbaySessionId } from "./ids";
import type { McpDraft } from "./mcp-config";
import type { AgentScope, AgentScoped } from "./agent-scope";
import type { Reach } from "./reach";
import type { WorkspaceId } from "./workspace";

// ── envelope ─────────────────────────────────────────────────────────────────

export interface SnapshotMsg<S> {
  kind: "snapshot";
  rev: number;
  state: S;
}

export interface PatchMsg<E> {
  kind: "patch";
  rev: number;
  events: readonly E[];
}

export type HostToView<S, E> = SnapshotMsg<S> | PatchMsg<E>;

export type ViewToHost =
  | { kind: "ready" } // mount → request snapshot
  | { kind: "resnapshot" } // revision gap → request fresh snapshot
  | { kind: "applied"; rev: number } // ack: view state now at rev
  | { kind: "action"; action: Action };

// ── actions (fire-and-forget; results come back as state, never as replies) ──

export type ConnectAgentSource =
  | { registryId: string } // an agent from the official ACP registry
  | { command: string } // custom command line that speaks ACP
  | { patchbayAgentId: PatchbayAgentId }; // a saved workspace agent config (Settings Agents)

/** The Settings shell's section ids — protocol-level because the open
 * section is host-owned state (webviews rehydrate
 * from the orchestrator), and because openSettings deep-links by it. */
export type SettingsSectionId =
  | "agents"
  | "matrix"
  | "mcpServers"
  | "preferences"
  | "roots"
  | "importExport"
  | "edits"
  | "commands"
  | "permissions"
  | "audit"
  | "data";

/** What an export carries, picked by the user — each part's stored keys
 * are named by the export's own key table. */
export type ExportPart = "agents" | "mcpServers" | "settings";

/** An imported item against this machine's: not here yet, the same as
 * here, or different from what is here. */
export type ImportItemFate = "new" | "unchanged" | "differs";

/** One item of an import's review. */
export interface ImportItemView {
  /** Names the item within its import — what a tick refers to. */
  id: string;
  part: ExportPart;
  kind: "agent" | "mcpServer" | "preferences" | "commandRule" | "writeLocation" | "savedRoot";
  label: string;
  fate: ImportItemFate;
  /** What differs from this machine's, by what the user calls it. */
  differs: readonly string[];
  /** What the user should know before it lands. */
  flags: readonly string[];
}

/** An import on the Import/Export page, by stage: the file refused (and
 * why), read and set against this machine for the user to pick from,
 * landing, or landed (with what didn't). */
export type ConfigImportView =
  | { id: number; stage: "refused"; fileName: string; reason: string }
  | {
      id: number;
      stage: "review";
      fileName: string;
      /** The version that wrote the file, when it names one. */
      patchbayVersion: string | null;
      /** Written by a newer patchbay: it may hold what this one doesn't know. */
      newer: boolean;
      exportedAt: string | null;
      parts: readonly ExportPart[];
      items: readonly ImportItemView[];
      /** What the file holds that this version couldn't read. */
      unread: readonly string[];
    }
  | { id: number; stage: "applying"; fileName: string }
  | { id: number; stage: "applied"; fileName: string; landed: number; failures: readonly string[] };

/** What a Save makes stick: "workspace" — this workspace joins the ones it
 * is saved for, the default; "everywhere" — every workspace. */
export type SaveScope = "workspace" | "everywhere";

/** The folders new sessions start with, beyond the workspace's own — each
 * with the workspaces it is saved for, in the user's order. `missing` names
 * the saved folders gone from disk as of the last read — each needs the
 * user's action (restore or remove); sessions skip them meanwhile. */
export interface SavedRootsView {
  entries: readonly { path: string; workspaces: Reach<WorkspaceId> }[];
  missing: readonly string[];
}

const NO_SAVED_ROOTS: SavedRootsView = { entries: [], missing: [] };

/** What every saving surface says in a window with no workspace open. */
export const NO_WORKSPACE_TO_SAVE = "No folder open — there is no workspace to save to.";

export type Action =
  /** Opens (or reveals) the Settings panel; `section` additionally navigates
   * it — without it an already-open panel stays on whatever it showed, which
   * reads as a dead click from anywhere that promises a destination. */
  | { kind: "openSettings"; section?: SettingsSectionId }
  /** The Settings nav itself — section state lives host-side so a disposed
   * webview (hidden tab) comes back where the user left it. */
  | { kind: "setSettingsSection"; section: SettingsSectionId }
  | { kind: "connectAgent"; source: ConnectAgentSource }
  | { kind: "restartAgent"; patchbayAgentId: PatchbayAgentId }
  /** Run the agent in this window with another env profile — null: its
   * default. A running agent restarts on it. */
  | { kind: "setAgentProfile"; patchbayAgentId: PatchbayAgentId; profileId: string | null }
  /** The agent's env profiles, whole: an entry without an id is a new
   * one; a profile left out is removed, its values with it. */
  | { kind: "saveAgentProfiles"; patchbayAgentId: PatchbayAgentId; profiles: readonly { id?: string; name: string; env: Readonly<Record<string, string>> }[] }
  | { kind: "stopAgent"; patchbayAgentId: PatchbayAgentId }
  /** One intent, one click: connect if needed — inside the chat pane
   * — then create and activate the session. The picker, the single-agent
   * "+", and the palette's New Session all land here. (Replaced
   * `newSession`, which assumed an already-running agent.) */
  | { kind: "startChat"; patchbayAgentId: PatchbayAgentId }
  | { kind: "dismissChatConnect" }
  /** "Disconnect & erase all data" — explicit and user-triggered,
   * never a lifecycle side effect: the platform has no uninstall hook, so
   * a clean slate before uninstalling is the user's own deliberate act. */
  | { kind: "eraseAllData" }
  /** Writes the picked parts of this machine's configuration to a file the
   * user names in a save dialog. */
  | { kind: "exportConfiguration"; parts: readonly ExportPart[] }
  /** A configuration file the user picked or dropped on the Import card,
   * read where they sit — in a remote window, the machine the editor runs
   * on, which the host's own open dialog can't reach. The host reads it and
   * sets it against this machine for review. */
  | { kind: "readConfigImport"; fileName: string; text: string }
  /** Lands the ticked items of a reviewed import — `take` names them. */
  | { kind: "applyConfigImport"; importId: number; take: readonly string[] }
  | { kind: "dismissConfigImport"; importId: number }
  /** Wire log on/off (Audit page + status bar + palette command). Turning
   * it on goes through the orchestrator's disclosure prompt first — the
   * event confirming `active: true` arrives only after consent. */
  | { kind: "setWireLog"; active: boolean }
  /** Data page mount/refresh: recompute the storage inventory from the
   * live stores and answer with dataInventoryChanged. */
  | { kind: "refreshDataInventory" }
  /** The user is about to read the session list (drawer opening): re-read
   * every running agent's own `session/list` so activity from another
   * window is on the rows — reality at the moment of need, never polled. */
  | { kind: "syncSessions" }
  | { kind: "switchSession"; patchbaySessionId: PatchbaySessionId }
  /** Open the session in its own editor panel — a tab beside the user's
   * files, or floated to a new (auxiliary) window, multi-screen usable.
   * Either way it is apart from the sidebar and does not touch the shared
   * active-session pointer. A session already open that way is brought to
   * the front where it is. */
  | { kind: "detachSession"; patchbaySessionId: PatchbaySessionId; into: "tab" | "window" }
  /** What the session menu offers (session-offers.ts), each where the
   * agent declares it: Fork opens a new session the agent seeds with this
   * one's context; Rename has the agent store the title typed; Delete
   * removes the session from the agent's history, after the user confirms;
   * Close stops its work and takes it off the list. */
  | { kind: "forkSession"; patchbaySessionId: PatchbaySessionId }
  /** Edit a sent prompt: the session forked at the agent's cursor before it
   * — or, for the first prompt, a new one — its words in the new session's
   * composer, sent only when the user sends them. */
  | { kind: "editPrompt"; patchbaySessionId: PatchbaySessionId; blockId: string }
  /** A composer took the edited prompt waiting for it. */
  | { kind: "takeComposerPrefill"; seq: number }
  | { kind: "renameSession"; patchbaySessionId: PatchbaySessionId; title: string }
  /** Keep the session at the top of the lists, or no longer. */
  | { kind: "pinSession"; patchbaySessionId: PatchbaySessionId; pinned: boolean }
  | { kind: "deleteSession"; patchbaySessionId: PatchbaySessionId }
  | { kind: "closeSession"; patchbaySessionId: PatchbaySessionId }
  /** Copy the agent's own id for the session — the one its own tools know
   * it by. The host holds that id; the view never does. */
  | { kind: "copySessionId"; patchbaySessionId: PatchbaySessionId }
  /** `text` is the readable form (transcript + title derivation). `parts`,
   * when present, is the same content with inline file mentions kept
   * positional — the orchestrator turns each `fileRef` into a
   * `resource_link` content block *at its place in the prompt* instead of
   * a chip riding ahead of the prose. Absent for plain text prompts.
   * `draft` is the composer's serialized editor state for these words —
   * kept only while they are held (QueuedPrompt.draft): queued at the
   * door, or back among the held ones after a turn that never started. */
  | { kind: "sendPrompt"; patchbaySessionId: PatchbaySessionId; text: string; parts?: readonly PromptPart[]; draft?: string }
  | { kind: "stopTurn"; patchbaySessionId: PatchbaySessionId }
  /** Cancel a sub-agent's current work — where its agent granted it. */
  | { kind: "cancelSubagent"; patchbaySessionId: PatchbaySessionId; subagentId: PatchbaySessionId }
  /** Remove one still-queued prompt (see QueuedPrompt) before it fires. */
  | { kind: "removeQueuedPrompt"; patchbaySessionId: PatchbaySessionId; promptId: string }
  /** Send a held prompt that waits on the user (QueuedPrompt.cut or
   * QueuedPrompt.stopped). */
  | { kind: "sendHeldPrompt"; patchbaySessionId: PatchbaySessionId; promptId: string }
  /** Take the tail of the queue back into the composer: the row leaves the
   * queue and its editor state becomes the session draft. Tail only — the
   * one row whose place a resend keeps — and only into an empty composer;
   * anything else is a no-op (Copy is the way to merge by hand). */
  | { kind: "reclaimQueuedPrompt"; patchbaySessionId: PatchbaySessionId; promptId: string }
  /** Stage a sent prompt's files again (the prompts chip's Reuse, once its
   * words are back in the composer): images and attached files come back
   * staged under `chipIds` — the ids the composer placed their tokens
   * under, in the prompt's order; what can't is said. */
  | {
      kind: "restagePromptFiles";
      patchbaySessionId: PatchbaySessionId;
      blockId: string;
      chipIds: readonly string[];
      /** The session whose transcript holds the prompt — an edited prompt's,
       * staged again in the session its edit opened. Absent: this one. */
      from?: PatchbaySessionId;
    }
  /** Debounced durable save of the composer's per-session draft. */
  | { kind: "setSessionDraft"; patchbaySessionId: PatchbaySessionId; draft: string }
  /** A Settings card's knob editor expanded (open) or collapsed — the
   * orchestrator's defaults editor opens/ends the throwaway session that
   * reads the agent's surface for the defaults being edited. */
  | { kind: "editAgentDefaults"; patchbayAgentId: PatchbayAgentId; open: boolean }
  | { kind: "resolvePermission"; patchbayAskId: PatchbayAskId; optionId: string }
  | { kind: "resolveDiff"; patchbayAskId: PatchbayAskId; accept: boolean }
  | { kind: "authenticateAgent"; patchbayAgentId: PatchbayAgentId; methodId: string }
  /** Only ever offered when the agent declared `auth.logout` — the spec's
   * "Clients MUST NOT call it" otherwise holds by construction. */
  | { kind: "logoutAgent"; patchbayAgentId: PatchbayAgentId }
  | { kind: "upgradeAgent"; patchbayAgentId: PatchbayAgentId }
  /** An edited agent back on the ACP registry's current entry for the one
   * it was added from. */
  | { kind: "resetAgent"; patchbayAgentId: PatchbayAgentId }
  /** Back to the version the last Upgrade replaced. */
  | { kind: "goBackAgent"; patchbayAgentId: PatchbayAgentId }
  | { kind: "refreshRegistry" }
  /** The user opened the registry search — the list they are about to
   * read is read fresh. */
  | { kind: "browseRegistry" }
  /** `layer` picks which rule list (permission-rules.ts): "workspace"
   * (workspaceState, this repo, evaluated first) or "machine" (machine store,
   * every workspace, the fallback floor). */
  | { kind: "addCommandRule"; rule: CommandRuleView; layer: "workspace" | "machine" }
  | { kind: "removeCommandRule"; rule: Pick<CommandRuleView, "kind" | "pattern">; layer: "workspace" | "machine" }
  /** The agents the named rules of one layer apply to — one rule's chip,
   * or every rule a filter shows, at once. */
  | { kind: "setCommandRulesScope"; rules: readonly Pick<CommandRuleView, "kind" | "pattern">[]; layer: "workspace" | "machine"; agents: AgentScope }
  /** The Terminal commands page's tester: how the rules would judge `line` for
   * `agent` (null: an agent no rule names) — with `draft` among them at
   * its layer, the rule being typed, so its catch shows before it is
   * added. `shell`: what the line runs as (`typedRun`). Answered by
   * `commandJudged`. */
  | { kind: "testCommand"; line: string; shell: TesterShell; agent: PatchbayAgentId | null; draft: RuleMatchView | null }
  /** One place's answer at one layer — null: the layer says nothing of it
   * (the workspace follows the machine — or drops a folder only it
   * added; the machine goes back to the default, or drops its folder). A
   * place the layer already answers keeps the agents its answer is for. */
  | { kind: "setWriteLocation"; location: WriteLocation; layer: "workspace" | "machine"; on: boolean | null }
  /** The agents one layer's answer for a place is for. A place the layer
   * doesn't answer yet is answered as it stands, for those agents. */
  | { kind: "setWriteLocationScope"; location: WriteLocation; layer: "workspace" | "machine"; agents: AgentScope }
  /** One layer's always-allow switch. */
  | { kind: "setAlwaysAllowCommands"; layer: "workspace" | "machine"; on: boolean }
  /** What a command no rule decides gets, at one layer — null (a
   * workspace only): as the machine has it. */
  | { kind: "setUnruledCommands"; layer: "workspace" | "machine"; verdict: RuleVerdictView | null }
  /** Always-allow off wherever it is on — the indicator's one click. */
  | { kind: "stopAlwaysAllowCommands" }
  /** What an agent's own request of one kind gets, at one layer — null (a
   * workspace only): as the machine has it. */
  | { kind: "setPermissionAnswer"; layer: "workspace" | "machine"; toolKind: PermissionKind; verdict: RuleVerdictView | null }
  /** File writes' add: the folder picker opens host-side, and the folder
   * lands switched on at `layer` — one added for this workspace is this
   * workspace's own, never on the machine's list. */
  | { kind: "pickWriteFolder"; layer: "workspace" | "machine" }
  /** Preferences: partial patch in, the
   * orchestrator answers `preferencesChanged` with the complete stored
   * object — the webview never assumes its own write landed. */
  | { kind: "setPreferences"; patch: Partial<PreferencesView> }
  /** An agent surface's audio standing: whether the user has touched it
   * since its page loaded (Chromium lets only a surface the user has
   * touched start audio). Sent as the page loads and again on its first
   * touch; `surface` is the id its host gave it. */
  | { kind: "surfaceActivation"; surface: string; activated: boolean }
  /** The user's answer to an elicitation card, in the wire's own
   * vocabulary: accept carries what they typed (reviewed and editable
   * until they press it), decline is a refusal, cancel is a dismissal.
   * Decline and cancel are different answers and the agent is told which. */
  | { kind: "resolveElicitation"; patchbayAskId: PatchbayAskId; answer: ElicitationAnswer }
  /** Open an accepted link's page again (the tab was closed mid-flow).
   * Names the card, never the address: the host opens the link it holds. */
  | { kind: "reopenElicitationLink"; patchbayAskId: PatchbayAskId }
  | { kind: "addSelectionContext"; patchbaySessionId: PatchbaySessionId }
  | { kind: "addFileContext"; patchbaySessionId: PatchbaySessionId }
  /** A prompt box gave these staged chips their tokens (`ContextChip.placed`). */
  | { kind: "markChipsPlaced"; patchbaySessionId: PatchbaySessionId; chipIds: readonly string[] }
  | { kind: "addDiagnosticsContext"; patchbaySessionId: PatchbaySessionId }
  | { kind: "reloadSession"; patchbaySessionId: PatchbaySessionId }
  /** One action for every knob — the UI never knows
   * whether a knob rides ACP's config-option surface or the legacy modes
   * fallback; the orchestrator's knob processor (knobs.ts) routes it. */
  | { kind: "setSessionKnob"; patchbaySessionId: PatchbaySessionId; knobId: string; value: string | boolean }
  /** `name` is the one the server goes to agents under — final once added.
   * Each add carries who gets it: the workspaces it is on in, then the
   * agents it is routed to. */
  | {
      kind: "connectCatalogKey";
      catalogId: string;
      name: string;
      token: string;
      url?: string;
      routing: McpServerRoutingView;
      workspaces: Reach<WorkspaceId>;
    }
  | {
      kind: "connectCatalogOAuth";
      catalogId: string;
      name: string;
      url?: string;
      routing: McpServerRoutingView;
      workspaces: Reach<WorkspaceId>;
    }
  /** An add card's server — checked before it is stored, signed in first
   * with `signIn` (the server asked for it). `card` is the card's own key
   * for the attempt, minted by the view, so the outcome finds its card. The
   * id is minted orchestrator-side — the storage/SecretStorage key, an
   * internal concern the user never names; the name is cut to what agents
   * keep, and one another server holds gets a number. */
  | {
      kind: "addCustomMcpServer";
      card: string;
      name: string;
      draft: McpDraft;
      routing: McpServerRoutingView;
      workspaces: Reach<WorkspaceId>;
      signIn: boolean;
    }
  /** A custom server's edit, from the same form — checked as an add is. */
  | { kind: "updateMcpServer"; patchbayMcpServerId: PatchbayMcpServerId; draft: McpDraft; signIn: boolean }
  /** Abandons an add under way — nothing is stored, and a browser tab
   * still open dies unanswered — or dismisses its outcome: a failure's
   * note, or the server it made. `key` is the store's own, read off the
   * published connect, never built here. */
  | { kind: "cancelMcpServerConnect"; key: string }
  /** A sign-in link the user pasted into the card of the connect under
   * `key`, which waits on the browser. */
  | { kind: "pasteSignInLink"; key: string; link: string }
  /** Disconnect and remove are the same act — the full clear (config +
   * credential + env): the server is gone, curated or custom; its catalog
   * entry stays, ready to connect again. The non-destructive option is
   * switching it off where it is on, below. */
  | { kind: "removeMcpServer"; patchbayMcpServerId: PatchbayMcpServerId }
  /** The workspaces a server is on in — Settings' choice, which lasts. */
  | { kind: "setMcpServerWorkspaces"; patchbayMcpServerId: PatchbayMcpServerId; workspaces: Reach<WorkspaceId> }
  | { kind: "setMcpServerRouting"; patchbayMcpServerId: PatchbayMcpServerId; routing: McpServerRoutingView }
  /** Pins an http-backed server to patchbay's stdio bridge ("bridge")
   * or lets declaring agents connect directly ("auto") — the escape hatch
   * for an agent whose declared mcp.http support is broken in practice. */
  | { kind: "setMcpServerTransport"; patchbayMcpServerId: PatchbayMcpServerId; transport: "auto" | "bridge" }
  /** Re-runs the connect-time tool probe (patchbay's own MCP client
   * handshake with the server) — a free read, no agent involved. */
  | { kind: "probeMcpServer"; patchbayMcpServerId: PatchbayMcpServerId }
  /** Copies the server as a `{"mcpServers": {name: entry}}` document — the
   * shape other clients take, and the add card reads back. */
  | { kind: "copyMcpServerJson"; patchbayMcpServerId: PatchbayMcpServerId }
  /** Open an agent-reported tool-call diff in VS Code's native diff editor. */
  | { kind: "openToolCallDiff"; patchbaySessionId: PatchbaySessionId; toolCallId: string; path: string }
  /** Open what a pending ask would change — a proposed write, or the diffs
   * an agent's permission request carries — in VS Code's native diff
   * editor, one tab per file, closed when the ask ends; a no-op once it
   * has. */
  | { kind: "openProposedDiff"; patchbayAskId: PatchbayAskId }
  /** Open a file in the editor by absolute path — the read-out strip's
   * files-panel rows (the view never touches fs). `line` is the location's
   * 1-based line — absent opens at the top. */
  | { kind: "openFile"; path: string; line?: number }
  /** Open an image of the transcript in the editor, by its name in the
   * attachments stash — the view knows the name, never where the stash
   * is. */
  | { kind: "openAttachment"; file: string }
  /** Open a local link in agent text — a path or a file: URI, as the agent
   * wrote it. The host resolves it against where that transcript's agent
   * works (a sub-agent's when `subagentId`), which the view doesn't know. */
  | { kind: "openLink"; patchbaySessionId: PatchbaySessionId; subagentId?: PatchbaySessionId; href: string }
  /** Open a rendered mermaid SVG as an editor-area panel — the in-chat
   * fullscreen maxes out at the sidebar column; the files area is where a
   * big diagram can breathe. */
  | { kind: "openDiagram"; svg: string }
  /** A plan the agent wrote as a document, whole in an editor tab — read
   * from what the session holds when the tab asks. */
  | { kind: "openPlanDocument"; patchbaySessionId: PatchbaySessionId; planId: string }
  /** A webview-side runtime error (uncaught, rejection, CSP violation) —
   * logged to the Patchbay Output channel, the durable record the in-view
   * "errors (N)" chip points at. */
  | { kind: "reportWebviewError"; view: "agent-view" | "settings"; message: string }
  /** The user reports a failure from where it is shown: the host builds
   * the report — the failure, the versions, the machine — and opens it
   * where reports go, for the user to review and send. */
  | { kind: "reportFailure"; failure: ShownFailure }
  /** The form's full desired config, `env` included — what is in the box
   * is what gets stored. `commandLine`: the launch line as typed, only when
   * the user changed it — without one the stored command stays. */
  | { kind: "addOrUpdateAgentConfig"; config: AgentConfigView; commandLine?: string }
  | { kind: "removeAgentConfig"; patchbayAgentId: PatchbayAgentId }
  /** Drag-drop reorder from Settings — `ids` is the full list order as the
   * view sees it at drop time; the store keeps unnamed records at the tail. */
  | { kind: "reorderAgentConfigs"; patchbayAgentIds: readonly PatchbayAgentId[] }
  | { kind: "reorderMcpServers"; patchbayMcpServerIds: readonly PatchbayMcpServerId[] }
  | { kind: "addContextRoot"; patchbaySessionId: PatchbaySessionId }
  /** The MCP chip: a configured server given to this session only — or
   * taken back. A session's servers ride its open, so either reaches the
   * agent at the session's next open. */
  | { kind: "addSessionMcpServer"; patchbaySessionId: PatchbaySessionId; patchbayMcpServerId: PatchbayMcpServerId }
  | { kind: "removeSessionMcpServer"; patchbaySessionId: PatchbaySessionId; patchbayMcpServerId: PatchbayMcpServerId }
  | { kind: "removeContextRoot"; patchbaySessionId: PatchbaySessionId; path: string }
  /** Saved roots — the folders new sessions start with. `saveRoot` is the
   * roots chip's shortcut for a root already on the session; `pickSavedRoot`
   * is Settings' add, and `replaceSavedRoot` its change of one entry's
   * folder in place, where it is saved kept — both through the native
   * folder picker; where a folder is saved, and removing it, live in
   * Settings alone. */
  | { kind: "saveRoot"; path: string; scope: SaveScope }
  | { kind: "pickSavedRoot"; scope: SaveScope }
  | { kind: "replaceSavedRoot"; path: string }
  | { kind: "setSavedRootWorkspaces"; path: string; workspaces: Reach<WorkspaceId> }
  | { kind: "unsaveRoot"; path: string }
  /** Byte-carrying attachment adds, both produced by the composer's one
   * ingress processor (composer/ingress.ts) — validated, size-capped, and
   * (for images) normalized there, so the orchestrator never receives bytes
   * it would have to guess about. `base64` is always the raw payload. */
  | { kind: "addImageContext"; patchbaySessionId: PatchbaySessionId; base64: string; mimeType: string; label: string }
  /** An externally-dropped non-image file: bytes with no host path (browsers
   * hide dropped files' paths, and a client-side path means nothing to a
   * remote host anyway) — the orchestrator stages them to a temp file and
   * the chip rides the prompt as a resource_link to it. Empty mimeType =
   * the platform didn't know; it stays unknown, never guessed. */
  | { kind: "addDroppedFileContext"; patchbaySessionId: PatchbaySessionId; name: string; mimeType: string; base64: string }
  /** The composer's "Attach files…" and "Attach folder…": what is picked
   * is linked where it is, a folder as a folder and an image as a file —
   * a pick is always a link; paste or drop is how bytes are sent. Two
   * picks because the platform's dialog selects files or folders, never
   * both at once. */
  | { kind: "addFilePickerContext"; patchbaySessionId: PatchbaySessionId; pick: "files" | "folder" }
  /** The `@` mention picker's workspace tier: the webview never touches the
   * filesystem — it asks, the orchestrator runs
   * `workspace.findFiles` and answers with workspaceFilesListed. */
  | { kind: "queryWorkspaceFiles"; query: string };

/** Words held at the turn-start door — a prompt sent mid-turn, after a
 * sign-out, or behind other held words. Held orchestrator-side with a
 * durable copy (the session-continuity row), released one per turn end,
 * on sign-in, or on opening the session; the view carries it only to
 * render the pending rows. Only the user discards: Stop or close clears the
 * queue, the row's × removes one, and the tail's take-back returns one to
 * the composer. */
export interface QueuedPrompt {
  id: string;
  text: string;
  parts?: readonly PromptPart[];
  /** The composer's own form of these words (serialized editor state, the
   * same opaque copy `drafts` holds) — so the tail row can be taken back
   * into the composer exactly, tokens and all. Absent on rows held before
   * the composer started sending it; those copy and fire, never reclaim. */
  draft?: string;
  /** The chips these words place (`parts`), taken off the session when
   * they were held — a held prompt sends its own, never what is staged
   * when it fires. Absent on direct words: a turn takes what is staged. */
  chips?: readonly PersistedChip[];
  /** The words of a turn its agent's death cut off, after they were sent —
   * the agent may or may not have them. They wait at the front for the
   * user to send again or remove, never fired on their own, and the words
   * held behind them wait too. */
  cut?: true;
  /** Words held when the user stopped the turn: the queue pauses on them —
   * the front of what was held waits for the user's Send, and the words
   * behind it wait too. A prompt the user sends meanwhile goes ahead of
   * them and ends the pause. */
  stopped?: true;
}

/** A context chip as persisted in the session-continuity store. Bytes never
 * enter the store: an image's, and a dropped file's, land in the session's
 * own folder at ingress, and the row carries the path; a picked file is
 * linked where it is. A path whose file is gone drops on rehydration,
 * logged, never an error. */
export type PersistedChip = { placed?: true } & (
  | { kind: "selection" | "file" | "diagnostics"; id: string; label: string; content: string; sourceUri?: string }
  | { kind: "image"; id: string; label: string; mimeType: string; path: string }
  | { kind: "attachment"; id: string; label: string; name: string; path: string; mimeType?: string }
);

/** The survives-reload family: session-scoped state the wire cannot
 * re-report (agents reset knobs on load; roots are the list this client
 * intends to send at the next open, and a `session/list` row reporting
 * the session's roots replaces it — most agents report none; queue,
 * chips, and draft are user-staged input that exists nowhere else).
 * One row per session in stores/session-continuity.ts, dropped when the
 * session leaves for good. */
export interface SessionContinuity {
  knobs?: KnobSeed;
  roots?: readonly string[];
  /** MCP servers given to this session only, besides the ones on in its
   * workspace — the MCP chip's, sent at every open of the session. */
  mcpServers?: readonly PatchbayMcpServerId[];
  queue?: readonly QueuedPrompt[];
  chips?: readonly PersistedChip[];
  draft?: string;
  /** The agent's own id for the session this one was forked from — no
   * list or session info carries it, so it is kept from the fork on. */
  forkedFrom?: string;
  /** The user keeps the session at the top of the lists. */
  pinned?: true;
}

/** One positional piece of a composed prompt (sendPrompt `parts`). */
export type PromptPart =
  | { kind: "text"; text: string }
  /** An inline `@file` mention — sent as a `resource_link` content block at
   * this position; the agent reads it through the brokered fs path itself. */
  | { kind: "fileRef"; path: string }
  /** A staged attachment's place: the chip of this id, sent at this
   * position in the form its kind takes. One that names no chip the words
   * carry sends nothing. */
  | { kind: "chip"; id: string };

// ── Settings Agents — agent launch config (add, edit, and
// remove agents, including launch configuration per agent). Agents are
// developer-env, not code-env: global to this machine (stores/
// agent-configs.ts), never repo-committed. Deliberately no per-workspace
// scoping — binding to workspaces (not repos) may return later as an
// opt-in; today global-only keeps one honest visibility rule. ──────────────

export interface AgentLinkView {
  distributionKind: "npx" | "uvx" | "binary";
  pinnedVersion: string;
}

/** One env profile of an agent: its name, under an id that outlives a
 * rename, and its values. */
export interface AgentProfileView {
  id: string;
  name: string;
  env: Readonly<Record<string, string>>;
}

export interface AgentConfigView {
  id: PatchbayAgentId;
  name: string;
  command: string;
  args: readonly string[];
  /** Launch env, values included. They live in SecretStorage and ride the
   * Settings channel only — the owner typed them and reads them back; the
   * form shows what is stored and saves what is in the box. */
  env: Readonly<Record<string, string>>;
  /** The agent's env profiles — named sets of env values laid over `env`
   * at start, one per account, say — their values like `env`'s: the
   * owner's, on the Settings channel only. */
  profiles: readonly AgentProfileView[];
  /** Connect this agent when the window opens. Per-agent and opt-in —
   * superseded the native `acpPatchbay.defaultAgent` setting. */
  autoConnect: boolean;
  /** Per-agent session defaults, keyed by knob id (the agent's own
   * config-option id, or knobs.ts's MODE_KNOB_ID on the modes-fallback
   * surface) — never by semantic category, which ACP defines as UX-only. */
  defaults: KnobSeed;
  /** The ACP registry entry the agent was added from, kept through an edit
   * of its command — the card's registry row, and Reset's way back. Null
   * for an agent added as a custom command. */
  origin: string | null;
  /** The registry version the agent is pinned to — null for a custom
   * command, and once its command was edited. The update comparison reads
   * the store's copy orchestrator-side and arrives on the row. */
  link: AgentLinkView | null;
  /** The version Back to previous returns to — the one the last Upgrade
   * replaced; null when there is none. */
  previousVersion: string | null;
  /** `agentInfo.version` last captured at connect — what the used-
   * capability cache is actually keyed against (reality over the pinned
   * ask); null until connected at least once. */
  lastSeenVersion: string | null;
}

// ── MCP servers ─────────────────────────────────────────────────────────────

/** Three reaches: "auto" = every agent; an id list = exactly these agents;
 * `{ except }` = every agent minus the listed ones. *(Supersedes the
 * fully-brokered gate, 2026-07-12: fidelity measured the data plane — do the
 * agent's file/terminal bytes proxy through patchbay — while the gate's
 * motive was control-plane consent, which the permission broker already
 * carries for every request_permission-routing agent; the conflation
 * structurally excluded the whole SDK-CLI class from auto forever.)* */
export type McpServerRoutingView = Reach<PatchbayAgentId>;

/** Result of patchbay's own connect-time MCP handshake with a server
 * (initialize + tools/list, no agent, no LLM turn). A point-in-time read of
 * the server — always shown with its timestamp, never as a timeless fact. */
export type McpServerProbeView =
  | {
      status: "ok";
      at: string;
      serverName: string;
      serverVersion: string;
      tools: readonly { name: string; description: string }[];
    }
  | { status: "failed"; at: string; reason: string };

export interface McpServerView {
  id: PatchbayMcpServerId;
  name: string;
  sourceKind: "catalog" | "custom-stdio" | "custom-http";
  catalogId?: string;
  /** The launch line for a custom-stdio server, or the endpoint URL for a
   * custom-http one — shown mono on the card. */
  command?: string;
  /** A token exists in SecretStorage — never assumed from a pasted/shared
   * config (a shared config carries no
   * credential; connecting is always this user's own explicit act). */
  connected: boolean;
  /** Signed in through the server's own sign-in — its token is this
   * machine's, never copied or exported. */
  signedIn: boolean;
  /** The workspaces it is on in. Off in a workspace keeps config +
   * credential; no session there gets the server. */
  workspaces: Reach<WorkspaceId>;
  /** On in this window's workspace — the store's reading of `workspaces`. */
  onHere: boolean;
  routing: McpServerRoutingView;
  /** "auto" = agents declaring mcp.http connect directly (URL passed
   * through); "bridge" = pinned to patchbay's stdio bridge. Absent meaning
   * for custom-stdio (always handed through as-is). */
  transport: "auto" | "bridge";
  /** Last tool probe — patchbay's own MCP handshake with this server
   * (provider-side truth: "reachable, N tools", never "working in your
   * sessions"). Absent = never probed this session. */
  probe?: McpServerProbeView;
  /** What the server's line holds: a probe running or waiting, a remove
   * under way — its busy state. */
  busy: readonly McpServerWork[];
  /** Present for custom servers only: what the edit form opens with, env
   * and header values included — the owner typed them and reads them back.
   * OAuth tokens (flow-minted) never appear. */
  draft?: McpDraft;
}

export interface CatalogEntryView {
  id: string;
  name: string;
  /** What the server is for, one line (catalog data) — shown on the row,
   * searched by the catalog filter. */
  description: string;
  /** The vendor's mark (mcp-catalog.ts — the curated-only exception to
   * the Codicons rule): monochrome SVG path data rendered inline with
   * fill=currentColor, so color follows text like a codicon. Every entry
   * has one. */
  brandIcon: { viewBox: string; path: string };
  /** At least one auth mechanism is open to us and an endpoint can exist
   * (fixed or user-supplied). Figma remote is the honest false today. */
  connectable: boolean;
  /** Per-entry honesty, shown on the card (gated DCR, vendor prerequisites). */
  note: string;
  docsUrl: string;
  /** The user pastes their account's endpoint at connect (Supabase, Augment). */
  userUrl: boolean;
  /** Static-key mode offered — hint says where to get a key; keyUrl is the
   * issuing page, rendered as a clickable link ("" = none known). */
  headerAuth: { hint: string; keyUrl: string } | null;
  /** MCP-spec OAuth with open DCR verified for this vendor. */
  oauth: boolean;
  /** Verified official local server, offered as a prefill into the custom
   * add form (never auto-run). Two shapes: a stdio command (structured so
   * the prefill never re-parses a joined line; `envKeys` names the vars the
   * user must fill) or a local HTTP endpoint served by the vendor's own
   * desktop app (Figma). Null = none verified. */
  local:
    | { kind: "stdio"; command: string; args: readonly string[]; envKeys: readonly string[]; note: string }
    | { kind: "http"; url: string; note: string }
    | null;
}

/** One of patchbay's own servers — given to every session, never stored,
 * so nothing about it is the user's to edit. What it serves is read the
 * way a user server's is: patchbay's own handshake with the spawn every
 * agent is handed. */
export interface BuiltinMcpServerView {
  id: PatchbayMcpServerId;
  name: string;
  /** Absent = not checked yet this session. */
  probe?: McpServerProbeView;
  busy: readonly McpServerWork[];
}

/** A failure to reach an MCP server, as it was seen: when, and why. */
export interface McpFailureView {
  at: string;
  reason: string;
}

/** One configured MCP server as the MCP chip names it. `unreachable`:
 * patchbay's own last check of it failed — absent when it passed, or none
 * was made. */
export interface McpServerListedView {
  id: PatchbayMcpServerId;
  name: string;
  workspaces: Reach<WorkspaceId>;
  unreachable?: McpFailureView;
}

/** A session's MCP servers (AgentViewState.sessionMcp). `given`: what its
 * last open handed the agent, the built-in server first — null before it
 * has opened in this window. `added`: given to this session alone.
 * `bridged`: those of `given` the agent reaches through patchbay's bridge
 * — the only ones whose traffic patchbay sees; the agent connects to the
 * rest itself, and says nothing of how that went. `failing`: the bridged
 * ones whose requests are failing for this session now, each with its
 * reason — cleared by a request that gets through, and by the next open. */
export interface SessionMcpView {
  given: readonly PatchbayMcpServerId[] | null;
  added: readonly PatchbayMcpServerId[];
  bridged: readonly PatchbayMcpServerId[];
  failing: Readonly<Record<string, McpFailureView>>;
}

/** What an MCP server's line can hold. */
export type McpServerWork = "probe" | "remove";

/** An add under way, failed or done — a curated entry's, an add card's,
 * a server's edit: the MCP-servers store's live facts, published with the
 * servers. A running one is what the store's connect line holds; a failed
 * or done one stays until dismissed or tried again. `subject` is the
 * catalog id, the add card's key or the server's id. A running one with
 * `awaitingSignIn` waits on the browser for its sign-in — its card takes
 * the link pasted from another window, `linkRefused` saying why the last
 * one was turned away. A failure with `signIn` was the server asking for a
 * sign-in; a done one names the `server` it stored. */
export interface McpServerConnectView {
  key: string;
  kind: "catalog" | "custom" | "server";
  subject: string;
  status: "running" | "failed" | "added";
  awaitingSignIn?: true;
  linkRefused?: string;
  reason?: string;
  signIn?: true;
  server?: PatchbayMcpServerId;
}

// ── revision application (view side; pure, unit-tested) ─────────────────────

export interface Versioned<S> {
  rev: number;
  state: S;
}

export type ApplyResult<S> =
  | { kind: "ok"; next: Versioned<S> }
  | { kind: "gap" } // missed patches — discard and resnapshot
  | { kind: "stale" }; // duplicate/out-of-date message — ignore

export function applyHostMessage<S, E>(
  reduce: (state: S, event: E) => S,
  current: Versioned<S> | null,
  msg: HostToView<S, E>,
): ApplyResult<S> {
  if (msg.kind === "snapshot") {
    if (current !== null && msg.rev < current.rev) return { kind: "stale" };
    return { kind: "ok", next: { rev: msg.rev, state: msg.state } };
  }
  if (current === null) return { kind: "gap" }; // patch before any snapshot
  if (msg.rev <= current.rev) return { kind: "stale" };
  if (msg.rev > current.rev + 1) return { kind: "gap" };
  let state = current.state;
  for (const event of msg.events) state = reduce(state, event);
  return { kind: "ok", next: { rev: msg.rev, state } };
}

// ── coalescing hook (bus merges consecutive events when the hook says so) ───

export type CoalesceHook<E> = (prev: E, next: E) => E | null;

// ── shared domain vocabulary ─────────────────────────────────────────────────

/** `untested` = config exists, never initialized successfully at any
 * version — the arm `stopped` used to lie about. Connection status
 * lives here, NOT in the capability matrix: a `CapabilityCell` has no error
 * arm and its used-state is version-keyed persisted — a "connection" row
 * would light up for a dead process. This is live process state; the matrix
 * is durable proven-ness of the declared surface. */
export type AgentStatus = "untested" | "running" | "stopped" | "crashed" | "reconnecting";

/** The agent has a process — running, or starting: what the connection
 * answers for, and what there is to stop. */
export const processUp = (status: AgentStatus | undefined): boolean => status === "running" || status === "reconnecting";

/** A registry agent's newer version than the one its config pins — never
 * applied on its own; Upgrade is always the user's click. */
export interface AgentUpdate {
  from: string;
  to: string;
}

/** An account or credential an agent says it has configured — for display
 * alone (ACP's `auth/status`): never an identifier, never a reason to sign
 * in, never logged. `active`: in use by default. */
export interface AuthAccountView {
  label: string;
  active: boolean;
  description?: string;
  name?: string;
  email?: string;
  organization?: string;
}

export interface AgentSummary {
  id: PatchbayAgentId;
  name: string;
  /** The ACP registry entry the agent was added from — null for a custom
   * command. */
  origin: string | null;
  status: AgentStatus;
  /** Human-readable status context, e.g. "exited 1 · 14:07". */
  detail?: string;
  /** The process's own last words (stderr tail), present on crash — the
   * reason readable inline, no Output panel required. */
  stderr?: readonly string[];
  /** The launch command line (shown mono): as spawned while a process runs
   * or starts, as configured otherwise — what the next Connect runs. */
  command?: string;
  /** True while a standing auth lock exists for this agent — raised by a
   * wire `auth_required` or a witnessed logout, cleared only by evidence
   * that actually bears on it (the orchestrator's authority table; a
   * reconnect or a lazy-auth agent's session/new success clears nothing).
   * Survives disconnect and reload: the lock persists machine-side.
   * Distinct from the `auth` capability row: this is "blocked right now,"
   * that row is "has this ever been used successfully." */
  needsAuth: boolean;
  /** True while the standing lock holds the agent's prompts instead of
   * sending them — a logout witnessed in patchbay, until a sign-in. Any
   * other lock leaves prompts going: a prompt is what tells whether the
   * credentials work, completing clears the lock and failing raises it
   * again. Decided by the orchestrator, read as given. */
  promptsHeld: boolean;
  /** The env profile this window runs the agent with — absent: its
   * default. `gone`: the profile this window chose was removed, so the
   * agent runs with its default. */
  profile?: { id: string; name: string } | { gone: true };
  /** The accounts the agent says it is set up with (ACP's `auth/status`),
   * as last said on this connection — absent where the agent doesn't say
   * or isn't running. Display only. */
  accounts?: readonly AuthAccountView[];
  /** The `auth_required` error's own message — the agent's login
   * instruction in its words. The only guidance that exists when an agent
   * declares no actionable auth method (Auggie logged out: "run `auggie
   * login` from your terminal"). Cleared with needsAuth. */
  authReason?: string;
  /** Declared/used per capability row: what the agent's connection in this
   * window declared, with the marks earned against its version. Absent
   * until it has connected in this window. */
  capabilities?: CapabilityMatrix;
  /** When that connection's `initialize` answered — the matrix's "reset
   * <time>" chip. */
  capabilitiesResetAt?: string;
  /** The `initialize` response's negotiated protocol version. */
  protocolVersion?: number;
  /** Declared auth methods — the Log-in button's source (the runnable kinds
   * are AuthMethodView's docstring); empty until it has connected. */
  authMethods: readonly AuthMethodView[];
  /** What is known of the agent's version — the version chip. */
  version: AgentVersion;
  /** A newer registry version than the agent's pin — the version chip
   * turns into the upgrade, never applied on its own; absent when there is
   * none. */
  update?: AgentUpdate;
  /** What the agent's queue holds for it: the operation running first,
   * then the ones waiting their turn — empty while it is idle. The views'
   * one busy state for the agent. */
  busy: readonly AgentWork[];
}

/** An agent's version as two facts in two naming schemes — shown side by
 * side, never compared: a registry's `0.36.0` may report itself as
 * `0.36.0 (commit 7c61e5bb)`. */
export interface AgentVersion {
  /** The registry version its link pins — what an update is measured
   * against. Registry agents only. */
  pinned?: string;
  /** What it reported in `initialize` at its last connect. */
  reported?: string;
}

/** The operations that move an agent's version: Upgrade, Reset to the ACP
 * registry, Back to previous. */
const VERSION_MOVES = ["upgrade", "reset", "goBack"] as const;
export type VersionMove = (typeof VERSION_MOVES)[number];
export const isVersionMove = (kind: string): kind is VersionMove => (VERSION_MOVES as readonly string[]).includes(kind);

/** One operation an agent's queue holds, as the views show it. */
export type AgentWork =
  | { kind: "connect" | "restart" | "login" | "logout" | "stop" | "remove" | "switchProfile" }
  | {
      kind: VersionMove;
      /** The version it installs, while known: the one it moves to, then
       * the new pin once saved. */
      to?: string;
    };

/** What stands around the rules. `alwaysAllow`: every command runs, the
 * rules and `unruled` set aside without being forgotten. `unruled`: what
 * a command no rule decides gets — and a part of a line whose commands
 * can't be seen, which no rule can decide either. Ask is how it starts. */
export interface CommandPolicyView {
  alwaysAllow: boolean;
  unruled: RuleVerdictView;
}

export const DEFAULT_COMMAND_POLICY: CommandPolicyView = { alwaysAllow: false, unruled: "ask" };

/** The policy as each layer holds it, and as it comes out for this
 * workspace: always-allow on where either layer has it on; a command no
 * rule decides gets the workspace's answer where it gives one (null: it
 * follows the machine's). */
export interface CommandPolicyLayersView {
  machine: CommandPolicyView;
  workspace: { alwaysAllow: boolean; unruled: RuleVerdictView | null };
  effective: CommandPolicyView;
}

export const DEFAULT_COMMAND_POLICY_LAYERS: CommandPolicyLayersView = {
  machine: DEFAULT_COMMAND_POLICY,
  workspace: { alwaysAllow: false, unruled: null },
  effective: DEFAULT_COMMAND_POLICY,
};

export function effectiveCommandPolicy(machine: CommandPolicyView, workspace: CommandPolicyLayersView["workspace"]): CommandPolicyView {
  return { alwaysAllow: machine.alwaysAllow || workspace.alwaysAllow, unruled: workspace.unruled ?? machine.unruled };
}

/** Commands run without anyone being asked: always-allow is on, or a
 * command no rule decides is allowed. */
export function commandsRunUnasked(policy: CommandPolicyView): boolean {
  return policy.alwaysAllow || policy.unruled === "allow";
}

/** The kinds of an agent's own permission request the Permissions page
 * answers — every kind but the two the file-write scope judges (edit,
 * read), in the order the page lists them. */
export type PermissionKind = Exclude<ToolCallKind, "edit" | "read">;
export const PERMISSION_KINDS = ["execute", "delete", "move", "fetch", "search", "think", "switch_mode", "other"] as const satisfies readonly PermissionKind[];
// Every such kind is listed: one missing doesn't build.
void (true satisfies [Exclude<PermissionKind, (typeof PERMISSION_KINDS)[number]>] extends [never] ? true : never);

export const isPermissionKind = (kind: ToolCallKind): kind is PermissionKind => (PERMISSION_KINDS as readonly string[]).includes(kind);

/** What an agent's own request of each kind gets: ask (a card), allow (its
 * allow-once option), or deny (its reject-once option). Ask is how every
 * kind starts. */
export type PermissionPolicyView = Readonly<Record<PermissionKind, RuleVerdictView>>;

const kindsAll = <V>(value: V): Readonly<Record<PermissionKind, V>> =>
  Object.fromEntries(PERMISSION_KINDS.map((k) => [k, value])) as Record<PermissionKind, V>;

export const DEFAULT_PERMISSION_POLICY: PermissionPolicyView = kindsAll<RuleVerdictView>("ask");

/** The answers as each layer holds them, and as they come out for this
 * workspace: the workspace's answer for a kind where it gives one (null:
 * it follows the machine's). */
export interface PermissionPolicyLayersView {
  machine: PermissionPolicyView;
  workspace: Readonly<Record<PermissionKind, RuleVerdictView | null>>;
  effective: PermissionPolicyView;
}

export const DEFAULT_PERMISSION_POLICY_LAYERS: PermissionPolicyLayersView = {
  machine: DEFAULT_PERMISSION_POLICY,
  workspace: kindsAll<RuleVerdictView | null>(null),
  effective: DEFAULT_PERMISSION_POLICY,
};

export function effectivePermissionPolicy(machine: PermissionPolicyView, workspace: PermissionPolicyLayersView["workspace"]): PermissionPolicyView {
  return Object.fromEntries(PERMISSION_KINDS.map((k) => [k, workspace[k] ?? machine[k]])) as Record<PermissionKind, RuleVerdictView>;
}

/** The kinds an agent's requests are allowed without anyone being asked. */
export function permissionsAllowedUnasked(policy: PermissionPolicyView): PermissionKind[] {
  return PERMISSION_KINDS.filter((k) => policy[k] === "allow");
}

/** The live-selection indicator's data (the ghost chip): every selection
 * of the editor the user is in, down the file — never none. Position only,
 * never the text — the text is read host-side at the moment the user
 * solidifies it, not streamed on every cursor move. */
export interface LiveSelectionView {
  file: string;
  ranges: readonly { startLine: number; endLine: number }[];
}

export interface OpenEditorView {
  file: string;
  dirty: boolean;
}

/** One of `initialize`'s declared `authMethods` (ACP schema, stable).
 * `kind` discriminates what patchbay can do with it: "agent" (the wire's
 * absent or `"agent"` type — the agent handles auth itself via
 * `authenticate`), "terminal-recipe" (a parseable `_meta["terminal-auth"]`
 * recipe — adopted extension, meta.ts; patchbay runs the recipe in a
 * VS Code terminal, never calls `authenticate` on it), and "terminal"
 * (the spec's terminal type; patchbay re-runs the agent's own spawn command
 * with the method's args appended, in a terminal, and likewise never calls
 * `authenticate` on it) are actionable. A method that is both — a spec
 * terminal carrying a recipe for clients without `auth.terminal` — is
 * "terminal"; "terminal-recipe" is a recipe with no valid typed half. The recipe/args stay
 * orchestrator-side — the UI only needs to know the method is runnable.
 * "unsupported" is every method patchbay cannot drive (a type outside the
 * spec's `terminal | agent`, or a terminal whose args/env didn't parse):
 * shown as declared, never wired to a Log-in button, and never passed to
 * `authenticate` — the spec allows that call only for the agent type. */
export interface AuthMethodView {
  id: string;
  name: string;
  /** The wire's optional `description` — stable on all method shapes, meant
   * for display; normalized to null when the agent omits it. */
  description: string | null;
  kind: "agent" | "terminal-recipe" | "terminal" | "unsupported";
}

/**
 * What the agent *claims* at `initialize` — normalized from the handshake,
 * refreshed on every connect. A claim, not a fact — and what every feature
 * follows; the matrix only shows how it has held up on the wire.
 */
export interface DeclaredCapabilities {
  loadSession: boolean;
  sessionFork: boolean;
  sessionResume: boolean;
  sessionList: boolean;
  sessionDelete: boolean;
  sessionClose: boolean;
  /** `sessionCapabilities.title` — the agent stores a title the client
   * sets (`session/set_title`). */
  sessionTitle: boolean;
  /** `sessionCapabilities.additionalDirectories` — extra workspace roots may
   * ride session lifecycle requests (new/load/resume/fork). */
  sessionAdditionalDirectories: boolean;
  promptImage: boolean;
  promptAudio: boolean;
  promptEmbeddedContext: boolean;
  mcpHttp: boolean;
  mcpSse: boolean;
  authMethods: readonly AuthMethodView[];
  /** `agentCapabilities.auth.logout` — the agent supports the stable
   * `logout` method; absent means "Clients MUST NOT call it". */
  authLogout: boolean;
  /** `auth.status` — the agent says whether it is signed in, and with which
   * accounts (`auth/status`, `auth/status_update`). */
  authStatus: boolean;
}

// ── agent-view channel ───────────────────────────────────────────────────────

/** Why the registry copy shown may be stale: the last read failed, and
 * none since confirmed the registry current — when, and why. */
export interface RegistryFailureView {
  at: string;
  reason: string;
}

/** One agent of the official ACP registry, as patchbay presents it — the
 * registry record enriched with platform launch resolution and patchbay's
 * own code-table curation (asset locations, bypass-bridge observations).
 * The registry is the one source of agents; custom commands remain the
 * escape hatch for anything it doesn't list. */
export interface RegistryAgentView {
  /** The registry's own id — also the config id an Add mints. */
  id: string;
  name: string;
  description: string;
  /** Registry icon as a data URI — fetched host-side and cached with the
   * registry snapshot (acp-registry.ts), so the webview renders it under the
   * already-authored `img-src data:` CSP and never talks to the CDN itself.
   * Null before the first successful fetch. */
  icon: string | null;
  /** Not addable right now — no distribution published for this platform.
   * Shown on the Add Agent picker, never silently hidden. */
  unavailableReason: string | null;
  /** The registry's current version — compared against an added config's
   * own pinned version to drive "update available." */
  version: string;
}

// ── capability matrix ───────────────────────────────────────────────────────
// Two states per capability: declared (the handshake's claim, refreshed every
// connect) and used (set only once the path actually fires on the wire —
// whether that's a real user action or patchbay's own free connectivity
// check; either way the RPC genuinely happened, hence "used" over "verified":
// a single successful round-trip proves the path fired, not that it's
// certified correct). A row with declared=false is "not declared" regardless
// of used (which cannot be true without declared — enforced by construction:
// every writer below only ever sets used on a row that was declared).

export type CapabilityRowId =
  | "fs.readTextFile"
  | "fs.writeTextFile"
  | "terminal"
  | "elicitation"
  | "resources.subscribe"
  | "prompt.image"
  | "prompt.audio"
  | "prompt.embeddedContext"
  | "session.fork"
  | "session.load"
  | "session.resume"
  | "session.list"
  | "session.delete"
  | "session.close"
  | "session.title"
  | "session.additionalDirectories"
  | "mcp.http"
  | "mcp.sse"
  | "usage"
  | "concurrentSessions"
  | "auth"
  | "auth.logout"
  | "auth.status";

export interface CapabilityCell {
  declared: boolean;
  used: boolean;
  /** Suspicion, not conviction: a wire fact that would have proven this row
   * rode a request that failed. Absent = never implicated; cleared forever
   * (for this agent version) by the first success — used wins. */
  suspect?: boolean;
}

export type CapabilityMatrix = Readonly<Record<CapabilityRowId, CapabilityCell>>;

export type CapabilityState = "not-declared" | "declared" | "used" | "suspect";

export function capabilityState(cell: CapabilityCell | undefined): CapabilityState {
  if (cell === undefined || !cell.declared) return "not-declared";
  if (cell.used) return "used";
  return cell.suspect === true ? "suspect" : "declared";
}

/** Removes one key from a keyed map, referentially lazily — the reducers'
 * agentRemoved cases use it so per-agent facts leave with their agent
 * instead of lingering as ghost entries (invisible — every renderer keys
 * off the agents list — but a snapshot should not carry state for an agent
 * that no longer exists). */
function dropKey<V>(record: Readonly<Record<string, V>>, key: string): Readonly<Record<string, V>> {
  if (!(key in record)) return record;
  const { [key]: _dropped, ...rest } = record;
  return rest;
}

export interface SessionSummary {
  id: PatchbaySessionId;
  patchbayAgentId: PatchbayAgentId;
  title: string;
  /** What the session's two lines hold: the attachment line's work, then
   * its turn — empty while it is idle. The views' one busy state for the
   * session. */
  busy: readonly SessionWork[];
  /** ISO time of the last activity — creation, prompt send, turn end, or
   * the agent's own session/list metadata, whichever is newest. The
   * drawer's sort key ("latest" = last activity, not creation). */
  updatedAt: string;
  /** The session has had a turn — the sessions store's fact (a session the
   * agent lists has, a new one hasn't until its first prompt). */
  hasTurns: boolean;
  /** A result landed while no visible surface showed this session — the
   * blue dot. Reducer-derived (turnEnded or answerLanded off screen), cleared once a
   * visible surface renders it; never persisted — a reload starts with
   * nothing unread. */
  unseen?: boolean;
  /** The session this one was forked from, as a row of this window —
   * absent when it is no fork. A row no longer in the list leaves the
   * view nothing to open. */
  forkedFrom?: PatchbaySessionId;
  /** The user keeps it at the top of the lists (session-list.ts) — the
   * saved row's fact, as the view shows it. */
  pinned?: boolean;
}

/** What a session's lines can hold: the turn line's prompt — which reads
 * stopping once told to stop while its agent still owes the answer that
 * ends it — and, every other member, the attachment line's work. */
export type SessionWork = "open" | "reload" | "roots" | "knob" | "title" | "release" | "fork" | "close" | "delete" | "prompt" | "stopping";

/** A turn underway on the session — running, or waiting for its session to
 * attach: what Stop ends, the running mark. Not the same as a live turn,
 * which is on the wire (`activeTurn`). */
export function turnUnderway(session: Pick<SessionSummary, "busy">): boolean {
  return session.busy.includes("prompt") || session.busy.includes("stopping");
}

/** The session being attached — an open or a reload on its attachment
 * line: the rendering area's loading page while it has nothing else to
 * show, and a Reload that would only wait behind it. */
export function attaching(session: SessionSummary): boolean {
  return session.busy.includes("open") || session.busy.includes("reload");
}

// ── session knobs — one
// normalized list per session, produced only by the orchestrator's knob
// processor (knobs.ts). The webview renders it uniformly: it never sees the
// wire's modes/configOptions split, and display updates only from the
// agent's own state (a set-request's success is never trusted — bridges
// have returned success for rejected changes).

export interface SessionConfigSelectValueView {
  value: string;
  name: string;
  description?: string;
}

export interface SessionConfigSelectGroupView {
  group: string;
  name: string;
  options: readonly SessionConfigSelectValueView[];
}

interface SessionKnobBase {
  id: string;
  name: string;
  description?: string;
  /** "model" | "mode" | "thought_level" | ... — agent-declared, UX-only
   * (glyph/placement); never a routing or correctness key. */
  category?: string;
}

export type SessionKnobView = SessionKnobBase &
  (
    | {
        type: "select";
        currentValue: string;
        options: readonly SessionConfigSelectValueView[] | readonly SessionConfigSelectGroupView[];
      }
    | { type: "boolean"; currentValue: boolean }
  );

/** A stored knob selection set — knob id → value, in memory, in every view
 * and on disk alike. */
export type KnobSeed = Readonly<Record<string, string | boolean>>;

// ── chat / transcript (render cache — rebuilt wholesale, never merged) ──────

export type ToolCallStatus = "pending" | "in_progress" | "completed" | "failed";

/** A status that claims work is still happening — the spinner-truth
 * predicate. The one spelling of "not yet terminal": the orchestrator's
 * open-call worklist, the run summary, and the seeded-snapshot normalizer
 * all mean exactly this. */
export function isToolCallOpen(status: ToolCallStatus): boolean {
  return status === "pending" || status === "in_progress";
}

/** One ACP content block as it renders — the wire's own content vocabulary
 * kept through to render instead of flattened to a string (which lost
 * mentions, images and context to placeholder text). Every surface that
 * shows agent or user content maps onto this one set: user messages (sent
 * and replayed alike), agent messages, and tool-call content. */
export type ContentPart = ContentPartOf &
  /** The agent addressed it to the model alone (its annotations name no
   * user audience): shown collapsed, never as the agent's word to you. */
  { forModel?: true };

type ContentPartOf =
  | { kind: "text"; text: string }
  /** A resource_link — an `@file` mention in a user's message, a link
   * elsewhere — with the title and description the agent gave it. */
  | { kind: "mention"; name: string; uri: string; title?: string; description?: string }
  /** An image. `file` names its copy in the attachments stash
   * (previewable); absent when the bytes couldn't be stashed — degrades to
   * a labeled chip, never an error. `uri`: where the agent says it lives,
   * when it sent an address. */
  | { kind: "image"; mimeType: string; file?: string; uri?: string }
  /** Labeled text snapshot (selection, problems, embedded resource) —
   * text bounded orchestrator-side, same rule as tool rawInput. */
  | { kind: "context"; label: string; text: string }
  /** Honesty placeholder for content kinds without a renderer (audio, blob
   * resources) — a recorded floor, not a gap: nothing plays or saves them. */
  | { kind: "unrendered"; type: string };

/** One piece of a user message: any content part, or a file attached whole
 * (a resource_link chip rather than an inline mention — only a sent prompt
 * carries one). */
export type UserPart = ContentPart | { kind: "attachment"; name: string; path: string };

/** A prompt the agent predicts the user will send next, in the parts a
 * prompt is made of: its words, and the files it links. */
export type PromptSuggestionView = readonly Extract<ContentPart, { kind: "text" | "mention" }>[];

/** One piece of a tool call's `content`, in the agent's order: a content
 * part, or a terminal the call runs in (by the id `terminal/create`
 * returned, or the agent's own — its block renders beneath the call). Diff
 * entries don't appear here; they are the call's `diffs`. */
export type ToolContentPart =
  | ContentPart
  | { kind: "terminal"; terminalId: string }
  /** Another session the call works on — a sub-agent it started, handed
   * work to or waits on — by patchbay's id for it; null for a session this
   * window doesn't know (the agent named one it never announced). */
  | { kind: "session"; id: PatchbaySessionId | null };

/** The transcript block a client terminal renders as — one spelling for the
 * host that creates it and the tool call that embeds it. */
export function terminalBlockId(terminalId: string): string {
  return `term-block-${terminalId}`;
}

/** A compaction's block id — the agent's compactionId is unique only
 * within its session and owes nothing to the tool-call id space. */
export function compactionBlockId(compactionId: string): string {
  return `compaction-${compactionId}`;
}

/** What a content kind with no renderer says in its place — one wording for
 * the chat and for copied text. Audio is the one kind a player could show;
 * none exists yet, a recorded decision. */
export function unrenderedLabel(type: string): string {
  return type === "audio" ? "audio · not playable here" : `${type} · not shown here`;
}

/** A user message flattened for copy/preview — mentions and chips keep a
 * readable spelling, prose stays verbatim. */
export function userPartsText(parts: readonly UserPart[]): string {
  return parts
    .map((p) => {
      switch (p.kind) {
        case "text":
          return p.text;
        case "mention":
          return `@${p.name}`;
        case "image":
          return `[image ${p.mimeType}]`;
        case "attachment":
          return `@${p.name}`;
        case "context":
          return `[${p.label}]`;
        case "unrendered":
          return `[${unrenderedLabel(p.type)}]`;
      }
    })
    .join("");
}

export interface UserBlock {
  kind: "user";
  id: string;
  parts: readonly UserPart[];
  /** True when the whole message is a harness-injected envelope riding the
   * user role on the wire (task notifications, system reminders, command
   * echoes). A real
   * transcript fact, but not something the human typed: rendered as a dim
   * collapsed line, never a prompt bubble, and never counted as a prompt.
   * Classified orchestrator-side (session-stream harnessEnvelopeTag) —
   * the webview only reads the flag. */
  injected?: boolean;
}

export interface TextBlock {
  kind: "text";
  id: string;
  text: string;
}

export interface ThoughtBlock {
  kind: "thought";
  id: string;
  text: string;
}

/** A non-text piece of an agent's message or thought (an image, an embedded
 * file, audio) — its own block between prose runs, rendered by the same
 * part renderers as a user's message and a tool call's content. `thought`
 * keeps a thought's piece reading as a thought. */
export interface AgentPartBlock {
  kind: "agentPart";
  id: string;
  part: ContentPart;
  thought: boolean;
}

/** Something the agent sent that no surface renders yet — a session/update
 * kind patchbay hasn't given a home — shown as the agent sent it: its kind,
 * and its payload as bounded text. Shown, never dropped. */
export interface CarriedBlock {
  kind: "carried";
  id: string;
  updateKind: string;
  payload: string;
}

/** A context compaction the agent reported: where its first update
 * arrived, everything above is what the agent now holds only as the
 * summary. One block per compactionId, updated in place. */
export interface CompactionBlock {
  kind: "compaction";
  id: string;
  /** The agent's status as sent — `in_progress`, `completed`, `failed`,
   * `cancelled`, or a value the spec leaves open; null while only summary
   * content has arrived, before any status. */
  status: string | null;
  /** What the agent kept, as it renders; empty when none was given. */
  summary: readonly ContentPart[];
  /** The agent's account of a failure, as sent. */
  error: string | null;
  /** Set once when nothing was in flight anymore (a turn ended, a replay
   * finished) while the agent still called it in progress — no spinner
   * then. A later update for it clears the mark. */
  interrupted: boolean;
}

/** A notice from the agent (ACP session notice): something it tells the
 * user outside its answer. A live event, not history — the agent never
 * replays one, so it lasts until the transcript is rebuilt. */
export interface NoticeBlock {
  kind: "notice";
  id: string;
  /** The agent's severity hint as sent — `info`, `warning`, `error`, or a
   * value the spec leaves open. */
  severity: string;
  /** Plain text, never markdown. */
  title: string;
  description: string | null;
}

/** ACP's own tool-call taxonomy (ToolKind) — carried verbatim so the card
 * icon can pattern-match by kind instead of a generic spinner-only look. */
export const TOOL_CALL_KINDS = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"] as const;
export type ToolCallKind = (typeof TOOL_CALL_KINDS)[number];

/** A file a tool call reported, with the 1-based line the agent pointed at
 * (null when it named none). */
export interface ToolLocation {
  path: string;
  line: number | null;
}

export interface ToolCallBlock {
  kind: "toolCall";
  /** == the ACP toolCallId — one block, updated in place as status changes. */
  id: string;
  title: string;
  /** The tool's own name, when the agent gave it (the title is the human one). */
  name?: string;
  status: ToolCallStatus;
  toolKind: ToolCallKind;
  /** rawInput/rawOutput as bounded pretty-printed text (collapsed by
   * default, expandable) — null when the agent never sent one.
   * Bounded at the source with an honest truncation marker, never silently. */
  input: string | null;
  output: string | null;
  /** Files this call reported touching (ACP locations), each openable from
   * the card at its line — the per-turn rollup's "N files" is the deduped
   * path set across edit/delete/move calls. */
  locations: readonly ToolLocation[];
  /** The call's `content` minus its diffs, in the agent's order — what the
   * agent meant the user to see. Replaced wholesale by an update that
   * carries `content` (ACP: the field is a collection replacement). */
  content: readonly ToolContentPart[];
  /** Per path with agent-reported diff content (ToolCallContent
   * type:"diff"): this call's change to it — counted as the agent reported
   * it, whole file or changed regions. The texts stay orchestrator-side: a
   * change too large to preview is read in VS Code's diff editor. */
  diffs: Readonly<Record<string, ChangePreview>>;
  /** True once the permission broker rejected this call's own
   * session/request_permission — "blocked by permission" and "command
   * failed" are different facts, told apart at a glance. */
  denied: boolean;
  /** True once the orchestrator has observed the owning turn end, for any
   * reason, while this call was still pending/in_progress — set once, at
   * that real event, never re-derived from "is some turn active right now"
   * (a later turn in the same session must not resurrect an old turn's
   * stalled call). A trailing
   * tool_call_update always wins: any fresh upsert clears it, since the
   * wire is still talking about this call after all. */
  interrupted: boolean;
}

/** Lines one diff adds and removes. */
export interface DiffStat {
  additions: number;
  deletions: number;
}

/** The agent-reported token counts for one turn (PromptResponse.usage —
 * UNSTABLE in ACP and optional per agent). Absent entirely when not
 * reported: absence over fake, never a "—" placeholder. */
export interface TurnUsage {
  total: number;
  input: number;
  output: number;
  /** Cache-read tokens, when the agent breaks them out. */
  cached?: number;
  /** Cache-write tokens, when the agent breaks them out. */
  cacheWrite?: number;
  /** Reasoning tokens, when the agent breaks them out. */
  thought?: number;
}

/** Appended when a turn resolves — the per-turn metadata line's source.
 * Counts/files are NOT stored here: the rollup derives from the turn's own
 * blocks in the transcript.
 *
 * Nullable trio = a boundary synthesized during session/load replay: the
 * turn's *structure* is recoverable from the wire (a turn ends where the
 * next user message begins), but its timing, stop reason, and usage were
 * observations made at the original PromptResponse and are not on the
 * replay wire — absent over fake, never re-attached from a patchbay-side
 * store (turns have no wire identity; an externally-continued session
 * would misalign every line). */
export interface TurnEndBlock {
  kind: "turnEnd";
  id: string;
  /** ISO — when the prompt was sent (send→stop is the duration basis;
   * deliberate: the ticker must fill the silence *before* a first chunk).
   * null = replay-synthesized boundary, timing never observed. */
  startedAt: string | null;
  /** ISO — when the PromptResponse (or the turn's error) was observed. */
  endedAt: string | null;
  /** ACP StopReason, or "error" when the turn threw — chip shown only when
   * not a clean end_turn. null = unknown (replay-synthesized). */
  stopReason: string | null;
  usage: TurnUsage | null;
  /** Why the turn failed — the error's own words, its data's reason
   * included; present only on an "error" stop. */
  error?: string;
}

/** A plan entry, its words as the agent said them. ACP names pending,
 * in_progress and completed; its draft adds cancelled and leaves both sets
 * open, so a word outside them is carried and shown as said. Priority: high,
 * medium, low. */
export interface PlanEntry {
  content: string;
  status: string;
  priority?: string;
}

/** A position in a session's history the agent can act at — a session
 * cursor — placed on the transcript block of the entity its anchor names:
 * before that block, or after it. `fork`: the agent forks there. */
export interface CursorView {
  cursorId: string;
  blockId: string;
  position: "before" | "after";
  fork: boolean;
}

/** A plan the agent keeps for a session, by its id for it: a checklist, or a
 * markdown document — with the absolute path of its file where the agent
 * keeps one. `planId` null: the one checklist of ACP's whole-replace `plan`
 * update, which carries no id. */
export type PlanView =
  | { planId: string | null; type: "items"; entries: readonly PlanEntry[] }
  | { planId: string; type: "markdown"; content: string; path?: string };

/** One broker path for every gated action — ACP session/request_permission,
 * and patchbay's own fs.write /
 * terminal handlers, all render the same card shape. */
export interface PermissionOptionView {
  optionId: string;
  label: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

/** Whether picking the option lets the request through. */
export const optionAllows = (option: PermissionOptionView): boolean => option.kind === "allow_once" || option.kind === "allow_always";

/** One row an approval card lists under its subject: a condition the
 * request runs under — a command's working directory, each variable it
 * sets. */
export interface PermissionFact {
  label: string;
  value: string;
}

/** The tool call an agent's permission request asks about, as the user
 * must see it to decide: what the request says of it over what the session
 * already showed — the files it names, the change it would make to each,
 * what it produced, and the input it will run with. */
export interface PermissionCallView {
  toolCallId: string;
  toolKind: ToolCallKind;
  locations: readonly ToolLocation[];
  content: readonly ToolContentPart[];
  /** Per path, the change the call carries a diff for. */
  diffs: Readonly<Record<string, ChangePreview>>;
  /** The call's raw input, bounded — null when none was sent. */
  input: string | null;
}

/** The sub-agent an ask came from, as its card names it — by the title it
 * had when it asked: a later retitle rewrites nothing already asked. */
export interface AskedBy {
  id: PatchbaySessionId;
  title: string | null;
}

export interface PermissionBlock {
  kind: "permission";
  id: PatchbayAskId;
  /** Asked by a sub-agent of the session, not the session itself. */
  subagent?: AskedBy;
  title: string;
  /** The subject on one line — patchbay's own gates' command; empty when
   * the card shows a call instead. */
  detail: string;
  facts: readonly PermissionFact[];
  options: readonly PermissionOptionView[];
  /** An agent's own request: the call it asks about. */
  call?: PermissionCallView;
  /** Null while it waits on the user; set once it ended. Never re-asked
   * in place. */
  resolution: Settlement<PermissionOptionView> | null;
}

/** What a write's card was answered with. */
export interface WriteChoice {
  accepted: boolean;
}

/** How a card's ask ended. Decided, with what was picked: by the user, or
 * by a rule — the user's own standing answer, on whichever page it is set
 * — each that decided named in `why`. Or ended with no one deciding:
 * stopped, the turn, session or agent it waited on having ended, or
 * withdrawn by the agent. */
export type Settlement<C> =
  | { status: "decided"; by: "user"; choice: C }
  | { status: "decided"; by: "rule"; choice: C; why: readonly string[] }
  | { status: "stopped" }
  | { status: "withdrawn" };

export type DiffLineKind = "context" | "add" | "del";

/** One row of a change's preview: a line it keeps, adds or removes, or the
 * unchanged run between two of its hunks. */
export type DiffRow = { kind: DiffLineKind; text: string } | { kind: "gap" };

/** A change as the transcript shows it: its line counts, and the change
 * itself when the whole of it fits on a card — every hunk with its context.
 * Null when it doesn't: a card never shows part of a change, and the diff
 * editor is where a larger one is read. */
export interface ChangePreview extends DiffStat {
  preview: readonly DiffRow[] | null;
}

export interface DiffBlock extends ChangePreview {
  kind: "diff";
  id: PatchbayAskId;
  /** Asked by a sub-agent of the session, not the session itself. */
  subagent?: AskedBy;
  file: string;
  /** Null while it waits on the user; set once it ended. */
  resolution: Settlement<WriteChoice> | null;
}

export interface TerminalBlock {
  kind: "terminal";
  id: string;
  /** Null for one the agent runs itself: the call it runs in names it. */
  command: string | null;
  output: string;
  running: boolean;
  exitCode: number | null;
  /** The signal that ended it, when one did (a kill). */
  signal?: string;
}

/** One form field. Two producers, one card: the agent's own
 * `elicitation/create` (ACP, form mode) and the local MCP server's
 * `request_user_input` tool — the fallback for an agent that asks its
 * questions through MCP instead. */
export interface ElicitationField {
  name: string;
  /** The control to render. "select"/"multiselect" are choices the agent
   * offered (their options ride below); the rest are typed free input. */
  type: "string" | "number" | "integer" | "boolean" | "select" | "multiselect";
  title?: string;
  description?: string;
  required: boolean;
  /** Present exactly on the two choice types — the offered values with the
   * labels the agent gave them. */
  options?: readonly { value: string; label: string; description?: string }[];
  /** The agent's declared default, pre-filled (present only when it fits
   * the field: a string, a number, a boolean, an offered option, or a list
   * of offered options). */
  default?: string | number | boolean | readonly string[];
  /** The limits the form declares, checked before Send. Text: length,
   * pattern, format. Numbers: range. Multi-choice: how many picks. */
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: "email" | "uri" | "date" | "date-time";
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

/** How a card was settled: the user's three answers as the wire names
 * them; the agent's doing before the user chose — "withdrawn" (it took the
 * question back) or "completed" (the page's flow finished without the
 * user); or "stopped" — no one answered before the turn, session or agent
 * it waited on ended. The agent is told `cancel` then, the wire having no
 * word of its own for it; the card never says the user cancelled. */
export type ElicitationOutcome = "accepted" | "declined" | "cancelled" | "withdrawn" | "completed" | "stopped";

/** Why a link deserves a second look before opening: an encoded
 * international host that can imitate another site, a user name placed
 * before the host to disguise it, a bare IP address instead of a named
 * site, or an unencrypted connection to anything but this machine. */
export type LinkWarning = "punycode" | "credentials" | "ip-host" | "insecure";

/** A page the agent asks the user to open. `href` is exactly what opens —
 * shown in full before consent — and `host` is where it goes. */
export interface ElicitationLink {
  href: string;
  host: string;
  warnings: readonly LinkWarning[];
}

/** What is asked: fields to fill in, or a page to open in the browser. */
export type ElicitationAsk =
  /** `title`, `description`: what the form's schema says of itself. */
  | { mode: "form"; fields: readonly ElicitationField[]; title?: string; description?: string }
  | { mode: "url"; link: ElicitationLink };

/** An opened link's follow-up: the agent is waiting on the page, reported
 * it finished, or the session moved on without it. */
export type LinkState = "waiting" | "completed" | "ended";

/** The answer travelling back: the action, plus the content an accept
 * carries. Same vocabulary as ACP's own response, so nothing is translated
 * between the card and the wire. */
export type ElicitationAnswer =
  | { action: "accept"; content: Record<string, unknown> }
  | { action: "decline" }
  | { action: "cancel" };

export type ElicitationBlock = {
  kind: "elicitation";
  id: PatchbayAskId;
  /** Asked by a sub-agent of the session, not the session itself. */
  subagent?: AskedBy;
  message: string;
  resolution: { outcome: ElicitationOutcome } | null;
  /** A url ask's follow-up — absent until the user opens the page. */
  linkState?: LinkState;
} & ElicitationAsk;

/** Where a link card stands, from the user's answer and the agent's
 * follow-up together:
 *  - `ask`: not answered — address, warnings, Open / Decline / Cancel;
 *  - `waiting`: opened, the agent still waits on the page — Open again;
 *  - `opened`: opened, and the session stopped waiting on it;
 *  - `completed`: the agent reported the page done — whether or not the
 *    user ever clicked, since the agent can finish another way;
 *  - `settled`: declined, cancelled, withdrawn, or stopped. */
export type LinkCardPhase = "ask" | "waiting" | "opened" | "completed" | "settled";

export function linkCardPhase(block: Pick<ElicitationBlock, "resolution" | "linkState">): LinkCardPhase {
  if (block.linkState === "completed") return "completed";
  if (block.resolution === null) return "ask";
  if (block.resolution.outcome !== "accepted") return "settled";
  return block.linkState === "waiting" ? "waiting" : "opened";
}

/** A question card's events, wherever the card shows — a session's
 * transcript, or an agent's card in Settings. */
export type QuestionEvent =
  | ({ kind: "elicitationRequested"; patchbayAskId: PatchbayAskId; message: string; subagent?: AskedBy } & ElicitationAsk)
  | { kind: "elicitationResolved"; patchbayAskId: PatchbayAskId; outcome: ElicitationOutcome }
  /** An opened link's follow-up moved: the agent reported the page done,
   * or its asker stopped waiting on it. */
  | { kind: "elicitationLinkSettled"; patchbayAskId: PatchbayAskId; state: "completed" | "ended" };

/** A question's card as it is first shown — the one reading of the card
 * events, shared by every surface that shows questions, with
 * `questionMoved`. */
function questionAsked(event: Extract<QuestionEvent, { kind: "elicitationRequested" }>): ElicitationBlock {
  const ask: ElicitationAsk =
    event.mode === "url"
      ? { mode: "url", link: event.link }
      : {
          mode: "form",
          fields: event.fields,
          ...(event.title !== undefined ? { title: event.title } : {}),
          ...(event.description !== undefined ? { description: event.description } : {}),
        };
  return {
    kind: "elicitation",
    id: event.patchbayAskId,
    ...(event.subagent !== undefined ? { subagent: event.subagent } : {}),
    message: event.message,
    ...ask,
    resolution: null,
  };
}

/** A question's card once it settled, or once its opened link's follow-up
 * moved. */
function questionMoved(
  card: ElicitationBlock,
  event: Extract<QuestionEvent, { kind: "elicitationResolved" | "elicitationLinkSettled" }>,
): ElicitationBlock {
  if (event.kind === "elicitationLinkSettled") return card.mode === "url" ? { ...card, linkState: event.state } : card;
  return {
    ...card,
    resolution: { outcome: event.outcome },
    // An accepted link opened in the browser; the agent's page is now in
    // play until it reports back. A link the agent finished before the
    // user answered is simply done.
    ...(card.mode === "url" && event.outcome === "accepted" ? { linkState: "waiting" as const } : {}),
    ...(card.mode === "url" && event.outcome === "completed" ? { linkState: "completed" as const } : {}),
  };
}

/** A message one session sent another — a session and its sub-agent, two
 * sub-agents — as this transcript saw it: outgoing ("To …") or incoming
 * ("From …"), the other side named when the agent said who it is. Neither
 * the user's words nor an answer to the user. One block per message, by
 * the agent's id for it in this transcript, updated in place. */
export interface SessionMessageBlock {
  kind: "sessionMessage";
  id: string;
  /** `to`: this transcript's session sent it; `from`: it received it;
   * null while the agent hasn't said which. */
  direction: "to" | "from" | null;
  /** The other side — the session, or one of its sub-agents; null when the
   * agent didn't name it, or named one this window doesn't hold. */
  peer: PatchbaySessionId | null;
  parts: readonly ContentPart[];
}

/** A session message's block, by the agent's id for the message. */
export function sessionMessageBlockId(messageId: string): string {
  return `message:${messageId}`;
}

/** A patchbay-authored transcript marker — system voice, never agent prose.
 * Exists for the honesty seams: e.g. the session/resume rung shows where
 * patchbay's cached view ends and the agent's unreplayed memory continues. */
export interface PatchbayNoticeBlock {
  kind: "patchbayNotice";
  id: string;
  text: string;
}

/** A transcript block. Kinds that render something from the wire carry
 * ACP's own word for it; a kind patchbay authors itself carries the
 * `patchbay` prefix, so no word ACP adds later can mean two things here. */
export type ChatBlock =
  | UserBlock
  | TextBlock
  | ThoughtBlock
  | AgentPartBlock
  | CarriedBlock
  | ToolCallBlock
  | TurnEndBlock
  | PermissionBlock
  | DiffBlock
  | TerminalBlock
  | ElicitationBlock
  | CompactionBlock
  | NoticeBlock
  | SessionMessageBlock
  | PatchbayNoticeBlock;

export interface AvailableCommand {
  name: string;
  description?: string;
  /** The agent's hint for the command's free-text input (ACP
   * UnstructuredCommandInput.hint) — shown in the slash menu. */
  inputHint?: string;
}

/** The in-pane connect state for a chat being started: "+" on a
 * not-yet-running agent connects inside the chat pane itself — in progress
 * until the session lands, saying what the agent is busy with (read from
 * its row), or a failure with the specific reason and a Retry, never a
 * bounce back to the empty state. */
export interface ChatConnectView {
  patchbayAgentId: PatchbayAgentId;
  /** Why it failed — present only once it has. */
  reason?: string;
  /** Present when the connect was triggered by opening an existing session
   * (every open — click, palette, own window — is a connect trigger: the
   * running agent is the session's prerequisite). Retry then re-opens that
   * session instead of minting a new one via startChat. */
  forPatchbaySessionId?: PatchbaySessionId;
}

/** True while the pane still shows this request in progress — a new chat
 * with the agent, or the open of one of its sessions. The pane is one
 * place and the latest connect on demand owns it: a request whose pane was
 * taken, or has failed, has nothing left to land in it. */
export function chatPaneShows(
  pane: ChatConnectView | null,
  patchbayAgentId: PatchbayAgentId,
  forPatchbaySessionId: PatchbaySessionId | undefined,
): boolean {
  return pane !== null && pane.patchbayAgentId === patchbayAgentId && pane.forPatchbaySessionId === forPatchbaySessionId && pane.reason === undefined;
}

/** How a kind's tool calls sit in the transcript — a ladder, each step
 * adding one thing to the last: one card per call, then the whole title on
 * a closed card, then the card open. A click still opens or closes any
 * card. tool-display.ts routes each kind to the preference that holds it. */
export type ToolCallDisplay = "grouped" | "ungrouped-truncated" | "ungrouped-untruncated" | "uncollapsed";

/** How a composer gauge shows: hidden, the gauge alone, or the gauge with
 * its numbers inline. One value, not two switches — details while hidden
 * means nothing. */
export type GaugeDisplay = "off" | "on" | "details";

/** Machine-scoped behavior defaults (stores/preferences.ts — machine store,
 * non-sensitive). Read fresh orchestrator-side at each point of use
 * (store-truth); this view exists so the Preferences page can render and
 * edit them, and so the agent view can gate its own furniture (the
 * composer's stats read-outs). Declared above AgentViewState because initialAgentViewState
 * seeds from DEFAULT_PREFERENCES. */
export const SESSIONS_LAYOUTS = ["chat", "list"] as const;
export type SessionsLayout = (typeof SESSIONS_LAYOUTS)[number];

export interface PreferencesView {
  /** A chime when a prompt turn finishes, played by one Agent View
   * surface (`chime`) — a cancelled turn never chimes: the user was present
   * to cancel it. */
  soundOnDone: boolean;
  /** What a fresh session's knobs are seeded from: the agent config's
   * defaults, or the last agent-confirmed combination on that agent
   * (stores/composer-knobs.ts, falling back to the defaults when none). */
  knobSource: "agent-default" | "last-session";
  /** Idle-release timer (sessions-store `idle`, condition 5) in
   * minutes; 0 disables the reaper entirely. */
  idleCloseMinutes: number;
  /** The composer's session-stats strip, one preference per read-out —
   * pure render furniture, so hiding any of them loses nothing. Flat keys,
   * not a nested record: the store merges one level deep, so each member
   * keeps its own default. The read-out strip's chips (sub-agents,
   * prompts, edited files) are ways in, not read-outs, and have no switch. */
  statsToolCalls: boolean;
  /** The context ring, and with details its numbers beside it. */
  statsContextGauge: GaugeDisplay;
  /** The plan-usage chip, and with details its window's reset. */
  statsPlanGauge: GaugeDisplay;
  /** The session's cost so far, when the agent reports one. */
  statsCost: boolean;
  /** Detached windows (AgentPanelHost): the session menu's "Open in new
   * window" and the whole-view detach command. Off hides the entry points;
   * panels already open stay open — the pref gates opening, not existence. */
  detachWindows: boolean;
  /** What the Agent View is: the chat of the session in front, its list a
   * drawer away — or the sessions list itself, in place, each session's
   * chat an editor tab a click opens. One switch in the view's header;
   * going to the list opens the session in front as a tab, so its chat
   * doesn't leave the screen with the click. */
  sessionsLayout: SessionsLayout;
  /** Per-attachment size cap in MB (pre-encode bytes), enforced at the
   * composer's ingress — oversize is refused with a visible message, never
   * silently truncated. Bytes travel the webview bridge as base64, so the
   * cap is also what keeps a stray 200MB drop from stalling the view. */
  attachmentMaxMB: number;
  /** A thought still streaming opens on its own. Off (the default) keeps it
   * one row — "Thinking…" and its newest line — since some models reason at
   * a length nobody asked to read; a click opens it either way. */
  openThinking: boolean;
  /** How calls of ACP's `execute` kind sit in the transcript — what the
   * agent marks as execute: usually shell commands, for some agents also
   * code runs or browser actions. Grouped (the default) keeps today's runs;
   * the later steps are for a user who reads every command the agent runs. */
  executeCalls: ToolCallDisplay;
  /** The ACP registry read for update notices alone — the registry's
   * optional read moments (acp-registry.ts). Off, it is read only when the
   * user acts on it. */
  checkAgentUpdates: boolean;
  /** Patchbay tells each agent, when it starts, that the composer offers
   * the prompts it predicts the user will send next (ACP's prompt
   * suggestions), and the composer offers them. A prediction costs the
   * agent a model call per turn; off, no agent started since is told, and
   * none is offered. */
  promptSuggestions: boolean;
}

export const DEFAULT_PREFERENCES: PreferencesView = {
  soundOnDone: true,
  knobSource: "agent-default",
  idleCloseMinutes: 60,
  statsToolCalls: true,
  statsContextGauge: "details",
  statsPlanGauge: "details",
  statsCost: true,
  detachWindows: true,
  sessionsLayout: "chat",
  attachmentMaxMB: 10,
  openThinking: false,
  executeCalls: "grouped",
  checkAgentUpdates: true,
  promptSuggestions: true,
};

/** A sub-agent's work, as its agent reported it: `running`,
 * `requires_action` (waiting on the user), `idle`, `unknown` (the agent
 * lost sight of it), or a value the spec leaves open — kept as sent. */
export interface SubagentStateView {
  state: string;
  /** Why it went idle, when said. */
  stopReason?: string;
  /** Why its work failed — an idle stopped by error. */
  error?: string;
}

/** The work a sub-agent's state says it is doing, in the session marks'
 * words: waiting on the user, or running — null for none. */
export function subagentWork(state: SubagentStateView | null): "waiting" | "running" | null {
  return state?.state === "requires_action" ? "waiting" : state?.state === "running" ? "running" : null;
}

/** A session an agent's session started and owns — its sub-agent: not a
 * session of the list, only ever seen inside its parent. The roster's row,
 * written whole by the orchestrator. */
export interface SubagentView {
  /** Patchbay's id for the child session — its transcript's key. */
  id: PatchbaySessionId;
  /** Who owns it: the session, or another of its sub-agents. */
  parentId: PatchbaySessionId;
  /** The parent's name for it, and what it is for — null when unsaid. */
  title: string | null;
  description: string | null;
  /** Its own conversation's title, as it named it. */
  conversationTitle: string | null;
  /** Its work as confirmed now — null when nothing current is known:
   * history, before its first live report, or with its connection gone. */
  state: SubagentStateView | null;
  /** The last work it was reported doing, history included, other than
   * `unknown` — what an unconfirmed or unknown state still shows. */
  lastKnown: SubagentStateView | null;
  /** Its work can be cancelled from here, now. */
  cancel: boolean;
  /** Where it works, when the agent placed it apart from its parent. */
  cwd: string | null;
  additionalDirectories: readonly string[] | null;
  /** Its configuration as reported — shown, never set. */
  config: readonly SessionKnobView[];
}

export interface AgentViewState {
  agents: readonly AgentSummary[];
  sessions: readonly SessionSummary[];
  activePatchbaySessionId: PatchbaySessionId | null;
  /** Non-null while a connect on demand — a new chat, or the open of a
   * session whose agent is off — is in progress or has failed; cleared by
   * success (the session activates), retry, or dismissal. */
  chatConnect: ChatConnectView | null;
  /** True while the startup restore is still settling (startup connects +
   * last-active-session reactivation, orchestrator.ts) — the rendering area
   * shows a loading page instead of flashing the empty state while the last
   * open session is on its way back. Seeded true only when a last-active
   * pointer exists; cleared by `startupSettled`. */
  restoring: boolean;
  /** The host's requests that the composer take the keyboard — a chat just
   * opened for typing: a new session, a connect, a selection added from the
   * editor, a session revealed, the status bar. A change is the request;
   * the number itself means nothing. */
  composerFocus: number;
  /** The ACP registry's agents (acp-registry.ts) — where the chat finds the
   * speaking agent's icon. */
  registryAgents: readonly RegistryAgentView[];
  /** Render cache, per session — rebuilt wholesale from session/load
   * replay. A sub-agent's transcript is keyed by its own id. */
  transcripts: Readonly<Record<string, readonly ChatBlock[]>>;
  /** Each session's sub-agents, nested ones included, in the order they
   * were announced — rebuilt by replay like the transcript. */
  subagents: Readonly<Record<string, readonly SubagentView[]>>;
  /** The plans each session's agent keeps, the most recently changed
   * first — what the read-out strip's plan chips show. A plan is
   * *session-level* state spanning many prompts: it never enters the
   * per-turn transcript, so an update replaces the plan with its id instead
   * of repeating a card per turn. Absent = none. */
  plans: Readonly<Record<string, readonly PlanView[]>>;
  /** The cursors each session's agent announced that patchbay could place,
   * in announcement order — history like the transcript: a replay rebuilds
   * them. Absent = none. */
  cursors: Readonly<Record<string, readonly CursorView[]>>;
  /** A prompt to put in a session's empty composer — an edited prompt's
   * words in the session its edit opened — waiting until a view showing that
   * session takes it, however late its view opens (a new tab), and gone once
   * taken, so nothing fills a box twice. `from` is the session whose
   * transcript holds the prompt, where its files are staged again from. */
  composerPrefill: { seq: number; patchbaySessionId: PatchbaySessionId; from: PatchbaySessionId; prompt: UserBlock } | null;
  /** ISO start time of the in-flight turn, per session — the live elapsed
   * ticker's basis; cleared when the turn's TurnEndBlock lands. */
  activeTurn: Readonly<Record<string, string>>;
  commandsBySession: Readonly<Record<string, readonly AvailableCommand[]>>;
  /** The prompts the agent predicts the user will send next, most likely
   * first — what the composer offers while its box is empty. The agent's
   * latest list, or none once the user sent a prompt since; absent = none. */
  promptSuggestions: Readonly<Record<string, readonly PromptSuggestionView[]>>;
  /** Present only once `usage` is used — absence over fake. */
  sessionUsage: Readonly<Record<string, UsageInfo>>;
  /** Explicitly attached context, pending inclusion in the next prompt. */
  contextChips: Readonly<Record<string, readonly ContextChip[]>>;
  /** Prompts accepted mid-turn, waiting for the turn to end (QueuedPrompt).
   * Orchestrator-owned like everything else here — rendered as removable
   * pending rows above the composer. */
  promptQueue: Readonly<Record<string, readonly QueuedPrompt[]>>;
  /** Per-session composer drafts — the durable copy. The composer owns the
   * live editing buffer and reads this only when switching sessions (or on
   * mount), so patch echoes never fight the keyboard. */
  drafts: Readonly<Record<string, string>>;
  /** Normalized knobs per session (knobs.ts is the only producer) — empty
   * when the agent offers none. */
  sessionKnobs: Readonly<Record<string, readonly SessionKnobView[]>>;
  /** User-added external context roots, per session (workspace folders
   * are always active and need no chip; these are the
   * removable, explicit ones) — seeded at birth from the saved roots, the
   * session's own from then on. Passed to the agent as
   * `additionalDirectories` — only where advertised. ACP sets the list on
   * lifecycle requests alone, so a change after the first turn re-applies
   * through `session/resume` ("sets the complete list"); the session's MCP
   * servers read it at once, and the roots chip says per row who holds it. */
  contextRoots: Readonly<Record<string, readonly string[]>>;
  /** Each session's MCP servers: the ones its last open gave the agent,
   * and the ones the MCP chip added for it alone — given from its next
   * open on. */
  sessionMcp: Readonly<Record<string, SessionMcpView>>;
  /** Every configured MCP server, by name and where it is on — what the
   * MCP chip offers and names. */
  mcpServers: readonly McpServerListedView[];
  /** Workspace folders — the always-active roots every session gets as its
   * cwd baseline. Fixed and non-removable in the UI; shown so the roots chip
   * reflects reality instead of counting only the user-added extras. */
  workspaceRoots: readonly string[];
  /** The workspace this window has open — null with none. A constant of the
   * window, set with its first snapshot. */
  workspace: WorkspaceId | null;
  /** The saved roots, with where each is saved — the chip names the save of
   * a row saved for this workspace and offers it on the rest. */
  savedRoots: SavedRootsView;
  /** What stands around the command rules, at each layer and as it comes
   * out here — the same event feeds both channels. */
  commandPolicy: CommandPolicyLayersView;
  /** What an agent's own requests of each kind get, at each layer and as
   * it comes out here — the same event feeds both channels. */
  permissionPolicy: PermissionPolicyLayersView;
  /** Live IDE selection — the ghost chip's presence signal (appears
   * only while the IDE has a selection). Position only; never the text. */
  liveSelection: LiveSelectionView | null;
  /** Currently open editor tabs — the `@` mention picker's source. */
  openEditors: readonly OpenEditorView[];
  /** The `@` mention picker's workspace tier — the latest
   * queryWorkspaceFiles answer (files and directories, ranked host-side).
   * `query` rides along so the picker can tell a stale answer from the one
   * matching what's typed now. */
  workspaceFiles: { query: string; files: readonly string[]; dirs: readonly string[] };
  /** The stored preferences truth as of the last preferencesChanged —
   * same event feeds the Settings channel; the agent view reads only what
   * gates its own rendering (the composer's stats read-outs). */
  preferences: PreferencesView;
  /** What the visible surfaces are rendering right now — the one input to
   * "on screen" (onScreen). `pointer`: a visible surface follows
   * activePatchbaySessionId (the sidebar, the full agent-view panel); `pinned`:
   * sessions shown by visible panels of their own; `shown`: the ids the
   * hosts gave the visible surfaces, so a page knows whether it is itself
   * on view — a hidden view's page is not told by the browser. Reported by
   * the view hosts as visibility flips; nothing is visible until one says
   * so. */
  screen: ScreenView;
  /** The latest chime and the one surface the orchestrator chose to play
   * it — every surface sees it, only that one plays, and only a chime
   * newer than the first it saw (a page that loads reads the latest as
   * already played). Null until a turn first chimes. */
  chime: ChimeView | null;
}

export interface ChimeView {
  /** Counts chimes this window; each is one sound. */
  seq: number;
  /** The id its host gave the surface that plays it. */
  surface: string;
}

export interface ScreenView {
  pointer: boolean;
  pinned: readonly string[];
  shown: readonly string[];
}

/** The sessions some visible surface is rendering — what "the user can see
 * it" means for the unseen mark, the attention indicators, and the native
 * notification alike. */
export function onScreen(state: AgentViewState): ReadonlySet<string> {
  const shown = new Set(state.screen.pinned);
  if (state.screen.pointer && state.activePatchbaySessionId !== null) shown.add(state.activePatchbaySessionId);
  return shown;
}

export interface UsageInfo {
  used: number;
  size: number;
  cost?: { amount: number; currency: string };
  /** Last reading per plan window, when the agent reports any (meta.ts
   * usageUpdate site — vendor `_meta` normalized to this neutral shape).
   * Keyed by window tag because the windows are parallel, independent
   * axes (wire-observed: Claude runs 5h overall, 7d overall, and 7d
   * per-model concurrently) — one slot would let a calm window's reading
   * erase another window's warning. Each entry is sticky: agents emit a
   * reading only when that window's info changes. */
  plan?: Readonly<Record<string, PlanUsageInfo>>;
}

/** One plan window's state — the context gauge's sibling. */
export interface PlanUsageInfo {
  status: "ok" | "warning" | "limited";
  /** Vendor window tag (e.g. "five_hour", "seven_day_opus") — label-mapped
   * in the UI, never gating anything. Absent when the agent didn't say. */
  window?: string;
  /** The fraction of the window used — 1 is the cap, and usage can run
   * past it. Absent when the agent didn't say. */
  utilization?: number;
  /** ISO timestamp of the window reset, when reported. */
  resetsAt?: string;
}

interface ContextChipBase {
  id: string;
  label: string;
  /** A prompt box gave the chip its token. Said once and kept with the
   * chip: a box gives a token only to a chip without it, so one whose
   * token the user deleted is not handed another — in this box, in
   * another view's, or after a reload. */
  placed?: true;
}

/** Discriminated by kind so each arm carries exactly what its prompt form
 * needs — an image chip without a mimeType is unrepresentable: the spec
 * requires the field, so a send-time default would fabricate it, and the
 * ingress that produced the bytes is the only honest source. */
export type ContextChip =
  | (ContextChipBase & {
      kind: "selection" | "file" | "diagnostics";
      /** Text content, as captured. */
      content: string;
      /** The source's uri where one exists (file/selection — selection carries
       * its line range as a `#L` fragment); absent for aggregates like
       * diagnostics. Rides the embedded-resource prompt form when the agent
       * declares `promptCapabilities.embeddedContext`. */
      sourceUri?: string;
    })
  | (ContextChipBase & {
      kind: "image";
      /** Raw base64 payload — a real ImageContent block where the agent
       * declares `promptCapabilities.image`, the temp-file ResourceLink
       * fallback otherwise (paste is never disabled). */
      content: string;
      /** Describes the payload, always from the platform that produced the
       * bytes (clipboard item type, drop file type, extension map) — never
       * defaulted downstream. */
      mimeType: string;
    })
  | (ContextChipBase & {
      kind: "attachment";
      /** The file's own name, as the user knows it — what the prompt and
       * the agent call it. Never read off `path`: a dropped file's copy is
       * named apart by its chip id. */
      name: string;
      /** A real file on this machine — a picked file's own path, or the
       * copy a dropped file landed as in the session's folder. Rides the
       * prompt as a resource_link (the baseline every agent MUST accept);
       * the agent reads the content itself through the brokered fs path. */
      path: string;
      /** Present only when the producer knew it — never guessed. */
      mimeType?: string;
    });

export const initialAgentViewState: AgentViewState = {
  agents: [],
  sessions: [],
  activePatchbaySessionId: null,
  chatConnect: null,
  restoring: false,
  composerFocus: 0,
  registryAgents: [],
  transcripts: {},
  subagents: {},
  plans: {},
  cursors: {},
  composerPrefill: null,
  activeTurn: {},
  commandsBySession: {},
  promptSuggestions: {},
  sessionUsage: {},
  contextChips: {},
  promptQueue: {},
  sessionKnobs: {},
  contextRoots: {},
  sessionMcp: {},
  mcpServers: [],
  drafts: {},
  workspaceRoots: [],
  savedRoots: NO_SAVED_ROOTS,
  commandPolicy: DEFAULT_COMMAND_POLICY_LAYERS,
  permissionPolicy: DEFAULT_PERMISSION_POLICY_LAYERS,
  workspace: null,
  liveSelection: null,
  openEditors: [],
  workspaceFiles: { query: "", files: [], dirs: [] },
  preferences: DEFAULT_PREFERENCES,
  screen: { pointer: false, pinned: [], shown: [] },
  chime: null,
};

export type AgentViewEvent =
  /** The agent's whole row, read now — any change to any of its facts
   * re-sends it, and it replaces what the view held. One event, both
   * channels. */
  | { kind: "agentUpserted"; agent: AgentSummary }
  | { kind: "agentRemoved"; patchbayAgentId: PatchbayAgentId }
  | { kind: "chatConnectStarted"; patchbayAgentId: PatchbayAgentId; forPatchbaySessionId?: PatchbaySessionId }
  | { kind: "chatConnectFailed"; patchbayAgentId: PatchbayAgentId; reason: string; forPatchbaySessionId?: PatchbaySessionId }
  | { kind: "chatConnectResolved" }
  /** The startup restore settled — restored, or found nothing to restore
   * (stale pointer, failed connects); either way `restoring` clears and the
   * rendering area stops holding the loading page. */
  | { kind: "startupSettled" }
  /** A chat was opened for typing: its view is focused, and the composer
   * takes the keyboard (`composerFocus`). */
  | { kind: "composerFocusRequested" }
  /** A session the user just started — it takes the active pointer and ends
   * the chat pane's connect. */
  | { kind: "sessionCreated"; session: SessionSummary }
  /** A session first surfaced by the agent's own `session/list` — adds the
   * row *without* activating it or touching the connect pane, unlike
   * sessionCreated: a connect-time sync of N history rows must not steal
   * focus. The stamp is the wire's, or first-sight time when the wire
   * carries none (honest as ordering, nothing more). */
  | { kind: "sessionListed"; session: SessionSummary }
  /** A known row's metadata moved — from the wire (a later `session/list`
   * sync, the agent's `session_info_update`) or patchbay's own derived
   * first-prompt title. Each field rides only when its witness said
   * something: an absent title or stamp is silence, never a clear. The
   * agent's title wins; the stamp only moves forward. `forkedFrom` names
   * the row its original has in this window, once the list has named it;
   * `pinned` is the user's, set here or in another window. */
  | {
      kind: "sessionRefreshed";
      patchbaySessionId: PatchbaySessionId;
      title?: string;
      updatedAt?: string;
      forkedFrom?: PatchbaySessionId;
      pinned?: boolean;
      /** The session's first prompt was sent. */
      hasTurns?: true;
    }
  | { kind: "sessionActivated"; patchbaySessionId: PatchbaySessionId }
  /** The visible surfaces changed — shown, hidden, opened, or closed. */
  | ({ kind: "screenChanged" } & ScreenView)
  /** A turn's chime, for `surface` to play. */
  | { kind: "chimed"; surface: string }
  | { kind: "sessionClosed"; patchbaySessionId: PatchbaySessionId }
  /** What the session's lines hold moved — the gates' queue reports every
   * move. */
  | { kind: "sessionBusyChanged"; patchbaySessionId: PatchbaySessionId; busy: readonly SessionWork[] }
  /** Replay always wins — the transcript is discarded, never merged. */
  | { kind: "transcriptReset"; patchbaySessionId: PatchbaySessionId }
  | { kind: "userMessageAppended"; patchbaySessionId: PatchbaySessionId; blockId: string; parts: readonly UserPart[] }
  /** One replayed user content part (session/load `user_message_chunk`) —
   * delta semantics like the agent chunks, unlike `userMessageAppended`
   * (the live send, which is whole by construction). Consecutive text
   * parts on one block merge in the reducer. */
  | { kind: "userPartAppended"; patchbaySessionId: PatchbaySessionId; blockId: string; part: UserPart; injected?: boolean }
  | { kind: "agentTextDelta"; patchbaySessionId: PatchbaySessionId; blockId: string; text: string }
  | { kind: "agentThoughtDelta"; patchbaySessionId: PatchbaySessionId; blockId: string; text: string }
  | { kind: "agentPartAppended"; patchbaySessionId: PatchbaySessionId; blockId: string; part: ContentPart; thought: boolean }
  | { kind: "carriedAppended"; patchbaySessionId: PatchbaySessionId; blockId: string; updateKind: string; payload: string }
  /** A sub-agent's row, whole — it replaces what the roster held. */
  | { kind: "subagentUpserted"; patchbaySessionId: PatchbaySessionId; subagent: SubagentView }
  /** An answer the agent gave with no turn open is over: what a turn's end
   * says of a result, for a result no turn ends. */
  | { kind: "answerLanded"; patchbaySessionId: PatchbaySessionId; at: string }
  /** The session's connection went, or it is being attached again: no
   * sub-agent's work is confirmed, and none can be cancelled. */
  | { kind: "subagentsUnconfirmed"; patchbaySessionId: PatchbaySessionId }
  /** A session message, announced or updated: absent `parts` keep what it
   * holds, empty clears it. */
  | {
      kind: "sessionMessageUpserted";
      patchbaySessionId: PatchbaySessionId;
      blockId: string;
      direction: "to" | "from" | null;
      peer: PatchbaySessionId | null;
      parts?: readonly ContentPart[];
    }
  /** One piece appended to a session message — the block opens here when
   * no upsert announced it. */
  | { kind: "sessionMessageAppended"; patchbaySessionId: PatchbaySessionId; blockId: string; part: ContentPart }
  /** A compaction, announced or updated — the spec's patch rules: an
   * absent field keeps its value, an empty `summary` or a null `error`
   * clears it. A new block takes what's absent as none. */
  | {
      kind: "compactionUpserted";
      patchbaySessionId: PatchbaySessionId;
      blockId: string;
      status: string;
      summary?: readonly ContentPart[];
      error?: string | null;
    }
  /** One piece appended to a compaction's summary — the block opens here
   * when no update announced it, its status not yet said. */
  | { kind: "compactionSummaryAppended"; patchbaySessionId: PatchbaySessionId; blockId: string; part: ContentPart }
  /** Nothing is in flight anymore while this compaction still runs. */
  | { kind: "compactionInterrupted"; patchbaySessionId: PatchbaySessionId; blockId: string }
  | { kind: "noticeAppended"; patchbaySessionId: PatchbaySessionId; blockId: string; severity: string; title: string; description: string | null }
  | {
      kind: "toolCallUpserted";
      patchbaySessionId: PatchbaySessionId;
      blockId: string;
      /** Absent = unspecified, like every field below: the reducer keeps
       * the existing value (a tool_call carries them, a tool_call_update
       * only what changed). A new block takes an empty title and the
       * spec's pending status for what the event leaves out. */
      title?: string;
      status?: ToolCallStatus;
      name?: string;
      /** `locations`, when present, *replaces* — ACP defines the update's
       * locations field as a replacement of the collection. */
      toolKind?: ToolCallKind;
      input?: string;
      output?: string;
      locations?: readonly ToolLocation[];
      content?: readonly ToolContentPart[];
      diffs?: Readonly<Record<string, ChangePreview>>;
    }
  /** The broker rejected this tool call's session/request_permission. */
  | { kind: "toolCallDenied"; patchbaySessionId: PatchbaySessionId; blockId: string }
  /** The owning turn ended (non-end_turn stop reason, or error) while this
   * call was still open — the sessions store's turn-end sweep, the tool-call
   * analogue of the asks store's stop for the asks a turn left open. */
  | { kind: "toolCallInterrupted"; patchbaySessionId: PatchbaySessionId; blockId: string }
  /** The plan with this id, whole — whatever it was before, even of another
   * type; session state, never a transcript block. */
  | { kind: "planUpdated"; patchbaySessionId: PatchbaySessionId; plan: PlanView }
  /** The agent dismissed the plan with this id; one the session doesn't hold
   * changes nothing. */
  | { kind: "planRemoved"; patchbaySessionId: PatchbaySessionId; planId: string }
  /** A cursor, whole, by its id — placed when first announced, its
   * capabilities as last said. */
  | { kind: "cursorUpdated"; patchbaySessionId: PatchbaySessionId; cursor: CursorView }
  /** An edited prompt's words, for the composer of the session the edit
   * opened. */
  | { kind: "composerPrefilled"; patchbaySessionId: PatchbaySessionId; from: PatchbaySessionId; prompt: UserBlock }
  /** A composer took the waiting prompt `seq`. */
  | { kind: "composerPrefillTaken"; seq: number }
  /** A prompt turn began (send time) / resolved — the turnEnd block carries
   * both timestamps so the reducer never has to reconstruct them. The
   * nullable trio is the replay-synthesized boundary (see TurnEndBlock):
   * `at: null` also tells the reducer this is history landing, not news —
   * no updatedAt bump, no unseen dot. */
  | { kind: "turnStarted"; patchbaySessionId: PatchbaySessionId; at: string }
  | {
      kind: "turnEnded";
      patchbaySessionId: PatchbaySessionId;
      blockId: string;
      startedAt: string | null;
      at: string | null;
      stopReason: string | null;
      usage: TurnUsage | null;
      /** Why the turn failed — present only on an "error" stop. */
      error?: string;
    }
  | { kind: "commandsAdvertised"; patchbaySessionId: PatchbaySessionId; commands: readonly AvailableCommand[] }
  /** The session's prompt suggestions, whole — an empty list offers none. */
  | { kind: "promptSuggestionsUpdated"; patchbaySessionId: PatchbaySessionId; suggestions: readonly PromptSuggestionView[] }
  | {
      kind: "permissionRequested";
      patchbaySessionId: PatchbaySessionId;
      patchbayAskId: PatchbayAskId;
      subagent?: AskedBy;
      title: string;
      detail: string;
      facts: readonly PermissionFact[];
      options: readonly PermissionOptionView[];
      call?: PermissionCallView;
    }
  | { kind: "permissionResolved"; patchbaySessionId: PatchbaySessionId; patchbayAskId: PatchbayAskId; settlement: Settlement<PermissionOptionView> }
  | {
      kind: "diffProposed";
      patchbaySessionId: PatchbaySessionId;
      patchbayAskId: PatchbayAskId;
      subagent?: AskedBy;
      file: string;
      additions: number;
      deletions: number;
      preview: readonly DiffRow[] | null;
    }
  | { kind: "diffResolved"; patchbaySessionId: PatchbaySessionId; patchbayAskId: PatchbayAskId; settlement: Settlement<WriteChoice> }
  | { kind: "terminalStarted"; patchbaySessionId: PatchbaySessionId; blockId: string; command: string | null }
  /** More of a terminal's output — or, replacing, all of it so far. */
  | { kind: "terminalOutputArrived"; patchbaySessionId: PatchbaySessionId; blockId: string; text: string; replaces: boolean }
  | { kind: "terminalExited"; patchbaySessionId: PatchbaySessionId; blockId: string; exitCode: number | null; signal?: string }
  | (QuestionEvent & { patchbaySessionId: PatchbaySessionId })
  | { kind: "contextChipAdded"; patchbaySessionId: PatchbaySessionId; chip: ContextChip }
  | { kind: "contextChipRemoved"; patchbaySessionId: PatchbaySessionId; chipId: string }
  | { kind: "contextChipsPlaced"; patchbaySessionId: PatchbaySessionId; chipIds: readonly string[] }
  /** Words held at the turn-start door (mid-turn, signed out, or behind
   * other held words) — or rehydrated from the continuity row after a
   * reload, or re-emitted in a drain-failure resync. Queued, not refused. */
  | { kind: "promptQueued"; patchbaySessionId: PatchbaySessionId; prompt: QueuedPrompt }
  /** One queued prompt left the queue — fired (drain) or removed by hand. */
  | { kind: "promptUnqueued"; patchbaySessionId: PatchbaySessionId; promptId: string }
  | { kind: "sessionDraftChanged"; patchbaySessionId: PatchbaySessionId; draft: string }
  /** The queue's rows leave at once — the prelude of a resync, every row
   * re-emitted at once as promptQueued in firing order (a cut turn's words
   * back in front, a row's wait set or released); nothing discarded. */
  | { kind: "promptQueueCleared"; patchbaySessionId: PatchbaySessionId }
  /** Full replace, always — every knob-bearing wire fact (a create/load/fork
   * response, a config_option_update or current_mode_update notification, a
   * set_config_option response) lands here already normalized by knobs.ts. */
  | { kind: "sessionKnobsSet"; patchbaySessionId: PatchbaySessionId; knobs: readonly SessionKnobView[] }
  /** The resume rung's seed (cached view + seam notice) or a cannot-reopen
   * notice — the transcript is replaced wholesale, never merged: same
   * "replay always wins" rule as transcriptReset. */
  | { kind: "transcriptSeeded"; patchbaySessionId: PatchbaySessionId; blocks: readonly ChatBlock[] }
  /** Full replace — the current external-root list for a session. */
  | { kind: "contextRootsChanged"; patchbaySessionId: PatchbaySessionId; roots: readonly string[] }
  | { kind: "sessionMcpChanged"; patchbaySessionId: PatchbaySessionId; mcp: SessionMcpView }
  | { kind: "mcpServersListed"; servers: readonly McpServerListedView[] }
  | { kind: "workspaceRootsChanged"; roots: readonly string[] }
  /** Full replace — live selection + open editors, coalesced to the latest. */
  | {
      kind: "editorContextChanged";
      selection: LiveSelectionView | null;
      openEditors: readonly OpenEditorView[];
    }
  /** Full replace — the answer to one queryWorkspaceFiles, echoing its query. */
  | { kind: "workspaceFilesListed"; query: string; files: readonly string[]; dirs: readonly string[] }
  | {
      kind: "usageReported";
      patchbaySessionId: PatchbaySessionId;
      used: number;
      size: number;
      /** Absent when the agent didn't say — the standing cost stays. */
      cost?: { amount: number; currency: string };
      /** Present only on the updates that carry a fresh plan reading — one
       * per window it reports, keyed as UsageInfo.plan is. */
      plan?: Readonly<Record<string, PlanUsageInfo>>;
    }
  /** Full replace — what the registry store holds changed: its copy loaded
   * at start, a read started, landed, or failed. `fetchedAt` dates it. */
  | {
      kind: "registryChanged";
      agents: readonly RegistryAgentView[];
      fetchedAt: string;
      /** A read is on its way, whichever moment started it. */
      reading: boolean;
      failure: RegistryFailureView | null;
    }
  /** The complete stored preferences (never a patch) — one event, both
   * channels: the Preferences page renders it, the agent view gates its
   * composer stats on it. */
  | { kind: "preferencesChanged"; preferences: PreferencesView }
  /** Both saved lists, complete — one event, both channels: Settings
   * manages them, the roots chip reads them. */
  | { kind: "savedRootsChanged"; savedRoots: SavedRootsView }
  | { kind: "commandPolicyChanged"; commandPolicy: CommandPolicyLayersView }
  | { kind: "permissionPolicyChanged"; permissionPolicy: PermissionPolicyLayersView };

function reduceAgents(
  agents: readonly AgentSummary[],
  event: AgentViewEvent,
): readonly AgentSummary[] {
  switch (event.kind) {
    case "agentUpserted": {
      const i = agents.findIndex((a) => a.id === event.agent.id);
      if (i === -1) return [...agents, event.agent];
      return agents.map((a, j) => (j === i ? event.agent : a));
    }
    case "agentRemoved":
      return agents.filter((a) => a.id !== event.patchbayAgentId);
    default:
      return agents;
  }
}

function withTranscript(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  blocks: readonly ChatBlock[],
): AgentViewState {
  return { ...state, transcripts: { ...state.transcripts, [patchbaySessionId]: blocks } };
}

/** A result landed: latest activity — and, while no visible surface shows
 * the session, the blue dot (unseen) until one does. Watching it complete
 * counts as seen. */
function resultLanded(state: AgentViewState, patchbaySessionId: PatchbaySessionId, at: string): AgentViewState {
  return {
    ...state,
    sessions: state.sessions.map((s) =>
      s.id === patchbaySessionId ? { ...s, updatedAt: at, unseen: !onScreen(state).has(patchbaySessionId) || undefined } : s,
    ),
  };
}

/** Seeing is what clears the blue dot: every unseen session a visible
 * surface now renders loses it. */
function markSeen(state: AgentViewState): AgentViewState {
  const shown = onScreen(state);
  if (!state.sessions.some((s) => s.unseen === true && shown.has(s.id))) return state;
  return {
    ...state,
    sessions: state.sessions.map((s) => (s.unseen === true && shown.has(s.id) ? { ...s, unseen: undefined } : s)),
  };
}

function appendBlock(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  block: ChatBlock,
): AgentViewState {
  const blocks = state.transcripts[patchbaySessionId] ?? [];
  return withTranscript(state, patchbaySessionId, [...blocks, block]);
}

function upsertTextBlock(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  blockId: string,
  kind: "text" | "thought",
  delta: string,
): AgentViewState {
  const blocks = state.transcripts[patchbaySessionId] ?? [];
  const i = blocks.findIndex((b) => b.id === blockId);
  if (i === -1) {
    return appendBlock(state, patchbaySessionId, { kind, id: blockId, text: delta });
  }
  const existing = blocks[i] as TextBlock | ThoughtBlock;
  const updated = { ...existing, text: existing.text + delta };
  return withTranscript(
    state,
    patchbaySessionId,
    blocks.map((b, j) => (j === i ? updated : b)),
  );
}

/** The user-block sibling of upsertTextBlock, in the part vocabulary:
 * consecutive text parts merge (a replay's prose deltas stay one readable
 * span); any other part appends as its own piece. */
function upsertUserBlock(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  blockId: string,
  part: UserPart,
  injected?: boolean,
): AgentViewState {
  const blocks = state.transcripts[patchbaySessionId] ?? [];
  const i = blocks.findIndex((b) => b.id === blockId);
  if (i === -1) {
    return appendBlock(state, patchbaySessionId, {
      kind: "user",
      id: blockId,
      parts: [part],
      ...(injected === true ? { injected: true } : {}),
    });
  }
  const existing = blocks[i] as UserBlock;
  const parts = withPart(existing.parts, part);
  return withTranscript(
    state,
    patchbaySessionId,
    blocks.map((b, j) => (j === i ? { ...existing, parts } : b)),
  );
}

function upsertToolCall(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  event: Extract<AgentViewEvent, { kind: "toolCallUpserted" }>,
): AgentViewState {
  const blocks = state.transcripts[patchbaySessionId] ?? [];
  const i = blocks.findIndex((b) => b.id === event.blockId);
  if (i === -1) {
    return appendBlock(state, patchbaySessionId, {
      kind: "toolCall",
      id: event.blockId,
      title: event.title ?? "",
      ...(event.name !== undefined ? { name: event.name } : {}),
      status: event.status ?? "pending",
      toolKind: event.toolKind ?? "other",
      input: event.input ?? null,
      output: event.output ?? null,
      locations: event.locations ?? [],
      content: event.content ?? [],
      diffs: event.diffs ?? {},
      denied: false,
      interrupted: false,
    });
  }
  const existing = blocks[i] as ToolCallBlock;
  // Absent fields keep what a prior event established — a bare status update
  // must never erase the kind or the input already shown.
  const updated: ToolCallBlock = {
    ...existing,
    status: event.status ?? existing.status,
    title: event.title ?? existing.title,
    ...(event.name !== undefined ? { name: event.name } : {}),
    toolKind: event.toolKind ?? existing.toolKind,
    input: event.input ?? existing.input,
    output: event.output ?? existing.output,
    locations: event.locations ?? existing.locations,
    content: event.content ?? existing.content,
    diffs: event.diffs ?? existing.diffs,
    // A trailing tool_call_update still wins: the
    // wire is still talking about this call, so the "abandoned" guess is
    // no longer the freshest fact.
    interrupted: false,
  };
  return withTranscript(
    state,
    patchbaySessionId,
    blocks.map((b, j) => (j === i ? updated : b)),
  );
}

/** A compaction's block patched in place, or opened where this event
 * arrived when it is the first the session hears of it. */
function upsertCompaction(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  blockId: string,
  patch: (existing: CompactionBlock) => CompactionBlock,
): AgentViewState {
  if ((state.transcripts[patchbaySessionId] ?? []).some((b) => b.id === blockId)) {
    return patchBlock<CompactionBlock>(state, patchbaySessionId, blockId, patch);
  }
  return appendBlock(state, patchbaySessionId, patch({ kind: "compaction", id: blockId, status: null, summary: [], error: null, interrupted: false }));
}

function upsertSessionMessage(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  blockId: string,
  patch: (existing: SessionMessageBlock) => SessionMessageBlock,
): AgentViewState {
  if ((state.transcripts[patchbaySessionId] ?? []).some((b) => b.id === blockId)) {
    return patchBlock<SessionMessageBlock>(state, patchbaySessionId, blockId, patch);
  }
  return appendBlock(state, patchbaySessionId, patch({ kind: "sessionMessage", id: blockId, direction: null, peer: null, parts: [] }));
}

/** A session's sub-agents gone from the view, and what is keyed by each:
 * its transcript, its plan, its usage — the session closed, or a replay
 * is about to read them all again. */
function withoutSubagents(state: AgentViewState, patchbaySessionId: PatchbaySessionId): AgentViewState {
  const roster = state.subagents[patchbaySessionId];
  if (roster === undefined) return state;
  const gone = new Set<string>(roster.map((s) => s.id));
  const keep = <V>(record: Readonly<Record<string, V>>) => Object.fromEntries(Object.entries(record).filter(([id]) => !gone.has(id)));
  const { [patchbaySessionId]: _s, ...subagents } = state.subagents;
  return {
    ...state,
    subagents,
    transcripts: keep(state.transcripts),
    plans: keep(state.plans),
    sessionUsage: keep(state.sessionUsage),
  };
}

/** Two parts as one when the second continues the first's text — a
 * streamed passage, not one paragraph per chunk; text meant for the model
 * alone never joins text meant for the user. Null when they stay apart. */
function joinedText<P extends UserPart>(first: P, second: P): P | null {
  return first.kind === "text" && second.kind === "text" && first.forModel === second.forModel ? { ...first, text: first.text + second.text } : null;
}

/** A streamed piece appended, joining the text before it. */
function withPart<P extends UserPart>(parts: readonly P[], part: P): P[] {
  const last = parts.at(-1);
  const joined = last !== undefined ? joinedText(last, part) : null;
  return joined !== null ? [...parts.slice(0, -1), joined] : [...parts, part];
}

/** Finds a block by id and replaces it with `patch(existing)`'s result — a
 * no-op if the block doesn't exist (e.g. a stale event after a transcript
 * reset). Used by every block that's created once and updated in place. */
function patchBlock<B extends ChatBlock>(
  state: AgentViewState,
  patchbaySessionId: PatchbaySessionId,
  blockId: string,
  patch: (existing: B) => B,
): AgentViewState {
  const blocks = state.transcripts[patchbaySessionId] ?? [];
  const i = blocks.findIndex((b) => b.id === blockId);
  if (i === -1) return state;
  const updated = patch(blocks[i] as B);
  return withTranscript(
    state,
    patchbaySessionId,
    blocks.map((b, j) => (j === i ? updated : b)),
  );
}

/** Plan windows are parallel axes: a fresh reading lands under its own
 * window, every other window's standing reading survives. The reducer and
 * the coalescer both merge by it, so collapsing two updates in transport
 * keeps what reducing them one by one would. */
function mergedPlan(
  standing: Readonly<Record<string, PlanUsageInfo>> | undefined,
  fresh: Readonly<Record<string, PlanUsageInfo>> | undefined,
): Readonly<Record<string, PlanUsageInfo>> | undefined {
  return standing === undefined || fresh === undefined ? (fresh ?? standing) : { ...standing, ...fresh };
}

export function reduceAgentView(
  state: AgentViewState,
  event: AgentViewEvent,
): AgentViewState {
  switch (event.kind) {
    case "agentUpserted":
    case "agentRemoved":
      return { ...state, agents: reduceAgents(state.agents, event) };
    case "registryChanged":
      // The agent view needs only the list; the settings channel also keeps
      // the snapshot's fetchedAt, reading and failure for the Add Agent
      // card's freshness line and its Refresh button.
      return { ...state, registryAgents: event.agents };
    case "chatConnectStarted":
      return { ...state, chatConnect: { patchbayAgentId: event.patchbayAgentId, forPatchbaySessionId: event.forPatchbaySessionId } };
    case "chatConnectFailed":
      return { ...state, chatConnect: { patchbayAgentId: event.patchbayAgentId, reason: event.reason, forPatchbaySessionId: event.forPatchbaySessionId } };
    case "chatConnectResolved":
      return { ...state, chatConnect: null };
    case "startupSettled":
      return { ...state, restoring: false };
    case "composerFocusRequested":
      return { ...state, composerFocus: state.composerFocus + 1 };
    case "sessionCreated":
      // Patchbay mints every session's id, so a created session is always a
      // row of its own, its maps starting empty.
      return {
        ...state,
        sessions: [...state.sessions, event.session],
        transcripts: { ...state.transcripts, [event.session.id]: [] },
        commandsBySession: { ...state.commandsBySession, [event.session.id]: [] },
        contextChips: { ...state.contextChips, [event.session.id]: [] },
        sessionKnobs: { ...state.sessionKnobs, [event.session.id]: [] },
        contextRoots: { ...state.contextRoots, [event.session.id]: [] },
        activePatchbaySessionId: event.session.id,
        // A session arriving ends any in-pane connect, success or stale
        // failure alike — cleared here so it can't desync.
        chatConnect: null,
      };
    case "sessionRefreshed":
      // Metadata only — `live` is a liveness fact the sync knows nothing
      // about. The stamp: newest wins — the wire's may trail a local prompt.
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === event.patchbaySessionId
            ? {
                ...s,
                title: event.title ?? s.title,
                ...(event.forkedFrom !== undefined ? { forkedFrom: event.forkedFrom } : {}),
                ...(event.pinned !== undefined ? { pinned: event.pinned } : {}),
                ...(event.hasTurns === true ? { hasTurns: true } : {}),
                updatedAt:
                  event.updatedAt !== undefined && event.updatedAt > s.updatedAt
                    ? event.updatedAt
                    : s.updatedAt,
              }
            : s,
        ),
      };
    case "sessionListed":
      // A row of its own, like a created one — patchbay minted its id when
      // the list first named it.
      return {
        ...state,
        sessions: [...state.sessions, event.session],
        transcripts: { ...state.transcripts, [event.session.id]: [] },
        commandsBySession: { ...state.commandsBySession, [event.session.id]: [] },
        contextChips: { ...state.contextChips, [event.session.id]: [] },
        sessionKnobs: { ...state.sessionKnobs, [event.session.id]: [] },
        contextRoots: { ...state.contextRoots, [event.session.id]: [] },
      };
    case "sessionActivated":
      return state.sessions.some((s) => s.id === event.patchbaySessionId)
        ? markSeen({ ...state, activePatchbaySessionId: event.patchbaySessionId })
        : state;
    case "screenChanged":
      return markSeen({ ...state, screen: { pointer: event.pointer, pinned: event.pinned, shown: event.shown } });
    case "chimed":
      return { ...state, chime: { seq: (state.chime?.seq ?? 0) + 1, surface: event.surface } };
    case "sessionClosed": {
      // Its sub-agents go with it, and what is keyed by each.
      const base = withoutSubagents(state, event.patchbaySessionId);
      const { [event.patchbaySessionId]: _t, ...transcripts } = base.transcripts;
      const { [event.patchbaySessionId]: _c, ...commandsBySession } = base.commandsBySession;
      const { [event.patchbaySessionId]: _g, ...promptSuggestions } = state.promptSuggestions;
      const { [event.patchbaySessionId]: _p, ...plans } = base.plans;
      const { [event.patchbaySessionId]: _cu, ...cursors } = state.cursors;
      const { [event.patchbaySessionId]: _a, ...activeTurn } = state.activeTurn;
      const { [event.patchbaySessionId]: _x, ...contextChips } = state.contextChips;
      const { [event.patchbaySessionId]: _k, ...sessionKnobs } = state.sessionKnobs;
      const { [event.patchbaySessionId]: _r, ...contextRoots } = state.contextRoots;
      const { [event.patchbaySessionId]: _m, ...sessionMcp } = state.sessionMcp;
      const { [event.patchbaySessionId]: _u, ...sessionUsage } = base.sessionUsage;
      const { [event.patchbaySessionId]: _q, ...promptQueue } = state.promptQueue;
      const { [event.patchbaySessionId]: _d, ...drafts } = state.drafts;
      const sessions = state.sessions.filter((s) => s.id !== event.patchbaySessionId);
      // Closing the active session lands on home ("+ New chat"), never on a
      // sibling: opening a session is the one hydrate/connect trigger, so a
      // silently auto-activated row would render its title over an empty pane.
      const activePatchbaySessionId =
        state.activePatchbaySessionId === event.patchbaySessionId ? null : state.activePatchbaySessionId;
      return {
        ...base,
        sessions,
        transcripts,
        commandsBySession,
        promptSuggestions,
        plans,
        cursors,
        activeTurn,
        contextChips,
        sessionKnobs,
        contextRoots,
        sessionMcp,
        sessionUsage,
        promptQueue,
        drafts,
        activePatchbaySessionId,
      };
    }
    case "sessionBusyChanged":
      return {
        ...state,
        sessions: state.sessions.map((s) => (s.id === event.patchbaySessionId ? { ...s, busy: event.busy } : s)),
      };
    case "transcriptReset": {
      // The strip mirrors only what the agent reports: a reset means replay
      // is about to rebuild the transcript, and the live plan rebuilds from
      // the same replay — a stale strip must not outlive its source. Same
      // for a stale ticker: no turn survives a transcript rebuild. A
      // reloaded session offers no suggestions until its agent sends some.
      const base = withoutSubagents(state, event.patchbaySessionId);
      const { [event.patchbaySessionId]: _a, ...activeTurn } = state.activeTurn;
      const { [event.patchbaySessionId]: _g, ...promptSuggestions } = state.promptSuggestions;
      const { [event.patchbaySessionId]: _p, ...plans } = base.plans;
      const { [event.patchbaySessionId]: _k, ...cursors } = state.cursors;
      return {
        ...withTranscript(base, event.patchbaySessionId, []),
        plans,
        cursors,
        activeTurn,
        promptSuggestions,
      };
    }
    case "userMessageAppended":
      return appendBlock(state, event.patchbaySessionId, {
        kind: "user",
        id: event.blockId,
        parts: event.parts,
      });
    case "userPartAppended":
      return upsertUserBlock(state, event.patchbaySessionId, event.blockId, event.part, event.injected);
    case "agentTextDelta":
      return upsertTextBlock(state, event.patchbaySessionId, event.blockId, "text", event.text);
    case "agentThoughtDelta":
      return upsertTextBlock(state, event.patchbaySessionId, event.blockId, "thought", event.text);
    case "agentPartAppended":
      return appendBlock(state, event.patchbaySessionId, {
        kind: "agentPart",
        id: event.blockId,
        part: event.part,
        thought: event.thought,
      });
    case "carriedAppended":
      return appendBlock(state, event.patchbaySessionId, {
        kind: "carried",
        id: event.blockId,
        updateKind: event.updateKind,
        payload: event.payload,
      });
    case "subagentUpserted": {
      const roster = state.subagents[event.patchbaySessionId] ?? [];
      const known = roster.some((s) => s.id === event.subagent.id);
      return {
        ...state,
        subagents: {
          ...state.subagents,
          [event.patchbaySessionId]: known ? roster.map((s) => (s.id === event.subagent.id ? event.subagent : s)) : [...roster, event.subagent],
        },
      };
    }
    case "subagentsUnconfirmed": {
      const roster = state.subagents[event.patchbaySessionId];
      if (roster === undefined) return state;
      return {
        ...state,
        subagents: { ...state.subagents, [event.patchbaySessionId]: roster.map((s) => ({ ...s, state: null, cancel: false })) },
      };
    }
    case "sessionMessageUpserted":
      return upsertSessionMessage(state, event.patchbaySessionId, event.blockId, (b) => ({
        ...b,
        direction: event.direction,
        peer: event.peer,
        parts: event.parts ?? b.parts,
      }));
    case "sessionMessageAppended":
      return upsertSessionMessage(state, event.patchbaySessionId, event.blockId, (b) => ({ ...b, parts: withPart(b.parts, event.part) }));
    case "toolCallUpserted":
      return upsertToolCall(state, event.patchbaySessionId, event);
    case "compactionUpserted":
      return upsertCompaction(state, event.patchbaySessionId, event.blockId, (b) => ({
        ...b,
        status: event.status,
        summary: event.summary ?? b.summary,
        error: event.error !== undefined ? event.error : b.error,
        interrupted: false,
      }));
    case "compactionSummaryAppended":
      return upsertCompaction(state, event.patchbaySessionId, event.blockId, (b) => ({ ...b, summary: withPart(b.summary, event.part) }));
    case "compactionInterrupted":
      return patchBlock<CompactionBlock>(state, event.patchbaySessionId, event.blockId, (b) => ({ ...b, interrupted: true }));
    case "noticeAppended":
      return appendBlock(state, event.patchbaySessionId, {
        kind: "notice",
        id: event.blockId,
        severity: event.severity,
        title: event.title,
        description: event.description,
      });
    case "toolCallDenied":
      return patchBlock<ToolCallBlock>(state, event.patchbaySessionId, event.blockId, (b) => ({
        ...b,
        denied: true,
      }));
    case "toolCallInterrupted":
      return patchBlock<ToolCallBlock>(state, event.patchbaySessionId, event.blockId, (b) => ({
        ...b,
        interrupted: true,
      }));
    case "planUpdated": {
      const held = (state.plans[event.patchbaySessionId] ?? []).filter((p) => p.planId !== event.plan.planId);
      return { ...state, plans: { ...state.plans, [event.patchbaySessionId]: [event.plan, ...held] } };
    }
    case "cursorUpdated": {
      const held = (state.cursors[event.patchbaySessionId] ?? []).filter((c) => c.cursorId !== event.cursor.cursorId);
      return { ...state, cursors: { ...state.cursors, [event.patchbaySessionId]: [...held, event.cursor] } };
    }
    case "composerPrefilled":
      return {
        ...state,
        composerPrefill: { seq: (state.composerPrefill?.seq ?? 0) + 1, patchbaySessionId: event.patchbaySessionId, from: event.from, prompt: event.prompt },
      };
    case "composerPrefillTaken":
      return state.composerPrefill?.seq === event.seq ? { ...state, composerPrefill: null } : state;
    case "planRemoved": {
      const held = state.plans[event.patchbaySessionId] ?? [];
      if (!held.some((p) => p.planId === event.planId)) return state;
      return { ...state, plans: { ...state.plans, [event.patchbaySessionId]: held.filter((p) => p.planId !== event.planId) } };
    }
    case "turnStarted":
      return {
        ...state,
        activeTurn: { ...state.activeTurn, [event.patchbaySessionId]: event.at },
        // "latest" = last activity: a prompt send is the freshest fact there is
        sessions: state.sessions.map((s) =>
          s.id === event.patchbaySessionId ? { ...s, updatedAt: event.at } : s,
        ),
      };
    case "turnEnded": {
      const { [event.patchbaySessionId]: _t, ...activeTurn } = state.activeTurn;
      const appended = appendBlock(state, event.patchbaySessionId, {
        kind: "turnEnd",
        id: event.blockId,
        startedAt: event.startedAt,
        endedAt: event.at,
        stopReason: event.stopReason,
        usage: event.usage,
        ...(event.error !== undefined ? { error: event.error } : {}),
      });
      // Replay-synthesized boundary (at: null): history landing, not news —
      // the block appends, but "latest activity" and the unseen dot are
      // live-turn facts and must not fire off a load replay.
      if (event.at === null) return { ...appended, activeTurn };
      return resultLanded({ ...appended, activeTurn }, event.patchbaySessionId, event.at);
    }
    case "answerLanded":
      return resultLanded(state, event.patchbaySessionId, event.at);
    case "commandsAdvertised":
      return {
        ...state,
        commandsBySession: { ...state.commandsBySession, [event.patchbaySessionId]: event.commands },
      };
    case "promptSuggestionsUpdated":
      return { ...state, promptSuggestions: { ...state.promptSuggestions, [event.patchbaySessionId]: event.suggestions } };
    case "usageReported": {
      // What an update leaves out — a plan reading, the cost — stays as
      // it was.
      const prior = state.sessionUsage[event.patchbaySessionId];
      const plan = mergedPlan(prior?.plan, event.plan);
      return {
        ...state,
        sessionUsage: {
          ...state.sessionUsage,
          [event.patchbaySessionId]: { used: event.used, size: event.size, cost: event.cost ?? prior?.cost, plan },
        },
      };
    }
    case "permissionRequested":
      return appendBlock(state, event.patchbaySessionId, {
        kind: "permission",
        id: event.patchbayAskId,
        ...(event.subagent !== undefined ? { subagent: event.subagent } : {}),
        title: event.title,
        detail: event.detail,
        facts: event.facts,
        options: event.options,
        ...(event.call !== undefined ? { call: event.call } : {}),
        resolution: null,
      });
    case "permissionResolved":
      return patchBlock<PermissionBlock>(state, event.patchbaySessionId, event.patchbayAskId, (b) => ({
        ...b,
        resolution: event.settlement,
      }));
    case "diffProposed":
      return appendBlock(state, event.patchbaySessionId, {
        kind: "diff",
        id: event.patchbayAskId,
        ...(event.subagent !== undefined ? { subagent: event.subagent } : {}),
        file: event.file,
        additions: event.additions,
        deletions: event.deletions,
        preview: event.preview,
        resolution: null,
      });
    case "diffResolved":
      return patchBlock<DiffBlock>(state, event.patchbaySessionId, event.patchbayAskId, (b) => ({
        ...b,
        resolution: event.settlement,
      }));
    case "terminalStarted":
      return appendBlock(state, event.patchbaySessionId, {
        kind: "terminal",
        id: event.blockId,
        command: event.command,
        output: "",
        running: true,
        exitCode: null,
      });
    case "terminalOutputArrived":
      return patchBlock<TerminalBlock>(state, event.patchbaySessionId, event.blockId, (b) => ({
        ...b,
        output: event.replaces ? event.text : b.output + event.text,
      }));
    case "terminalExited":
      return patchBlock<TerminalBlock>(state, event.patchbaySessionId, event.blockId, (b) => ({
        ...b,
        running: false,
        exitCode: event.exitCode,
        ...(event.signal !== undefined ? { signal: event.signal } : {}),
      }));
    case "elicitationRequested":
      return appendBlock(state, event.patchbaySessionId, questionAsked(event));
    case "elicitationResolved":
    case "elicitationLinkSettled":
      return patchBlock<ElicitationBlock>(state, event.patchbaySessionId, event.patchbayAskId, (b) => questionMoved(b, event));
    case "contextChipAdded":
      return {
        ...state,
        contextChips: {
          ...state.contextChips,
          [event.patchbaySessionId]: [...(state.contextChips[event.patchbaySessionId] ?? []), event.chip],
        },
      };
    case "contextChipRemoved":
      return {
        ...state,
        contextChips: {
          ...state.contextChips,
          [event.patchbaySessionId]: (state.contextChips[event.patchbaySessionId] ?? []).filter(
            (c) => c.id !== event.chipId,
          ),
        },
      };
    case "contextChipsPlaced":
      return {
        ...state,
        contextChips: {
          ...state.contextChips,
          [event.patchbaySessionId]: (state.contextChips[event.patchbaySessionId] ?? []).map((c) =>
            event.chipIds.includes(c.id) ? { ...c, placed: true as const } : c,
          ),
        },
      };
    case "promptQueued":
      return {
        ...state,
        promptQueue: {
          ...state.promptQueue,
          [event.patchbaySessionId]: [...(state.promptQueue[event.patchbaySessionId] ?? []), event.prompt],
        },
      };
    case "promptUnqueued":
      return {
        ...state,
        promptQueue: {
          ...state.promptQueue,
          [event.patchbaySessionId]: (state.promptQueue[event.patchbaySessionId] ?? []).filter(
            (q) => q.id !== event.promptId,
          ),
        },
      };
    case "promptQueueCleared": {
      const { [event.patchbaySessionId]: _q, ...promptQueue } = state.promptQueue;
      return { ...state, promptQueue };
    }
    case "sessionDraftChanged": {
      if (event.draft === "") {
        const { [event.patchbaySessionId]: _d, ...drafts } = state.drafts;
        return { ...state, drafts };
      }
      return { ...state, drafts: { ...state.drafts, [event.patchbaySessionId]: event.draft } };
    }
    case "sessionKnobsSet":
      return { ...state, sessionKnobs: { ...state.sessionKnobs, [event.patchbaySessionId]: event.knobs } };
    case "transcriptSeeded":
      // Seeded blocks come from the persisted last-known view, which may
      // predate fields the live block model has since grown — normalize
      // here, the one door stored data re-enters through, so the view never
      // meets a partial block.
      return withTranscript(
        state,
        event.patchbaySessionId,
        event.blocks.map((b) =>
          b.kind === "toolCall"
            ? {
                ...b,
                toolKind: b.toolKind ?? "other",
                input: b.input ?? null,
                output: b.output ?? null,
                locations: b.locations ?? [],
                content: b.content ?? [],
                diffs: Object.fromEntries(Object.entries(b.diffs ?? {}).map(([path, d]) => [path, { ...d, preview: d.preview ?? null }])),
                denied: b.denied ?? false,
                // A persisted still-open snapshot survives a reload with no
                // live turn behind it — the render-only webview holds no
                // turn state across reloads, so stale opens from a prior
                // session are interrupted on sight, same as the
                // orchestrator's own turn-end sweep.
                interrupted: b.interrupted ?? isToolCallOpen(b.status),
              }
            : b,
        ),
      );
    case "contextRootsChanged":
      return { ...state, contextRoots: { ...state.contextRoots, [event.patchbaySessionId]: event.roots } };
    case "sessionMcpChanged":
      return { ...state, sessionMcp: { ...state.sessionMcp, [event.patchbaySessionId]: event.mcp } };
    case "mcpServersListed":
      return { ...state, mcpServers: event.servers };
    case "workspaceRootsChanged":
      return { ...state, workspaceRoots: event.roots };
    case "editorContextChanged":
      return { ...state, liveSelection: event.selection, openEditors: event.openEditors };
    case "workspaceFilesListed":
      return { ...state, workspaceFiles: { query: event.query, files: event.files, dirs: event.dirs } };
    case "preferencesChanged":
      return { ...state, preferences: event.preferences };
    case "savedRootsChanged":
      return { ...state, savedRoots: event.savedRoots };
    case "commandPolicyChanged":
      return { ...state, commandPolicy: event.commandPolicy };
    case "permissionPolicyChanged":
      return { ...state, permissionPolicy: event.permissionPolicy };
    default:
      return state; // events belonging only to the settings channel (same shared union)
  }
}

export const coalesceAgentViewEvent: CoalesceHook<AgentViewEvent> = (prev, next) => {
  // Concatenate text chunks per message.
  if (
    (prev.kind === "agentTextDelta" && next.kind === "agentTextDelta") ||
    (prev.kind === "agentThoughtDelta" && next.kind === "agentThoughtDelta")
  ) {
    if (prev.patchbaySessionId === next.patchbaySessionId && prev.blockId === next.blockId) {
      return { ...next, text: prev.text + next.text } as AgentViewEvent;
    }
  }
  // Same rule in the part vocabulary: adjacent replayed text parts of one
  // user block ride as a single event.
  if (prev.kind === "userPartAppended" && next.kind === "userPartAppended" && prev.patchbaySessionId === next.patchbaySessionId && prev.blockId === next.blockId) {
    const part = joinedText(prev.part, next.part);
    if (part !== null) return { ...next, part };
  }
  // Rapid-fire status updates on the same tool call: only the latest matters,
  // but absent fields inherit — same merge rule as the reducer's upsert.
  if (
    prev.kind === "toolCallUpserted" &&
    next.kind === "toolCallUpserted" &&
    prev.patchbaySessionId === next.patchbaySessionId &&
    prev.blockId === next.blockId
  ) {
    return {
      ...next,
      title: next.title ?? prev.title,
      status: next.status ?? prev.status,
      name: next.name ?? prev.name,
      toolKind: next.toolKind ?? prev.toolKind,
      input: next.input ?? prev.input,
      output: next.output ?? prev.output,
      locations: next.locations ?? prev.locations,
      content: next.content ?? prev.content,
      diffs: next.diffs ?? prev.diffs,
    };
  }
  // A streamed summary: same rule for a compaction's pieces.
  if (prev.kind === "compactionSummaryAppended" && next.kind === "compactionSummaryAppended" && prev.patchbaySessionId === next.patchbaySessionId && prev.blockId === next.blockId) {
    const part = joinedText(prev.part, next.part);
    if (part !== null) return { ...next, part };
  }
  // Usage can report mid-stream (claude-agent-acp does) — only the latest
  // counters matter, but a plan-window reading and the cost are sticky
  // state the reducer deliberately keeps: a plain tick collapsing over them
  // would erase at the transport layer what the reducer would have kept.
  if (
    prev.kind === "usageReported" &&
    next.kind === "usageReported" &&
    prev.patchbaySessionId === next.patchbaySessionId
  ) {
    const cost = next.cost ?? prev.cost;
    const plan = mergedPlan(prev.plan, next.plan);
    return { ...next, ...(cost !== undefined ? { cost } : {}), ...(plan !== undefined ? { plan } : {}) };
  }
  // Editor context changes on every cursor move — only the latest matters.
  if (prev.kind === "editorContextChanged" && next.kind === "editorContextChanged") {
    return next;
  }
  // Mention queries arrive per keystroke — only the latest answer matters.
  if (prev.kind === "workspaceFilesListed" && next.kind === "workspaceFilesListed") {
    return next;
  }
  // Terminal output streams in small chunks — concatenate per block, same as
  // text, unless the next replaces what came before.
  if (
    prev.kind === "terminalOutputArrived" &&
    next.kind === "terminalOutputArrived" &&
    prev.patchbaySessionId === next.patchbaySessionId &&
    prev.blockId === next.blockId
  ) {
    return next.replaces ? next : { ...prev, text: prev.text + next.text };
  }
  return null;
};

// ── settings channel ─────────────────────────────────────────────────────────

/** A command rule's verdicts, the one that wins first — a deny outranks an
 * ask, an ask an allow. Every order shown and every severity compared reads
 * this list. */
export const RULE_VERDICTS = ["deny", "ask", "allow"] as const;
export type RuleVerdictView = (typeof RULE_VERDICTS)[number];

/** A command rule: a pattern over a command's whole text, `*` matching
 * anything, or one word anywhere in a command, `*` matching within the
 * word. A word only denies or asks. It applies to the agents its scope
 * names — every agent where it names none. */
export type CommandRuleView = AgentScoped &
  ({ kind: "command"; pattern: string; verdict: RuleVerdictView } | { kind: "word"; pattern: string; verdict: "ask" | "deny" });

/** What the Terminal commands page's tester runs a typed line as: the program and
 * its arguments, no shell between — as `terminal/create` runs — or a
 * script handed to a shell whose scripts are read. */
export type TesterShell = "none" | "bash" | "zsh";

/** A rule and the layer it sits in — one that bore on a command, or the
 * one being typed. */
export interface RuleMatchView {
  rule: CommandRuleView;
  layer: "workspace" | "machine";
}

/** How the rules judged one command a line runs: its verdict, the rule
 * that decided it (null: none did — the policy's answer stands), and every other rule
 * that matched and lost. */
export interface CommandVerdictView {
  text: string;
  verdict: RuleVerdictView;
  by: RuleMatchView | null;
  also: readonly RuleMatchView[];
}

/** How a line was judged: every command it runs with its verdict, every
 * part whose commands can't be seen from its text, the policy it was
 * judged under — what a command no rule decided got, and those parts with
 * it — and the line's own verdict, the most severe of them. */
export interface CommandJudgementView {
  verdict: RuleVerdictView;
  commands: readonly CommandVerdictView[];
  unreadable: readonly { text: string; reason: string }[];
  policy: CommandPolicyView;
}

/** A place where an agent's writes are approved without asking — or, first
 * of them, the mute that sets every place aside without forgetting it.
 * `workspace`: the workspace's folders. `sessionRoots`: the folders added
 * to a session — the saved roots it started with and any added since. */
export type WriteLocation =
  | { kind: "alwaysAsk" }
  | { kind: "workspace" }
  | { kind: "sessionRoots" }
  | { kind: "temp" }
  | { kind: "path"; path: string };

/** One layer's answer for one place — for the agents its scope names,
 * every agent where it names none. */
export interface WriteEntry extends AgentScoped {
  location: WriteLocation;
  on: boolean;
}

/** A place by its name: a folder by its path, a switch by its kind. */
export const writeLocationKey = (location: WriteLocation): string => (location.kind === "path" ? location.path : location.kind);

export function sameWriteLocation(a: WriteLocation, b: WriteLocation): boolean {
  return a.kind === b.kind && (a.kind !== "path" || a.path === (b as { path: string }).path);
}

export function writeLocationLabel(location: WriteLocation): string {
  switch (location.kind) {
    case "alwaysAsk":
      return "Always ask";
    case "workspace":
      return "Workspace";
    case "sessionRoots":
      return "Session roots";
    case "temp":
      return "Temp";
    case "path":
      return location.path;
  }
}

/** One file-write place: this machine's answer — null for a folder only
 * this workspace added — this workspace's, null where it follows the
 * machine, each with the agents it is for, and the answer that holds: for
 * the agent the rows were read for, or, read for none (Settings), for an
 * agent no answer names. */
export interface WriteScopeRowView {
  location: WriteLocation;
  machine: boolean | null;
  machineAgents: AgentScope;
  workspace: boolean | null;
  workspaceAgents: AgentScope;
  on: boolean;
}

export interface WriteScopeView {
  rows: readonly WriteScopeRowView[];
  /** The system temp dir as this extension host reads it — the place
   * `temp` names, read when the rows are. */
  tempDir: string;
}

export interface AuditEntryView {
  ts: string;
  kind: string;
  [key: string]: unknown;
}

/** What this agent's *current connection* offers, knob-wise — connection
 * state, never persisted (offerings are
 * read, never stored — provider inventory can't be version-keyed honestly).
 * Sourced from the defaults editor's own throwaway session — the surface the
 * agent reports for the defaults being edited (a surface is conditioned on
 * its selections: a model's effort levels exist only once that model is
 * set), re-read after every edit; the entry leaves settings state when the
 * editor collapses or the connection ends. */
export interface AgentKnobsView {
  /** The normalized knob offering (knobs.ts): ids, names, and offered
   * values only — no current value: the stored defaults are the selection,
   * the surface is what can be selected. */
  knobs: readonly {
    id: string;
    name: string;
    category?: string;
    type: "select" | "boolean";
    /** Offered values — empty for boolean options. */
    values: readonly { value: string; name: string; description?: string }[];
  }[];
  /** Why no surface can be read right now (a latched agent before its
   * first real session; a session the agent refused to open) — the card
   * states it instead of a spinner that never resolves. */
  unavailable?: string;
}

export interface SettingsState {
  /** The open section — host-owned so it survives webview disposal and so
   * openSettings can deep-link (e.g. the Agent View's "Add or manage"). */
  section: SettingsSectionId;
  agents: readonly AgentSummary[];
  registryAgents: readonly RegistryAgentView[];
  /** Workspace layer — evaluated first (permission-rules.ts). */
  commandRules: readonly CommandRuleView[];
  /** Machine layer — the fallback floor for every workspace on this machine. */
  machineCommandRules: readonly CommandRuleView[];
  writeScope: WriteScopeView;
  auditTail: readonly AuditEntryView[];
  mcpCatalog: readonly CatalogEntryView[];
  mcpServers: readonly McpServerView[];
  /** Patchbay's own servers — read-only, above the user's. */
  mcpBuiltinServers: readonly BuiltinMcpServerView[];
  mcpConnects: readonly McpServerConnectView[];
  /** Agents (global, developer-env — never repo-committed): addable,
   * editable, removable from Settings; connecting one goes through the same
   * `connectAgent` action as registry/custom (`{ patchbayAgentId }`). */
  agentConfigs: readonly AgentConfigView[];
  /** Stat tile: sessions active today — a projection of the Agent View's
   * canonical rows (their `updatedAt` falls on today), republished by the
   * orchestrator whenever that state moves. Activity, not creation: the
   * wire's `session/list` carries only an activity stamp, so activity is
   * the one definition every row can honor. */
  sessionsActiveToday: number;
  /** Keyed by patchbayAgentId — observed knob offerings (see AgentKnobsView). */
  agentKnobs: Readonly<Record<string, AgentKnobsView>>;
  /** Keyed by patchbayAgentId — what an agent asks the user outside any
   * session (its login's page to open): a card while it waits on the
   * user, or on the page the user opened. Connection state, like the
   * knobs: it leaves with the connection. */
  agentQuestions: Readonly<Record<string, readonly ElicitationBlock[]>>;
  /** ISO time of the last successful ACP registry fetch; "" = never. */
  registryFetchedAt: string;
  registryReading: boolean;
  registryFailure: RegistryFailureView | null;
  /** Wire log (Audit page): live state of the raw-frame tap. Never
   * persisted — debugging is a session act, a reload always starts clean. */
  wireLog: { active: boolean; until: string | null };
  /** Live storage inventory (Data page) — null until the first read; always
   * recomputed from the stores on request, never cached (reality is the
   * source of truth). */
  dataInventory: readonly DataInventoryRow[] | null;
  /** Preferences page snapshot — the stored truth as of the last
   * preferencesChanged; edits round-trip through setPreferences. */
  preferences: PreferencesView;
  /** Saved roots page snapshot — same event as the agent view's copy. */
  savedRoots: SavedRootsView;
  /** What stands around the command rules, at each layer and as it comes
   * out here — the same event feeds both channels. */
  commandPolicy: CommandPolicyLayersView;
  /** What an agent's own requests of each kind get, at each layer and as
   * it comes out here — the same event feeds both channels. */
  permissionPolicy: PermissionPolicyLayersView;
  /** The workspace this window has open — null with none: "this
   * workspace" in every scope control. A constant of the window. */
  workspace: WorkspaceId | null;
  /** The import under way on the Import/Export page; null when none. */
  configImport: ConfigImportView | null;
  /** The tester's last answer, for the line it judged. */
  commandTest: { line: string; shell: TesterShell; agent: PatchbayAgentId | null; judgement: CommandJudgementView } | null;
}

/** One row of the Data page's storage inventory — a store, where it lives
 * (the placement contract, stated as live
 * reality), and what's in it right now. */
export interface DataInventoryRow {
  id: string;
  label: string;
  placement: "globalStorage file" | "workspaceState" | "SecretStorage" | "workspace storage";
  detail: string;
}

/** A diagram opened in the editor area: the rendered SVG, nothing more —
 * the page shows it and takes no action back. */
export interface DiagramState {
  svg: string;
}

export const initialSettingsState: SettingsState = {
  section: "agents",
  agents: [],
  registryAgents: [],
  commandRules: [],
  machineCommandRules: [],
  writeScope: { rows: [], tempDir: "" },
  auditTail: [],
  mcpCatalog: [],
  mcpServers: [],
  mcpBuiltinServers: [],
  mcpConnects: [],
  agentConfigs: [],
  sessionsActiveToday: 0,
  agentKnobs: {},
  agentQuestions: {},
  registryFetchedAt: "",
  registryReading: false,
  registryFailure: null,
  wireLog: { active: false, until: null },
  dataInventory: null,
  configImport: null,
  commandTest: null,
  preferences: DEFAULT_PREFERENCES,
  savedRoots: NO_SAVED_ROOTS,
  commandPolicy: DEFAULT_COMMAND_POLICY_LAYERS,
  permissionPolicy: DEFAULT_PERMISSION_POLICY_LAYERS,
  workspace: null,
};

export type SettingsEvent =
  | AgentViewEvent
  | {
      kind: "permissionRulesChanged";
      commandRules: readonly CommandRuleView[];
      machineCommandRules: readonly CommandRuleView[];
      writeScope: WriteScopeView;
    }
  | { kind: "auditTailChanged"; entries: readonly AuditEntryView[] }
  | { kind: "mcpCatalogLoaded"; entries: readonly CatalogEntryView[] }
  | {
      kind: "mcpServersChanged";
      servers: readonly McpServerView[];
      builtin: readonly BuiltinMcpServerView[];
      connects: readonly McpServerConnectView[];
    }
  | { kind: "agentConfigsChanged"; configs: readonly AgentConfigView[] }
  | { kind: "sessionStatsChanged"; sessionsActiveToday: number }
  | { kind: "agentKnobsObserved"; patchbayAgentId: PatchbayAgentId; knobs: AgentKnobsView }
  /** The defaults editor ended its session — the surface leaves with it,
   * so a re-expanded card reads fresh instead of showing a stale one. */
  | { kind: "agentKnobsReleased"; patchbayAgentId: PatchbayAgentId }
  /** A question no session owns moved, on its agent's card. */
  | { kind: "agentQuestion"; patchbayAgentId: PatchbayAgentId; event: QuestionEvent }
  | { kind: "wireLogChanged"; active: boolean; until: string | null }
  | { kind: "dataInventoryChanged"; rows: readonly DataInventoryRow[] }
  | { kind: "configImportChanged"; configImport: ConfigImportView | null }
  | { kind: "commandJudged"; line: string; shell: TesterShell; agent: PatchbayAgentId | null; judgement: CommandJudgementView }
  | { kind: "sectionChanged"; section: SettingsSectionId };

export function reduceSettings(
  state: SettingsState,
  event: SettingsEvent,
): SettingsState {
  switch (event.kind) {
    case "agentUpserted":
      return {
        ...state,
        agents: reduceAgents(state.agents, event),
        // Offerings are connection state — the defaults editor's session
        // rode the connection, so its surface leaves with it; an expanded
        // card reopens one when the agent is back. So are its questions.
        ...(event.agent.status !== "running"
          ? {
              agentKnobs: dropKey(state.agentKnobs, event.agent.id),
              agentQuestions: dropKey(state.agentQuestions, event.agent.id),
            }
          : {}),
      };
    case "agentRemoved":
      // Per-agent facts leave with their agent — no ghost entries.
      return {
        ...state,
        agents: reduceAgents(state.agents, event),
        agentKnobs: dropKey(state.agentKnobs, event.patchbayAgentId),
        agentQuestions: dropKey(state.agentQuestions, event.patchbayAgentId),
      };
    case "agentQuestion": {
      const { patchbayAgentId, event: moved } = event;
      const cards = state.agentQuestions[patchbayAgentId] ?? [];
      const next =
        moved.kind === "elicitationRequested"
          ? [...cards, questionAsked(moved)]
          : cards.map((c) => (c.id === moved.patchbayAskId ? questionMoved(c, moved) : c));
      // A card stays while it waits on the user, or on a page the user
      // opened; a settled one has nothing left to do on the agent's card.
      const waiting = next.filter((c) => ["ask", "waiting"].includes(linkCardPhase(c)));
      return {
        ...state,
        agentQuestions: waiting.length > 0 ? { ...state.agentQuestions, [patchbayAgentId]: waiting } : dropKey(state.agentQuestions, patchbayAgentId),
      };
    }
    case "registryChanged":
      return { ...state, registryAgents: event.agents, registryFetchedAt: event.fetchedAt, registryReading: event.reading, registryFailure: event.failure };
    case "permissionRulesChanged":
      return {
        ...state,
        commandRules: event.commandRules,
        machineCommandRules: event.machineCommandRules,
        writeScope: event.writeScope,
      };
    case "auditTailChanged":
      return { ...state, auditTail: event.entries };
    case "mcpCatalogLoaded":
      return { ...state, mcpCatalog: event.entries };
    case "mcpServersChanged":
      return {
        ...state,
        mcpServers: event.servers,
        mcpBuiltinServers: event.builtin,
        mcpConnects: event.connects,
      };
    case "agentConfigsChanged":
      return { ...state, agentConfigs: event.configs };
    case "sessionStatsChanged":
      return { ...state, sessionsActiveToday: event.sessionsActiveToday };
    case "agentKnobsObserved":
      return { ...state, agentKnobs: { ...state.agentKnobs, [event.patchbayAgentId]: event.knobs } };
    case "agentKnobsReleased":
      return { ...state, agentKnobs: dropKey(state.agentKnobs, event.patchbayAgentId) };
    case "wireLogChanged":
      return { ...state, wireLog: { active: event.active, until: event.until } };
    case "dataInventoryChanged":
      return { ...state, dataInventory: event.rows };
    case "configImportChanged":
      return { ...state, configImport: event.configImport };
    case "commandJudged":
      return { ...state, commandTest: { line: event.line, shell: event.shell, agent: event.agent, judgement: event.judgement } };
    case "preferencesChanged":
      return { ...state, preferences: event.preferences };
    case "savedRootsChanged":
      return { ...state, savedRoots: event.savedRoots };
    case "commandPolicyChanged":
      return { ...state, commandPolicy: event.commandPolicy };
    case "permissionPolicyChanged":
      return { ...state, permissionPolicy: event.permissionPolicy };
    case "sectionChanged":
      return { ...state, section: event.section };
    default:
      return state;
  }
}

/** The Settings channel merges what the agent view merges, and nothing
 * else: the agent-view rule names only its own kinds, so a kind only
 * Settings carries never matches one. */
export const coalesceSettingsEvent: CoalesceHook<SettingsEvent> = (prev, next) =>
  coalesceAgentViewEvent(prev as AgentViewEvent, next as AgentViewEvent);
