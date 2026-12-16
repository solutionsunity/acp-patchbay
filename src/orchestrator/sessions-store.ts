// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The sessions store: the one home of sessions. A row per session patchbay
// knows — created here, or named by its agent's own `session/list` — under
// patchbay's own id; the agent's own id for it, its `sessionId`, is what
// every wire call carries. Its saved facts live on the session's continuity row, read when
// needed; its live facts are the attachment and the running turn; and every
// operation on a session is here: create, open (the attach ladder), prompt,
// stop, reload, delete, close, a knob set, roots, the held words, release,
// list.
// A store only: when an operation on a session's connection runs is the
// orchestrator's call — every door reaches those through its session
// gates; saves never wait. A session's transcript as its updates arrive is
// the stream's (session-stream.ts); the transcript itself lives in the
// view state, updated only through the shared reducer — disposable, rebuilt
// by replay, never merged.
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { ContentBlock, McpServer } from "./acp";
import {
  type AgentStatus,
  type AgentViewEvent,
  type AskedBy,
  type CapabilityMatrix,
  type ChatBlock,
  type ContextChip,
  type CursorView,
  type KnobSeed,
  type PersistedChip,
  type PromptPart,
  type QueuedPrompt,
  type SessionContinuity,
  type SessionKnobView,
  type SessionSummary,
  type SubagentView,
  subagentWork,
  type ToolCallBlock,
  type TurnUsage,
  type UserBlock,
  type UserPart,
  unrenderedLabel,
  type McpFailureView,
} from "../shared/protocol";
import { ATTACHMENTS_DIR, chipId, fileChipLabel, imageFileName, readBase64, stashPreview } from "./attachments";
import { imageLabel } from "../shared/attachment-policy";
import {
  applyConfigUpdate,
  applyModeUpdate,
  applySeedToFixedPoint,
  confirmedFromKnobs,
  NO_KNOBS,
  routeKnobSet,
  type KnobWire,
  performKnobSet,
  type NormalizedKnobs,
} from "./knobs";
import { logCatch, nullLogger, type Logger } from "./logger";
import { unlessAborted } from "./abort";
import type { AttachedServer } from "./mcp-servers-store";
import { type AgentPool, ConnectionLost } from "./pool";
import { isUnder } from "./broker";
import { newBlockId } from "./block-ids";
import { SessionStream, type Peers, type StreamState } from "./session-stream";
import { agentErrorText, refusedParams } from "./readers/agent-error";
import { NoteLog } from "./readers/notes";
import { sessionMetaOf, type SessionUpdateFact, type SuggestionFact } from "./readers/session-update";
import type { SubagentFact, SubagentStateFact } from "./readers/subagent";
import type { ToolCallFact } from "./readers/tool-call";
import type { ListedSessionFact } from "./readers/responses";
import type { SessionContinuityStore } from "./stores/session-continuity";
import type { SessionFilesStore } from "./stores/session-files";
import { boundedText, suggestionPartOf } from "./content-parts";
import type { PatchbayAgentId, PatchbayMcpServerId, PatchbaySessionId } from "../shared/ids";
import { rootDelivery } from "../shared/root-delivery";
import { sessionOffers, type SessionOffers } from "../shared/session-offers";
import { offerRefusal } from "./session-refusals";
import { InFlight } from "./in-flight";

export interface SessionsStoreHooks {
  emit(...events: AgentViewEvent[]): void;
  /** Advance canonical render state without a webview patch — the
   * session/load replay window. Absent → falls back to `emit` (tests,
   * patch-per-event). */
  emitSilent?(...events: AgentViewEvent[]): void;
  /** Closes a silent window: one wholesale webview sync from canonical
   * state — the replay lands as a single swap, never a patch flood. */
  resyncView?(): void;
  /** The knob seed a session starts from on *entry* — a fresh session, or a
   * history session attached with no live combination in hand
   * (knob-id-keyed). Which seed that is — the agent
   * config's defaults or the composer's per-agent combination — is the
   * orchestrator's policy (Preferences knobSource), not knowledge held here. */
  seedFor?(patchbayAgentId: PatchbayAgentId): KnobSeed | undefined;
  /** Fires when the *user* sets a knob and the agent confirms it — the
   * composer-knobs record behind the last-session knobSource preference
   * (stores/composer-knobs.ts). Deliberately not wired to publishKnobs:
   * attach-time publishes carry agent-reset state, and recording those made
   * "last used" mean "last attached". */
  onKnobsConfirmed?(patchbayAgentId: PatchbayAgentId, seed: KnobSeed): void;
  /** Fires when a real session attaches on an agent (new/load/resume, at
   * the one attach ceremony) — the deferred-probe trigger for latched
   * agents (capability-tracker.noteRealSessionOpened via the orchestrator;
   * extensions/first-session-mcp-latch). Probe sessions never pass through
   * here, which is exactly what makes this the honest "real session" fact.
   * The id is the agent's: probe sessions are known by it. */
  onRealSessionAttached?(patchbayAgentId: PatchbayAgentId, sessionId: string): void;
  /** The session's root list moved (a root added or removed, a workspace
   * folder came or went) — the orchestrator tells the session's MCP
   * subprocesses, which re-read `rootsOf`. Fired for attached sessions
   * only: a session with no live attachment has no subprocesses to tell,
   * and its next load or resume spawns ones that read the list fresh. A
   * `session/new` is the exception, fired at birth: its subprocesses start
   * before the agent has named the session, so any early read found none. */
  rootsChanged?(patchbaySessionId: PatchbaySessionId): void;
  /** The saved roots, both scopes as stored (this workspace's first) —
   * read when a session is born, never after. */
  savedRoots?(): readonly string[];
  /** Whether a root is a folder on disk right now — read at every
   * lifecycle request and every server read. Absent: every root is. */
  rootExists?(path: string): boolean;
  /** Roots a lifecycle request skipped because they are gone from disk —
   * the orchestrator re-reads the saved lists' marks. */
  rootsMissing?(paths: readonly string[]): void;
  /** The open workspace's folders, read from reality at every composition
   * (never stored — a reload reads them again). The first is the session
   * cwd; the rest reach the agent as additional directories, so the wire
   * carries exactly the list the roots chip counts. */
  workspaceRoots?(): readonly string[];
  /** The render cache as it currently stands (AgentViewState-held) — the
   * resume rung shows it behind the seam notice: it's the only history
   * there is (patchbay persists no transcripts). */
  currentTranscript?(patchbaySessionId: PatchbaySessionId): readonly ChatBlock[];
  /** The agent's capability matrix as it reads now — its declared column
   * is what the session menu offers (session-offers.ts). */
  capabilities(patchbayAgentId: PatchbayAgentId): CapabilityMatrix | undefined;
  /** Whether this session is on view — the sidebar's active one, or one
   * in a panel of its own. The idle sweep exempts it (the visible chat's state
   * never changes under the user, and the composer, whose draft must block
   * a close, only exists for a viewed session), and it attaches again when
   * its agent comes up — one on-view set, both readers. */
  isActiveSession?(patchbaySessionId: PatchbaySessionId): boolean;
  /** The blue mark: a turn completed while the session wasn't open in the
   * view and the user hasn't looked yet — the reaper must not close under
   * an unseen result (reducer-derived `unseen` on the session summary). */
  isUnseen?(patchbaySessionId: PatchbaySessionId): boolean;
  /** Whether the view shows the session pinned — what a list read compares
   * the saved rows with, since another window may have moved a pin. */
  shownPinned(patchbaySessionId: PatchbaySessionId): boolean;
  /** The session's open asks (permission, file write, terminal command,
   * elicitation — the asks store holds them) are answered cancelled: a
   * session that leaves asks no one now. */
  cancelAsks?(patchbaySessionId: PatchbaySessionId): void;
  /** A turn ended — on its own, or `stopped` by the user: the asks it left
   * open are answered cancelled, the agent never left hanging on a turn
   * that is over (and a stop owes every pending permission that answer —
   * an ACP MUST). */
  endTurnAsks?(patchbaySessionId: PatchbaySessionId, turn: string, stopped: boolean): void;
  /** A sub-agent's work was cancelled — by the user, or as its agent
   * reports it: the permissions it still asks are answered cancelled, as
   * the spec owes them. Its other asks, and its descendants', stand. */
  cancelSubagentAsks?(patchbaySessionId: PatchbaySessionId, subagent: PatchbaySessionId): void;
  /** Whether the agent's standing auth lock holds its prompts — a logout
   * witnessed here. While it does, no turn may start: the turn-start door
   * queues the words instead of firing them into a wire the user signed
   * out of — and the drain holds until a sign-in releases them. Any other
   * lock holds nothing: a prompt is what reads it. */
  promptsHeld?(patchbayAgentId: PatchbayAgentId): boolean;
  /** A zero-turn re-mint gave the session a new id on the agent's side —
   * what keys on that id outside this store (the last-open pointer)
   * follows it. */
  sessionIdChanged?(patchbaySessionId: PatchbaySessionId): void;
}

/** session/list pagination guard: 50 pages of history for one workspace is
 * beyond any honest agent — past it, merge what arrived but never prune. */
const MAX_LIST_PAGES = 50;

/** A root path as agents and saved lists receive it: folder pickers hand
 * back "/x/y/", and a directory is never spelled with a trailing
 * separator (a bare "/" stays itself). */
export function normalizeRootPath(path: string): string {
  return path.replace(/(?<=.)[\\/]+$/, "");
}

/** A session's name until it has one — never taken for a title. */
const UNTITLED = "Untitled session";

function deriveTitle(promptText: string): string {
  const flat = promptText.trim().replace(/\s+/g, " ");
  if (flat === "") return UNTITLED;
  return flat.length > 48 ? `${flat.slice(0, 47)}…` : flat;
}

/** ContextChip → its durable encoding, riding the row as-is. An image's is
 * written where its bytes land (`addContext`). */
function persistChip(chip: Exclude<ContextChip, { kind: "image" }>): PersistedChip {
  if (chip.kind === "attachment") {
    return {
      kind: "attachment",
      id: chip.id,
      label: chip.label,
      name: chip.name,
      path: chip.path,
      ...(chip.mimeType !== undefined ? { mimeType: chip.mimeType } : {}),
      ...placedOf(chip),
    };
  }
  return {
    kind: chip.kind,
    id: chip.id,
    label: chip.label,
    content: chip.content,
    ...(chip.sourceUri !== undefined ? { sourceUri: chip.sourceUri } : {}),
    ...placedOf(chip),
  };
}

/** A chip's `placed`, carried between its two encodings — present or not at all. */
const placedOf = (chip: { placed?: true }): { placed?: true } => (chip.placed === true ? { placed: true } : {});

/** One session patchbay currently knows to exist — created here this
 * window, or reported by the agent's own `session/list` — under patchbay's
 * own id for it, minted when it enters and kept for the window's life.
 * This is the store's routing index, not a mirror of the row the user
 * sees: a field lives here only if a store code path branches on it — the
 * owning agent and the agent's id for the session (every wire call routes
 * by them). What the user staged and steered — held words, chips, draft,
 * roots, the knob combination — has one home, the session's continuity
 * row, read from its file when needed (`saved`). What the view shows —
 * title, activity stamp, liveness, the unseen mark — has one home, the
 * view's canonical row; the store reports the evidence that moves it and,
 * when it needs such a fact, reads it through a hook (isActiveSession, …)
 * rather than keeping a copy. In-memory, deliberately: the agent is the
 * source of truth for sessions, repopulated every connect (patchbay
 * stores no transcripts, no index). */
interface KnownSession {
  /** Also the connection an attached session's requests ride: an agent has
   * one process per window, holding every session opened with it. */
  patchbayAgentId: PatchbayAgentId;
  /** The agent's own id for the session — what every wire call carries,
   * and what inbound traffic names it by. Ids are only unique per agent,
   * so the pair names the row. The zero-turn re-mint replaces it; the
   * row, and every holder keyed by the row's id, stays. */
  sessionId: string;
  /** True once auto-derived from the first prompt, or set by the agent —
   * either way, later auto-titling must not clobber it again. */
  titled: boolean;
  /** At least one prompt has been sent on this session, or it came back
   * from the agent's own list (a listed session has prior turns). This is
   * the "new session" fact: `!everPrompted` blocks the reaper (a new
   * session never auto-closes), makes "add session" focus this one instead
   * of minting a sibling, and picks the ladder's zero-turn rung: until it
   * is set the agent may have persisted nothing — session/load has been
   * observed to 404 *and kill the live session* on a never-prompted id
   * (claude-agent-acp) — so a never-prompted session is minted again
   * rather than loaded. Lives on the row, not the attachment: an
   * involuntary drop keeps the row, and the row must still know it is new. */
  everPrompted: boolean;
  /** The MCP servers its last open in this window gave the agent — absent
   * until it has opened here. */
  mcpGiven?: readonly AttachedServer[];
  /** The bridged servers whose requests are failing for this session now,
   * as their bridges last said. */
  mcpFailing?: Map<PatchbayMcpServerId, McpFailureView>;
}

/** What a lifecycle request gave and left out. */
interface Attached {
  missing: readonly string[];
  withheld: readonly string[];
  given: readonly AttachedServer[];
}

interface LiveSession extends StreamState {
  /** Normalized knob state (knobs.ts) — carries the wire surface that
   * drives set routing; the view side only ever sees the knob list. */
  knobs: NormalizedKnobs;
  /** Epoch ms of the last prompt or session/update — the idle reaper's basis. */
  lastActivityAt: number;
  /** A user knob set went out via session/set_mode and its confirmation —
   * the agent's own current_mode_update — hasn't arrived yet. That
   * notification is when the composer-knobs record fires for the modes
   * surface (set_mode's response carries no state, and bridges have
   * reported rejected changes as succeeded — the notification is the only
   * honest confirmation). The config surface records straight off the
   * set_config_option response and never sets this. */
  userModeSetPending: boolean;
  /** The attach still waiting on its answer: what arrives before a
   * `session/load` answers is history — no sub-agent's work is confirmed
   * by it, nothing it grants holds; before a `session/resume` answers it
   * is current, but nothing can be cancelled until the answer lands. */
  opening: "load" | "resume" | null;
  /** The session's sub-agents, nested ones included, by the agent's id
   * for each — they ride the attachment and go with it. */
  children: Map<string, Child>;
  /** Ends the turn underway here: its answer is over, and the agent keeps
   * its response back only for a sub-agent the turn set going. Null between
   * turns. */
  answerHeld: (() => void) | null;
}

/** A sub-agent: a session the agent's session started and owns. Not a row
 * — never in the list, never prompted, loaded, closed or set — but a
 * transcript of its own, and requests the agent makes on its behalf,
 * judged as its root session's. */
interface Child extends StreamState {
  /** Patchbay's id for it — its transcript's key. */
  id: PatchbaySessionId;
  /** The agent's id for it. */
  sessionId: string;
  /** Who owns it: the session, or another sub-agent of it. */
  parent: PatchbaySessionId;
  title: string | null;
  description: string | null;
  conversationTitle: string | null;
  /** Its work as confirmed now; null when nothing current is known. */
  state: SubagentStateFact | null;
  /** The turn underway when its work last started — null: none was. */
  setGoingBy: string | null;
  lastKnown: SubagentStateFact | null;
  /** The agent's live grant to cancel it — history grants nothing. */
  cancel: boolean;
  /** Where the agent placed it — null: where its parent works. */
  cwd: string | null;
  additionalDirectories: readonly string[] | null;
  config: readonly SessionKnobView[];
}

function liveSession(opening: LiveSession["opening"] = null): LiveSession {
  return {
    ...freshStream(),
    opening,
    children: new Map(),
    answerHeld: null,
    knobs: NO_KNOBS,
    lastActivityAt: Date.now(),
    userModeSetPending: false,
  };
}

/** A transcript's stream state before anything arrived — a session's
 * attachment's, a sub-agent's. */
function freshStream(): StreamState {
  return {
    openRun: null,
    turn: null,
    openToolCalls: new Set(),
    toolCalls: new Set(),
    agentTerminals: new Map(),
    compactions: new Map(),
    replayTurnDirty: false,
    messages: new Map(),
    messageBlocks: new Map(),
    cursors: new Map(),
  };
}

/** Patchbay's id for a sub-agent — its root session's, with the agent's
 * id for the child: one per child, the same each time the agent names it,
 * so a re-announcement after a reattach lands on the row it had. */
function subagentId(root: PatchbaySessionId, sessionId: string): PatchbaySessionId {
  return `${root}/${sessionId}` as PatchbaySessionId;
}

/** A sub-agent at work right now, as last confirmed. */
function working(child: Child): boolean {
  return subagentWork(child.state) !== null;
}

/** Work on the session a close or a stop would cut off: its turn, or a
 * sub-agent working on past it. */
function busy(session: LiveSession): boolean {
  return session.turn !== null || [...session.children.values()].some(working);
}

/** An agent's id for a session, with its agent — ids are only unique per
 * agent, so the pair is what names one row; this is the pair as a key of
 * the in-memory index. */
function pairKey(patchbayAgentId: PatchbayAgentId, sessionId: string): string {
  return `${patchbayAgentId}\u0000${sessionId}`;
}

/** The work riding an agent's connection: its conversations, and the
 * turns among them still running. */
export interface OpenWork {
  conversations: number;
  turns: number;
}

/** The operations that ride a session's connection — every door reaches
 * them through the session gates, which order them on the session's
 * lines. */
export type SessionConnectionOperations = Pick<
  SessionsStore,
  "createSession" | "fork" | "hydrate" | "reload" | "delete" | "close" | "setKnob" | "reapplyRoots" | "release" | "runTurn"
>;

/** A new session's id — patchbay's own, kept for the window's life; the
 * agent's id for the session is a fact on its row. */
function mintPatchbaySessionId(): PatchbaySessionId {
  return randomUUID() as PatchbaySessionId;
}

/** Held words that wait on the user before anything behind them goes: a
 * cut turn's, or the front of what a Stop paused. */
function waitsOnUser(q: QueuedPrompt): boolean {
  return q.cut === true || q.stopped === true;
}

/** Held words the user has sent: they wait no more. */
function released(q: QueuedPrompt): QueuedPrompt {
  const { cut: _cut, stopped: _stopped, ...words } = q;
  return words;
}

