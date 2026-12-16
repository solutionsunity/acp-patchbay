// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The transcript view-model — the ONE derivation between reducer state and
// chat components, and the one place stream/end semantics live. Components
// consume the result and stay dumb.
//
// Vocabulary contract: a block is `live` while it is the one receiving
// deltas — the caret, the thought auto-collapse, and Streamdown's animation
// all key off `liveBlockId`, under that one name. ("streaming"/"active"/
// "isAnimating" drift was how the RTL regression hid.)
//
// One forward pass over the flat block timeline (the ordering
// principle): grouping and per-turn rollups are
// render arrangements derived here, never separate traversals with separate
// boundary rules.
import {
  terminalBlockId,
  type AgentViewState,
  type ChatBlock,
  type ContentPart,
  type DiffStat,
  type PreferencesView,
  type SessionMessageBlock,
  type SubagentView,
  type ToolCallBlock,
  type ToolCallKind,
  type UserBlock,
} from "../../../shared/protocol";
import { joinsRuns, toolCallDisplay, type ToolDisplayPreference } from "../../../shared/tool-display";
import type { PatchbaySessionId } from "../../../shared/ids";
import { callState, itemLook } from "./step-state";

/** One delegation to a sub-agent, where it was handed over: what went there
 * and what came back. The wire links neither, so a reply goes by who sent it
 * and when: to that sub-agent's latest card. Only the latest is `current` —
 * a sub-agent's state is its state now, not an earlier delegation's. */
export interface SubagentCardItem {
  kind: "subagentCard";
  id: string;
  subagent: SubagentView;
  messages: SessionMessageBlock[];
  current: boolean;
}

export type TranscriptItem =
  | { kind: "single"; block: ChatBlock }
  | { kind: "toolRun"; id: string; calls: readonly ToolCallBlock[] }
  | SubagentCardItem;

/** An item's identity: its row's key, and what a reading position names. */
export function itemId(item: TranscriptItem): string {
  return item.kind === "single" ? item.block.id : item.id;
}

/** A run is named by its first call, so it keeps its name as calls join it. */
const runId = (first: ToolCallBlock) => `run-${first.id}`;

/** The row a reading position names now: calls fold into a run, and one run
 * into another, as a turn goes on. Null when nothing holds it. */
export function rowHolding(items: readonly TranscriptItem[], id: string): string | null {
  const row = items.find((item) => itemId(item) === id || (item.kind === "toolRun" && item.calls.some((call) => call.id === id || runId(call) === id)));
  return row === undefined ? null : itemId(row);
}

/** Where an item sits on its turn's line: whether the line runs on from it
 * to the step before, and to the step after. */
export interface LinePlace {
  up: boolean;
  down: boolean;
}

export interface TurnRollup {
  /** Total tool_call blocks in the turn — raw event count. */
  toolCalls: number;
  /** Distinct file paths across edit/delete/move calls, deduped — editing
   * one file three times is 1 file, not 3. */
  filesTouched: number;
  /** Tool calls per ACP kind, for the expanded breakdown. */
  byKind: Partial<Record<ToolCallKind, number>>;
}

/** Whole-session totals (the composer's stats strip, the read-out strip's
 * chips) — accumulated in the same forward pass as the per-turn rollups,
 * never a second traversal. */
export interface SessionTotals {
  /** The human's prompts in the transcript, in order — what the wire
   * replayed or streamed; an externally-continued session honestly shows
   * only what came back. A harness-injected envelope is no prompt. */
  prompts: readonly UserBlock[];
  /** Total tool_call blocks across the session. */
  toolCalls: number;
  /** Distinct file paths across edit/delete/move calls, deduped across the
   * whole session (the same file edited in three turns appears once), in
   * first-touch order — the read-out strip's files panel renders this list. */
  files: readonly string[];
}

