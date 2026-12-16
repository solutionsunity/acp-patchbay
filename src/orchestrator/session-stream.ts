// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A session's transcript as its updates arrive: how a session/update
// notification becomes the view's transcript events — prose runs and where
// one ends, a tool call and the diffs it carries, a replayed history's turn
// boundaries. Live streaming and session/load replay take the one path;
// inside a replay window the events reduce silently into canonical state,
// and the window's closing resync delivers them wholesale. The sessions
// store routes each update to its row and keeps what is the session's own —
// its title, its knobs; everything here is the transcript's.
import {
  compactionBlockId,
  isToolCallOpen,
  sessionMessageBlockId,
  terminalBlockId,
  type AgentViewEvent,
  type CursorView,
  type ChangePreview,
  type ToolContentPart,
  type PermissionCallView,
  type ToolCallBlock,
  type ToolCallStatus,
  userPartsText,
} from "../shared/protocol";
import { boundedText, contentPartOf, toolContentOf, type ImageStash } from "./content-parts";
import type { Proposal } from "./asks-store";
import { changeOf, computeLineDiff, type DiffResult } from "./diff";
import { createProseRewriter, createToolCallRewriter, type ProseRewriter, type ToolCallReading, type ToolCallRewriter } from "./extensions";
import type { Logger } from "./logger";
import type { AgentTerminalReading } from "./meta";
import { forModelOnly, type ContentFact, type ToolContentFact } from "./readers/content";
import type { CursorAnchorFact, SessionUpdateFact } from "./readers/session-update";
import type { ToolCallFact } from "./readers/tool-call";
import { randomUUID } from "node:crypto";
import type { PatchbaySessionId } from "../shared/ids";
import { newBlockId } from "./block-ids";
import { agentErrorText } from "./readers/agent-error";

/** Joins several changed regions of one file into one openable diff — the
 * same line on both sides, so it reads as a boundary and never as a change. */
const REGION_MARKER = "\n⋯\n";

/** One XML-ish element (open…close on the same tag, first close wins — the
 * harness envelopes never nest their own tag) or a self-closing one. */