export class SessionsStore {
  private sessions = new Map<PatchbaySessionId, LiveSession>();
  /** Every session known to exist right now (see KnownSession), by
   * patchbay's id for it. */
  private known = new Map<PatchbaySessionId, KnownSession>();
  /** The same rows by their agent's id for them (pairKey) — how inbound
   * traffic, which names a session the agent's way, finds its row. */
  private byPair = new Map<string, PatchbaySessionId>();
  /** Every attach's context token — what the subprocesses an agent spawns
   * from the session's mcpServers carry on each IPC request — with the
   * attach it was minted for: the agent, the session (once it has a row),
   * and which servers it was given. Good from the mint (the agent may start
   * the servers before it answers) until the agent's connection ends, which
   * ends them too: an agent that keeps one server for all its sessions
   * keeps using the first session's token after that session closed. */
  private tokens = new Map<string, { patchbayAgentId: PatchbayAgentId; patchbaySessionId?: PatchbaySessionId; given: readonly AttachedServer[] }>();
  /** Per agent: the agent's ids of sessions that left (deleted, closed, or
   * re-minted away from) while a session/list walk may be in flight — a
   * page fetched before that would otherwise resurrect the row with an
   * empty transcript. Each new walk clears its agent's set first: that
   * walk's pages are the truth after the session left. */
  private closedDuringSync = new Map<string, Set<string>>();
  /** One `session/list` walk per agent at a time — a re-read asked mid-walk
   * joins the one in flight. Two interleaved walks would each clear the
   * other's close tombstones (closedDuringSync) and race the prune. */
  private readonly walks = new InFlight<string, void>();
  /** In-flight new sessions by agent (see createSession). */
  private readonly creating = new InFlight<PatchbayAgentId, PatchbaySessionId>();
  /** The sessions' transcripts as their updates arrive — prose runs, tool
   * calls and their diffs, replay windows. */
  private readonly stream: SessionStream;
  /** What arrived with nowhere to go, said once a window. */
  private readonly notes: NoteLog;
  /** Per session, the turn told to stop and still owed its agent's answer:
   * how to end it here instead. */
  private readonly stoppedTurns = new Map<PatchbaySessionId, () => void>();

  constructor(
    private readonly pool: AgentPool,
    private readonly hooks: SessionsStoreHooks,
    /** Every session's saved facts, one continuity row each — the truth
     * for them, read when needed (see `saved`). */
    private readonly continuity: SessionContinuityStore,
    /** The files each session was given, in its own folder — kept for as
     * long as the session lives, and gone with it. */
    private readonly files: SessionFilesStore,
    /** cwd for (re)connecting a session — v1 has one cwd per workspace. */
    private readonly cwd: () => string,
    /** A session's mcpServers for an attach, given the context token to
     * spawn them with — and which servers were given, and how. None (the
     * default) when no MCP server is wired — tests mostly don't need one. */
    private readonly mcpServersFor: (
      contextToken: string,
      patchbayAgentId: PatchbayAgentId,
      /** Servers given to this session alone, wherever they are on. */
      own: readonly PatchbayMcpServerId[],
    ) => Promise<{ servers: McpServer[]; given: readonly AttachedServer[]; withheld: readonly string[] }> = async () => ({
      servers: [],
      given: [],
      withheld: [],
    }),
    /** Output-channel seam (logger.ts). */
    private readonly log: Logger = nullLogger,
  ) {
    this.stream = new SessionStream(hooks, log, (root, sessionId) => {
      const patchbayAgentId = this.agentFor(root);
      return patchbayAgentId === undefined ? undefined : this.childAt(patchbayAgentId, sessionId)?.child.id;
    });
    this.notes = new NoteLog(log);
  }

  /** Every session's saved facts and given files gone — the erase. */
  async eraseAll(): Promise<void> {
    await this.continuity.wipe();
    await this.files.wipe();
  }

  isLive(patchbaySessionId: PatchbaySessionId): boolean {
    return this.sessions.has(patchbaySessionId);
  }

  agentFor(patchbaySessionId: PatchbaySessionId): PatchbayAgentId | undefined {
    return this.known.get(patchbaySessionId)?.patchbayAgentId;
  }

  /** The agent a live session rides. A session is bound into the index
   * before it attaches and leaves it with its attachment, so a live one
   * always has its row. */
  private agentOfLive(patchbaySessionId: PatchbaySessionId): PatchbayAgentId {
    return this.known.get(patchbaySessionId)!.patchbayAgentId;
  }

  /** The session an agent means by its own id for it — what every request
   * and notification from the agent names. */
  rowFor(patchbayAgentId: PatchbayAgentId, sessionId: string): PatchbaySessionId | undefined {
    return this.byPair.get(pairKey(patchbayAgentId, sessionId));
  }

  /** The agent's own id for a session — what it answers to on the wire, and
   * what the user copies to find it in the agent's own tools. */
  sessionIdOf(patchbaySessionId: PatchbaySessionId): string | undefined {
    return this.known.get(patchbaySessionId)?.sessionId;
  }

  /** The sessions the index holds under this id of their agent's — one per
   * agent at most, since an agent's ids are unique only to it. */
  pairsNamed(sessionId: string): { patchbayAgentId: PatchbayAgentId; sessionId: string }[] {
    return [...this.known.values()]
      .filter((row) => row.sessionId === sessionId)
      .map((row) => ({ patchbayAgentId: row.patchbayAgentId, sessionId }));
  }

  /** The session as a later window can name it: its agent, and the agent's
   * own id for it. Undefined for a session patchbay no longer holds. */
  pairOf(patchbaySessionId: PatchbaySessionId): { patchbayAgentId: PatchbayAgentId; sessionId: string } | undefined {
    const row = this.known.get(patchbaySessionId);
    return row === undefined ? undefined : { patchbayAgentId: row.patchbayAgentId, sessionId: row.sessionId };
  }

  /** Files a row under its id and its agent's. A page of the agent's own
   * list that crossed this session's creation may have named it first, as
   * a row of its own — that row is this session, and leaves. */
  private bind(patchbaySessionId: PatchbaySessionId, row: KnownSession): void {
    const key = pairKey(row.patchbayAgentId, row.sessionId);
    const crossed = this.byPair.get(key);
    if (crossed !== undefined && crossed !== patchbaySessionId) this.forget(crossed);
    this.known.set(patchbaySessionId, row);
    this.byPair.set(key, patchbaySessionId);
  }

  /** The row leaves both indexes. */
  private unbind(patchbaySessionId: PatchbaySessionId): void {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    this.known.delete(patchbaySessionId);
    const key = pairKey(row.patchbayAgentId, row.sessionId);
    if (this.byPair.get(key) === patchbaySessionId) this.byPair.delete(key);
  }

  /** The session's saved facts — what the user staged and steered (held
   * words, chips, draft, roots, the knob combination), read from its
   * continuity row, the one place they live. Empty for a session the store
   * doesn't know. */
  private saved(patchbaySessionId: PatchbaySessionId): SessionContinuity {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return {};
    return this.continuity.read(row.patchbayAgentId, row.sessionId) ?? {};
  }

  /** Writes fields of the session's continuity row — an empty value
   * deletes its field. A session the store doesn't know writes nothing. */
  private save(patchbaySessionId: PatchbaySessionId, fields: SessionContinuity): void {
    const row = this.known.get(patchbaySessionId);
    if (row !== undefined) this.write(row, fields);
  }

  /** A saved fact's write whose failure is only logged. */
  private write(row: { patchbayAgentId: PatchbayAgentId; sessionId: string }, fields: SessionContinuity | null): void {
    void this.written(row, fields).catch((err: Error) => this.log.error(`session continuity ${row.sessionId} — ${agentErrorText(err)}`));
  }

  /** The one continuity write: a patch merges its fields into the row the
   * agent's id names; null forgets the row. */
  private written(row: { patchbayAgentId: PatchbayAgentId; sessionId: string }, fields: SessionContinuity | null): Promise<void> {
    return fields === null
      ? this.continuity.forget(row.patchbayAgentId, row.sessionId)
      : this.continuity.patch(row.patchbayAgentId, row.sessionId, this.cwd(), fields);
  }

  /** The still-new (never-prompted) session for an agent, if one exists —
   * "add session" focuses it instead of minting a sibling: a new session is
   * unclosable, so stacking blank shells helps no one. Rows, not
   * attachments: a never-prompted session whose connection died is still
   * the agent's new session, and its next use re-mints it (the ladder's
   * zero-turn rung). */
  findNeverPrompted(patchbayAgentId: PatchbayAgentId): PatchbaySessionId | undefined {
    for (const [patchbaySessionId, row] of this.known) {
      if (row.patchbayAgentId === patchbayAgentId && !row.everPrompted) return patchbaySessionId;
    }
    return undefined;
  }

  /** Every session of an agent patchbay knows, attached or not. */
  ofAgent(patchbayAgentId: PatchbayAgentId): PatchbaySessionId[] {
    return [...this.known].filter(([, row]) => row.patchbayAgentId === patchbayAgentId).map(([patchbaySessionId]) => patchbaySessionId);
  }

  /** The sessions attached to an agent's connection. */
  sessionsOn(patchbayAgentId: PatchbayAgentId): readonly PatchbaySessionId[] {
    return [...this.sessions.keys()].filter((patchbaySessionId) => this.agentOfLive(patchbaySessionId) === patchbayAgentId);
  }

  /** What stopping this agent's connection would disconnect: the
   * conversations on it, and the turns among them still running (those are
   * cut off) — a session whose sub-agents work on past its turn counts as
   * one. A never-prompted session doesn't count — it has nothing to lose
   * and is minted again from its row on next use. */
  openWork(patchbayAgentId: PatchbayAgentId): OpenWork {
    let conversations = 0;
    let turns = 0;
    for (const [patchbaySessionId, session] of this.sessions) {
      if (this.agentOfLive(patchbaySessionId) !== patchbayAgentId) continue;
      if (busy(session)) turns++;
      if (busy(session) || this.hasTurns(patchbaySessionId)) conversations++;
    }
    return { conversations, turns };
  }

  /** The "new session" fact, read from its one home. An id the store does
   * not know is never new — nothing to re-mint from. */
  private hasTurns(patchbaySessionId: PatchbaySessionId): boolean {
    return this.known.get(patchbaySessionId)?.everPrompted ?? true;
  }

  /** Frees an idle session's agent-side resources: `session/close` on the
   * wire, local bookkeeping dropped, the row untouched — it re-attaches on
   * the next open/prompt. Refuses when a turn is in flight, and requires
   * declared `session/load` — not load-or-resume: patchbay persists no
   * transcripts, so closing anything less than fully-replayable would
   * destroy the only history there is. That one condition is what makes
   * "no saved history" safe — do not relax it to `load || resume`. */
  async release(patchbaySessionId: PatchbaySessionId, reason: string): Promise<void> {
    const session = this.sessions.get(patchbaySessionId);
    // Its sub-agents' work too: a close would end it.
    if (session === undefined || busy(session)) return;
    const patchbayAgentId = this.agentOfLive(patchbaySessionId);
    const agent = this.pool.get(patchbayAgentId);
    if (agent?.status !== "running") return; // nothing attached to free
    const declared = agent.declared;
    if (declared?.sessionClose !== true) return;
    if (declared.loadSession !== true) return;
    const sessionId = this.known.get(patchbaySessionId)?.sessionId;
    if (sessionId === undefined) return;
    this.dropLiveSession(patchbaySessionId);
    try {
      await this.pool.closeSession(patchbayAgentId, sessionId);
      this.log.info(`session ${patchbaySessionId}: released (${reason})`);
    } catch (err) {
      // Failure means the agent still holds it — the next open re-attaches
      // either way; the suspect mark already landed at the chokepoint.
      this.log.info(`session ${patchbaySessionId}: release failed — ${agentErrorText(err)}`);
    }
  }

  /** The attached sessions the idle reaper may release now — the resource
   * timer is the ONLY thing that ever closes an attached session (switching
   * chats never does), and the gates run it, a release only on a session
   * with nothing in its lines. Auto-close requires ALL of:
   *
   * 1. not new — `everPrompted`: a never-prompted session never closes,
   *    period (nothing persisted agent-side; load/resume would 404);
   * 2. nothing in flight (green mark) — re-checked inside `release`;
   * 3. not unseen (blue mark) — a completed-but-unviewed result stays;
   * 4. prompt box empty — structurally: the composer only exists for the
   *    active session, which is exempt below;
   * 5. idle past `idleCloseMs` (default 60 min — Preferences
   *    idleCloseMinutes, read fresh each sweep; 0 there disables);
   * 6. agent declares `session/load` — checked inside `release`; see its
   *    header for why resume is not enough.
   * 7. no held prompts — words queued at the turn-start door (mid-turn or
   *    auth-held) are unfinished user work, the same class as an unseen
   *    result.
   * 8. no sub-agent at work — one running past its parent's turn would end
   *    with the close.
   *
   * The active-in-view session is always exempt: visible chat state never
   * changes under the user. */
  idle(idleCloseMs: number): PatchbaySessionId[] {
    const cutoff = Date.now() - idleCloseMs;
    return [...this.sessions]
      .filter(
        ([patchbaySessionId, session]) =>
          this.hasTurns(patchbaySessionId) &&
          session.lastActivityAt <= cutoff &&
          ![...session.children.values()].some(working) &&
          !(this.hooks.isActiveSession?.(patchbaySessionId) ?? false) &&
          !(this.hooks.isUnseen?.(patchbaySessionId) ?? false) &&
          !this.hasHeld(patchbaySessionId),
      )
      .map(([patchbaySessionId]) => patchbaySessionId);
  }

  /** The one attach chokepoint: every wire call that binds a session to a
   * connection (`session/new`, `session/fork`, `session/load`,
   * `session/resume`) rides through here, so the ceremony — the context
   * token and what it was given, the MCP server list, canonical roots, knob
   * normalization — exists exactly once. Callers own *policy*: which rung,
   * LiveSession bookkeeping, what the transcript shows, and where the
   * returned knob state is published (event order is theirs, not this
   * method's). A `session/new` or `session/fork` has no row to name in its
   * token yet: its caller files the agent's id it returns, then binds the
   * token. */
  private async attachSession(
    target:
      | { via: "new" }
      | { via: "fork"; from: PatchbaySessionId; cursorId?: string }
      | { via: "load" | "resume"; patchbaySessionId: PatchbaySessionId },
    patchbayAgentId: PatchbayAgentId,
    opts: { cwd?: string; roots?: readonly string[]; mcpServers?: readonly PatchbayMcpServerId[] } = {},
    signal?: AbortSignal,
  ): Promise<{
    sessionId: string;
    contextToken: string;
    /** The knobs the answer offers — undefined when it names none: a new
     * session then has none, a reattached one keeps what it holds. */
    knobs: NormalizedKnobs | undefined;
    missing: string[];
    /** What the attach gave and left out — said and published by its
     * caller (`landed`) once the session it serves exists. */
    left: Attached;
  }> {
    // Unguessable: the token is what the IPC socket admits a request by.
    const contextToken = randomUUID();
    // The session's own servers: an explicit list wins (a recreate carrying
    // its own), else the session's — a fork's parent's.
    const own =
      opts.mcpServers ??
      (target.via === "new" ? [] : this.saved(target.via === "fork" ? target.from : target.patchbaySessionId).mcpServers ?? []);
    const { servers: mcpServers, given, withheld } = await unlessAborted(this.mcpServersFor(contextToken, patchbayAgentId, own), signal);
    this.tokens.set(contextToken, {
      patchbayAgentId,
      given,
      ...(target.via === "load" || target.via === "resume" ? { patchbaySessionId: target.patchbaySessionId } : {}),
    });
    const cwd = opts.cwd ?? this.cwd();
    // Roots: an explicit list wins (every session/new — a birth seeded
    // from the saved roots, a recreate carrying its own); otherwise the one
    // composition — workspace folders beyond the cwd, then the session's
    // canonical user-added list. A folder gone from disk is skipped, never
    // sent: the list stays the user's, the wire carries what exists.
    const composed =
      opts.roots ??
      this.rootsFor(target.via === "load" || target.via === "resume" ? target.patchbaySessionId : target.via === "fork" ? target.from : null, cwd);
    const missing = composed.filter((p) => !this.onDisk(p));
    const roots = composed.filter((p) => !missing.includes(p));
    if (missing.length > 0) this.hooks.rootsMissing?.(missing);
    if (target.via === "new" || target.via === "fork") {
      const from = target.via === "fork" ? this.known.get(target.from)?.sessionId : undefined;
      if (target.via === "fork" && from === undefined) throw new Error(`unknown session ${target.from}`);
      const r = await unlessAborted(
        from === undefined
          ? this.pool.newSession(patchbayAgentId, cwd, mcpServers, roots)
          : this.pool.fork(patchbayAgentId, from, cwd, mcpServers, roots, target.via === "fork" ? target.cursorId : undefined),
        signal,
      );
      this.hooks.onRealSessionAttached?.(patchbayAgentId, r.sessionId);
      // the session isn't in the view yet — its caller says what was skipped
      return {
        sessionId: r.sessionId,
        contextToken,
        knobs: r.knobs,
        missing,
        left: { missing, withheld, given },
      };
    }
    const sessionId = this.known.get(target.patchbaySessionId)?.sessionId;
    if (sessionId === undefined) throw new Error(`unknown session ${target.patchbaySessionId}`);
    // Told to stop, the wait ends here; an answer that comes later finds
    // no attachment to land in.
    const r = await unlessAborted(
      target.via === "load"
        ? this.pool.loadSession(patchbayAgentId, sessionId, cwd, mcpServers, roots)
        : this.pool.resumeSession(patchbayAgentId, sessionId, cwd, mcpServers, roots),
      signal,
    );
    this.hooks.onRealSessionAttached?.(patchbayAgentId, sessionId);
    this.landed(target.patchbaySessionId, { missing, withheld, given });
    return {
      sessionId,
      contextToken,
      knobs: r.knobs,
      missing,
      left: { missing, withheld, given },
    };
  }

  /** A `session/new`'s token names its session once the session has a
   * row. */
  private bindToken(token: string, patchbaySessionId: PatchbaySessionId): void {
    const grant = this.tokens.get(token);
    if (grant !== undefined) grant.patchbaySessionId = patchbaySessionId;
  }

  /** Whether a token was minted at an attach on a connection still up —
   * the IPC socket answers nothing else. */
  admits(token: string): boolean {
    return this.tokens.has(token);
  }

  /** The session a token's attach served, while that session is known. */
  sessionOfToken(token: string): PatchbaySessionId | undefined {
    const patchbaySessionId = this.tokens.get(token)?.patchbaySessionId;
    return patchbaySessionId !== undefined && this.known.has(patchbaySessionId) ? patchbaySessionId : undefined;
  }