export interface TranscriptView {
  items: readonly TranscriptItem[];
  /** Each item beside its turn's line — the line joins the turn's steps,
   * first to last. A prompt and a turn's end have no place: they stand off
   * it, and it never crosses them. */
  line: ReadonlyMap<string, LinePlace>;
  /** Per-turn rollup, keyed by the turnEnd block that closes the turn. */
  rollups: ReadonlyMap<string, TurnRollup>;
  /** The trailing open segment's rollup — the same accumulator the next
   * turnEnd would snapshot, exposed so the live ticker can show counts as
   * they happen. Meaningful only while a turn is in flight; one derivation,
   * never a second traversal. */
  liveRollup: TurnRollup;
  /** Whole-session counters — live blocks tick these as they land. */
  totals: SessionTotals;
  /** The one live block (last block, text/thought, turn in flight) — null
   * when nothing is receiving deltas. */
  liveBlockId: string | null;
  /** The step the turn is at: its last item, while it is in flight — null
   * once it ended. A permission request is about a call before it, and no
   * step past it. */
  latestItemId: string | null;
}

/** The no-transcript view — one shared instance so an empty session never
 * re-derives (and consumers can rely on reference equality). */
export const EMPTY_TRANSCRIPT: TranscriptView = {
  items: [],
  line: new Map(),
  rollups: new Map(),
  liveRollup: { toolCalls: 0, filesTouched: 0, byKind: {} },
  totals: { prompts: [], toolCalls: 0, files: [] },
  liveBlockId: null,
  latestItemId: null,
};

/** One file a tool call touched, as its details list it: every line the
 * agent reported in it (first = where opening lands), and the lines the
 * call's diff adds and removes when it carried one. One row per file — its
 * locations and its diff are the same file, never two rows. */
export interface ToolFileRow {
  path: string;
  lines: readonly number[];
  diff: DiffStat | null;
}

/** Rows in first-mention order: reported locations first, then files known
 * only from diff content. */
export function toolFileRows(block: Pick<ToolCallBlock, "locations" | "diffs">): ToolFileRow[] {
  const rows = new Map<string, { path: string; lines: number[]; diff: DiffStat | null }>();
  const row = (path: string) => {
    let r = rows.get(path);
    if (r === undefined) rows.set(path, (r = { path, lines: [], diff: null }));
    return r;
  };
  for (const { path, line } of block.locations) {
    const r = row(path);
    if (line !== null && !r.lines.includes(line)) r.lines.push(line);
  }
  for (const [path, diff] of Object.entries(block.diffs)) row(path).diff = diff;
  return [...rows.values()];
}

/** A call's diffs summed across its files — the card header's ±. Null when
 * the call carried no diff. */
export function diffTotal(rows: readonly ToolFileRow[]): DiffStat | null {
  const diffs = rows.flatMap((r) => (r.diff === null ? [] : [r.diff]));
  if (diffs.length === 0) return null;
  return diffs.reduce((a, d) => ({ additions: a.additions + d.additions, deletions: a.deletions + d.deletions }));
}

/** Block ids of the terminals some tool call embeds in its content. */
function embeddedTerminalIds(blocks: readonly ChatBlock[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const b of blocks) {
    if (b.kind !== "toolCall") continue;
    for (const part of b.content) if (part.kind === "terminal") ids.add(terminalBlockId(part.terminalId));
  }
  return ids;
}

/** "Several" starts at 3 — two cards aren't the wall the grouping exists to
 * prevent, and hiding a pair costs more clicks than it saves reading.
 * Deliberate threshold, not a tunable. */
export const TOOL_RUN_MIN = 3;

/** How many of its last calls a run keeps in view while the turn is at it:
 * what just happened, and whether it worked. */
const RUN_TAIL = 3;

const FILE_TOUCHING: ReadonlySet<ToolCallKind> = new Set(["edit", "delete", "move"]);

/** Whether the session's turn is live — on the wire, started and not yet
 * ended: the only time a block can be receiving deltas. A turn still
 * waiting for its session to attach is underway, not live — what lands
 * meanwhile is the replay, history. */