const ENVELOPE_ELEMENT = /^<([a-z][a-z0-9-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>|^<([a-z][a-z0-9-]*)(?:\s[^>]*)?\/>/;

/** Agent harnesses inject machine messages into the conversation on the
 * *user* role — task notifications, system reminders, slash-command echoes
 * (observed: claude-agent-acp session/load replay). Their common shape: the
 * entire message is
 * one or more XML-ish envelope elements, nothing else — no human prompt
 * looks like that end-to-end. Returns the first tag name for a matching
 * text, null otherwise; anything unparseable renders as the ordinary user
 * message the wire claims it is (conservative: misclassifying a real prompt
 * dim is worse than showing an envelope as a bubble). */
export function harnessEnvelopeTag(text: string): string | null {
  let rest = text.trim();
  if (!rest.startsWith("<")) return null;
  let first: string | null = null;
  while (rest.length > 0) {
    const m = ENVELOPE_ELEMENT.exec(rest);
    if (m === null) return null;
    first ??= m[1] ?? m[2] ?? null;
    rest = rest.slice(m[0].length).trimStart();
  }
  return first;
}

/** The chunk families that render as prose runs — doubles as the block-id
 * prefix each family's blocks carry. */
export type RunChannel = "user" | "text" | "thought";

/** A session's stream state, kept on its attachment: what the next chunk
 * continues, which tool calls are still open, and a replay's pending turn
 * boundary. */
export interface StreamState {
  /** The at-most-one open prose run — every chunk arm continues or replaces
   * it through `runBlockFor` (the one place the continuation rule lives);
   * everything that interrupts prose (a tool call, a placeholder, a prompt
   * send, a re-attach) closes it through `sealRun` (the close-side twin).
   * `messageId` is the ACP ContentChunk id the run belongs to (null =
   * opened by an id-less chunk). `rewriter` is the wire-extension prose
   * filter the run's agent-text deltas pass through (extensions/index.ts —
   * opaque to this file); it may withhold a tail that sealRun flushes. */
  openRun: {
    channel: RunChannel;
    blockId: string;
    messageId: string | null;
    rewriter?: ProseRewriter;
  } | null;
  /** The prompt turn in flight, by the id its turn-end block will carry —
   * null between turns. Release/reap must never close under it, and an ask
   * asked meanwhile belongs to it. */
  turn: string | null;
  /** toolCallIds seen pending/in_progress and not yet resolved — the turn-end
   * sweep's worklist (tool-call analogue of the asks store's stop). Cleared
   * per id on a terminal status, swept wholesale when the turn ends any way
   * but end_turn. */
  openToolCalls: Set<string>;
  /** Every toolCallId this attachment has seen — what tells an update for a
   * known call (absent status = unchanged) from one standing in for an
   * announcement it never saw. */
  toolCalls: Set<string>;
  /** Terminals the agent runs itself, by id: the call each runs in, and
   * whether it still runs — the turn-end sweep settles any the agent never
   * reported ended. */
  agentTerminals: Map<string, { toolCallId: string; running: boolean }>;
  /** Compactions by the agent's id, and whether each was last said to be
   * in progress — the turn-end sweep settles any still running. */
  compactions: Map<string, boolean>;
  /** The wire-extension filter this attachment's tool-call facts pass
   * through (extensions/index.ts — opaque to this file), attached on the
   * first call. It may hold a call back; the sweep releases what it holds. */
  toolCallRewriter?: ToolCallRewriter;
  /** Replay-window only: agent activity observed since the last turn
   * boundary. A replayed user message arriving with this set means a turn
   * just ended structurally — synthesize its TurnEndBlock (nullable timing;
   * see protocol.ts) so loaded history keeps its per-turn rollup lines.
   * Live turns never touch it: their boundary is the real turnEnded. */
  replayTurnDirty: boolean;
  /** Each session message this transcript has seen, by the agent's id for
   * it, with who sent it and who it went to as last said — an upsert says
   * only what changed. */
  messages: Map<string, { sender: string | null; recipient: string | null }>;
  /** The blocks each message became, by its kind and the agent's id for it
   * (`user_message:<id>`): its first and its last — what a cursor's anchor
   * names. */
  messageBlocks: Map<string, { first: string; last: string }>;
  /** Each cursor the agent announced, by its id: where it was placed — null
   * for one patchbay couldn't place, which stays unplaced (its anchor is
   * fixed by its first update) — and whether the agent forks there. */
  cursors: Map<string, { placed: { blockId: string; position: "before" | "after" } | null; fork: boolean }>;
}

/** A run channel's message kind, as a cursor's anchor names it. */
const RUN_ENTITY = { user: "user_message", text: "agent_message", thought: "agent_thought" } as const satisfies Record<RunChannel, string>;

/** A message's run block, recorded under its kind and id — the first block
 * kept, the last moved on. An id-less run names no message. */
function noteMessageBlock(session: StreamState, channel: RunChannel, messageId: string | null, blockId: string): void {
  if (messageId === null) return;
  const key = `${RUN_ENTITY[channel]}:${messageId}`;
  const held = session.messageBlocks.get(key);
  session.messageBlocks.set(key, { first: held?.first ?? blockId, last: blockId });
}

/** Who a transcript's session messages are between: the agent's id for
 * this transcript's own session, and patchbay's for any session the agent
 * names — null for one this window doesn't hold. */
export interface Peers {
  self: string;
  idOf(sessionId: string): PatchbaySessionId | null;
}

/** What a session's updates carry for its transcript — every kind but the
 * session's own facts: its title, its knobs, its sub-agents. */
export type TranscriptFact = Exclude<SessionUpdateFact, { kind: "info" | "mode" | "configOptions" | "subagent" | "suggestions" }>;

export class SessionStream {
  /** Agent-reported diff content per tool call (ToolCallContent "diff") —
   * the texts stay here, never in webview state (they can be whole files);
   * the block carries only each path's line counts, and openToolCallDiff
   * reads back through `toolCallDiff`. Cleared with the session; a replay
   * re-sends tool_call content, so it repopulates itself. */
  private readonly toolDiffs = new Map<string, Map<string, Map<string, { oldText: string; newText: string }>>>();
  /** Sessions inside a replay window (openReplay … closeReplay). */
  private readonly replaying = new Set<string>();
  /** Each sub-agent's transcript, with the session it hangs in: it shares
   * that session's replay window and leaves with it. */
  private readonly roots = new Map<string, PatchbaySessionId>();

  constructor(
    private readonly hooks: {
      emit(...events: AgentViewEvent[]): void;
      /** Advances canonical state without a webview patch — the replay
       * window. Absent: every event patches. */
      emitSilent?(...events: AgentViewEvent[]): void;
    },
    private readonly log: Logger,
    /** Patchbay's id for a sub-agent of the session `root`, by the agent's
     * own id for it — undefined for one the session doesn't hold. */
    private readonly subagentOf: (root: PatchbaySessionId, sessionId: string) => PatchbaySessionId | undefined = () => undefined,
  ) {}

  /** The sub-agents a session's tool calls name, resolved against the
   * session they hang in — a sub-agent's own transcript, its root's. */
  private subagentsOf(patchbaySessionId: PatchbaySessionId): (sessionId: string) => PatchbaySessionId | undefined {
    const root = this.roots.get(patchbaySessionId) ?? patchbaySessionId;
    return (sessionId) => this.subagentOf(root, sessionId);
  }

  /** A session/load's replay window opens: the transcript resets, its diff
   * texts with it, and every event until closeReplay reduces silently. */
  openReplay(patchbaySessionId: PatchbaySessionId): void {
    this.replaying.add(patchbaySessionId);
    this.emitter(patchbaySessionId)({ kind: "transcriptReset", patchbaySessionId });
    this.forget(patchbaySessionId);
  }

  /** The replay has landed. A finished replay is the same quiet point as a
   * turn end: nothing is in flight, so history that stops on a still-open
   * call is stranded — without the sweep, a replayed cancelled turn would
   * spin forever (live cancel and its later replay must render
   * identically). The end of the replay ends the trailing prose run too,
   * its rewriter tail landing before the closing resync ships it. And the
   * trailing turn has no next user message to flush it — the end of the
   * replay is its boundary (sweep first: same live rule, the stranded
   * calls' fate lands before the turnEnd block). Skipped when a turn is
   * genuinely in flight (mid-turn reload): that turn's real turnEnded is
   * still coming, and one honest line beats two — the flag is dropped
   * instead, never leaking past the window. */
  finishReplay(patchbaySessionId: PatchbaySessionId, session: StreamState): void {
    this.sweep(patchbaySessionId, session);
    this.seal(patchbaySessionId, session);
    if (session.turn !== null) session.replayTurnDirty = false;
    else this.flushReplayBoundary(patchbaySessionId, session, this.emitter(patchbaySessionId));
  }

  /** The replay window closes — on failure too. */
  closeReplay(patchbaySessionId: PatchbaySessionId): void {
    this.replaying.delete(patchbaySessionId);
  }

  /** Replay-window channel pick: inside a session's replay window events reduce silently into
   * canonical state — the closing resync delivers them wholesale; everywhere
   * else they patch the webview live. */
  emitter(patchbaySessionId: PatchbaySessionId): (...events: AgentViewEvent[]) => void {
    return this.replaying.has(this.roots.get(patchbaySessionId) ?? patchbaySessionId) && this.hooks.emitSilent !== undefined
      ? this.hooks.emitSilent.bind(this.hooks)
      : this.hooks.emit.bind(this.hooks);
  }

  /** Emits the replay-synthesized turn boundary (nullable timing/stop/usage
   * — see TurnEndBlock) if agent activity is pending, else no-ops. The flag
   * is only ever set inside a replay window, so this can never fire on a
   * live turn. */
  private flushReplayBoundary(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    if (!session.replayTurnDirty) return;
    session.replayTurnDirty = false;
    emit({
      kind: "turnEnded",
      patchbaySessionId,
      blockId: newBlockId("turn"),
      startedAt: null,
      at: null,
      stopReason: null,
      usage: null,
    });
  }

  /** A sub-agent's transcript joins the session it hangs in: its events
   * ride that session's replay window, and go when the session does. Its
   * own turn structure is none — a sub-agent has no turns of patchbay's. */
  adopt(subagent: PatchbaySessionId, root: PatchbaySessionId): void {
    this.roots.set(subagent, root);
  }

  /** One update into the session's transcript — live and replayed alike
   * (same notification shape). */
  apply(patchbaySessionId: PatchbaySessionId, session: StreamState, update: TranscriptFact, peers: Peers): void {
    const emit = this.emitter(patchbaySessionId);

    // Replay boundary tracking: the replay wire carries no turn-resolution
    // events, so turn structure is reconstructed here — agent activity marks
    // the segment dirty, and the next user message (or the end of the replay,
    // in loadSilently) flushes it as a synthesized TurnEndBlock. Only ever
    // set inside the window: live turns get their real turnEnded (runTurn).
    if (
      this.replaying.has(patchbaySessionId) &&
      ((update.kind === "chunk" && update.channel !== "user") || update.kind === "toolCall")
    ) {
      session.replayTurnDirty = true;
    }

    switch (update.kind) {
      case "chunk":
        if (update.channel === "user") this.applyUserChunk(patchbaySessionId, session, update.messageId, update.content, emit);
        else if (update.channel === "agent") this.applyAgentChunk(patchbaySessionId, session, update.messageId, update.content, emit);
        else this.applyThoughtChunk(patchbaySessionId, session, update.messageId, update.content, emit);
        break;
      case "toolCall":
        session.toolCallRewriter ??= createToolCallRewriter();
        for (const read of session.toolCallRewriter.push(update)) this.applyReading(patchbaySessionId, session, read, emit);
        break;
      case "plan":
        this.applyReading(patchbaySessionId, session, update, emit);
        break;
      case "planRemoved":
        emit({ kind: "planRemoved", patchbaySessionId, planId: update.planId });
        break;
      case "cursor":
        this.applyCursor(patchbaySessionId, session, update, emit);
        break;
      case "commands":
        emit({ kind: "commandsAdvertised", patchbaySessionId, commands: update.commands });
        break;
      case "usage":
        // Capability marking (declared+used together, on first sight — no
        // initialize-time claim exists for usage reporting) already happened
        // in pool.ts's notification handler, right where this same
        // usage_update tag was first seen; this only renders it.
        emit({
          kind: "usageReported",
          patchbaySessionId,
          used: update.used,
          size: update.size,
          ...(update.cost !== undefined ? { cost: update.cost } : {}),
          ...(update.plan !== undefined ? { plan: update.plan } : {}),
        });
        break;
      case "compaction":
      case "compactionChunk":
        // Not turn activity on replay: a compaction rides between turns, and
        // a synthesized turn line after it would count nothing.
        this.applyCompaction(patchbaySessionId, session, update, emit);
        break;
      case "notice":
        // Between prose runs, where it arrived — never inside the answer.
        this.seal(patchbaySessionId, session);
        emit({
          kind: "noticeAppended",
          patchbaySessionId,
          blockId: newBlockId("notice"),
          severity: update.severity,
          title: update.title,
          description: update.description ?? null,
        });
        break;
      case "sessionMessage":
      case "sessionMessageChunk":
        this.applySessionMessage(patchbaySessionId, session, update, peers, emit);
        break;
      case "carried":
        // A kind with no surface of its own yet: shown as the agent sent it,
        // between prose runs like any other piece of the conversation.
        this.seal(patchbaySessionId, session);
        emit({
          kind: "carriedAppended",
          patchbaySessionId,
          blockId: newBlockId("carried"),
          updateKind: update.updateKind,
          payload: boundedText(rawText(update.payload)),
        });
        break;
    }
  }

  /** A session message, by the agent's id for it in this transcript: its
   * first word fixes where it sits (the prose run it interrupts ends
   * there); every later one patches it in place. Which way it went is read
   * from who sent it and who it went to, as last said, against this
   * transcript's own session; the other side, by patchbay's id — the other
   * side the agent never named stays unnamed, and a message no side of
   * which is named goes no way. */
  private applySessionMessage(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    update: Extract<TranscriptFact, { kind: "sessionMessage" | "sessionMessageChunk" }>,
    peers: Peers,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    const blockId = sessionMessageBlockId(update.messageId);
    const stash = this.imageStash(patchbaySessionId, "message");
    let sides = session.messages.get(update.messageId);
    if (sides === undefined) {
      this.seal(patchbaySessionId, session);
      session.messages.set(update.messageId, (sides = { sender: null, recipient: null }));
    }
    if (update.kind === "sessionMessageChunk") {
      emit({ kind: "sessionMessageAppended", patchbaySessionId, blockId, part: contentPartOf(update.content, stash) });
      return;
    }
    const { patch } = update;
    if (patch.senderSessionId !== undefined) sides.sender = patch.senderSessionId;
    if (patch.recipientSessionId !== undefined) sides.recipient = patch.recipientSessionId;
    // The transcript is one of the two sides, so one side named is enough:
    // named as the sender, another session sent it here; as the recipient,
    // this one sent it there.
    const direction =
      sides.sender === peers.self || (sides.sender === null && sides.recipient !== null && sides.recipient !== peers.self)
        ? "to"
        : sides.sender !== null || sides.recipient === peers.self
          ? "from"
          : null;
    const other = direction === "to" ? sides.recipient : direction === "from" ? sides.sender : null;
    emit({
      kind: "sessionMessageUpserted",
      patchbaySessionId,
      blockId,
      direction,
      peer: other === null ? null : peers.idOf(other),
      ...(patch.content !== undefined ? { parts: (patch.content ?? []).map((c) => contentPartOf(c, stash)) } : {}),
    });
  }

  /** A compaction, by the agent's id: its first word fixes where it sits
   * (the prose run it interrupts ends there); every later one patches it in
   * place. A summary piece for a compaction never announced opens it. */
  private applyCompaction(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    update: Extract<TranscriptFact, { kind: "compaction" | "compactionChunk" }>,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    if (!session.compactions.has(update.compactionId)) this.seal(patchbaySessionId, session);
    const blockId = compactionBlockId(update.compactionId);
    const stash = this.imageStash(patchbaySessionId, "compaction");
    if (update.kind === "compactionChunk") {
      session.compactions.set(update.compactionId, session.compactions.get(update.compactionId) ?? false);
      emit({ kind: "compactionSummaryAppended", patchbaySessionId, blockId, part: contentPartOf(update.content, stash) });
      return;
    }
    session.compactions.set(update.compactionId, update.status === "in_progress");
    emit({
      kind: "compactionUpserted",
      patchbaySessionId,
      blockId,
      status: update.status,
      ...(update.summary !== undefined ? { summary: (update.summary ?? []).map((c) => contentPartOf(c, stash)) } : {}),
      ...(update.error !== undefined ? { error: update.error } : {}),
    });
  }

  /** A tool call or a plan — as the agent sent it, or as the tool-call
   * rewriter read it. */
  private applyReading(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    read: ToolCallReading,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    if (read.kind === "toolCall") {
      this.applyToolCall(patchbaySessionId, session, read.call, read.announced, emit);
      return;
    }
    // Session-level state, not a transcript event — replaces the plan with
    // its id; it neither appends a block nor interrupts a run.
    emit({ kind: "planUpdated", patchbaySessionId, plan: read.plan });
  }

  /** A user message's chunk. Replay-only by design: a live send appends its
   * own whole user block (runTurn), and some agents echo the in-flight
   * prompt back as a user_message_chunk (observed: slash-command expansion)
   * — consuming that would duplicate it, hence the turn guard. During
   * session/load replay nothing is in flight, so every historical user
   * message lands. */
  private applyUserChunk(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    messageId: string | null,
    content: ContentFact,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    if (session.turn !== null) return;
    // Interruption marker riding the user role (shape-gated: the whole
    // message is exactly the bracketed marker — no human prompt looks
    // like that; observed: claude-agent-acp replay). It is the replay
    // wire's only record that the turn was cancelled, so render the
    // fact, not the artifact: the segment closes as a cancelled turn —
    // the same line a live cancel leaves — and the marker text never
    // becomes a bubble. Outside a replay window there is nothing to
    // add: the live turn's own turnEnded already said cancelled.
    if (content.type === "text" && /^\[Request interrupted by user( for tool use)?\]$/.test(content.text.trim())) {
      this.seal(patchbaySessionId, session);
      if (this.replaying.has(patchbaySessionId)) {
        session.replayTurnDirty = false;
        emit({
          kind: "turnEnded",
          patchbaySessionId,
          blockId: newBlockId("turn"),
          startedAt: null,
          at: null,
          stopReason: "cancelled",
          usage: null,
        });
      }
      return;
    }
    // A replayed user message with agent activity pending = the previous
    // turn just ended structurally — its boundary lands first, so the
    // rollup derivation sees the same shape a live turn left behind.
    this.flushReplayBoundary(patchbaySessionId, session, emit);
    if (content.type === "text" && harnessEnvelopeTag(content.text) !== null) {
      // Harness-injected envelope riding the user role: its own closed,
      // flagged block — never merged into the prose run (an injection
      // between two real messages must not fuse them into one bubble,
      // and the injection itself is not the user's prompt).
      this.seal(patchbaySessionId, session);
      emit({
        kind: "userPartAppended",
        patchbaySessionId,
        blockId: newBlockId("user"),
        part: { kind: "text", text: content.text },
        injected: true,
      });
      return;
    }
    // Every other content kind maps to its user part and joins the SAME
    // prose run — one wire message, one bubble: mentions, images and
    // context render in place instead of severing the prompt into bubble +
    // placeholder + bubble.
    const part = contentPartOf(content, this.imageStash(patchbaySessionId, "replay"));
    // Non-text parts pass their non-empty flat preview, so the
    // whitespace-only guard in runBlockFor can never swallow them.
    const blockId = this.runBlockFor(patchbaySessionId, session, "user", messageId, userPartsText([part]));
    if (blockId === null) return;
    emit({ kind: "userPartAppended", patchbaySessionId, blockId, part });
  }

  private applyAgentChunk(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    messageId: string | null,
    content: ContentFact,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    // Addressed to the model alone: its own part, shown collapsed — never
    // woven into what the agent tells the user.
    if (forModelOnly(content)) {
      this.emitAgentPart(patchbaySessionId, session, content, false, emit);
      return;
    }
    if (content.type === "resource_link") {
      // Renderable, so render it: a markdown link into the prose run —
      // never a placeholder for content the reader can use. Rides through
      // the run's rewriter like any prose delta: a bypass would reorder it
      // ahead of text the rewriter is still withholding.
      this.emitAgentProse(patchbaySessionId, session, messageId, markdownLink(content.name, content.uri), emit);
      return;
    }
    if (content.type !== "text") {
      this.emitAgentPart(patchbaySessionId, session, content, false, emit);
      return;
    }
    this.emitAgentProse(patchbaySessionId, session, messageId, content.text, emit);
  }

  private applyThoughtChunk(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    messageId: string | null,
    content: ContentFact,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    if (content.type !== "text") {
      this.emitAgentPart(patchbaySessionId, session, content, true, emit);
      return;
    }
    const blockId = this.runBlockFor(patchbaySessionId, session, "thought", messageId, content.text);
    if (blockId === null) return;
    emit({ kind: "agentThoughtDelta", patchbaySessionId, blockId, text: content.text });
  }

  /** A tool call, announced or updated. An update says only what changed:
   * what it leaves out stays as it was. One for a call this session never
   * saw announced stands in for the announcement — the spec's default
   * status (pending) for the status it didn't give. */
  private applyToolCall(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    call: ToolCallFact,
    announced: boolean,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    if (announced) this.seal(patchbaySessionId, session); // the agent paused to act
    const status = call.status ?? (session.toolCalls.has(call.toolCallId) ? undefined : "pending");
    session.toolCalls.add(call.toolCallId);
    if (status !== undefined) this.trackOpenToolCall(session, call.toolCallId, status);
    emit({
      kind: "toolCallUpserted",
      patchbaySessionId,
      blockId: call.toolCallId,
      ...(call.title !== undefined ? { title: call.title } : {}),
      ...(call.name !== undefined ? { name: call.name } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(call.kind !== undefined ? { toolKind: call.kind } : {}),
      ...boundedRaw("input", call.rawInput),
      ...boundedRaw("output", call.rawOutput),
      ...(call.locations !== undefined ? { locations: call.locations } : {}),
      ...(call.content !== undefined
        ? { content: this.withOwnTerminals(session, call.toolCallId, toolContentOf(call.content, this.imageStash(patchbaySessionId, "tool"), this.subagentsOf(patchbaySessionId))) }
        : {}),
      ...this.stashToolDiffs(patchbaySessionId, call.toolCallId, call.content),
    });
    if (call.terminal !== undefined) this.applyAgentTerminal(patchbaySessionId, session, call.toolCallId, call.terminal, emit);
  }

  /** A call's content with the terminals the agent ran in it: content sent
   * later replaces what came before, and may leave one out — the words that
   * say a command was cut off — but the command still ran here. */
  private withOwnTerminals(session: StreamState, toolCallId: string, content: ToolContentPart[]): ToolContentPart[] {
    const left = [...session.agentTerminals].flatMap(([terminalId, t]) =>
      t.toolCallId === toolCallId && !content.some((p) => p.kind === "terminal" && p.terminalId === terminalId) ? [{ kind: "terminal" as const, terminalId }] : [],
    );
    return [...content, ...left];
  }

  /** A terminal the agent runs itself, as its tool call's `_meta` reports
   * it: a display-only terminal block the call embeds, filled as the output
   * arrives and settled by the exit. It has no command of its own: the call's
   * title names it, and may still change. */
  private applyAgentTerminal(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    toolCallId: string,
    reading: AgentTerminalReading,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    const blockId = terminalBlockId(reading.terminalId);
    let terminal = session.agentTerminals.get(reading.terminalId);
    if (terminal === undefined) {
      session.agentTerminals.set(reading.terminalId, (terminal = { toolCallId, running: true }));
      emit({ kind: "terminalStarted", patchbaySessionId, blockId, command: null });
    }
    if (reading.output !== undefined && (reading.output.replaces || reading.output.text !== "")) {
      const { text, replaces } = reading.output;
      emit({ kind: "terminalOutputArrived", patchbaySessionId, blockId, text, replaces });
    }
    if (reading.exit !== undefined && terminal.running) {
      terminal.running = false;
      emit({
        kind: "terminalExited",
        patchbaySessionId,
        blockId,
        exitCode: reading.exit.exitCode,
        ...(reading.exit.signal !== null ? { signal: reading.exit.signal } : {}),
      });
    }
  }

  /** The call a permission request asks about, as its card shows it: what
   * the request says of the call over what this session's transcript
   * already holds for it (`known`) — an absent field is unchanged, as in
   * any update. A request carrying a diff stashes it under the call; one
   * without leaves the call's own diff where it was. `proposals` hands the
   * stashed texts on for the diff editor. The title is undefined when
   * neither named one. */
  callView(
    patchbaySessionId: PatchbaySessionId,
    call: ToolCallFact,
    known: ToolCallBlock | undefined,
  ): { title: string | undefined; view: PermissionCallView; proposals: Proposal[] } {
    const stashed = call.content?.some((c) => c.type === "diff") === true ? this.stashToolDiffs(patchbaySessionId, call.toolCallId, call.content) : {};
    const diffs = "diffs" in stashed ? stashed.diffs : (known?.diffs ?? {});
    const proposals = Object.keys(diffs).flatMap((path) => {
      const texts = this.toolCallDiff(patchbaySessionId, call.toolCallId, path);
      return texts === null ? [] : [{ path, ...texts }];
    });
    const raw = boundedRaw("input", call.rawInput);
    return {
      proposals,
      title: call.title ?? (known?.title || undefined),
      view: {
        toolCallId: call.toolCallId,
        toolKind: call.kind ?? known?.toolKind ?? "other",
        locations: call.locations ?? known?.locations ?? [],
        content:
          call.content !== undefined
            ? toolContentOf(call.content, this.imageStash(patchbaySessionId, "permission"), this.subagentsOf(patchbaySessionId))
            : (known?.content ?? []),
        diffs,
        input: "input" in raw ? raw.input : (known?.input ?? null),
      },
    };
  }

  /** Pulls type:"diff" entries out of a tool call's content: texts stashed
   * here, each path's change returned for the event (spread-friendly).
   * Absent content keeps what the call had; present content replaces the
   * collection, per ACP — diffs included, so an update that carries only
   * text (a failed edit's error) leaves the call with no diff to count.
   * A diff counts exactly what the agent reported, and each entry only
   * against its own counterpart: the spec's "original content" doesn't
   * say whole file, agents send either whole files or just the changed
   * regions, and a region measured against anything else — another
   * region, the file on disk — counts lines nobody touched. A missing
   * oldText is the agent saying "nothing before": every line of newText
   * counts as added.
   * Several regions of one file sum, and open as one diff, joined by a
   * marker line both sides share. */
  private stashToolDiffs(
    patchbaySessionId: PatchbaySessionId,
    toolCallId: string,
    content: readonly ToolContentFact[] | undefined,
  ): { diffs: Readonly<Record<string, ChangePreview>> } | Record<string, never> {
    if (content === undefined) return {};
    const changed = new Map<string, { olds: string[]; news: string[]; regions: DiffResult[] }>();
    for (const c of content) {
      if (c.type !== "diff") continue;
      const oldText = c.oldText ?? "";
      let file = changed.get(c.path);
      if (file === undefined) changed.set(c.path, (file = { olds: [], news: [], regions: [] }));
      file.olds.push(oldText);
      file.news.push(c.newText);
      file.regions.push(computeLineDiff(oldText, c.newText));
    }
    const texts = new Map<string, { oldText: string; newText: string }>();
    const diffs: Record<string, ChangePreview> = {};
    for (const [path, { olds, news, regions }] of changed) {
      texts.set(path, { oldText: olds.join(REGION_MARKER), newText: news.join(REGION_MARKER) });
      diffs[path] = changeOf(regions);
    }
    let perSession = this.toolDiffs.get(patchbaySessionId);
    if (perSession === undefined) {
      perSession = new Map();
      this.toolDiffs.set(patchbaySessionId, perSession);
    }
    if (texts.size === 0) perSession.delete(toolCallId);
    else perSession.set(toolCallId, texts);
    return { diffs };
  }

  /** Worklist maintenance for the sweep (tool-call analogue of the asks
   * store's stop) — an open status adds, a terminal one removes. */
  private trackOpenToolCall(session: StreamState, toolCallId: string, status: ToolCallStatus): void {
    if (isToolCallOpen(status)) session.openToolCalls.add(toolCallId);
    else session.openToolCalls.delete(toolCallId);
  }

  /** Nothing is in flight anymore (a turn resolved — any stop reason — or a
   * replay finished) yet these calls never reached a terminal status: they
   * are stranded, and a spinner would be a false claim. Marked once, at the
   * real event, never re-derived from "is a turn active right now" (a later
   * turn in the same session must not resurrect an old turn's stalled
   * call). A trailing tool_call_update still wins — any fresh upsert clears
   * the mark. */
  sweep(patchbaySessionId: PatchbaySessionId, session: StreamState): void {
    const emit = this.emitter(patchbaySessionId);
    // A call the tool-call rewriter still holds never ended: it lands as the
    // agent sent it, and the loop below marks it stranded with the rest.
    for (const read of session.toolCallRewriter?.release() ?? []) this.applyReading(patchbaySessionId, session, read, emit);
    // An agent's own terminal still running when nothing runs is no longer
    // live; how it ended was never said.
    for (const [terminalId, terminal] of session.agentTerminals) {
      if (!terminal.running) continue;
      terminal.running = false;
      emit({ kind: "terminalExited", patchbaySessionId, blockId: terminalBlockId(terminalId), exitCode: null });
    }
    // A compaction still said to be running, with nothing running: no
    // spinner — how it ended was never said.
    for (const [compactionId, running] of session.compactions) {
      if (!running) continue;
      session.compactions.set(compactionId, false);
      emit({ kind: "compactionInterrupted", patchbaySessionId, blockId: compactionBlockId(compactionId) });
    }
    if (session.openToolCalls.size === 0) return;
    const ids = [...session.openToolCalls];
    session.openToolCalls.clear();
    for (const blockId of ids) {
      emit({ kind: "toolCallInterrupted", patchbaySessionId, blockId });
    }
  }

  /** The stashed texts for one openToolCallDiff action — null when unknown
   * (stale id after a close; the action is simply a no-op then). */
  toolCallDiff(patchbaySessionId: PatchbaySessionId, toolCallId: string, path: string): { oldText: string; newText: string } | null {
    return this.toolDiffs.get(patchbaySessionId)?.get(toolCallId)?.get(path) ?? null;
  }

  /** A non-text chunk of an agent's message or thought: its own block
   * between prose runs (it seals the run it interrupts), through the one
   * content mapping every chat surface shares — never a placeholder for
   * content the chat can show. */
  private emitAgentPart(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    content: ContentFact,
    thought: boolean,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    this.seal(patchbaySessionId, session);
    emit({
      kind: "agentPartAppended",
      patchbaySessionId,
      blockId: newBlockId("part"),
      part: contentPartOf(content, this.imageStash(patchbaySessionId, "agent")),
      thought,
    });
  }

  /** Images arriving in content are copied to the attachments stash for
   * preview, fire-and-forget; a failed write only costs the preview. The
   * stash is one folder every window and every reload shares, so a stashed
   * image's name is random — a counter restarting at 1 would name another
   * window's image again. */
  private imageStash(patchbaySessionId: PatchbaySessionId, source: string): ImageStash {
    return {
      id: () => `${source}-${randomUUID()}`,
      onError: (err) => this.log.info(`session ${patchbaySessionId}: ${source} image stash failed — ${agentErrorText(err)}`),
    };
  }

  /** The one prose-run gate: every chunk arm asks it where its text lands.
   * Returns the block id to append to, or null for a whitespace-only chunk
   * with no run to continue — dropped, deliberately without touching the
   * open run (a no-op chunk never severs neighboring prose, and never OPENS
   * a run either: replayed thinking arrives as empty chunks — a blank
   * Thought accordion otherwise; an already-open run still takes it,
   * mid-stream spacing is real content).
   *
   * A chunk continues the open run iff the channel matches and message
   * identity continues (ACP ContentChunk.messageId: chunks of one message
   * share it, a change means a new message — wire-verified 2026-07-12).
   * Two non-null ids decide alone: equal continues, different splits — a
   * fused boundary corrupts markdown (message N ending ``` glued to message
   * N+1's heading un-closes the fence). With an id missing on either side
   * the channels honestly differ:
   * - user: never continues. Every user chunk that reaches its arm is a
   *   whole message — live sends render via runTurn, live echoes die at
   *   the turn guard, and id-less replay is whole-message-per-chunk
   *   (auggie, wire-verified: merging fused adjacent cancelled prompts).
   * - text/thought: always continues. An id-less agent wire carries no
   *   boundary at all, and both of its realities demand merging: live
   *   chunks are stream deltas of the in-flight turn, and an id-less
   *   replay may lawfully be the recorded chunk log played back (our own
   *   fake agent does exactly that) — splitting on a guess shreds prose
   *   mid-fence, strictly worse than fusing. The cost is honest and open:
   *   an id-less agent's real message boundaries stay invisible until a
   *   wire capture proves its replay granularity (auggie's agent-chunk
   *   side is uncaptured). */
  private runBlockFor(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    channel: RunChannel,
    messageId: string | null,
    text: string,
  ): string | null {
    const run = session.openRun;
    if (run !== null && run.channel === channel) {
      const continues =
        run.messageId !== null && messageId !== null
          ? run.messageId === messageId
          : channel !== "user";
      if (continues) {
        // an id arriving mid-run pins the run to it (id-less opener, ids
        // later) so the NEXT id change still splits
        if (messageId !== null) run.messageId = messageId;
        noteMessageBlock(session, channel, messageId, run.blockId);
        return run.blockId;
      }
    }
    if (text.trim() === "") return null;
    this.seal(patchbaySessionId, session);
    session.openRun = { channel, blockId: newBlockId(channel), messageId };
    noteMessageBlock(session, channel, messageId, session.openRun.blockId);
    return session.openRun.blockId;
  }

  /** A cursor, by the agent's id for it. Placed when first announced, on
   * the block of the entity its anchor names — before or after it — and
   * never moved after; one whose anchor patchbay can't read, or whose
   * entity this transcript doesn't hold, is never placed by a guess. Later
   * updates change only whether the agent forks there. */
  private applyCursor(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    update: Extract<TranscriptFact, { kind: "cursor" }>,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    let held = session.cursors.get(update.cursorId);
    if (held === undefined) {
      const placed = update.anchor === undefined || update.anchor === "unknown" ? null : this.anchorBlock(session, update.anchor);
      if (placed === null && update.anchor !== "unknown") {
        this.log.info(`session ${patchbaySessionId}: cursor ${update.cursorId} names nothing this transcript holds — not offered`);
      }
      session.cursors.set(update.cursorId, (held = { placed, fork: false }));
    }
    if (update.fork !== undefined) held.fork = update.fork;
    this.emitCursor(patchbaySessionId, update.cursorId, held, emit);
  }

  /** The agent refused a fork at this cursor: it is no longer offered. */
  cursorRefused(patchbaySessionId: PatchbaySessionId, session: StreamState, cursorId: string): void {
    const held = session.cursors.get(cursorId);
    if (held === undefined) return;
    held.fork = false;
    this.emitCursor(patchbaySessionId, cursorId, held, this.emitter(patchbaySessionId));
  }

  /** Whether the agent forks at this cursor of the transcript, as last said. */
  forksAt(session: StreamState, cursorId: string): boolean {
    return session.cursors.get(cursorId)?.fork === true;
  }

  /** The cursors the agent announced on this attachment that patchbay
   * placed — what a fork reads its cut from. */
  placedCursors(session: StreamState): CursorView[] {
    return [...session.cursors].flatMap(([cursorId, held]) => (held.placed === null ? [] : [{ cursorId, ...held.placed, fork: held.fork }]));
  }

  private emitCursor(
    patchbaySessionId: PatchbaySessionId,
    cursorId: string,
    held: { placed: { blockId: string; position: "before" | "after" } | null; fork: boolean },
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    if (held.placed === null) return;
    emit({ kind: "cursorUpdated", patchbaySessionId, cursor: { cursorId, ...held.placed, fork: held.fork } });
  }

  /** The block an anchor names, and on which side of it the cursor is —
   * null for an entity this transcript doesn't hold. A message spans its
   * blocks: before it is before its first, after it after its last. */
  private anchorBlock(session: StreamState, anchor: CursorAnchorFact): { blockId: string; position: "before" | "after" } | null {
    const { position } = anchor;
    switch (anchor.entity) {
      case "user_message":
      case "agent_message":
      case "agent_thought": {
        const blocks = session.messageBlocks.get(`${anchor.entity}:${anchor.id}`);
        return blocks === undefined ? null : { blockId: position === "before" ? blocks.first : blocks.last, position };
      }
      case "tool_call":
        return session.toolCalls.has(anchor.id) ? { blockId: anchor.id, position } : null;
      case "compaction":
        return session.compactions.has(anchor.id) ? { blockId: compactionBlockId(anchor.id), position } : null;
      case "session_message":
        return session.messages.has(anchor.id) ? { blockId: sessionMessageBlockId(anchor.id), position } : null;
    }
  }

  /** The close-side twin of runBlockFor — the ONE place an open prose run
   * ends. A run's rewriter may be withholding a tail mid-shape; it lands
   * here (raw, honestly) before the run closes, so no close path can make
   * wire text vanish. Every path that ends a run comes through here, except
   * the pre-replay reset (the sessions store's reapplyRoots puts a fresh
   * attachment in place), where the transcript is about to be rebuilt
   * wholesale and the replay re-delivers the same text. */
  seal(patchbaySessionId: PatchbaySessionId, session: StreamState): void {
    const run = session.openRun;
    session.openRun = null;
    if (run === null) return;
    const tail = run.rewriter?.flush() ?? "";
    if (tail === "") return;
    // rewriter rides only agent-text runs (the one arm that attaches it)
    this.emitter(patchbaySessionId)({
      kind: "agentTextDelta",
      patchbaySessionId,
      blockId: run.blockId,
      text: tail,
    });
  }

  /** Agent prose delta → its run's block, through the run's wire-extension
   * rewriter (attached lazily on first prose; extensions/index.ts). May
   * emit nothing when the rewriter withholds the whole delta mid-shape —
   * sealRun flushes the tail wherever the run ends. */
  private emitAgentProse(
    patchbaySessionId: PatchbaySessionId,
    session: StreamState,
    messageId: string | null,
    raw: string,
    emit: (...events: AgentViewEvent[]) => void,
  ): void {
    const blockId = this.runBlockFor(patchbaySessionId, session, "text", messageId, raw);
    if (blockId === null) return;
    const run = session.openRun!; // runBlockFor just returned this run's id
    run.rewriter ??= createProseRewriter();
    const text = run.rewriter.push(raw);
    if (text !== "") emit({ kind: "agentTextDelta", patchbaySessionId, blockId, text });
  }

  /** The session left, or its transcript reset: the diff texts behind its
   * tool cards go. A replay re-sends every tool call's content, and
   * stashToolDiffs re-stashes it. */
  forget(patchbaySessionId: PatchbaySessionId): void {
    this.toolDiffs.delete(patchbaySessionId);
    for (const [subagent, root] of this.roots) {
      if (root !== patchbaySessionId) continue;
      this.toolDiffs.delete(subagent);
      this.roots.delete(subagent);
    }
  }

  /** "Disconnect & erase all data": every session's diff texts. */
  reset(): void {
    this.toolDiffs.clear();
    this.roots.clear();
  }
}

/** A tool call's rawInput/rawOutput can be arbitrarily large (a full file
 * read, a long command's stdout) — bounded like any agent-sized text.
 * Absent stays absent: the spread-friendly shape keeps `undefined` out of
 * the event entirely so the reducer's "absent = keep existing" merge rule
 * holds. */
function boundedRaw(
  key: "input" | "output",
  raw: unknown,
): { input: string } | { output: string } | Record<string, never> {
  if (raw === undefined) return {};
  return { [key]: boundedText(rawText(raw)) } as { input: string } | { output: string };
}

/** A wire payload as readable text: a string as it is, anything else
 * pretty-printed. */
function rawText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

/** A link into markdown prose: brackets in its name escaped, and a target
 * markdown would cut short (spaces, parentheses) in angle brackets. */
function markdownLink(name: string, uri: string): string {
  const label = name.replace(/[[\]\\]/g, "\\$&");
  return /[\s()<>]/.test(uri) ? `[${label}](<${uri.replace(/[<>]/g, encodeURIComponent)}>)` : `[${label}](${uri})`;
}