  /** The agent a server was given to under a token through the bridge —
   * the one delivery that asks patchbay for the server's credential. */
  bridgedTo(token: string, patchbayMcpServerId: PatchbayMcpServerId): PatchbayAgentId | undefined {
    const grant = this.tokens.get(token);
    return grant?.given.some((s) => s.id === patchbayMcpServerId && s.delivery === "bridge") === true ? grant.patchbayAgentId : undefined;
  }

  /** A bridge says how its server's requests are going: failing, with the
   * reason, or getting through again. Heard only from a bridge the server
   * was given to under its token — and of that token's session, where it
   * still has one. A repeat of what is already known changes nothing. */
  noteBridgedServer(token: string, patchbayMcpServerId: PatchbayMcpServerId, failure: string | null): void {
    if (this.bridgedTo(token, patchbayMcpServerId) === undefined) return;
    const patchbaySessionId = this.sessionOfToken(token);
    const row = patchbaySessionId === undefined ? undefined : this.known.get(patchbaySessionId);
    if (patchbaySessionId === undefined || row === undefined) return;
    const failing = (row.mcpFailing ??= new Map());
    if (failure === null ? !failing.delete(patchbayMcpServerId) : failing.get(patchbayMcpServerId)?.reason === failure) return;
    if (failure !== null) failing.set(patchbayMcpServerId, { at: new Date().toISOString(), reason: failure });
    this.publishMcp(patchbaySessionId);
  }

  /** The servers given to the token's session alone — none for a token
   * whose session is gone. */
  ownMcpServers(token: string): readonly PatchbayMcpServerId[] {
    const patchbaySessionId = this.sessionOfToken(token);
    return patchbaySessionId === undefined ? [] : (this.saved(patchbaySessionId).mcpServers ?? []);
  }

  /** Every token a session's attaches were given — what its subprocesses
   * were spawned with. */
  tokensOf(patchbaySessionId: PatchbaySessionId): string[] {
    return [...this.tokens].filter(([, grant]) => grant.patchbaySessionId === patchbaySessionId).map(([token]) => token);
  }

  private onDisk(path: string): boolean {
    return this.hooks.rootExists?.(path) ?? true;
  }

  /** A lifecycle request landed: the session's MCP chip hears which
   * servers it gave, and the session says what it left out — the roots
   * gone from disk, the MCP servers that couldn't be given — never a
   * silent narrowing of what the user set up. */
  private landed(patchbaySessionId: PatchbaySessionId, { missing, withheld, given }: Attached): void {
    const row = this.known.get(patchbaySessionId);
    if (row !== undefined) {
      row.mcpGiven = given;
      // a fresh open, fresh bridges: what the last ones reported is theirs
      row.mcpFailing = new Map();
    }
    this.publishMcp(patchbaySessionId);
    const texts = [
      ...(missing.length === 0
        ? []
        : [
            `Not found on disk, so neither the agent nor the MCP servers got ${missing.length === 1 ? "this root" : "these roots"}: ${missing.join(", ")}. Restore the folder, or remove it from the roots (saved ones in Settings › Saved roots).`,
          ]),
      ...withheld,
    ];
    if (texts.length === 0) return;
    const blocks = this.hooks.currentTranscript?.(patchbaySessionId) ?? [];
    const markers: ChatBlock[] = texts.map((text) => ({ kind: "patchbayNotice", id: newBlockId("patchbay"), text }));
    this.stream.emitter(patchbaySessionId)({ kind: "transcriptSeeded", patchbaySessionId, blocks: [...blocks, ...markers] });
  }

  /** Says, at the end of a transcript its agent replayed, that a turn its
   * agent's death cut off waits in the held queue — the replay shows what
   * the agent kept of it, and nothing else would. */
  private sayCutTurn(patchbaySessionId: PatchbaySessionId): void {
    if (!(this.saved(patchbaySessionId).queue ?? []).some((q) => q.cut === true)) return;
    const blocks = this.hooks.currentTranscript?.(patchbaySessionId) ?? [];
    const marker: ChatBlock = {
      kind: "patchbayNotice",
      id: newBlockId("patchbay"),
      text: "The agent stopped before its last turn finished — above is what it kept. The message waits below: send it again, or remove it.",
    };
    this.stream.emitter(patchbaySessionId)({ kind: "transcriptSeeded", patchbaySessionId, blocks: [...blocks, marker] });
  }


  /** A `session/load` with its replay window silenced: the reset and every replayed update
   * reduce into canonical state only — the old pane content stays up (no
   * blank flash, no patch flood) until the closing resync swaps the webview
   * wholesale. The window closes on failure too: canonical was reset, and
   * the webview must not keep showing blocks canonical no longer holds. */
  private async loadSilently(
    patchbaySessionId: PatchbaySessionId,
    patchbayAgentId: PatchbayAgentId,
    signal: AbortSignal,
  ): Promise<NormalizedKnobs | undefined> {
    this.stream.openReplay(patchbaySessionId);
    try {
      const { knobs } = await this.attachSession({ via: "load", patchbaySessionId }, patchbayAgentId, {}, signal);
      const session = this.sessions.get(patchbaySessionId);
      if (session !== undefined) {
        this.settleAttach(patchbaySessionId, session);
        this.stream.finishReplay(patchbaySessionId, session);
      }
      this.sayCutTurn(patchbaySessionId);
      return knobs;
    } finally {
      this.stream.closeReplay(patchbaySessionId);
      this.hooks.resyncView?.();
    }
  }

  /** An agent's new session — one at a time: an agent has one new session
   * (findNeverPrompted), and a second ask while the first is still on the
   * wire gets the same one, not a sibling blank shell. */
  createSession(patchbayAgentId: PatchbayAgentId, agentName: string, cwd: string): Promise<PatchbaySessionId> {
    return this.creating.join(patchbayAgentId, () => this.mintSession(patchbayAgentId, agentName, cwd));
  }

  private async mintSession(patchbayAgentId: PatchbayAgentId, agentName: string, cwd: string): Promise<PatchbaySessionId> {
    const saved = this.savedRootsFor(cwd);
    const { sessionId, contextToken, knobs, missing, left } = await this.attachSession({ via: "new" }, patchbayAgentId, {
      cwd,
      roots: [...this.rootsFor(null, cwd), ...saved],
    });
    const patchbaySessionId = mintPatchbaySessionId();
    this.bind(patchbaySessionId, { patchbayAgentId, sessionId, titled: false, everPrompted: false });
    this.bindToken(contextToken, patchbaySessionId);
    const seeded = saved.filter((p) => !missing.includes(p));
    this.sessions.set(patchbaySessionId, liveSession());
    const now = new Date().toISOString();
    const title = `${agentName} session`;
    const summary: SessionSummary = {
      id: patchbaySessionId,
      patchbayAgentId,
      title,
      busy: [],
      updatedAt: now,
      hasTurns: false,
    };
    this.hooks.emit({ kind: "sessionCreated", session: summary });
    // The saved roots are this session's own from here on — the same list
    // a user-added root joins.
    if (seeded.length > 0) {
      this.save(patchbaySessionId, { roots: seeded });
      this.hooks.emit({ kind: "contextRootsChanged", patchbaySessionId, roots: seeded });
    }
    this.landed(patchbaySessionId, left);
    this.hooks.rootsChanged?.(patchbaySessionId);
    this.log.info(`session ${patchbaySessionId} created with ${patchbayAgentId}`);
    this.publishKnobs(patchbaySessionId, knobs ?? NO_KNOBS);
    await this.applySeedFor(patchbayAgentId, patchbaySessionId);
    return patchbaySessionId;
  }

  /** A fork (`session/fork`, where the agent declares it): a new session
   * the agent seeds with this one's context — this one stays as it is.
   * The fork takes this one's roots, a title naming it until its agent
   * names it, and the link back to it (`forkedFrom`), kept in its saved
   * facts since no list carries it. Its earlier messages are the agent's to show: where the
   * agent replays a session (`session/load`) the fork is read back from
   * it, and where it can't, the fork says so — patchbay copies no
   * transcript. At a cursor (`cursorId`), only the history before it: one
   * the agent announced on this attachment and forks at now — refused
   * otherwise; one the agent refuses as no longer valid (-32602) is no
   * longer offered. */
  async fork(patchbaySessionId: PatchbaySessionId, title: string, signal: AbortSignal, cursorId?: string): Promise<PatchbaySessionId> {
    this.requireOffer(patchbaySessionId, "fork");
    const parent = this.known.get(patchbaySessionId);
    if (parent === undefined) throw new Error(`unknown session ${patchbaySessionId}`);
    const live = this.sessions.get(patchbaySessionId);
    if (cursorId !== undefined && (live === undefined || !this.stream.forksAt(live, cursorId))) {
      throw new Error(`the agent doesn't fork at cursor ${cursorId}`);
    }
    const { patchbayAgentId } = parent;
    const added = this.addedRootsOf(patchbaySessionId);
    const { sessionId, contextToken, knobs, left } = await this.attachSession(
      { via: "fork", from: patchbaySessionId, ...(cursorId !== undefined ? { cursorId } : {}) },
      patchbayAgentId,
      {},
      signal,
    ).catch((err: unknown) => {
      if (cursorId !== undefined && live !== undefined && refusedParams(err)) this.stream.cursorRefused(patchbaySessionId, live, cursorId);
      throw err;
    });
    const forkId = mintPatchbaySessionId();
    this.bind(forkId, { patchbayAgentId, sessionId, titled: true, everPrompted: parent.everPrompted });
    this.bindToken(contextToken, forkId);
    this.sessions.set(forkId, liveSession());
    const named = `${title} (fork)`;
    this.hooks.emit({
      kind: "sessionCreated",
      session: {
        id: forkId,
        patchbayAgentId,
        title: named,
        busy: [],
        updatedAt: new Date().toISOString(),
        hasTurns: parent.everPrompted,
        forkedFrom: patchbaySessionId,
      },
    });
    const own = this.saved(patchbaySessionId).mcpServers ?? [];
    this.save(forkId, {
      forkedFrom: parent.sessionId,
      ...(added.length > 0 ? { roots: added } : {}),
      ...(own.length > 0 ? { mcpServers: own } : {}),
    });
    if (added.length > 0) this.hooks.emit({ kind: "contextRootsChanged", patchbaySessionId: forkId, roots: added });
    this.landed(forkId, left);
    this.hooks.rootsChanged?.(forkId);
    this.log.info(`session ${forkId} forked from ${patchbaySessionId} with ${patchbayAgentId}`);
    this.publishKnobs(forkId, knobs ?? NO_KNOBS);
    // A fork of a never-prompted session has no messages to show.
    if (!parent.everPrompted) return forkId;
    if (this.pool.get(patchbayAgentId)?.declared?.loadSession === true) {
      await this.reload(forkId, signal);
    } else {
      this.hooks.emit({
        kind: "transcriptSeeded",
        patchbaySessionId: forkId,
        blocks: [
          {
            kind: "patchbayNotice",
            id: newBlockId("patchbay"),
            text: `Forked from "${title}". This agent can't replay a session, so the earlier messages aren't shown here — the fork carries them.`,
          },
        ],
      });
    }
    return forkId;
  }

  /** Points the sidebar at a session — the view's pointer, nothing more;
   * the attach that opening runs is the session gates'. */
  point(patchbaySessionId: PatchbaySessionId): void {
    this.hooks.emit({ kind: "sessionActivated", patchbaySessionId });
  }

  /** An agent's sessions on view right now — active, or in a panel of its own: the reaper's
   * exemption set, read through the same hook. When the agent comes up,
   * these attach again: they sat blank, with nothing to attach to. */
  viewed(patchbayAgentId: PatchbayAgentId): PatchbaySessionId[] {
    return [...this.known]
      .filter(([patchbaySessionId, k]) => k.patchbayAgentId === patchbayAgentId && this.hooks.isActiveSession?.(patchbaySessionId) === true)
      .map(([patchbaySessionId]) => patchbaySessionId);
  }

  /** Opening a session: the one attach ladder, with open's exhaustion
   * policy — a failed rung is logged (blank pane + Reload is the honest
   * degraded state), and no rung at all says so with an inline notice:
   * there is nothing in hand and nothing to fetch (patchbay persists no
   * transcripts) — said as such, never faked. Both wire paths are free (no
   * LLM turn). Open never mints a session. True when the session is
   * attached at the end; an agent not running attaches nothing — its
   * coming up attaches what is on view. */
  async hydrate(patchbaySessionId: PatchbaySessionId, signal: AbortSignal): Promise<boolean> {
    return (await this.hydration(patchbaySessionId, signal)).attached;
  }

  /** hydrate, with why a session stayed closed — for a caller that says it. */
  async hydration(patchbaySessionId: PatchbaySessionId, signal: AbortSignal): Promise<{ attached: true } | { attached: false; why: string }> {
    if (this.sessions.has(patchbaySessionId)) return { attached: true };
    const patchbayAgentId = this.known.get(patchbaySessionId)?.patchbayAgentId;
    if (patchbayAgentId === undefined) return { attached: false, why: "patchbay no longer knows the session" };
    if (this.pool.get(patchbayAgentId)?.status !== "running") return { attached: false, why: "its agent isn't running" };
    const outcome = await this.attach(patchbaySessionId, patchbayAgentId, signal);
    if (outcome.attached) return { attached: true };
    if (outcome.reason === "failed") return { attached: false, why: agentErrorText(outcome.error) };
    const why = "the agent can neither load nor resume it";
    // No rung declared: this session cannot be reopened. Reachable only
    // after a crash/reload (the reaper never closes these).
    if ((this.hooks.currentTranscript?.(patchbaySessionId) ?? []).length > 0) return { attached: false, why };
    this.hooks.emit({
      kind: "transcriptSeeded",
      patchbaySessionId,
      blocks: [{
        kind: "patchbayNotice",
        id: newBlockId("patchbay"),
        text: "This agent supports neither session/load nor session/resume — this session's history lives only in the agent and can't be reopened here.",
      }],
    });
    return { attached: false, why };
  }

  /** The session leaves the agent's history (`session/delete`) — once its
   * turn has ended (the gates end it first: never a delete under a live
   * turn), and only where the agent offers it. The agent goes
   * first: a delete it refuses leaves the session where it was, and the
   * caller tells why. */
  async delete(patchbaySessionId: PatchbaySessionId): Promise<void> {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    this.requireOffer(patchbaySessionId, "delete");
    await this.pool.deleteSession(row.patchbayAgentId, row.sessionId);
    // Gone some other way meanwhile — a removed agent's sessions leave too.
    if (this.known.get(patchbaySessionId) === row) this.leave(patchbaySessionId, row);
  }

  /** The agent stores the session's title (`session/set_title`) — attached
   * or not, mid-turn or not, only where the agent offers it. The title shown
   * is the one it answers with, which may be trimmed or cut; the session is
   * then titled, so the first prompt's own title never replaces it. A
   * rename it refuses leaves the title as it was, and the caller tells why. */
  async setTitle(patchbaySessionId: PatchbaySessionId, title: string): Promise<void> {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    this.requireOffer(patchbaySessionId, "setTitle");
    const kept = await this.pool.setSessionTitle(row.patchbayAgentId, row.sessionId, title);
    if (this.known.get(patchbaySessionId) !== row) return;
    row.titled = true;
    if (kept.title !== undefined) this.hooks.emit({ kind: "sessionRefreshed", patchbaySessionId, title: kept.title });
  }

  /** Pins the session, or unpins it: the user's own, no agent's part in
   * it. A pin that wasn't saved throws, and the view keeps what it shows. */
  async setPinned(patchbaySessionId: PatchbaySessionId, pinned: boolean): Promise<void> {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    await this.written(row, { pinned: pinned ? true : undefined });
    this.hooks.emit({ kind: "sessionRefreshed", patchbaySessionId, pinned });
  }

  /** The session closes: it leaves the list, whatever it still asks is
   * cancelled, and `session/close` stops its work and frees what the agent
   * holds for it, where attached — after the session has left, so a hung
   * agent never keeps it open, and a failure only means the agent frees it
   * when its process ends. Nothing patchbay saved for it goes: an agent
   * that lists its sessions lists it again at the next read, and it comes
   * back with its draft, settings, roots and files. */
  async close(patchbaySessionId: PatchbaySessionId): Promise<void> {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    this.requireOffer(patchbaySessionId, "close");
    const attached = this.sessions.has(patchbaySessionId);
    this.hooks.cancelAsks?.(patchbaySessionId);
    this.forget(patchbaySessionId);
    this.entomb(row);
    const agent = this.pool.get(row.patchbayAgentId);
    if (!attached || agent?.status !== "running" || agent.declared?.sessionClose !== true) return;
    await this.pool.closeSession(row.patchbayAgentId, row.sessionId).catch((err: Error) => {
      this.log.info(`session ${patchbaySessionId}: session/close failed — ${agentErrorText(err)}`);
    });
  }

  /** Refuses what the session's agent doesn't offer (session-offers.ts).
   * The gates ask before anything of the session moves — a refused offer
   * stops nothing — and the store asks again at the write. A session no
   * longer known refuses nothing: it has already left. */
  requireOffer(patchbaySessionId: PatchbaySessionId, offer: keyof SessionOffers): void {
    if (!this.known.has(patchbaySessionId) || this.offers(patchbaySessionId)[offer]) return;
    throw new Error(offerRefusal(offer));
  }

  /** What the session's agent offers on it (session-offers.ts) — nothing
   * for a session no longer known. */
  offers(patchbaySessionId: PatchbaySessionId): SessionOffers {
    const row = this.known.get(patchbaySessionId);
    return sessionOffers(row === undefined ? undefined : this.hooks.capabilities(row.patchbayAgentId));
  }

  /** The cursors the session's agent announced on its attachment that
   * patchbay placed — none while it is not attached. */
  placedCursors(patchbaySessionId: PatchbaySessionId): CursorView[] {
    const live = this.sessions.get(patchbaySessionId);
    return live === undefined ? [] : this.stream.placedCursors(live);
  }

  /** What leaves with a deleted session: whatever it still asks — it asks
   * no one now — its rows, what the user staged on it, and the files it
   * was given. */
  private leave(patchbaySessionId: PatchbaySessionId, row: KnownSession): void {
    this.hooks.cancelAsks?.(patchbaySessionId);
    this.forget(patchbaySessionId);
    this.write(row, null);
    void this.files
      .forget(row.patchbayAgentId, row.sessionId, this.cwd())
      .catch((err: Error) => this.log.error(`session files ${row.sessionId} — ${agentErrorText(err)}`));
    this.entomb(row);
  }