export function turnLive(state: Pick<AgentViewState, "activeTurn">, patchbaySessionId: PatchbaySessionId): boolean {
  return state.activeTurn[patchbaySessionId] !== undefined;
}

/** `prefs` routes each call's kind to its display: a call whose step ends
 * grouping stands alone and ends the run before it. `ownSubagent` finds the
 * sub-agents this transcript's session started. `kept` are the calls the
 * user opened where they stand: none folds away while it is read. */
export function deriveTranscript(
  blocks: readonly ChatBlock[],
  live: boolean,
  prefs: Pick<PreferencesView, ToolDisplayPreference>,
  ownSubagent: (id: PatchbaySessionId) => SubagentView | undefined = () => undefined,
  kept: ReadonlySet<string> = new Set(),
): TranscriptView {
  const items: TranscriptItem[] = [];
  const rollups = new Map<string, TurnRollup>();

  // the turn's line: it runs between two steps, past what stands between
  // them without being one
  const line = new Map<string, LinePlace>();
  let step: LinePlace | null = null;
  let passed: LinePlace[] = [];
  const push = (item: TranscriptItem) => {
    items.push(item);
    if (item.kind === "single" && (item.block.kind === "user" || item.block.kind === "turnEnd")) {
      step = null;
      passed = [];
      return;
    }
    const place: LinePlace = { up: false, down: false };
    line.set(itemId(item), place);
    if (itemLook(item) === null) {
      passed.push(place);
      return;
    }
    if (step !== null) {
      step.down = place.up = true;
      for (const p of passed) p.up = p.down = true;
    }
    step = place;
    passed = [];
  };

  // current run of back-to-back tool calls (render arrangement), and the
  // permission requests about its last one. While the turn is at the run, its
  // last calls and those still running stand in their places; what ended
  // around them folds, each gap on its own. Gone by, it folds whole.
  let run: ToolCallBlock[] = [];
  let asks: ChatBlock[] = [];
  const flushRun = (current: boolean) => {
    let gap: ToolCallBlock[] = [];
    const flushGap = () => {
      if (gap.length >= TOOL_RUN_MIN) push({ kind: "toolRun", id: runId(gap[0]!), calls: gap });
      else for (const block of gap) push({ kind: "single", block });
      gap = [];
    };
    run.forEach((block, i) => {
      const stands = kept.has(block.id) || (current && (i >= run.length - RUN_TAIL || callState(block).look === "running"));
      if (!stands) return void gap.push(block);
      flushGap();
      push({ kind: "single", block });
    });
    flushGap();
    for (const block of asks) push({ kind: "single", block });
    run = [];
    asks = [];
  };

  // current turn segment (rollup source) — a turn spans from the previous
  // boundary (user prompt or an earlier turnEnd) to its turnEnd block
  let toolCalls = 0;
  let byKind: Partial<Record<ToolCallKind, number>> = {};
  let files = new Set<string>();
  const resetTurn = () => {
    toolCalls = 0;
    byKind = {};
    files = new Set();
  };

  // whole-session counters — never reset at turn boundaries
  const prompts: UserBlock[] = [];
  let totalCalls = 0;
  const allFiles = new Set<string>();

  // Terminals a tool call runs in render beneath that call (ACP: the
  // client displays an embedded terminal's output), so they leave the
  // stream — and never split a run of tool calls either.
  const embedded = embeddedTerminalIds(blocks);

  // each sub-agent's latest card (render arrangement)
  const cards = new Map<PatchbaySessionId, SubagentCardItem>();

  for (const block of blocks) {
    if (block.kind === "terminal" && embedded.has(block.id)) continue;
    if (block.kind === "sessionMessage") {
      const subagent = block.peer === null ? undefined : ownSubagent(block.peer);
      if (subagent !== undefined) {
        const latest = cards.get(subagent.id);
        // A reply lands in its card, up the transcript — nothing here for a
        // run of tool calls to end at.
        if (latest !== undefined && block.direction !== "to") {
          latest.messages.push(block);
          continue;
        }
        if (latest !== undefined) latest.current = false;
        const card: SubagentCardItem = { kind: "subagentCard", id: `card-${block.id}`, subagent, messages: [block], current: true };
        cards.set(subagent.id, card);
        flushRun(false);
        push(card);
        continue;
      }
    }
    if (block.kind === "toolCall") {
      toolCalls++;
      totalCalls++;
      byKind[block.toolKind] = (byKind[block.toolKind] ?? 0) + 1;
      if (FILE_TOUCHING.has(block.toolKind)) {
        for (const { path } of block.locations) {
          files.add(path);
          allFiles.add(path);
        }
      }
      if (joinsRuns(toolCallDisplay(block.toolKind, prefs))) {
        if (asks.length > 0) flushRun(false);
        run.push(block);
        continue;
      }
    }
    if (block.kind === "permission" && run.length > 0) {
      asks.push(block);
      continue;
    }
    flushRun(false);
    push({ kind: "single", block });
    if (block.kind === "diff") {
      // the fs/write gate's own card: an agent file write even when no
      // tool_call named the path — counted only once actually written
      if (block.resolution?.status === "decided" && block.resolution.choice.accepted) {
        files.add(block.file);
        allFiles.add(block.file);
      }
    }
    if (block.kind === "user") {
      // A harness-injected envelope started a real turn (the agent answered
      // it), so it still resets the segment — but it isn't a human prompt.
      if (block.injected !== true) prompts.push(block);
      resetTurn();
    }
    if (block.kind === "turnEnd") {
      rollups.set(block.id, { toolCalls, filesTouched: files.size, byKind });
      resetTurn();
    }
  }
  flushRun(live);

  const last = blocks[blocks.length - 1];
  const liveBlockId =
    live && last !== undefined && (last.kind === "text" || last.kind === "thought") ? last.id : null;
  const latest = [...items].reverse().find((item) => !(item.kind === "single" && item.block.kind === "permission"));

  return {
    items,
    line,
    rollups,
    liveRollup: { toolCalls, filesTouched: files.size, byKind },
    totals: { prompts, toolCalls: totalCalls, files: [...allFiles] },
    liveBlockId,
    latestItemId: live && latest !== undefined ? itemId(latest) : null,
  };
}