  /** The one way a session leaves for good: its attachment, its diff texts,
   * its row in both indexes, its view row. The continuity row is the
   * caller's — a delete forgets it, a close and a prune leave it, and a
   * removed agent's go together. */
  private forget(patchbaySessionId: PatchbaySessionId): void {
    this.dropLiveSession(patchbaySessionId);
    this.stream.forget(patchbaySessionId);
    this.unbind(patchbaySessionId);
    this.hooks.emit({ kind: "sessionClosed", patchbaySessionId });
  }

  /** Shield against a session/list walk already in flight: its earlier
   * pages predate this session's leaving and must not bring it back. */
  private entomb(row: { patchbayAgentId: PatchbayAgentId; sessionId: string }): void {
    let tombs = this.closedDuringSync.get(row.patchbayAgentId);
    if (tombs === undefined) this.closedDuringSync.set(row.patchbayAgentId, (tombs = new Set()));
    tombs.add(row.sessionId);
  }

  /** "Disconnect & erase all data": every session's bookkeeping goes
   * at once — the processes are already down; the UI rows leave via the
   * orchestrator's sessionClosed events. */
  reset(): void {
    this.sessions.clear();
    this.known.clear();
    this.byPair.clear();
    this.stream.reset();
    this.closedDuringSync.clear();
    this.tokens.clear();
  }

  /** A removed agent's session rows leave the view — nothing of them is
   * stored anywhere (agent removal removes only patchbay's config; the
   * sessions live on in the agent and reappear via `session/list` on a
   * re-add). No agent-side delete: the process is already gone. */
  forgetAgentSessions(patchbayAgentId: PatchbayAgentId): void {
    for (const [patchbaySessionId, entry] of [...this.known]) {
      if (entry.patchbayAgentId === patchbayAgentId) this.forget(patchbaySessionId);
    }
    this.closedDuringSync.delete(patchbayAgentId);
    // Same contract as the auth lock: cleared with the agent's config — a
    // removed agent's rows have no walk left to reconcile them. By agent,
    // not by index: rows of other workspaces were never indexed here.
    void this.continuity
      .forgetAgent(patchbayAgentId)
      .catch((err: Error) => this.log.error(`session continuity drop ${patchbayAgentId} — ${agentErrorText(err)}`));
    void this.files
      .forgetAgent(patchbayAgentId)
      .catch((err: Error) => this.log.error(`session files drop ${patchbayAgentId} — ${agentErrorText(err)}`));
  }

  /** Sessions ride their agent's connection: any status but running — a
   * Stop, a crash, a fresh connection starting — means the one they rode
   * has ended, and they detach. */
  agentStatusChanged(patchbayAgentId: PatchbayAgentId, status: AgentStatus): void {
    if (status !== "running") this.invalidateAgent(patchbayAgentId);
  }

  /** Drops bookkeeping for sessions whose connection just died — a stale
   * sessionId cannot be used on a new connection until reopened — and the
   * tokens its attaches minted: the subprocesses holding them ended with
   * it. */
  invalidateAgent(patchbayAgentId: PatchbayAgentId): void {
    for (const patchbaySessionId of this.sessions.keys()) {
      if (this.agentOfLive(patchbaySessionId) !== patchbayAgentId) continue;
      this.dropLiveSession(patchbaySessionId);
    }
    for (const [token, grant] of this.tokens) {
      if (grant.patchbayAgentId === patchbayAgentId) this.tokens.delete(token);
    }
  }

  /** The shared drop helper: the one way a session detaches from its
   * connection and stays known — a crash, a stop, idle release, a reload,
   * a failed roots re-apply. Order matters, because this runs
   * synchronously inside the process's exit handler while the dying
   * prompt's rejection lands a microtask later: the sweep and seal must
   * happen HERE, on the session that still holds the open tool calls and
   * the rewriter tail — endTurn will find the session gone and can only
   * place the turn-end block. What the user staged stays on the session's
   * continuity row, untouched: held words (only the user discards words —
   * Stop, the row's ×, a delete or close; the drain's running-agent gate
   * holds them until a reattach can send), chips, draft, roots, knobs.
   * Its sub-agents ride the attachment and go with it: what the view shows
   * of them stays, as history — none at work, none to cancel. */
  private dropLiveSession(patchbaySessionId: PatchbaySessionId): void {
    const session = this.sessions.get(patchbaySessionId);
    if (session === undefined) return;
    if (session.turn !== null) {
      this.stream.sweep(patchbaySessionId, session);
      this.stream.seal(patchbaySessionId, session);
    }
    if (session.children.size > 0) this.hooks.emit({ kind: "subagentsUnconfirmed", patchbaySessionId });
    this.sessions.delete(patchbaySessionId);
  }

  /** Reads the agent's own session history (`session/list`, cwd-filtered
   * to this workspace) into the view — run on every connect of a
   * list-capable agent. The wire list is the ONLY list (patchbay persists
   * no session records): agents without the capability show just their
   * currently-open sessions — a deliberate scope decision. Pruning —
   * dropping known rows the agent no longer reports — only happens after a
   * *complete* pagination walk: a truncated read must never erase. */
  async syncAgentSessions(patchbayAgentId: PatchbayAgentId): Promise<void> {
    if (this.pool.get(patchbayAgentId)?.declared?.sessionList !== true) {
      // No list will ever name a session of this agent again, so a row of
      // this workspace that no session of this window holds has no reader
      // left — an earlier window's go; this window's stay with its sessions.
      this.reconcile(patchbayAgentId, new Set(this.ofAgent(patchbayAgentId).flatMap((id) => this.known.get(id)?.sessionId ?? [])));
      return;
    }
    await this.walkAgentSessions(patchbayAgentId);
  }

  /** The agent's sessions of this workspace — their continuity rows and
   * their folders — held against what still names them: a session not
   * `kept` loses its row and its folder. */
  private reconcile(patchbayAgentId: PatchbayAgentId, kept: ReadonlySet<string>): void {
    void this.continuity
      .reconcile(patchbayAgentId, this.cwd(), (sessionId) => kept.has(sessionId))
      .catch((err: Error) => this.log.error(`session continuity reconcile ${patchbayAgentId} — ${agentErrorText(err)}`));
    void this.files
      .reconcile(patchbayAgentId, this.cwd(), kept)
      .catch((err: Error) => this.log.error(`session files reconcile ${patchbayAgentId} — ${agentErrorText(err)}`));
  }

  /** The user may be reading the list (it comes on view or back into
   * view, a search starts, its refresh is pressed, a minute passes on
   * view; the palette pick): re-read every running agent's own
   * `session/list`, so activity from another window or another client is
   * on the rows. Per-agent failures log and stop nothing:
   * one agent's bad page must not hold the others' rows. */
  async syncRunningAgents(): Promise<void> {
    await Promise.all(
      this.pool
        .list()
        .filter((agent) => agent.status === "running" && agent.declared?.sessionList === true)
        .map((agent) =>
          this.walkAgentSessions(agent.spec.patchbayAgentId).catch((err: Error) => {
            this.log.info(`${agent.spec.patchbayAgentId}: session/list re-read failed — ${agentErrorText(err)}`);
          }),
        ),
    );
  }

  /** Shared by the connect-time sync and the on-demand re-read; capability
   * gating is the callers' business. Coalesced per agent (see `walks`). */
  private walkAgentSessions(patchbayAgentId: PatchbayAgentId): Promise<void> {
    return this.walks.join(patchbayAgentId, () => this.readAgentSessions(patchbayAgentId));
  }

  /** The walk itself — every page merged row by row, the prune only after a
   * complete read. */
  private async readAgentSessions(patchbayAgentId: PatchbayAgentId): Promise<void> {
    this.closedDuringSync.delete(patchbayAgentId);
    const cwd = this.cwd();
    const seen = new Set<string>();
    let cursor: string | undefined;
    let complete = false;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const response = await this.pool.listSessions(patchbayAgentId, {
        cwd,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      // Rows arrive read (pool's chokepoint): identity-less rows already
      // dropped, bad sort keys degraded.
      const pinned = this.continuity.pinnedOf(patchbayAgentId);
      for (const info of response.sessions) {
        seen.add(info.sessionId);
        this.noteListedSession(patchbayAgentId, info, pinned.has(info.sessionId));
      }
      if (response.next.kind === "end") {
        complete = true;
        break;
      }
      if (response.next.kind === "unreadable") {
        // A page that can't be followed truncates the walk — same rule as
        // the page cap: merge what arrived, never prune on a partial read.
        this.log.info(`${patchbayAgentId}: session/list can't be followed past this page — sync merged, prune skipped`);
        return;
      }
      cursor = response.next.cursor;
    }
    if (!complete) {
      this.log.info(`${patchbayAgentId}: session/list still paging after ${MAX_LIST_PAGES} pages — sync merged, prune skipped`);
      return;
    }
    // A session never prompted was never the agent's to keep: its list
    // names none, and says nothing new by it. The row — its draft, what was
    // staged on it — is patchbay's, and its next use mints it again; so a
    // list is no truth for it, and it stays, attached or not.
    const stillNew = new Set<string>();
    for (const [patchbaySessionId, entry] of [...this.known]) {
      if (entry.patchbayAgentId !== patchbayAgentId) continue;
      if (!entry.everPrompted) {
        stillNew.add(entry.sessionId);
        continue;
      }
      if (seen.has(entry.sessionId) || this.sessions.has(patchbaySessionId)) continue;
      // The wire is the truth for who exists — a session the agent no
      // longer reports (deleted externally) is gone; live sessions are
      // exempt (a just-created id may trail the agent's own list).
      this.forget(patchbaySessionId);
      this.log.info(`session ${patchbaySessionId}: gone from ${patchbayAgentId}'s own list — dropped`);
    }
    // The durable rows by the same truth, index or not: a session deleted
    // while no window was open never entered `known`, and its row would
    // otherwise outlive it. Same exemptions as above.
    const attached = new Set(
      this.sessionsOn(patchbayAgentId).flatMap((patchbaySessionId) => this.known.get(patchbaySessionId)?.sessionId ?? []),
    );
    this.reconcile(patchbayAgentId, new Set([...seen, ...attached, ...stillNew]));
    this.linkForks(patchbayAgentId);
  }

  /** Each of the agent's forks named to its original's row — after the
   * walk, since the list may name a fork before its original. */
  private linkForks(patchbayAgentId: PatchbayAgentId): void {
    for (const patchbaySessionId of this.ofAgent(patchbayAgentId)) {
      const from = this.saved(patchbaySessionId).forkedFrom;
      const forkedFrom = from === undefined ? undefined : this.rowFor(patchbayAgentId, from);
      if (forkedFrom !== undefined) this.hooks.emit({ kind: "sessionRefreshed", patchbaySessionId, forkedFrom });
    }
  }

  /** One listed session into the view. Title rule: the agent's title wins
   * — patchbay keeps no title of its own; a Rename is the agent's to store
   * (session/set_title), and an in-chat /rename round-trips through the
   * agent's own list and session_info_update. */
  private noteListedSession(patchbayAgentId: PatchbayAgentId, info: ListedSessionFact, pinned: boolean): void {
    if (this.closedDuringSync.get(patchbayAgentId)?.has(info.sessionId) === true) return;
    const existing = this.rowFor(patchbayAgentId, info.sessionId);
    const now = new Date().toISOString();
    if (existing === undefined) {
      // A session patchbay never saw — created externally (CLI, another
      // editor) or in a previous window. The wire's stamp orders it; an
      // agent that sends none leaves first sight as the only honest stamp.
      const meta = sessionMetaOf(info, this.notes.at(patchbayAgentId, "session/list"));
      const title = meta.title ?? UNTITLED;
      const at = meta.updatedAt ?? now;
      // The durable continuity row re-enters with the session — the fields
      // the wire list cannot carry stay there, read as they are needed; the
      // view gets them now: roots, held words and draft at once, chips once
      // their image bytes are read back from the stash (rehydrateChips).
      const patchbaySessionId = mintPatchbaySessionId();
      this.bind(patchbaySessionId, {
        patchbayAgentId,
        sessionId: info.sessionId,
        // Titled only by a title the agent gave — an untitled row still takes
        // the first prompt's, like a session made here.
        titled: meta.title !== undefined,
        everPrompted: true, // listed = persisted agent-side = prior turns
      });
      const saved = this.saved(patchbaySessionId);
      this.hooks.emit({
        kind: "sessionListed",
        session: { id: patchbaySessionId, patchbayAgentId, title, busy: [], updatedAt: at, hasTurns: true, pinned },
      });
      if (info.additionalDirectories !== undefined) {
        // the view has no list for this session yet; the row may
        this.adoptReportedRoots(patchbaySessionId, info.additionalDirectories, []);
      } else if ((saved.roots?.length ?? 0) > 0) {
        this.hooks.emit({ kind: "contextRootsChanged", patchbaySessionId, roots: saved.roots! });
      }
      for (const prompt of saved.queue ?? []) this.hooks.emit({ kind: "promptQueued", patchbaySessionId, prompt });
      if ((saved.draft ?? "") !== "") {
        this.hooks.emit({ kind: "sessionDraftChanged", patchbaySessionId, draft: saved.draft! });
      }
      if ((saved.chips?.length ?? 0) > 0) void this.rehydrateChips(patchbaySessionId, saved.chips!).catch(logCatch(this.log, `session ${patchbaySessionId}: chips`));
      return;
    }
    // A session known but not open here: whoever opened it last set its
    // roots, and the report is that list. Open here, patchbay is the last
    // writer and the report can only echo or trail a re-apply in flight —
    // adopting it would revert the chip to a list already replaced.
    if (info.additionalDirectories !== undefined && !this.sessions.has(existing)) {
      // the view shows what the row holds — every change writes both
      this.adoptReportedRoots(existing, info.additionalDirectories, this.addedRootsOf(existing));
    }
    // Only what the wire carried rides — the row's own is the truth
    // otherwise (silence is no event at all), and the reducer's newest-wins
    // keeps a local prompt ahead of a trailing wire read. And the pin, where
    // another window moved it.
    const meta = sessionMetaOf(info, this.notes.at(patchbayAgentId, "session/list"));
    const repinned = pinned !== this.hooks.shownPinned(existing);
    if (meta.title === undefined && meta.updatedAt === undefined && !repinned) return;
    this.hooks.emit({ kind: "sessionRefreshed", patchbaySessionId: existing, ...meta, ...(repinned ? { pinned } : {}) });
  }

  /** The agent's own report of a session's roots, from its `session/list`
   * row: the complete list the last lifecycle request set, by whichever
   * client sent it. It replaces the user-added list — never merged with it —
   * after the workspace folders are taken out, since `rootsFor` composes
   * those from reality at every open and the row keeps only what the user
   * added. An omitted field never reaches here: the report is optional, so
   * silence says nothing about the list, and the intended list stands.
   * `shown` is what the view lists now; the row and the view are each
   * written only where they differ, so a walk that reports what is already
   * held moves nothing. */
  private adoptReportedRoots(patchbaySessionId: PatchbaySessionId, reported: readonly string[], shown: readonly string[]): void {
    const folders = new Set(this.hooks.workspaceRoots?.() ?? []);
    const added = reported.filter((p) => !folders.has(p));
    const same = (a: readonly string[]) => a.length === added.length && a.every((p, i) => p === added[i]);
    if (!same(this.addedRootsOf(patchbaySessionId))) this.save(patchbaySessionId, { roots: added });
    if (!same(shown)) this.hooks.emit({ kind: "contextRootsChanged", patchbaySessionId, roots: added });
  }

  /** One-click reload: re-attach on demand, even when the session
   * isn't currently invalidated — the same ladder as every attach
   * (load > resume), so a resume-only agent's reload works too. The turn
   * still streaming into the transcript has ended first (the gates end
   * it), so replay and live stream never interleave. */
  async reload(patchbaySessionId: PatchbaySessionId, signal: AbortSignal): Promise<void> {
    // Live-channel reset, deliberately outside the silent replay window
    // and strictly after the turn ended (the dying turn's tail must not
    // stream into a blanked view): an explicit reload means "what's shown
    // is not trusted" — keeping it up while re-reading would be the cache
    // lying. The view blanks to the same loading page as a cold open (one
    // route); only the *involuntary* re-attach (reopen on connection
    // death) keeps its transcript standing, since there the user asked
    // for nothing and yanking it would be hostile.
    this.hooks.emit({ kind: "transcriptReset", patchbaySessionId });
    this.stream.forget(patchbaySessionId);
    this.dropLiveSession(patchbaySessionId);
    await this.ensureAttached(patchbaySessionId, signal);
  }

  /** Re-attaches a session after its connection died, via `session/load`
   * replay — the render cache is discarded and rebuilt wholesale, never
   * merged with what patchbay had. A sessionId is connection-scoped: without
   * replay there is no protocol-legal way to resume it on the new
   * connection. */
  private async reopen(patchbaySessionId: PatchbaySessionId, patchbayAgentId: PatchbayAgentId, signal: AbortSignal): Promise<void> {
    if (this.sessions.has(patchbaySessionId)) return;
    const declared = this.pool.get(patchbayAgentId)?.declared;
    if (!declared?.loadSession) {
      throw new Error(
        `session ${patchbaySessionId} is no longer live and ${patchbayAgentId} does not support session/load`,
      );
    }
    this.sessions.set(patchbaySessionId, liveSession("load"));
    let knobs: NormalizedKnobs | undefined;
    try {
      knobs = await this.loadSilently(patchbaySessionId, patchbayAgentId, signal);
    } catch (err) {
      // A failed load must not leave a phantom attachment — callers decide
      // the fallback (the next ladder rung, or an honest failure), and a lingering
      // map entry would make every later prompt hit a session that isn't there.
      this.dropLiveSession(patchbaySessionId);
      throw err;
    }
    // pool.ts's loadSession already marked "session.load" used the instant
    // the RPC succeeded — this only has to update the render state.
    this.log.info(`session ${patchbaySessionId} reopened via session/load on ${patchbayAgentId}`);
    // An answer naming no knobs leaves what the replay's own updates set —
    // the attachment is fresh, so that is all it holds.
    this.publishKnobs(patchbaySessionId, knobs ?? this.sessions.get(patchbaySessionId)?.knobs ?? NO_KNOBS);
  }

  /** THE attach ladder — the rung order exists here and nowhere else.
   * First the zero-turn rung: a never-prompted session has nothing
   * agent-side to load or resume, so it is minted again from its row —
   * the agent gives it a fresh id, the session stays itself, everything
   * the user staged still on it — and not a continuation faked (there was
   * nothing to continue: a new session knows it is new). Then
   * `session/load` wherever declared (the only path where what the user
   * sees and what the agent remembers are provably the same), else
   * `session/resume` (the agent's real memory behind an honest seam
   * notice). Nothing below: patchbay never mints a session and calls it a
   * continuation. Exhaustion is the caller's policy, so the outcome is
   * returned, not thrown: `failed` = a declared rung broke (logged here,
   * suspect mark already landed at the wire chokepoint); `no-rung` = the
   * agent declares neither. Told to stop, it stops where it waits and
   * throws — a stop is no rung's failure. */
  private async attach(
    patchbaySessionId: PatchbaySessionId,
    patchbayAgentId: PatchbayAgentId,
    signal: AbortSignal,
  ): Promise<
    | { attached: true }
    | { attached: false; reason: "failed"; error: Error }
    | { attached: false; reason: "no-rung" }
  > {
    if (this.sessions.has(patchbaySessionId)) return { attached: true };
    if (!this.hasTurns(patchbaySessionId)) {
      await this.recreateEmpty(patchbaySessionId, undefined, signal);
      return { attached: true };
    }
    const declared = this.pool.get(patchbayAgentId)?.declared;
    // Read before any rung publishes: the attach's own publishKnobs
    // overwrites this snapshot with the agent's reset state.
    const remembered = this.saved(patchbaySessionId).knobs;
    let error: Error | undefined;
    if (declared?.loadSession) {
      try {
        await this.reopen(patchbaySessionId, patchbayAgentId, signal);
        await this.reseedAfterAttach(patchbaySessionId, patchbayAgentId, remembered, signal);
        return { attached: true };
      } catch (err) {
        if (signal.aborted) throw err;
        // The agent may no longer hold this session — descend to resume
        // rather than erroring forever.
        error = err as Error;
        this.log.info(`session ${patchbaySessionId}: load failed, descending the ladder — ${agentErrorText(error)}`);
      }
    }
    if (declared?.sessionResume) {
      try {
        await this.resumeReattach(patchbaySessionId, patchbayAgentId, signal);
        await this.reseedAfterAttach(patchbaySessionId, patchbayAgentId, remembered, signal);
        return { attached: true };
      } catch (err) {
        this.dropLiveSession(patchbaySessionId);
        if (signal.aborted) throw err;
        error = err as Error;
        this.log.info(`session ${patchbaySessionId}: resume failed — ${agentErrorText(error)}`);
      }
    }
    if (error !== undefined) return { attached: false, reason: "failed", error };
    return { attached: false, reason: "no-rung" };
  }

  /** The attach a reload must land: attach or throw, so a reload with no
   * session behind it fails loudly on its caller's error channel. */
  private async ensureAttached(patchbaySessionId: PatchbaySessionId, signal: AbortSignal): Promise<void> {
    const patchbayAgentId = this.known.get(patchbaySessionId)?.patchbayAgentId;
    if (patchbayAgentId === undefined) throw new Error(`unknown session ${patchbaySessionId}`);
    const outcome = await this.attach(patchbaySessionId, patchbayAgentId, signal);
    if (outcome.attached) return;
    throw outcome.reason === "failed" ? outcome.error : new Error(this.notAttached(patchbaySessionId));
  }

  /** Why a session has no attachment, for its caller's error channel. */
  private notAttached(patchbaySessionId: PatchbaySessionId): string {
    const patchbayAgentId = this.agentFor(patchbaySessionId);
    const agent = patchbayAgentId === undefined ? undefined : this.pool.get(patchbayAgentId);
    if (patchbayAgentId === undefined || agent?.status !== "running") {
      return `session ${patchbaySessionId} is not attached: ${patchbayAgentId ?? "its agent"} is not running`;
    }
    if (agent.declared?.loadSession !== true && agent.declared?.sessionResume !== true) {
      return `session ${patchbaySessionId} is not live and ${patchbayAgentId} declares neither session/load nor session/resume`;
    }
    return `session ${patchbaySessionId} could not be attached`;
  }

  /** The resume rung: re-attaches via `session/resume` — no replay, so the
   * displayed history is whatever the in-memory render cache still holds
   * (patchbay persists no transcripts), closed with a seam notice marking
   * where it ends and the agent's unreplayed memory continues. Never merged
   * with replay — there is none. */
  private async resumeReattach(patchbaySessionId: PatchbaySessionId, patchbayAgentId: PatchbayAgentId, signal: AbortSignal): Promise<void> {
    this.sessions.set(patchbaySessionId, liveSession("resume"));
    const { knobs } = await this.attachSession({ via: "resume", patchbaySessionId }, patchbayAgentId, {}, signal);
    const session = this.sessions.get(patchbaySessionId);
    if (session !== undefined) this.settleAttach(patchbaySessionId, session);
    const blocks = this.hooks.currentTranscript?.(patchbaySessionId) ?? [];
    const marker: ChatBlock = {
      kind: "patchbayNotice",
      id: newBlockId("patchbay"),
      text:
        blocks.length > 0
          ? "This agent doesn't support replaying history (session/load) — the conversation above is patchbay's view. The session is resumed: its context is ready and continues from here."
          : "This agent doesn't support replaying history (session/load), so earlier turns can't be shown. The session is resumed: its context is ready and continues from here.",
    };
    this.hooks.emit({ kind: "transcriptSeeded", patchbaySessionId, blocks: [...blocks, marker] });
    this.log.info(`session ${patchbaySessionId} resumed (no replay) on ${patchbayAgentId}`);
    // A fresh attachment holds nothing yet: an answer naming no knobs is none.
    this.publishKnobs(patchbaySessionId, knobs ?? NO_KNOBS);
  }

  /** The user's knob-set entry point (knobs.ts routes and performs it). A
   * knob or value the session doesn't offer is a silent no-op — patchbay
   * never invents a knob. A throw propagates: the caller shows the error. */
  async setKnob(patchbaySessionId: PatchbaySessionId, knobId: string, value: string | boolean): Promise<void> {
    const session = this.sessions.get(patchbaySessionId);
    const sessionId = this.known.get(patchbaySessionId)?.sessionId;
    if (!session || sessionId === undefined) return;
    const route = routeKnobSet(session.knobs, knobId, value);
    if (route === null) return;
    // Composer recording for a mode set waits for the agent's
    // current_mode_update — the response carries no state (see
    // userModeSetPending). Flag first: the notification may land before
    // the response resolves.
    if (route.via === "setMode") session.userModeSetPending = true;
    let next: NormalizedKnobs | null;
    try {
      next = await performKnobSet(this.knobWire(this.agentOfLive(patchbaySessionId)), sessionId, () => session.knobs, route, value);
    } catch (err) {
      if (route.via === "setMode") session.userModeSetPending = false;
      throw err;
    }
    if (next === null) return; // the agent's own notification confirms
    this.publishKnobs(patchbaySessionId, next);
    // A user set, agent-confirmed: this — and only this — is what the
    // composer's per-agent combination records. Attach-time publishes never
    // do (they carry agent-reset state).
    this.hooks.onKnobsConfirmed?.(this.agentOfLive(patchbaySessionId), confirmedFromKnobs(next));
  }

  /** The wire one routed set needs, bound to this session's connection —
   * its calls name the session the agent's way. The surface a set advances
   * from travels alongside at set time, not route time — it must be the
   * state as it stands then. */
  private knobWire(patchbayAgentId: PatchbayAgentId): KnobWire {
    return {
      setMode: (sessionId, modeId) => this.pool.setSessionMode(patchbayAgentId, sessionId, modeId),
      setConfigOption: (sessionId, configId, value) =>
        this.pool.setSessionConfigOption(patchbayAgentId, sessionId, configId, value),
      send: (method, params) => this.pool.unstableRequest(patchbayAgentId, method, params),
    };
  }

  /** The one exit for knob state: stores the normalized truth on the
   * session (set routing reads the surface from it), saves the combination
   * on the session's continuity row (what reseedAfterAttach restores — the
   * agent cannot report it again after it resets knob state on load), and
   * emits the full view replace. */
  private publishKnobs(patchbaySessionId: PatchbaySessionId, knobs: NormalizedKnobs): void {
    const session = this.sessions.get(patchbaySessionId);
    if (session) session.knobs = knobs;
    // An empty surface is not a combination — saving it would erase a real
    // one with "this agent offered nothing this time".
    if (knobs.knobs.length > 0) this.save(patchbaySessionId, { knobs: confirmedFromKnobs(knobs) });
    this.hooks.emit({ kind: "sessionKnobsSet", patchbaySessionId, knobs: knobs.knobs });
  }

  /** Entry seed: applied
   * post-create on a fresh session, and by reseedAfterAttach on a history
   * session entered with no combination in hand. */
  private async applySeedFor(patchbayAgentId: PatchbayAgentId, patchbaySessionId: PatchbaySessionId, signal?: AbortSignal): Promise<void> {
    const seed = this.hooks.seedFor?.(patchbayAgentId);
    if (seed === undefined) return;
    await this.applySeed(patchbaySessionId, seed, signal);
  }

  /** The post-attach knob policy — the two-fold rule in one place.
   * Agents reset knob state to their defaults on session/load (observed:
   * claude-agent-acp rebuilds session config), so every attach of an
   * existing session decides whose combination stands:
   *
   * - **Involuntary re-attach** (reload, connection death, idle release —
   *   anything where this window already held the session's combination,
   *   snapshotted on the KnownSession row): the session's own knobs win.
   *   The user asked to change nothing.
   * - **Deliberate entry** (opened from history — no combination in hand,
   *   including after a window reload): the entry seed wins, same as a
   *   fresh session (seedFor: agent defaults or the composer's per-agent
   *   combination, by the knobSource preference). This knowingly overrides
   *   an agent that honestly restores per-session knob state on load —
   *   entry is deliberate, the user's current combination wins.
   *
   * Both routes ride applySeed: agent-confirmed responses stay the
   * displayed truth, and entries the session no longer offers are silently
   * skipped. */
  private async reseedAfterAttach(
    patchbaySessionId: PatchbaySessionId,
    patchbayAgentId: PatchbayAgentId,
    remembered: KnobSeed | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    if (remembered !== undefined) await this.applySeed(patchbaySessionId, remembered, signal);
    else await this.applySeedFor(patchbayAgentId, patchbaySessionId, signal);
  }

  /** Issues the set requests for a knob seed to a fixed point (knobs.ts
   * applySeedToFixedPoint), each routed and guarded against what this
   * session actually offers at that moment — silently skipped otherwise.
   * Rejections are swallowed: the honest displayed state comes from the
   * agent's own responses/notifications either way. A session that vanished
   * mid-seed reads as an empty surface, which ends the loop; told to stop,
   * it sets nothing more. */
  private async applySeed(patchbaySessionId: PatchbaySessionId, seed: KnobSeed, signal?: AbortSignal): Promise<void> {
    await applySeedToFixedPoint(
      seed,
      () => (signal?.aborted === true ? NO_KNOBS : (this.sessions.get(patchbaySessionId)?.knobs ?? NO_KNOBS)),
      async (route, knobId, value) => {
        const session = this.sessions.get(patchbaySessionId);
        const sessionId = this.known.get(patchbaySessionId)?.sessionId;
        if (!session || sessionId === undefined || signal?.aborted === true) return;
        try {
          const next = await performKnobSet(this.knobWire(this.agentOfLive(patchbaySessionId)), sessionId, () => session.knobs, route, value);
          if (next !== null) this.publishKnobs(patchbaySessionId, next);
        } catch (err) {
          // a rejected seed entry — the agent's state stands, nothing to repair
          this.log.info(`session ${patchbaySessionId}: the agent didn't take the remembered ${knobId} — ${agentErrorText(err)}`);
        }
      },
    );
  }

  /** Stages a chip for the session's next prompt — on its continuity row,
   * whether the session is attached right now or not. An image's bytes
   * land in the session's folder first, the row naming them once they
   * exist; a copy goes to the attachments stash for the transcript to show. */
  async addContext(patchbaySessionId: PatchbaySessionId, chip: ContextChip): Promise<void> {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    let persisted: PersistedChip;
    if (chip.kind === "image") {
      const name = imageFileName(chip.id, chip.mimeType);
      try {
        const path = await this.files.put(row.patchbayAgentId, row.sessionId, this.cwd(), name, chip.content);
        persisted = { kind: "image", id: chip.id, label: chip.label, mimeType: chip.mimeType, path, ...placedOf(chip) };
      } catch (err) {
        this.log.info(`session ${patchbaySessionId}: image not staged — its folder refused it: ${agentErrorText(err)}`);
        return;
      }
      void stashPreview(name, chip.content).catch((err: Error) =>
        this.log.info(`session ${patchbaySessionId}: image preview not stashed — ${agentErrorText(err)}`),
      );
      if (!this.known.has(patchbaySessionId)) return; // closed while the bytes landed
    } else {
      persisted = persistChip(chip);
    }
    this.save(patchbaySessionId, { chips: [...(this.saved(patchbaySessionId).chips ?? []), persisted] });
    this.hooks.emit({ kind: "contextChipAdded", patchbaySessionId, chip });
  }

  /** A file dropped on the composer: the view holds its bytes and no host
   * path — browsers hide dropped files' paths, and in a remote setup the
   * client-side path would be meaningless here anyway. It lands in the
   * session's folder once, its own name kept visible behind the chip's id
   * (two drops of "notes.txt" never meet), and the chip links it there. */
  async addDroppedFile(
    patchbaySessionId: PatchbaySessionId,
    file: { chipId: string; name: string; mimeType: string; base64: string },
  ): Promise<void> {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    const stored = `${file.chipId}-${file.name.replace(/[^\w.-]+/g, "_")}`;
    let path: string;
    try {
      path = await this.files.put(row.patchbayAgentId, row.sessionId, this.cwd(), stored, file.base64);
    } catch (err) {
      this.log.info(`session ${patchbaySessionId}: dropped file not staged — its folder refused it: ${agentErrorText(err)}`);
      return;
    }
    await this.addContext(patchbaySessionId, {
      id: file.chipId,
      kind: "attachment",
      label: fileChipLabel(file.name),
      name: file.name,
      path,
      // "" = the platform didn't know the type; absent stays absent.
      ...(file.mimeType !== "" ? { mimeType: file.mimeType } : {}),
    });
  }

  /** A sent prompt's files staged again for the next prompt — its words go
   * back into the composer, which is the view's. An image comes back from
   * the copy the transcript shows, an attached file from its path. What
   * can't come back is returned, one phrase each: a snapshot (selection,
   * problems) was of its moment and is taken afresh, never re-sent from the
   * transcript's bounded copy; a file that's gone is gone. Each image and
   * file comes back under the id the composer placed its token under —
   * `chipIds`, in the prompt's order, one per image or file, whether it
   * comes back or not; an id that isn't a fresh chip id is replaced. The
   * prompt is read from `from`'s transcript — an edited prompt's, staged in
   * the session its edit opened. */
  async restagePromptFiles(patchbaySessionId: PatchbaySessionId, blockId: string, chipIds: readonly string[], from = patchbaySessionId): Promise<string[]> {
    const prompt = (this.hooks.currentTranscript?.(from) ?? []).find(
      (b): b is UserBlock => b.kind === "user" && b.id === blockId,
    );
    if (prompt === undefined || !this.known.has(patchbaySessionId)) return [];
    const missed: string[] = [];
    const taken = new Set((this.saved(patchbaySessionId).chips ?? []).map((c) => c.id));
    const ids = [...chipIds];
    const placedId = (): string => {
      const id = ids.shift();
      if (id === undefined || !/^chip-[\w-]+$/.test(id) || taken.has(id)) return chipId();
      taken.add(id);
      return id;
    };
    for (const part of prompt.parts) {
      switch (part.kind) {
        case "image": {
          const id = placedId();
          const content = part.file === undefined ? null : await readBase64(join(ATTACHMENTS_DIR, part.file));
          if (content === null) missed.push("an image patchbay holds no copy of");
          else {
            await this.addContext(patchbaySessionId, {
              id,
              kind: "image",
              label: imageLabel(part.mimeType),
              content,
              mimeType: part.mimeType,
            });
          }
          break;
        }
        case "attachment": {
          const id = placedId();
          if (await access(part.path).then(() => true, () => false)) {
            await this.addContext(patchbaySessionId, {
              id,
              kind: "attachment",
              label: fileChipLabel(part.name),
              name: part.name,
              path: part.path,
            });
          } else missed.push(`${part.name}, no longer at ${part.path}`);
          break;
        }
        case "context":
          missed.push(`the snapshot "${part.label}" — take a fresh one`);
          break;
        case "unrendered":
          missed.push(unrenderedLabel(part.type));
          break;
        case "text":
        case "mention":
          break; // the words — the composer's
      }
    }
    return missed;
  }

  /** A prompt box gave these staged chips their tokens: said on the chips,
   * so no box hands one a second token — the user's deletion of a token
   * holds in every view and across a reload. Ids staged no more are
   * nothing to mark. */
  markPlaced(patchbaySessionId: PatchbaySessionId, chipIds: readonly string[]): void {
    const staged = this.saved(patchbaySessionId).chips ?? [];
    const marked = staged.filter((c) => chipIds.includes(c.id) && c.placed !== true).map((c) => c.id);
    if (marked.length === 0) return;
    this.save(patchbaySessionId, { chips: staged.map((c) => (marked.includes(c.id) ? { ...c, placed: true as const } : c)) });
    this.hooks.emit({ kind: "contextChipsPlaced", patchbaySessionId, chipIds: marked });
  }

  /** The session's user-added roots — its continuity row's list. */
  private addedRootsOf(patchbaySessionId: PatchbaySessionId): readonly string[] {
    return this.saved(patchbaySessionId).roots ?? [];
  }

  /** External context roots: the list lives on the session's continuity
   * row, so this stays "append/remove, republish, tell."
   * The list has two readers: the session's MCP servers, told at once
   * (`tellRoots`), and the agent, which ACP tells only on lifecycle
   * requests — so a change re-applies to the live attachment through one
   * (`reapplyRoots`, the gates' to schedule). A root is therefore always
   * accepted — it reaches the servers regardless — and the chip's gate
   * states, from the same declared facts the pool holds, whether and when
   * the agent gets it. True when the list moved. */
  addRoot(patchbaySessionId: PatchbaySessionId, path: string): boolean {
    if (!this.known.has(patchbaySessionId)) return false;
    const normalized = normalizeRootPath(path);
    const current = this.addedRootsOf(patchbaySessionId);
    if (current.includes(normalized)) return false;
    const next = [...current, normalized];
    this.save(patchbaySessionId, { roots: next });
    this.hooks.emit({ kind: "contextRootsChanged", patchbaySessionId, roots: next });
    this.tellRoots(patchbaySessionId);
    return true;
  }

  removeRoot(patchbaySessionId: PatchbaySessionId, path: string): boolean {
    if (!this.known.has(patchbaySessionId)) return false;
    const next = this.addedRootsOf(patchbaySessionId).filter((p) => p !== path);
    this.save(patchbaySessionId, { roots: next });
    this.hooks.emit({ kind: "contextRootsChanged", patchbaySessionId, roots: next });
    this.tellRoots(patchbaySessionId);
    return true;
  }

  /** The MCP chip: a configured server given to this session alone, or
   * taken back — kept on the session's continuity row, and sent at its
   * every open from now on. A session's servers ride its open (ACP hands
   * `mcpServers` only on session/new, load and resume), so the agent has
   * the change at the next one, which the chip offers. True when the list
   * moved. */
  addMcpServer(patchbaySessionId: PatchbaySessionId, patchbayMcpServerId: PatchbayMcpServerId): boolean {
    if (!this.known.has(patchbaySessionId)) return false;
    const current = this.saved(patchbaySessionId).mcpServers ?? [];
    if (current.includes(patchbayMcpServerId)) return false;
    this.save(patchbaySessionId, { mcpServers: [...current, patchbayMcpServerId] });
    this.publishMcp(patchbaySessionId);
    return true;
  }

  removeMcpServer(patchbaySessionId: PatchbaySessionId, patchbayMcpServerId: PatchbayMcpServerId): boolean {
    if (!this.known.has(patchbaySessionId)) return false;
    const current = this.saved(patchbaySessionId).mcpServers ?? [];
    if (!current.includes(patchbayMcpServerId)) return false;
    this.save(patchbaySessionId, { mcpServers: current.filter((id) => id !== patchbayMcpServerId) });
    this.publishMcp(patchbaySessionId);
    return true;
  }

  /** The session's MCP servers as its chip shows them: what its last open
   * gave, and its own. */
  private publishMcp(patchbaySessionId: PatchbaySessionId): void {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) return;
    this.hooks.emit({
      kind: "sessionMcpChanged",
      patchbaySessionId,
      mcp: {
        given: row.mcpGiven?.map((s) => s.id) ?? null,
        added: this.saved(patchbaySessionId).mcpServers ?? [],
        bridged: (row.mcpGiven ?? []).filter((s) => s.delivery === "bridge").map((s) => s.id),
        failing: Object.fromEntries(row.mcpFailing ?? []),
      },
    });
  }