/** A line of markdown where one row shows it, and renders none: the heading,
 * list or quote marker it starts with and bold markers dropped. */
const LINE_MARKER = /^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/;
const unbolded = (line: string) => line.replace(/\*\*|__/g, "").trim();

/** The most of a line any one row shows. */
const LINE_MAX = 500;

/** A streaming thought's newest line, as its collapsed header shows it: the
 * last line with text in it. Reads only its last LINE_MAX characters, so a
 * thought that never breaks a line isn't copied whole on every delta. */
export function thoughtTail(text: string): string {
  let end = text.length;
  while (end > 0 && /\s/.test(text[end - 1]!)) end--;
  const lineStart = text.lastIndexOf("\n", end - 1) + 1;
  const start = Math.max(lineStart, end - LINE_MAX);
  const line = text.slice(start, end);
  return unbolded(start === lineStart ? line.replace(LINE_MARKER, "") : line);
}

/** A message's first line, as its closed row shows it — of what was said to
 * be read, not what was meant for the model; empty when it opens on no words. */
export function firstLine(parts: readonly ContentPart[]): string {
  for (const part of parts) {
    const line = part.kind === "text" && part.forModel !== true ? /\S[^\n]*/.exec(part.text)?.[0] : undefined;
    if (line !== undefined) return unbolded(line.slice(0, LINE_MAX).replace(LINE_MARKER, ""));
  }
  return "";
}

/** "1m 29s" (or "12s", "1h 02m") — duration between two ISO timestamps. */
export function formatDuration(startedAt: string, endedAt: string): string {
  const ms = Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