  /** The session's root list moved (a root added or removed, a workspace
   * folder came or went): its MCP servers hear it now, whatever the
   * agent's rung — telling them is patchbay's own act, no lifecycle request
   * involved. A session with no attachment has no servers to tell. */
  tellRoots(patchbaySessionId: PatchbaySessionId): void {
    if (this.sessions.has(patchbaySessionId)) this.hooks.rootsChanged?.(patchbaySessionId);
  }

  /** The one composition of what crosses the wire as additional
   * directories: the workspace's folders other than the session cwd (the
   * cwd travels as cwd), then the session's user-added external roots.
   * The roots chip counts the same two lists, so display and wire cannot
   * disagree — they are derived from the same facts. */
  private rootsFor(patchbaySessionId: PatchbaySessionId | null, cwd: string): string[] {
    const folders = (this.hooks.workspaceRoots?.() ?? []).filter((f) => f !== cwd);
    const added = patchbaySessionId === null ? [] : this.addedRootsOf(patchbaySessionId);
    return [...folders, ...added];
  }

  /** The saved roots a session born at `cwd` starts with — each once, and
   * none it already has by being here (the cwd, a workspace folder). One
   * gone from disk is dropped at the attach, which says so. */
  private savedRootsFor(cwd: string): string[] {
    const present = new Set([cwd, ...(this.hooks.workspaceRoots?.() ?? [])]);
    return [...new Set(this.hooks.savedRoots?.() ?? [])].filter((p) => !present.has(p));
  }

  /** The session's complete root list as its MCP servers read it: the cwd
   * first, then exactly what `rootsFor` composes for the wire, minus any
   * folder gone from disk as the wire skips it — one composition, so the
   * servers and the agent can never be told two different lists. */
  rootsOf(patchbaySessionId: PatchbaySessionId): string[] {
    const cwd = this.cwd();
    return [cwd, ...this.rootsFor(patchbaySessionId, cwd).filter((p) => this.onDisk(p))];
  }

  /** The roots the session was given, by where each came from: the
   * workspace's folders, and the folders added to the session — the saved
   * roots it started with and any added since. Its root list, minus a cwd
   * no workspace folder backs — with no folder open the session still runs
   * somewhere, but nobody handed the agent that place. What the write
   * scope's workspace and session roots mean. A sub-agent's are its own
   * root set's — never its session's whole list. */
  grantedRoots(patchbaySessionId: PatchbaySessionId, subagent?: PatchbaySessionId): { workspace: string[]; added: string[] } {
    const folders = this.hooks.workspaceRoots?.() ?? [];
    if (subagent !== undefined) {
      // A sub-agent's root set, by where each lies: a place its agent made
      // inside the workspace (a worktree in the project) is the
      // workspace's, anywhere else is a root of its own.
      const roots = this.subagentRoots(patchbaySessionId, subagent);
      const inWorkspace = (p: string) => folders.some((f) => isUnder(p, f));
      return { workspace: roots.filter(inWorkspace), added: roots.filter((p) => !inWorkspace(p)) };
    }
    const [cwd = "", ...rest] = this.rootsOf(patchbaySessionId);
    const isFolder = (p: string) => folders.includes(p);
    return { workspace: [cwd, ...rest].filter(isFolder), added: rest.filter((p) => !isFolder(p)) };
  }

  /** Where a transcript's agent works: a sub-agent's reported directory —
   * its parent's where unreported — or the session's cwd. */
  cwdOf(patchbaySessionId: PatchbaySessionId, subagent?: PatchbaySessionId): string {
    return (subagent === undefined ? undefined : this.subagentRoots(patchbaySessionId, subagent)[0]) ?? this.rootsOf(patchbaySessionId)[0]!;
  }

  /** A sub-agent's root set: the directory its agent reported for it, then
   * the additional ones — each, where unreported, its parent's, so one
   * placed in a worktree of its own reaches only what it was given there.
   * A sub-agent no attached session holds has none. */
  subagentRoots(patchbaySessionId: PatchbaySessionId, subagent: PatchbaySessionId): string[] {
    const child = this.childOf(patchbaySessionId, subagent);
    if (child === undefined) return [];
    const [cwd = "", ...more] = child.parent === patchbaySessionId ? this.rootsOf(patchbaySessionId) : this.subagentRoots(patchbaySessionId, child.parent);
    return [child.cwd ?? cwd, ...(child.additionalDirectories ?? more)];
  }

  /** The sessions attached right now — what a workspace folder change
   * re-applies its list to. */
  attached(): PatchbaySessionId[] {
    return [...this.sessions.keys()];
  }

  /** Pushes the canonical root list to a *live* attachment's agent copy,
   * through a lifecycle request where one applies — never under a running
   * turn (the gates hold it until the turn ends, then run it before the
   * held words). Two cases:
   *
   * - **Never prompted, nothing shown**: recreate — `session/new` with the
   *   complete list, same row/title/knobs, old shell closed. The one
   *   universally safe scope change: the agent may have persisted nothing
   *   yet, and `session/load` on a never-prompted id has been observed to
   *   404 *and kill the live session* (claude-agent-acp 0.57). Free by
   *   construction — there is no history to carry — and it covers every
   *   agent, load/resume declared or not.
   * - **Has turns**: in place on the same connection via `session/resume`
   *   (real memory, no replay, transcript untouched; "sets the complete
   *   list"). Not declared → nothing to do: the list is recorded and the
   *   chip says the agent takes it at the next open; a folder change waits
   *   for the next attach, which reads the composed list anyway.
   *
   * Failure is logged, never thrown — but the local attachment is dropped:
   * a failed re-attach may have taken the agent-side session with it, and
   * the next prompt must re-enter the continuation ladder, not hit a
   * corpse. */
  async reapplyRoots(patchbaySessionId: PatchbaySessionId, signal: AbortSignal): Promise<void> {
    const session = this.sessions.get(patchbaySessionId);
    if (session === undefined) return; // not attached — next attach picks the list up
    const declared = this.pool.get(this.agentOfLive(patchbaySessionId))?.declared;
    const delivery = rootDelivery({
      advertised: declared?.sessionAdditionalDirectories === true,
      resumeDeclared: declared?.sessionResume === true,
      loadDeclared: declared?.loadSession === true,
      hasTurns: this.hasTurns(patchbaySessionId),
    });
    if (delivery === "remint") {
      await this.recreateEmpty(patchbaySessionId, session, signal);
      return;
    }
    // Resume is the only re-apply rung after a turn: real memory, no
    // replay. A load would rebuild the whole transcript for one root —
    // never used for roots. Anything else → nothing to do here: an agent
    // that never advertised the field gets no field on any request, and
    // otherwise the list is recorded, the chip says the agent takes it at
    // the next open, and that open (or a folder change's next attach)
    // reads the composed list anyway.
    if (delivery !== "resume") return;
    // The re-attach resets agent-side knob state to its defaults (observed:
    // claude-agent-acp rebuilds session config on load) — but the user asked
    // to change *roots*, nothing else. Re-seed the confirmed combination
    // after, same as recreateEmpty; display stays honest either way, since
    // applySeed routes through set requests whose responses are the truth.
    const seed = confirmedFromKnobs(session.knobs);
    try {
      const { knobs } = await this.attachSession({ via: "resume", patchbaySessionId }, this.agentOfLive(patchbaySessionId), {}, signal);
      if (knobs !== undefined) this.publishKnobs(patchbaySessionId, knobs);
      await this.applySeed(patchbaySessionId, seed, signal);
      this.log.info(`session ${patchbaySessionId}: roots re-applied via session/resume`);
    } catch (err) {
      // An involuntary detach like any other.
      this.dropLiveSession(patchbaySessionId);
      this.log.info(
        `session ${patchbaySessionId}: root re-apply failed (${agentErrorText(err)}) — detached; next prompt re-enters the continuation ladder`,
      );
    }
  }

  /** The zero-turn rung — of reapplyRoots (a root added to a never-prompted
   * session) and of the attach ladder (a never-prompted session whose
   * connection died): the agent persisted nothing for it, so the session is
   * minted again on the agent's side and the empty shell retired. The
   * session stays itself — its row, its view row and everything the user
   * staged on them (chips, held words, draft, roots) — under a fresh agent
   * id; its continuity row follows that id, and the user-steered knob
   * values are re-seeded (silently skipped where the fresh session doesn't
   * offer them). `old` is the live attachment when there still is one. */
  private async recreateEmpty(patchbaySessionId: PatchbaySessionId, old: LiveSession | undefined, signal: AbortSignal): Promise<void> {
    const row = this.known.get(patchbaySessionId);
    if (row === undefined) throw new Error(`unknown session ${patchbaySessionId}`);
    const { patchbayAgentId, sessionId: was } = row;
    const { sessionId, contextToken, knobs, left } = await this.attachSession(
      { via: "new" },
      patchbayAgentId,
      { roots: this.rootsFor(patchbaySessionId, this.cwd()), mcpServers: this.saved(patchbaySessionId).mcpServers ?? [] },
      signal,
    );
    // Closed while the agent minted it: the fresh session serves no one,
    // and is freed like the shell it would have replaced.
    if (this.known.get(patchbaySessionId) !== row) {
      this.retire(patchbayAgentId, sessionId);
      throw new Error(`session ${patchbaySessionId} was closed while it was minted again`);
    }
    // Read under the old id, before it moves: the knob combination is what
    // every publish wrote — the same fact a live attachment holds, from its
    // one durable home.
    const carried = this.saved(patchbaySessionId);
    const seed = carried.knobs ?? {};
    this.unbind(patchbaySessionId);
    row.sessionId = sessionId;
    this.bind(patchbaySessionId, row);
    this.bindToken(contextToken, patchbaySessionId);
    // The continuity row follows the session to its new id, and so does its
    // folder, with the paths its staged chips name in it.
    const from = this.files.dirOf(patchbayAgentId, was, this.cwd());
    const moved = this.files.move(patchbayAgentId, was, sessionId, this.cwd());
    const to = this.files.dirOf(patchbayAgentId, sessionId, this.cwd());
    this.write({ patchbayAgentId, sessionId: was }, null);
    if (Object.keys(carried).length > 0) this.write(row, moved ? rebased(carried, from, to) : carried);
    // Same shield as a session leaving: an in-flight session/list walk's
    // stale page must not resurrect the retired shell.
    this.entomb({ patchbayAgentId, sessionId: was });
    this.sessions.set(patchbaySessionId, liveSession());
    this.hooks.sessionIdChanged?.(patchbaySessionId);
    // A birth like any other: the session says what was skipped, and its
    // servers hear its list once it exists.
    this.landed(patchbaySessionId, left);
    this.hooks.rootsChanged?.(patchbaySessionId);
    // The empty shell, only while its process still exists — a dead
    // connection took it along.
    if (old !== undefined) this.retire(patchbayAgentId, was);
    this.publishKnobs(patchbaySessionId, knobs ?? NO_KNOBS);
    await this.applySeed(patchbaySessionId, seed, signal);
    this.log.info(`session ${patchbaySessionId}: zero-turn — minted again (agent id ${was} → ${sessionId})`);
  }

  /** A session the agent holds that no row uses: freed agent-side where the
   * agent can close it, forgotten by the connection either way. */
  private retire(patchbayAgentId: PatchbayAgentId, sessionId: string): void {
    if (this.pool.get(patchbayAgentId)?.declared?.sessionClose === true) {
      void this.pool.closeSession(patchbayAgentId, sessionId).catch(() => {});
    } else {
      this.pool.forgetSession(patchbayAgentId, sessionId);
    }
  }

  /** The prompts the composer offers, and their two writes, both here. The
   * agent owns the list: its latest is offered whole, an empty one
   * withdrawing it. A load's replay carries none that stand — a reloaded
   * session offers none until its agent sends a list — so one read as
   * history is noted and not offered. */
  private offerSuggestions(patchbaySessionId: PatchbaySessionId, session: LiveSession, suggestions: readonly SuggestionFact[], seq: number): void {
    if (this.isHistory(patchbaySessionId, session, seq)) {
      this.notes.at(this.agentOfLive(patchbaySessionId), "session/update")("prompt suggestions came with the replay — not offered");
      return;
    }
    this.hooks.emit({ kind: "promptSuggestionsUpdated", patchbaySessionId, suggestions: suggestions.map((blocks) => blocks.map(suggestionPartOf)) });
  }

  /** The user sent a prompt: the suggestions offered for the one before it
   * are spent. The composer stops offering them now, not when the agent
   * withdraws them — the agent's next list is offered again. */
  spendSuggestions(patchbaySessionId: PatchbaySessionId): void {
    this.hooks.emit({ kind: "promptSuggestionsUpdated", patchbaySessionId, suggestions: [] });
  }

  /** Words that wait their turn — the held prompts, saved on the
   * session's row; only the user discards them (the row's ×, close).
   * Ids outlive the window with the row, so they are unique anywhere. */
  hold(patchbaySessionId: PatchbaySessionId, words: Omit<QueuedPrompt, "id">): void {
    if (!this.known.has(patchbaySessionId)) return;
    const queued: QueuedPrompt = { id: randomUUID(), ...words, chips: words.chips ?? this.takeStaged(patchbaySessionId, words.parts) };
    this.save(patchbaySessionId, { queue: [...(this.saved(patchbaySessionId).queue ?? []), queued] });
    this.hooks.emit({ kind: "promptQueued", patchbaySessionId, prompt: queued });
  }

  /** The chips staged on the session, taken off it — the ones these words
   * place go with them, held or sent now, whatever is staged after. One
   * the words don't place had its token deleted from them: it leaves the
   * session here and goes nowhere. (Not at the deletion: an undo brings
   * the token back, and must find its chip.) */
  private takeStaged(patchbaySessionId: PatchbaySessionId, parts: readonly PromptPart[] | undefined): PersistedChip[] {
    const staged = this.saved(patchbaySessionId).chips ?? [];
    if (staged.length === 0) return [];
    this.save(patchbaySessionId, { chips: [] });
    for (const chip of staged) this.hooks.emit({ kind: "contextChipRemoved", patchbaySessionId, chipId: chip.id });
    const placed = new Set((parts ?? []).flatMap((p) => (p.kind === "chip" ? [p.id] : [])));
    return staged.filter((c) => placed.has(c.id));
  }

  /** Whether words wait on the session's row. */
  hasHeld(patchbaySessionId: PatchbaySessionId): boolean {
    return (this.saved(patchbaySessionId).queue?.length ?? 0) > 0;
  }

  /** The held words next in line, taken off the row to start their turn —
   * with their own chips. Words in front that wait on the user — a cut
   * turn's (QueuedPrompt.cut), or the front of what a Stop paused
   * (QueuedPrompt.stopped) — hold everything behind them. */
  takeHeld(patchbaySessionId: PatchbaySessionId): QueuedPrompt | undefined {
    const [next, ...rest] = this.saved(patchbaySessionId).queue ?? [];
    if (next === undefined || waitsOnUser(next)) return undefined;
    this.save(patchbaySessionId, { queue: rest });
    this.hooks.emit({ kind: "promptUnqueued", patchbaySessionId, promptId: next.id });
    return { ...next, chips: next.chips ?? [] };
  }

  /** The user's word on held words that wait on them: send them — they
   * fire like any held words, in their place. False when they wait no more
   * (a repeat click, a row gone). */
  releaseHeld(patchbaySessionId: PatchbaySessionId, promptId: string): boolean {
    const queue = this.saved(patchbaySessionId).queue ?? [];
    if (!queue.some((q) => q.id === promptId && waitsOnUser(q))) return false;
    this.requeue(
      patchbaySessionId,
      queue.map((q) => (q.id === promptId ? released(q) : q)),
    );
    return true;
  }

  /** A Stop pauses what is held: the front words wait for the user's Send,
   * and the words behind them with them — nothing the user wrote is lost,
   * and nothing restarts what they just ended. Words already waiting in
   * front (a cut turn's) hold the queue as they are. */
  pauseHeld(patchbaySessionId: PatchbaySessionId): void {
    const [front, ...rest] = this.saved(patchbaySessionId).queue ?? [];
    if (front === undefined || waitsOnUser(front)) return;
    this.requeue(patchbaySessionId, [{ ...front, stopped: true }, ...rest]);
  }

  /** Whether the held words wait on a Stop's pause. */
  pausedByStop(patchbaySessionId: PatchbaySessionId): boolean {
    return this.saved(patchbaySessionId).queue?.[0]?.stopped === true;
  }

  /** Words the user sends while a Stop's pause holds the queue: they go
   * ahead of the held words, and the pause ends — once they have had their
   * turn, the held words go as they would have. */
  sendAheadOfPaused(patchbaySessionId: PatchbaySessionId, words: Omit<QueuedPrompt, "id">): void {
    const [front, ...rest] = this.saved(patchbaySessionId).queue ?? [];
    if (front === undefined) return;
    this.save(patchbaySessionId, { queue: [released(front), ...rest] });
    this.reHold(patchbaySessionId, words);
  }

  /** Whether the session's agent stands signed out — its turns hold, never
   * fire into a wire the user signed out of. */
  signedOut(patchbaySessionId: PatchbaySessionId): boolean {
    const patchbayAgentId = this.agentFor(patchbaySessionId);
    return patchbayAgentId !== undefined && this.hooks.promptsHeld?.(patchbayAgentId) === true;
  }

  /** Whether a turn may start on the session now, as far as its own facts
   * go: its agent running, not signed out. What already runs on the
   * session is the gates' to know. */
  turnAllowed(patchbaySessionId: PatchbaySessionId): boolean {
    const patchbayAgentId = this.agentFor(patchbaySessionId);
    return patchbayAgentId !== undefined && this.pool.get(patchbayAgentId)?.status === "running" && !this.signedOut(patchbaySessionId);
  }

  /** Ends here the session's turn that was told to stop and is still owed
   * its agent's answer — the user's second Stop, or the session itself
   * going away. Nothing such: nothing happens. */
  endStoppedTurn(patchbaySessionId: PatchbaySessionId): void {
    this.stoppedTurns.get(patchbaySessionId)?.();
  }

  /** The turn's answer — or null once it has been told to stop and is then
   * ended here (`endStoppedTurn`) before the agent answers. */
  private answerOrEnd<T>(patchbaySessionId: PatchbaySessionId, answer: Promise<T>, signal: AbortSignal): Promise<T | null> {
    return new Promise<T | null>((resolve, reject) => {
      const endHere = () => {
        this.stoppedTurns.delete(patchbaySessionId);
        resolve(null);
      };
      const stopped = () => this.stoppedTurns.set(patchbaySessionId, endHere);
      if (signal.aborted) stopped();
      else signal.addEventListener("abort", stopped, { once: true });
      answer.then(resolve, reject).finally(() => {
        signal.removeEventListener("abort", stopped);
        if (this.stoppedTurns.get(patchbaySessionId) === endHere) this.stoppedTurns.delete(patchbaySessionId);
      });
    });
  }

  /** One turn: the transcript write, the wire call, the turn's end. The
   * session is attached first (the gates attach it); a turn that cannot
   * start throws before anything is rendered or sent — the words still the
   * user's. `spent` hears the moment they become a user message. Told to
   * stop mid-turn, it sends the cancel, answers the asks the turn leaves
   * open (an ACP MUST), and waits for the agent's answer that ends the turn
   * (the agent's own MUST) — however long its winding down takes, so its
   * last updates and its real stop reason are kept. `endStoppedTurn` ends
   * it here instead; an answer that comes later then changes nothing. */
  async runTurn(
    patchbaySessionId: PatchbaySessionId,
    words: Omit<QueuedPrompt, "id"> & { id?: string },
    signal: AbortSignal,
    spent: () => void,
  ): Promise<void> {
    signal.throwIfAborted();
    const attached = this.sessions.get(patchbaySessionId);
    const known = this.known.get(patchbaySessionId);
    if (attached === undefined || known === undefined) throw new Error(this.notAttached(patchbaySessionId));
    if (this.signedOut(patchbaySessionId)) throw new Error(`${known.patchbayAgentId} is signed out`);
    if (attached.turn !== null) throw new Error(`session ${patchbaySessionId} has a turn running`);
    const session = attached;
    const { text, parts } = words;
    // Read now: the zero-turn rung, on the attach just before, may have
    // given the session a fresh agent id.
    const sessionId = known.sessionId;
    // A mode-set confirmation that hasn't arrived by the next prompt is
    // not coming — the flag attributes the *immediate* notification to the
    // user's click; stale, it would record an agent-initiated transition
    // as the user's own combination. Deliberate trade: a bridge deferring
    // its confirmation past the next prompt would lose the recording (none
    // observed) — never recording a wrong combination outranks sometimes
    // missing a right one.
    session.userModeSetPending = false;
    this.stream.seal(patchbaySessionId, session);
    const turn = newBlockId("turn");
    session.turn = turn;
    const firstTurn = !known.everPrompted;
    known.everPrompted = true;
    session.lastActivityAt = Date.now();
    spent();

    const events: AgentViewEvent[] = [];
    const title = known.titled ? undefined : deriveTitle(text);
    known.titled = true;
    if (title !== undefined || firstTurn) {
      events.push({
        kind: "sessionRefreshed",
        patchbaySessionId,
        ...(title !== undefined ? { title } : {}),
        ...(firstTurn ? { hasTurns: true as const } : {}),
      });
    }
    // Duration basis is send→stop, deliberately not first-chunk→stop: the
    // live ticker exists so a slow response has visible feedback instead of
    // silence, and the silence starts at send.
    const startedAt = new Date().toISOString();
    // Attached context rides in as its own blocks, each where the user put
    // it in the words — distinguishable to the agent, not merged into prose
    // (explicitly add editor state to the prompt). Held words carry the
    // chips they place; words sent now take what is staged.
    const chips = new Map((words.chips ?? this.takeStaged(patchbaySessionId, parts)).map((c) => [c.id, c]));
    // The words in order: a plain prompt is one run of text.
    const placed: readonly PromptPart[] = parts !== undefined && parts.length > 0 ? parts : [{ kind: "text", text }];
    // The transcript's copy of the prompt, in the part vocabulary and the
    // order the wire blocks below carry. An image is previewed from the
    // copy its chip left in the attachments stash.
    const userParts = placed.flatMap((p): UserPart[] => {
      if (p.kind === "text") return [{ kind: "text", text: p.text }];
      if (p.kind === "fileRef") return [{ kind: "mention", name: basename(p.path), uri: pathToFileURL(p.path).toString() }];
      const c = chips.get(p.id);
      if (c === undefined) return [];
      if (c.kind === "image") return [{ kind: "image", mimeType: c.mimeType, file: imageFileName(c.id, c.mimeType) }];
      if (c.kind === "attachment") return [{ kind: "attachment", name: c.name, path: c.path }];
      return [{ kind: "context", label: c.label, text: boundedText(c.content) }];
    });
    events.push(
      { kind: "userMessageAppended", patchbaySessionId, blockId: newBlockId("user"), parts: userParts },
      { kind: "turnStarted", patchbaySessionId, at: startedAt },
    );
    this.hooks.emit(...events);

    // Chips ride in the best form the agent accepts — capability first,
    // fallback second, switch at this one chokepoint (the house pattern):
    // images as ImageContent where `promptCapabilities.image` is declared,
    // else bytes to a temp file as a ResourceLink; attachment chips as the
    // resource_link they already are (a real file the agent reads itself —
    // baseline, no capability to consult); text chips as embedded
    // `resource` blocks where `promptCapabilities.embeddedContext` is
    // declared (a chip IS a snapshot the user took — typed, uri-attributed,
    // the agent weighs it correctly), else the labeled-text fallback that
    // every agent MUST accept. mimeTypes come with the chip or not at all —
    // the ingress that produced the bytes was the last honest source, so
    // nothing here ever defaults one.
    const declared = this.pool.get(known.patchbayAgentId)?.declared;
    const acceptsImages = declared?.promptImage ?? false;
    const acceptsEmbedded = declared?.promptEmbeddedContext ?? false;
    /** What the prompt shows and the agent won't get. */
    const unsent: string[] = [];
    const chipBlock = async (c: PersistedChip): Promise<ContentBlock | null> => {
      if (c.kind === "image") {
        if (!acceptsImages) return imageAsResourceLink(c);
        // The bytes are the staged file's; one gone since leaves the
        // prompt without it — said under the prompt, which still shows it.
        const data = await readBase64(c.path);
        if (data !== null) return { type: "image", data, mimeType: c.mimeType };
        this.log.info(`session ${patchbaySessionId}: pasted image "${c.label}" not sent — its file is gone`);
        unsent.push(c.label);
        return null;
      }
      if (c.kind === "attachment") {
        return {
          type: "resource_link",
          uri: pathToFileURL(c.path).toString(),
          name: c.name,
          ...(c.mimeType !== undefined ? { mimeType: c.mimeType } : {}),
        };
      }
      if (acceptsEmbedded) {
        return {
          type: "resource",
          // Aggregates without a single source (diagnostics) name the
          // chip itself — the uri field is required on the wire.
          resource: { uri: c.sourceUri ?? `patchbay://context/${c.kind}/${c.id}`, text: c.content },
        };
      }
      return { type: "text", text: `[${c.label}]\n${c.content}` };
    };
    // One block per part, in the words' order: text as text, an inline
    // `@file` as a resource_link — the baseline block every agent MUST
    // accept; the agent reads the content itself through the brokered fs
    // path — and a chip in its own form, at its place.
    const prompt: ContentBlock[] = [];
    for (const part of placed) {
      if (part.kind === "text") {
        // the one run of a plain prompt is sent as typed, empty or not
        if (part.text !== "" || placed.length === 1) prompt.push({ type: "text", text: part.text });
      } else if (part.kind === "fileRef") {
        prompt.push({ type: "resource_link", uri: pathToFileURL(part.path).toString(), name: basename(part.path) });
      } else {
        const chip = chips.get(part.id);
        const block = chip === undefined ? null : await chipBlock(chip);
        if (chip === undefined) this.log.info(`session ${patchbaySessionId}: an attachment in the prompt was not sent — nothing is staged for it`);
        if (block !== null) prompt.push(block);
      }
    }
    // The prompt above shows what the user placed; what of it never left is
    // said right under it, before the agent answers a prompt that lacked it.
    if (unsent.length > 0) {
      const marker: ChatBlock = {
        kind: "patchbayNotice",
        id: newBlockId("patchbay"),
        text: `Not sent with the message above — ${unsent.length === 1 ? "its file is" : "their files are"} gone from disk: ${unsent.join(", ")}. The agent got the rest. Paste ${unsent.length === 1 ? "it" : "them"} again to send ${unsent.length === 1 ? "it" : "them"}.`,
      };
      this.stream.emitter(patchbaySessionId)({ kind: "transcriptSeeded", patchbaySessionId, blocks: [...(this.hooks.currentTranscript?.(patchbaySessionId) ?? []), marker] });
    }
    const endTurn = (stopReason: string, usage: TurnUsage | null, error?: string) => {
      // Whatever the stop reason — cancelled, error, even a claimed clean
      // end_turn — the turn is over and nothing runs on: any still-open
      // call is stranded. Sweep before the turnEnd block lands, so the
      // turn's stop reason and its calls' fate are never a render apart.
      // The attachment as it stands, not the capture: a connection that
      // died under the turn took it, and the drop helper swept it then.
      const current = this.sessions.get(patchbaySessionId);
      if (current !== undefined) {
        this.stream.sweep(patchbaySessionId, current);
        // turn end interrupts prose like anything else — and the run's
        // rewriter tail must land before the turnEnd block, not after
        this.stream.seal(patchbaySessionId, current);
      }
      // So is every ask the turn left open: it is answered before the
      // turnEnd block lands, for the same reason.
      this.hooks.endTurnAsks?.(patchbaySessionId, turn, false);
      this.hooks.emit({
        kind: "turnEnded",
        patchbaySessionId,
        blockId: turn,
        startedAt,
        at: new Date().toISOString(),
        stopReason,
        usage,
        ...(error !== undefined ? { error } : {}),
      });
    };
    // Told to stop while the blocks were read, the turn ends before it
    // reaches the wire: the message stands, nothing was sent.
    if (signal.aborted) {
      endTurn("cancelled", null);
      session.turn = null;
      return;
    }
    const cancel = () => {
      void this.pool.cancel(known.patchbayAgentId, sessionId).catch(() => {}); // a dead connection stops nothing
      // The cancel goes out first, then the asks it leaves are answered —
      // the agent hears the turn is ending before it hears why its ask was.
      this.hooks.endTurnAsks?.(patchbaySessionId, turn, true);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const answer = this.pool.prompt(known.patchbayAgentId, sessionId, prompt);
      const held = new Promise<"held">((resolve) => {
        session.answerHeld = () => resolve("held");
      });
      const response = await this.answerOrEnd(patchbaySessionId, Promise.race([answer, held]), signal);
      if (response === "held") {
        this.log.debug(`session ${patchbaySessionId}: turn ended at its answer's end — its agent holds the response for a sub-agent`);
        void answer.then(
          (late) => this.log.debug(`session ${patchbaySessionId}: the held response came — ${late.stopReason}`),
          (err: unknown) => this.log.info(`session ${patchbaySessionId}: the held response came as an error — ${agentErrorText(err)}`),
        );
        endTurn(signal.aborted ? "cancelled" : "end_turn", null);
        return;
      }
      if (response === null) {
        this.log.info(`session ${patchbaySessionId}: turn told to stop, ended here before its agent answered`);
        // The agent's own answer may still come: said when it does, never
        // dropped unheard.
        void answer.then(
          (late) => this.log.info(`session ${patchbaySessionId}: the stopped turn's answer came late — ${late.stopReason}`),
          (err: unknown) => this.log.info(`session ${patchbaySessionId}: the stopped turn ended late in an error — ${agentErrorText(err)}`),
        );
        endTurn("cancelled", null);
        return;
      }
      // end_turn is the unremarkable outcome; anything else is worth a line.
      if (response.stopReason === "end_turn") {
        this.log.debug(`session ${patchbaySessionId}: turn ended`);
      } else {
        this.log.info(`session ${patchbaySessionId}: turn stopped — ${response.stopReason}`);
      }
      endTurn(response.stopReason, response.usage ?? null);
    } catch (err) {
      // The turn still ended — as an error, said as such with its reason,
      // never silently.
      endTurn("error", null, agentErrorText(err));
      // Its agent's death cut it off: the words, with the chips they were
      // sent with, wait at the front of the held ones for the user to send
      // again or drop — the agent may already have acted on them, so they
      // never fire on their own.
      if (err instanceof ConnectionLost) this.reHold(patchbaySessionId, { ...words, chips: [...chips.values()], cut: true });
      throw err;
    } finally {
      signal.removeEventListener("abort", cancel);
      const current = this.sessions.get(patchbaySessionId);
      if (current !== undefined) {
        if (current.turn === turn) {
          current.turn = null;
          current.answerHeld = null;
        }
        current.lastActivityAt = Date.now();
      }
    }
  }

  /** Words whose turn never started go back to the front of the held ones
   * — anything held meanwhile came after them. A session closed meanwhile
   * took its held words with it, these included. */
  reHold(patchbaySessionId: PatchbaySessionId, words: Omit<QueuedPrompt, "id"> & { id?: string }): void {
    if (!this.known.has(patchbaySessionId)) return;
    // Words sent now that never left take the chips still staged for them.
    const held = { ...words, id: words.id ?? randomUUID(), chips: words.chips ?? this.takeStaged(patchbaySessionId, words.parts) };
    this.requeue(patchbaySessionId, [held, ...(this.saved(patchbaySessionId).queue ?? [])]);
  }

  /** The held words saved as `queue` — the view's rows resync wholesale,
   * so their order stays the firing order. */
  private requeue(patchbaySessionId: PatchbaySessionId, queue: QueuedPrompt[]): void {
    this.save(patchbaySessionId, { queue });
    this.hooks.emit({ kind: "promptQueueCleared", patchbaySessionId });
    for (const q of queue) this.hooks.emit({ kind: "promptQueued", patchbaySessionId, prompt: q });
  }

  /** The composer's draft for the session — saved as the composer hands it
   * over (debounced), the editor state opaque here. A draft for a session
   * the store doesn't know (a stale panel's late save) is refused whole,
   * and an unchanged one writes nothing: every save rewrites the whole
   * machine file, and the debounce ticks while a user merely moves the
   * caret. The view's copy is what sibling views (detached panels) and the
   * next session switch read — the composer applies drafts only when idle,
   * so echoes never fight the keyboard. */
  saveDraft(patchbaySessionId: PatchbaySessionId, draft: string): void {
    if (!this.known.has(patchbaySessionId)) return;
    if ((this.saved(patchbaySessionId).draft ?? "") === draft) return;
    this.save(patchbaySessionId, { draft });
    this.hooks.emit({ kind: "sessionDraftChanged", patchbaySessionId, draft });
  }

  /** Decodes saved chips for the view (image bytes read from the session's
   * folder, their preview stashed again — a reboot may have emptied the
   * stash). A chip whose file is gone drops honestly, logged, and leaves the
   * row too, so the husk doesn't return next reload. */
  private async rehydrateChips(patchbaySessionId: PatchbaySessionId, persisted: readonly PersistedChip[]): Promise<void> {
    const chips: ContextChip[] = [];
    const gone = new Set<string>();
    for (const chip of persisted) {
      if (chip.kind === "image") {
        const content = await readBase64(chip.path);
        if (content === null) {
          this.log.info(`session ${patchbaySessionId}: pasted image "${chip.label}" not rehydrated — its file is gone`);
          gone.add(chip.id);
          continue;
        }
        void stashPreview(imageFileName(chip.id, chip.mimeType), content).catch((err: Error) =>
          this.log.info(`session ${patchbaySessionId}: image preview not stashed — ${agentErrorText(err)}`),
        );
        chips.push({ kind: "image", id: chip.id, label: chip.label, mimeType: chip.mimeType, content, ...placedOf(chip) });
      } else if (chip.kind === "attachment") {
        chips.push({
          kind: "attachment",
          id: chip.id,
          label: chip.label,
          name: chip.name,
          path: chip.path,
          ...(chip.mimeType !== undefined ? { mimeType: chip.mimeType } : {}),
          ...placedOf(chip),
        });
      } else {
        chips.push({
          kind: chip.kind,
          id: chip.id,
          label: chip.label,
          content: chip.content,
          ...(chip.sourceUri !== undefined ? { sourceUri: chip.sourceUri } : {}),
          ...placedOf(chip),
        });
      }
    }
    // The reads above are async: the session may have been closed or
    // pruned meanwhile — emitting now would put chips into a deleted row.
    if (!this.known.has(patchbaySessionId)) return;
    for (const chip of chips) this.hooks.emit({ kind: "contextChipAdded", patchbaySessionId, chip });
    if (gone.size > 0) {
      this.save(patchbaySessionId, { chips: (this.saved(patchbaySessionId).chips ?? []).filter((c) => !gone.has(c.id)) });
    }
  }

  /** Drops one still-queued prompt (composer row × button) — the row
   * dropped, or nothing when it was gone already. */
  removeQueuedPrompt(patchbaySessionId: PatchbaySessionId, promptId: string): QueuedPrompt | undefined {
    const queue = this.saved(patchbaySessionId).queue ?? [];
    const removed = queue.find((q) => q.id === promptId);
    if (removed === undefined) return undefined;
    const rest = queue.filter((q) => q.id !== promptId);
    // A Stop's pause outlives the words that held it: the next in line
    // takes their place, still waiting.
    const [next, ...behind] = rest;
    if (removed.stopped === true && next !== undefined && !waitsOnUser(next)) {
      this.requeue(patchbaySessionId, [{ ...next, stopped: true }, ...behind]);
      return removed;
    }
    this.save(patchbaySessionId, { queue: rest });
    this.hooks.emit({ kind: "promptUnqueued", patchbaySessionId, promptId });
    return removed;
  }

  /** Take the queue's tail back for editing: the row leaves the queue, its
   * editor state becomes the session's draft, and its chips are staged
   * again. Only into an empty
   * draft — the composer flushes its buffer on blur, so the click that
   * asks came after its last save, and merging two messages into one is
   * the user's call, made with Copy. Tail only — the one row whose place
   * a resend keeps — and only a row that carries its editor state (one
   * held before the composer sent it has nothing to come back as; it
   * copies and fires). Anything else is a no-op: a row that already fired
   * is simply gone. */
  takeBack(patchbaySessionId: PatchbaySessionId, promptId: string): void {
    const { queue = [], draft = "" } = this.saved(patchbaySessionId);
    const tail = queue.at(-1);
    if (draft !== "" || tail === undefined || tail.id !== promptId || tail.draft === undefined) return;
    const chips = tail.chips ?? [];
    this.save(patchbaySessionId, {
      queue: queue.slice(0, -1),
      draft: tail.draft,
      ...(chips.length > 0 ? { chips: [...(this.saved(patchbaySessionId).chips ?? []), ...chips] } : {}),
    });
    this.hooks.emit(
      { kind: "promptUnqueued", patchbaySessionId, promptId },
      { kind: "sessionDraftChanged", patchbaySessionId, draft: tail.draft },
    );
    // its chips come back staged with its words
    if (chips.length > 0) void this.rehydrateChips(patchbaySessionId, chips).catch(logCatch(this.log, `session ${patchbaySessionId}: chips`));
  }

  /** The call a permission request in this session asks about, as its
   * card shows it — over what the transcript already holds for that call —
   * with the full texts of each change it carries. */
  permissionCall(patchbaySessionId: PatchbaySessionId, call: ToolCallFact): ReturnType<SessionStream["callView"]> {
    const known = (this.hooks.currentTranscript?.(patchbaySessionId) ?? []).find(
      (b): b is ToolCallBlock => b.kind === "toolCall" && b.id === call.toolCallId,
    );
    return this.stream.callView(patchbaySessionId, call, known);
  }

  /** The turn running on the session right now — null between turns, or
   * for a session not attached. */
  turnOf(patchbaySessionId: PatchbaySessionId): string | null {
    return this.sessions.get(patchbaySessionId)?.turn ?? null;
  }

  /** The stashed texts for one openToolCallDiff action — null when unknown
   * (stale id after a close; the action is simply a no-op then). */
  toolCallDiff(patchbaySessionId: PatchbaySessionId, toolCallId: string, path: string): { oldText: string; newText: string } | null {
    return this.stream.toolCallDiff(patchbaySessionId, toolCallId, path);
  }

  /** Routed from AgentPool's onSessionUpdate hook, live and replayed alike:
   * the session's own facts — its title, its knobs, its sub-agents — are
   * kept here; the rest is its transcript's, through the stream. `seq` is
   * the update's place on its connection (the pool's), what tells a load's
   * history from what came after its answer; absent, nothing is history. */
  handleUpdate(patchbayAgentId: PatchbayAgentId, sessionId: string, update: SessionUpdateFact, seq = Number.POSITIVE_INFINITY): void {
    // The one door every inbound update rides through names the session the
    // agent's way; with its agent, that id finds the one row it means — two
    // agents minting one id are two rows, and nothing deeper re-checks.
    const patchbaySessionId = this.rowFor(patchbayAgentId, sessionId);
    if (patchbaySessionId === undefined) {
      const at = this.childAt(patchbayAgentId, sessionId);
      if (at !== undefined) this.handleChildUpdate(at.root, at.session, at.child, update, seq);
      else this.notes.at(patchbayAgentId, "session/update")("an update for a session patchbay doesn't know — dropped");
      return;
    }
    // Session metadata, not transcript — handled before the live guard: the
    // agent may retitle any session it knows, live in patchbay or not.
    if (update.kind === "info") {
      const { kind: _info, ...meta } = update;
      this.noteInfoUpdate(patchbaySessionId, meta);
      return;
    }
    const session = this.sessions.get(patchbaySessionId);
    if (!session) {
      this.notes.at(patchbayAgentId, "session/update")("an update for a session not open in this window — dropped");
      return;
    }
    session.lastActivityAt = Date.now(); // any update is activity — the reaper's basis
    switch (update.kind) {
      case "mode": {
        // Meaningful only on the modes surface; on the config surface it's
        // dropped by the normalizer (knobs.ts: mapping it onto an option
        // would need category as a correctness key — spec-forbidden; the
        // agent's transition duty confirms via config_option_update).
        const next = applyModeUpdate(session.knobs, update.currentModeId);
        if (next !== null) {
          this.publishKnobs(patchbaySessionId, next);
          // The confirmation a user set_mode was waiting on (setKnob) —
          // record the composer combination now, from the agent's own
          // notification, never from set_mode's stateless response.
          if (session.userModeSetPending) {
            session.userModeSetPending = false;
            this.hooks.onKnobsConfirmed?.(this.agentOfLive(patchbaySessionId), confirmedFromKnobs(next));
          }
        } else {
          this.log.debug(`session ${patchbaySessionId}: current_mode_update dropped (config surface owns the knob state)`);
        }
        break;
      }
      case "configOptions":
        // Spec: the notification carries the complete configuration state.
        // (`session.knobs` prior keeps accepted extension extras — they ride
        // the session response, not config updates.)
        this.publishKnobs(
          patchbaySessionId,
          applyConfigUpdate(update.options, session.knobs),
        );
        break;
      case "subagent":
        this.noteSubagent(patchbaySessionId, session, patchbaySessionId, update, seq);
        break;
      case "suggestions":
        this.offerSuggestions(patchbaySessionId, session, update.suggestions, seq);
        break;
      default:
        this.stream.apply(patchbaySessionId, session, update, this.peersOf(patchbaySessionId, session, sessionId));
        if (update.kind === "usage" && update.answerEnd !== undefined) this.noteAnswerEnd(patchbaySessionId, session, update.answerEnd, seq);
    }
  }

  /** Whether the update at `seq` is what a load is replaying: by its place
   * on the connection, not by when it is handled here. */
  private isHistory(root: PatchbaySessionId, session: LiveSession, seq: number): boolean {
    return session.opening === "load" && !this.pool.answeredBefore(this.agentOfLive(root), this.known.get(root)!.sessionId, seq);
  }

  /** An answer's end, as the agent reported it. To the user's prompt, with
   * a sub-agent this turn set going at work: nothing but that sub-agent
   * keeps the turn open, so it ends here. With none, the agent's response
   * follows at once and carries the turn's usage. Unprompted, with no turn
   * open: it landed, and nothing else will say so. */
  private noteAnswerEnd(patchbaySessionId: PatchbaySessionId, session: LiveSession, end: "prompted" | "unprompted", seq: number): void {
    if (end === "prompted") {
      if (session.turn !== null && [...session.children.values()].some((c) => working(c) && c.setGoingBy === session.turn)) session.answerHeld?.();
      return;
    }
    if (session.turn !== null || this.isHistory(patchbaySessionId, session, seq)) return;
    this.stream.seal(patchbaySessionId, session);
    this.hooks.emit({ kind: "answerLanded", patchbaySessionId, at: new Date().toISOString() });
  }

  /** An update the agent addressed to a sub-agent: its own facts kept on
   * it, the rest its transcript's. Nothing of it is the session's to set —
   * a sub-agent's commands are never offered, its configuration is shown
   * and never set. */
  private handleChildUpdate(root: PatchbaySessionId, session: LiveSession, child: Child, update: SessionUpdateFact, seq: number): void {
    session.lastActivityAt = Date.now();
    const note = this.notes.at(this.agentOfLive(root), "session/update");
    switch (update.kind) {
      case "info":
        if (update.title === undefined) return;
        child.conversationTitle = update.title;
        this.publishSubagent(root, session, child);
        return;
      case "configOptions":
        child.config = update.options;
        this.publishSubagent(root, session, child);
        return;
      case "mode":
        note("a sub-agent's mode has no surface — dropped");
        return;
      case "commands":
        note("a sub-agent's commands are never offered — dropped");
        return;
      case "suggestions":
        note("a sub-agent's prompt suggestions are never offered — dropped");
        return;
      case "cursor":
        // a prompt can't reach a sub-agent, so nothing forks from its own
        note("a sub-agent's cursors are never offered — dropped");
        return;
      case "subagent":
        this.noteSubagent(root, session, child.id, update, seq);
        return;
      default:
        this.stream.apply(child.id, child, update, this.peersOf(root, session, child.sessionId));
    }
  }

  /** A sub-agent announced or patched, under the patch rules — by the
   * session, or by a sub-agent of it (`parent`). What was read before a
   * load's answer is history — by its place on the connection, not by when
   * it is handled here: titles and places stand, but no work is confirmed
   * and no grant holds. A sub-agent that goes idle ends what it left
   * running, as a turn's end does; one cancelled is no longer asking. */
  private noteSubagent(root: PatchbaySessionId, session: LiveSession, parent: PatchbaySessionId, fact: SubagentFact, seq: number): void {
    const patchbayAgentId = this.agentOfLive(root);
    if (this.rowFor(patchbayAgentId, fact.childSessionId) !== undefined) {
      this.notes.at(patchbayAgentId, "session/update")("a session of the list can't be a sub-agent — the update is ignored");
      return;
    }
    let child = session.children.get(fact.childSessionId);
    if (child === undefined) {
      child = {
        ...freshStream(),
        id: subagentId(root, fact.childSessionId),
        sessionId: fact.childSessionId,
        parent,
        title: null,
        description: null,
        conversationTitle: null,
        state: null,
        setGoingBy: null,
        lastKnown: null,
        cancel: false,
        cwd: null,
        additionalDirectories: null,
        config: [],
      };
      session.children.set(fact.childSessionId, child);
      this.stream.adopt(child.id, root);
    } else if (child.parent !== parent) {
      this.notes.at(patchbayAgentId, "session/update")("a sub-agent can't move to another parent — the update is ignored");
      return;
    }
    const history = this.isHistory(root, session, seq);
    const { patch } = fact;
    if (patch.title !== undefined) child.title = patch.title;
    if (patch.description !== undefined) child.description = patch.description;
    if (patch.cwd !== undefined) child.cwd = patch.cwd;
    if (patch.additionalDirectories !== undefined) child.additionalDirectories = patch.additionalDirectories;
    if (patch.capabilities !== undefined && !history) child.cancel = patch.capabilities?.cancel === true;
    if (patch.state !== undefined) {
      if (patch.state !== null && patch.state.state !== "unknown") child.lastKnown = patch.state;
      if (!history) {
        if (subagentWork(child.state) === null && subagentWork(patch.state) !== null) child.setGoingBy = session.turn;
        child.state = patch.state;
      }
      if (patch.state?.state === "idle") {
        this.stream.sweep(child.id, child);
        this.stream.seal(child.id, child);
        if (!history && patch.state.stopReason === "cancelled") this.hooks.cancelSubagentAsks?.(root, child.id);
      }
    }
    this.publishSubagent(root, session, child);
  }

  /** The sub-agent's row, whole, as the view shows it. */
  private publishSubagent(root: PatchbaySessionId, session: LiveSession, child: Child): void {
    const subagent: SubagentView = {
      id: child.id,
      parentId: child.parent,
      title: child.title,
      description: child.description,
      conversationTitle: child.conversationTitle,
      state: child.state,
      lastKnown: child.lastKnown,
      cancel: child.cancel && session.opening === null,
      cwd: child.cwd,
      additionalDirectories: child.additionalDirectories,
      config: child.config,
    };
    this.stream.emitter(root)({ kind: "subagentUpserted", patchbaySessionId: root, subagent });
  }

  /** The attach answered: from here on what arrives is current, and what
   * the agent grants holds. What a replay left of each sub-agent's
   * transcript ends here too, as the session's own does. */
  private settleAttach(root: PatchbaySessionId, session: LiveSession): void {
    session.opening = null;
    for (const child of session.children.values()) {
      this.stream.sweep(child.id, child);
      this.stream.seal(child.id, child);
      this.publishSubagent(root, session, child);
    }
  }

  /** Who a session message's sides are: the session itself, or one of its
   * sub-agents — what the message's transcript (`self`) knows them by. */
  private peersOf(root: PatchbaySessionId, session: LiveSession, self: string): Peers {
    const rootId = this.known.get(root)?.sessionId;
    return { self, idOf: (sessionId) => (sessionId === rootId ? root : (session.children.get(sessionId)?.id ?? null)) };
  }

  /** The sub-agent an agent names by its own id, in whichever attached
   * session of the agent's it hangs. */
  private childAt(patchbayAgentId: PatchbayAgentId, sessionId: string): { root: PatchbaySessionId; session: LiveSession; child: Child } | undefined {
    for (const [root, session] of this.sessions) {
      if (this.agentOfLive(root) !== patchbayAgentId) continue;
      const child = session.children.get(sessionId);
      if (child !== undefined) return { root, session, child };
    }
    return undefined;
  }

  /** The sub-agent of a session by patchbay's id for it. */
  private childOf(root: PatchbaySessionId, subagent: PatchbaySessionId): Child | undefined {
    return [...(this.sessions.get(root)?.children.values() ?? [])].find((c) => c.id === subagent);
  }

  /** The sub-agent an agent's request names, as the session it hangs in
   * and the card names it — undefined for an id no attached session holds
   * as a sub-agent. */
  subagentFor(patchbayAgentId: PatchbayAgentId, sessionId: string): { patchbaySessionId: PatchbaySessionId; subagent: AskedBy } | undefined {
    const at = this.childAt(patchbayAgentId, sessionId);
    return at === undefined ? undefined : { patchbaySessionId: at.root, subagent: { id: at.child.id, title: at.child.title } };
  }

  /** The one thing the user may do to a sub-agent: cancel its current
   * work, where its agent granted it and only once the session's attach
   * has answered. Refused otherwise — a sub-agent is never prompted,
   * loaded, closed or set from here. Its own permissions are answered
   * cancelled; its descendants' stand until they report cancelled. */
  cancelSubagent(patchbaySessionId: PatchbaySessionId, subagent: PatchbaySessionId): void {
    const session = this.sessions.get(patchbaySessionId);
    const child = this.childOf(patchbaySessionId, subagent);
    if (session === undefined || child === undefined || !child.cancel || session.opening !== null) {
      throw new Error("the agent doesn't offer to cancel this sub-agent now");
    }
    void this.pool.cancel(this.agentOfLive(patchbaySessionId), child.sessionId).catch((err: Error) => {
      this.log.info(`session ${patchbaySessionId}: cancelling a sub-agent failed — ${agentErrorText(err)}`);
    });
    this.hooks.cancelSubagentAsks?.(patchbaySessionId, child.id);
  }

  /** `session_info_update`: the agent pushed new title/updatedAt. The
   * agent's title always wins (patchbay keeps none of its own). A null
   * title is a clear, not a rename: patchbay keeps its own (a session list
   * with blank rows helps no one). Both facts ride one refresh to the row
   * they live on — the drawer's title and sort key move now, not at the
   * next full list sync. */
  private noteInfoUpdate(patchbaySessionId: PatchbaySessionId, meta: { title?: string; updatedAt?: string }): void {
    if (!this.known.has(patchbaySessionId)) return;
    if (meta.title !== undefined) {
      // An agent-authored title marks the session titled even when the text
      // matches what's shown — the first prompt's auto-title must never
      // clobber it (the agent's title wins, in both directions of time).
      this.known.get(patchbaySessionId)!.titled = true;
    }
    if (meta.title === undefined && meta.updatedAt === undefined) return;
    this.hooks.emit({ kind: "sessionRefreshed", patchbaySessionId, ...meta });
  }
}

/** The image-paste fallback for agents that never declared
 * `promptCapabilities.image`: the chip's file in the session's folder,
 * sent as a ResourceLink (with ContentBlock::Text, the baseline every agent
 * must accept) — the agent may read it in any later turn, and the folder
 * keeps it for as long as the session lives. */
function imageAsResourceLink(chip: Extract<PersistedChip, { kind: "image" }>): ContentBlock {
  return {
    type: "resource_link",
    uri: pathToFileURL(chip.path).toString(),
    name: basename(chip.path),
    mimeType: chip.mimeType,
  };
}

/** Saved fields with every chip path under a session's old folder moved
 * under its new one. */
function rebased(fields: SessionContinuity, from: string, to: string): SessionContinuity {
  if (fields.chips === undefined) return fields;
  const move = (path: string) => (path.startsWith(from + sep) ? to + path.slice(from.length) : path);
  return {
    ...fields,
    chips: fields.chips.map((c) => (c.kind === "image" || c.kind === "attachment" ? { ...c, path: move(c.path) } : c)),
  };
}

