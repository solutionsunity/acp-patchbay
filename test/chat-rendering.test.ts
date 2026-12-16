// Chat rendering gate, reducer/view-model side: the transcript view-model
// (grouping, per-turn rollups, the live-block contract), permission-denied
// distinct from failed, and the coalescer's field-merge rule.
import { describe, expect, it } from "vitest";
import { assertKind } from "./support/assert-kind";
import {
  deriveTranscript,
  formatDuration,
  itemId,
  rowHolding,
  TOOL_RUN_MIN,
  diffTotal,
  firstLine,
  thoughtTail,
  toolFileRows,
  turnLive,
} from "../src/webview/agent-view/chat/view-model";
import {
  DEFAULT_PREFERENCES,
  coalesceAgentViewEvent,
  initialAgentViewState,
  reduceAgentView,
  unrenderedLabel,
  userPartsText,
  type AgentViewEvent,
  type ChatBlock,
  type SessionMessageBlock,
  type SubagentView,
  type ToolCallBlock,
} from "../src/shared/protocol";
import type { PatchbayAgentId, PatchbayAskId, PatchbaySessionId } from "../src/shared/ids";

const S = "sess" as PatchbaySessionId;

function tool(id: string, over: Partial<ToolCallBlock> = {}): ToolCallBlock {
  return {
    kind: "toolCall",
    id,
    title: id,
    status: "completed",
    toolKind: "other",
    input: null,
    output: null,
    locations: [],
    content: [],
    diffs: {},
    denied: false,
    interrupted: false,
    ...over,
  };
}

function text(id: string): ChatBlock {
  return { kind: "text", id, text: "prose" };
}

describe("deriveTranscript: a sub-agent's card", () => {
  const A = "sess/a" as PatchbaySessionId;
  const B = "sess/b" as PatchbaySessionId;
  const subagent = (id: PatchbaySessionId): SubagentView => ({
    id,
    parentId: S,
    title: id,
    description: null,
    conversationTitle: null,
    state: null,
    lastKnown: null,
    cancel: false,
    cwd: null,
    additionalDirectories: null,
    config: [],
  });
  const own = new Map([A, B].map((id) => [id, subagent(id)]));
  const message = (id: string, direction: SessionMessageBlock["direction"], peer: PatchbaySessionId | null): SessionMessageBlock => ({
    kind: "sessionMessage",
    id,
    direction,
    peer,
    parts: [],
  });
  const read = (blocks: ChatBlock[]) =>
    deriveTranscript(blocks, false, DEFAULT_PREFERENCES, (id) => own.get(id)).items.map((item) => {
      if (item.kind === "single") return item.block.id;
      if (item.kind === "toolRun") return `run:${item.calls.length}`;
      return `${item.current ? "card" : "old"}:${item.subagent.id}:${item.messages.map((m) => m.id).join("+")}`;
    });

  it("a delegation is one card where it was handed over, its reply inside", () => {
    expect(read([message("to", "to", A), text("said"), message("back", "from", A), text("after")])).toEqual(["card:sess/a:to+back", "said", "after"]);
  });

  it("with several at work, a reply goes to its own sub-agent's card", () => {
    expect(read([message("toA", "to", A), message("toB", "to", B), message("backB", "from", B), message("backA", "from", A)])).toEqual([
      "card:sess/a:toA+backA",
      "card:sess/b:toB+backB",
    ]);
  });

  it("a resume opens a new card: later replies go there, the older one is no longer current", () => {
    expect(read([message("first", "to", A), message("back", "from", A), text("said"), message("again", "to", A), message("back2", "from", A)])).toEqual([
      "old:sess/a:first+back",
      "said",
      "card:sess/a:again+back2",
    ]);
  });

  it("a sub-agent heard from before anything was sent to it still gets its card", () => {
    expect(read([message("back", "from", A)])).toEqual(["card:sess/a:back"]);
  });

  it("a message with anyone but this transcript's own sub-agent stays where it arrived", () => {
    const parent = "sess" as PatchbaySessionId;
    expect(read([message("task", "from", parent), message("reply", "to", parent), message("nameless", "to", null), message("unsaid", null, null)])).toEqual([
      "task",
      "reply",
      "nameless",
      "unsaid",
    ]);
  });

  it("a reply landing in its card doesn't split a run of tool calls; a new delegation does", () => {
    expect(read([message("to", "to", A), tool("t1"), tool("t2"), message("back", "from", A), tool("t3")])).toEqual(["card:sess/a:to+back", "run:3"]);
    expect(read([tool("t1"), tool("t2"), message("to", "to", A), tool("t3")])).toEqual(["t1", "t2", "card:sess/a:to", "t3"]);
  });
});

describe("deriveTranscript: grouping (sequential tool-call runs)", () => {
  it("collapses runs of >= TOOL_RUN_MIN consecutive tool calls, preserving order", () => {
    const blocks = [text("a"), tool("t1"), tool("t2"), tool("t3"), text("b")];
    const { items } = deriveTranscript(blocks, false, DEFAULT_PREFERENCES);
    expect(items.map((i) => i.kind)).toEqual(["single", "toolRun", "single"]);
    const run = assertKind(items[1], "toolRun");
    expect(run.calls.map((c) => c.id)).toEqual(["t1", "t2", "t3"]);
    expect(TOOL_RUN_MIN).toBe(3);
  });

  it("leaves short runs as individual cards", () => {
    const { items } = deriveTranscript([tool("t1"), tool("t2"), text("a")], false, DEFAULT_PREFERENCES);
    expect(items.map((i) => i.kind)).toEqual(["single", "single", "single"]);
  });

  it("any intervening block splits a run — order is never re-bucketed", () => {
    const { items } = deriveTranscript(
      [tool("t1"), tool("t2"), text("a"), tool("t3"), tool("t4"), tool("t5")],
      false,
      DEFAULT_PREFERENCES,
    );
    expect(items.map((i) => i.kind)).toEqual(["single", "single", "single", "toolRun"]);
  });

  describe("the run a live turn is at", () => {
    const calls = (n: number, open: readonly number[] = []) =>
      Array.from({ length: n }, (_, i) => tool(`t${i + 1}`, open.includes(i + 1) ? { status: "in_progress" } : {}));
    const ask = { kind: "permission", id: "ask", resolution: null } as ChatBlock;
    const read = (blocks: ChatBlock[], live = true, kept: readonly string[] = []) =>
      deriveTranscript(blocks, live, DEFAULT_PREFERENCES, undefined, new Set(kept)).items.map((i) =>
        i.kind === "toolRun" ? `${i.calls[0]!.id}…${i.calls.at(-1)!.id}` : itemId(i),
      );

    it("keeps its last three calls in view, and folds what ended before them", () => {
      expect(read(calls(3))).toEqual(["t1", "t2", "t3"]);
      expect(read(calls(6))).toEqual(["t1…t3", "t4", "t5", "t6"]);
      expect(read(calls(7))).toEqual(["t1…t4", "t5", "t6", "t7"]);
    });

    it("shows the calls of a gap too short to fold", () => {
      expect(read(calls(5))).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    });

    it("shows a call still running in its place, however far back", () => {
      expect(read(calls(10, [2, 10]))).toEqual(["t1", "t2", "t3…t7", "t8", "t9", "t10"]);
      expect(read(calls(12, [4]))).toEqual(["t1…t3", "t4", "t5…t9", "t10", "t11", "t12"]);
    });

    it("a call blocked by permission is over, whatever status it was left in", () => {
      const blocks = calls(6);
      blocks[1] = tool("t2", { status: "pending", denied: true });
      expect(read(blocks)).toEqual(["t1…t3", "t4", "t5", "t6"]);
    });

    it("folds whole once anything follows it, or the turn ends", () => {
      expect(read([...calls(6, [2]), text("a")])).toEqual(["t1…t6", "a"]);
      expect(read(calls(6), false)).toEqual(["t1…t6"]);
    });

    it("a request about its last call is no step past it; the next call is", () => {
      expect(read([...calls(6, [6]), ask])).toEqual(["t1…t3", "t4", "t5", "t6", "ask"]);
      expect(read([...calls(6), ask, tool("n1")])).toEqual(["t1…t6", "ask", "n1"]);
    });

    it("a call the user opened stays where it is, in a run gone by too", () => {
      expect(read(calls(9), true, ["t4"])).toEqual(["t1…t3", "t4", "t5", "t6", "t7", "t8", "t9"]);
      expect(read([...calls(9), text("a")], true, ["t4"])).toEqual(["t1…t3", "t4", "t5…t9", "a"]);
    });

    it("a fold keeps its name as it grows, and as the run folds whole", () => {
      const first = (n: number, live: boolean) => itemId(deriveTranscript(calls(n), live, DEFAULT_PREFERENCES).items[0]!);
      expect([first(6, true), first(9, true), first(9, false)]).toEqual(["run-t1", "run-t1", "run-t1"]);
    });

    it("a row gone into a fold is found there", () => {
      const { items } = deriveTranscript(calls(9), false, DEFAULT_PREFERENCES);
      expect([rowHolding(items, "t5"), rowHolding(items, "run-t3"), rowHolding(items, "run-t1"), rowHolding(items, "gone")]).toEqual(["run-t1", "run-t1", "run-t1", null]);
    });
  });

  it("a command routed past grouped stands alone and splits the run around it — still counted (#96)", () => {
    const end: ChatBlock = { kind: "turnEnd", id: "e1", startedAt: "2026-10-09T10:00:00Z", endedAt: "2026-10-09T10:01:00Z", stopReason: "end_turn", usage: null };
    const blocks = [tool("r1"), tool("r2"), tool("x1", { toolKind: "execute" }), tool("r3"), tool("r4"), tool("r5"), end];
    const grouped = deriveTranscript(blocks, false, DEFAULT_PREFERENCES);
    expect(grouped.items.map((i) => i.kind)).toEqual(["toolRun", "single"]);
    for (const executeCalls of ["ungrouped-truncated", "ungrouped-untruncated", "uncollapsed"] as const) {
      const { items, rollups } = deriveTranscript(blocks, false, { ...DEFAULT_PREFERENCES, executeCalls });
      expect(items.map((i) => (i.kind === "single" ? i.block.id : i.kind === "toolRun" ? i.calls.map((c) => c.id).join("+") : i.id))).toEqual(["r1", "r2", "x1", "r3+r4+r5", "e1"]);
      expect(rollups.get("e1")).toMatchObject({ toolCalls: 6, byKind: { other: 5, execute: 1 } });
    }
  });
});

describe("deriveTranscript: the live-block contract (stream/end)", () => {
  it("live turn + trailing prose block → that block is live", () => {
    const { liveBlockId } = deriveTranscript([text("a"), { kind: "thought", id: "th", text: "…" }], true, DEFAULT_PREFERENCES);
    expect(liveBlockId).toBe("th");
  });

  it("a trailing tool call is 'waiting on a tool', never a live prose block", () => {
    const { liveBlockId } = deriveTranscript([text("a"), tool("t1", { status: "in_progress" })], true, DEFAULT_PREFERENCES);
    expect(liveBlockId).toBeNull();
  });

  it("the step a live turn is at: its last item, past a request about it — none once it ended", () => {
    const at = (blocks: ChatBlock[], live = true) => deriveTranscript(blocks, live, DEFAULT_PREFERENCES).latestItemId;
    const command = tool("t1", { toolKind: "execute", content: [{ kind: "terminal", terminalId: "x" }] });
    const own = { kind: "terminal", id: "term-block-x", command: null, output: "1", running: true, exitCode: null } as const;
    const ask = { kind: "permission", id: "p1", resolution: null } as ChatBlock;
    expect(at([command, own])).toBe("t1");
    expect(at([command, own, ask])).toBe("t1");
    expect(at([command, own, text("a")])).toBe("a");
    expect(at([tool("r1"), tool("r2"), tool("r3")])).toBe("r3");
    expect(at([command, own], false)).toBeNull();
  });

  it("turn ended → nothing is live, whatever the last block is", () => {
    const { liveBlockId } = deriveTranscript([text("a")], false, DEFAULT_PREFERENCES);
    expect(liveBlockId).toBeNull();
  });

  it("a turn waiting for its session to attach is underway, not live — the replay meanwhile is history", () => {
    const events: AgentViewEvent[] = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: [], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} },
      { kind: "sessionBusyChanged", patchbaySessionId: S, busy: ["open", "prompt"] },
      { kind: "agentTextDelta", patchbaySessionId: S, blockId: "replayed", text: "an old answer" },
    ];
    let state = events.reduce(reduceAgentView, initialAgentViewState);
    expect(turnLive(state, S)).toBe(false);
    state = reduceAgentView(state, { kind: "turnStarted", patchbaySessionId: S, at: "2026-07-09T00:00:01Z" });
    expect(turnLive(state, S)).toBe(true);
    state = reduceAgentView(state, {
      kind: "turnEnded",
      patchbaySessionId: S,
      blockId: "end",
      startedAt: "2026-07-09T00:00:01Z",
      at: "2026-07-09T00:00:02Z",
      stopReason: "end_turn",
      usage: null,
    });
    expect(turnLive(state, S)).toBe(false);
  });
});

describe("thoughtTail: a collapsed streaming thought's newest line (#92)", () => {
  it("is the last line with text in it — a trailing break or blank line never empties it", () => {
    expect(thoughtTail("first idea\nsecond idea")).toBe("second idea");
    expect(thoughtTail("first idea\nsecond idea\n\n  ")).toBe("second idea");
    expect(thoughtTail("one line")).toBe("one line");
    expect(thoughtTail("")).toBe("");
    expect(thoughtTail("\n \n")).toBe("");
  });

  it("reads plain: heading, list, quote and bold markers drop", () => {
    expect(thoughtTail("x\n**Checking the callers**")).toBe("Checking the callers");
    expect(thoughtTail("x\n## Plan")).toBe("Plan");
    expect(thoughtTail("x\n- read a.ts first")).toBe("read a.ts first");
    expect(thoughtTail("x\n> quoted")).toBe("quoted");
    expect(thoughtTail("x\n2 * 3 is 6")).toBe("2 * 3 is 6");
  });

  it("a line that never breaks is read from its end only — its newest words, never the whole thought", () => {
    const long = "- " + "word ".repeat(1000) + "newest";
    const tail = thoughtTail(long);
    expect(tail.endsWith("word newest")).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(500);
  });
});

describe("firstLine: how a closed message between sessions begins (#215)", () => {
  const said = (text: string, over = {}) => ({ kind: "text" as const, text, ...over });

  it("is the first line with words in it, read plain", () => {
    expect(firstLine([said("\n\n## Task\nCount the lines")])).toBe("Task");
    expect(firstLine([said("a.txt has **4** lines.\nNothing else.")])).toBe("a.txt has 4 lines.");
    expect(firstLine([said(" \n"), said("second part")])).toBe("second part");
  });

  it("never what was meant for the model, and empty where there are no words", () => {
    expect(firstLine([said("context", { forModel: true }), said("Read it.")])).toBe("Read it.");
    expect(firstLine([])).toBe("");
  });
});

describe("toolCallDenied (P13b permission-denied ≠ failed)", () => {
  it("marks the block denied in place; a later failed status keeps the denied fact", () => {
    const events: AgentViewEvent[] = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: ["prompt"], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} },
      { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", title: "rm -rf", status: "in_progress", toolKind: "execute" },
      { kind: "toolCallDenied", patchbaySessionId: S, blockId: "t1" },
      { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", status: "failed" },
    ];
    const state = events.reduce(reduceAgentView, initialAgentViewState);
    const block = state.transcripts[S]![0];
    expect(block).toMatchObject({
      kind: "toolCall",
      status: "failed",
      denied: true,
      title: "rm -rf",
      toolKind: "execute",
    });
  });

  it("denied for an unknown block is a no-op, never a crash", () => {
    const state = reduceAgentView(initialAgentViewState, {
      kind: "toolCallDenied",
      patchbaySessionId: S,
      blockId: "ghost",
    });
    expect(state.transcripts[S]).toBeUndefined();
  });
});

describe("userPartAppended injected flag (harness envelopes on the user role)", () => {
  it("an injected envelope lands as its own flagged block; the real prompt around it stays a clean bubble", () => {
    const events: AgentViewEvent[] = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: ["prompt"], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} },
      { kind: "userPartAppended", patchbaySessionId: S, blockId: "u1", part: { kind: "text", text: "fix the bug" } },
      { kind: "userPartAppended", patchbaySessionId: S, blockId: "u2", part: { kind: "text", text: "<system-reminder>x</system-reminder>" }, injected: true },
      { kind: "userPartAppended", patchbaySessionId: S, blockId: "u3", part: { kind: "text", text: "and add a test" } },
    ];
    const state = events.reduce(reduceAgentView, initialAgentViewState);
    expect(state.transcripts[S]).toEqual([
      { kind: "user", id: "u1", parts: [{ kind: "text", text: "fix the bug" }] },
      { kind: "user", id: "u2", parts: [{ kind: "text", text: "<system-reminder>x</system-reminder>" }], injected: true },
      { kind: "user", id: "u3", parts: [{ kind: "text", text: "and add a test" }] },
    ]);
  });
});

describe("toolCallUpserted merge semantics (P13b)", () => {
  it("reducer: absent fields keep what a prior event established", () => {
    const events: AgentViewEvent[] = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: ["prompt"], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} },
      { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", title: "Read", status: "in_progress", toolKind: "read", input: "{ path }" },
      { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", status: "completed", output: "contents" },
    ];
    const state = events.reduce(reduceAgentView, initialAgentViewState);
    expect(state.transcripts[S]![0]).toMatchObject({
      title: "Read",
      status: "completed",
      toolKind: "read",
      input: "{ path }",
      output: "contents",
    });
  });

  it("coalescer: same merge rule when events collapse in the bus", () => {
    const prev: AgentViewEvent = {
      kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1",
      title: "Read", status: "in_progress", toolKind: "read", input: "{ path }",
    };
    const next: AgentViewEvent = {
      kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1",
      status: "completed", output: "contents",
    };
    expect(coalesceAgentViewEvent(prev, next)).toMatchObject({
      title: "Read",
      status: "completed",
      toolKind: "read",
      input: "{ path }",
      output: "contents",
    });
  });

  it("terminal output collapses to what the reducer would have shown — chunks join, the whole output replaces them", () => {
    const out = (text: string, replaces = false): AgentViewEvent => ({ kind: "terminalOutputArrived", patchbaySessionId: S, blockId: "x", text, replaces });
    expect(coalesceAgentViewEvent(out("a"), out("b"))).toEqual(out("ab"));
    expect(coalesceAgentViewEvent(out("a"), out("all", true))).toEqual(out("all", true));
    expect(coalesceAgentViewEvent(out("all", true), out("b"))).toEqual(out("allb", true));
  });

  it("an update without a status keeps the status — in the reducer and through the bus (#80)", () => {
    const running: AgentViewEvent = { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", title: "Run", status: "in_progress" };
    const progress: AgentViewEvent = { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", output: "partial" };
    expect(coalesceAgentViewEvent(running, progress)).toMatchObject({ status: "in_progress", title: "Run", output: "partial" });
    const state = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: [], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} } as AgentViewEvent,
      running,
      progress,
    ].reduce(reduceAgentView, initialAgentViewState);
    expect(state.transcripts[S]![0]).toMatchObject({ status: "in_progress", title: "Run", output: "partial" });
  });
});

describe("compaction (#101)", () => {
  const created: AgentViewEvent = {
    kind: "sessionCreated",
    session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: [], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false},
  };
  const reduce = (...events: AgentViewEvent[]) => [created, ...events].reduce(reduceAgentView, initialAgentViewState).transcripts[S]!;

  it("the first update fixes its place; later ones patch it there, absent fields kept", () => {
    const blocks = reduce(
      { kind: "agentTextDelta", patchbaySessionId: S, blockId: "text-1", text: "before" },
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "in_progress" },
      { kind: "agentTextDelta", patchbaySessionId: S, blockId: "text-2", text: "after" },
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "completed", summary: [{ kind: "text", text: "kept" }] },
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "completed" },
    );
    expect(blocks.map((b) => b.id)).toEqual(["text-1", "compaction-c", "text-2"]);
    expect(blocks[1]).toEqual({ kind: "compaction", id: "compaction-c", status: "completed", summary: [{ kind: "text", text: "kept" }], error: null, interrupted: false });
  });

  it("an empty summary and a null error clear; an error stays until cleared", () => {
    const failed = reduce(
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "failed", summary: [{ kind: "text", text: "x" }], error: "too long" },
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "failed" },
    );
    expect(failed[0]).toMatchObject({ summary: [{ kind: "text", text: "x" }], error: "too long" });
    const cleared = reduce(
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "failed", summary: [{ kind: "text", text: "x" }], error: "too long" },
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "completed", summary: [], error: null },
    );
    expect(cleared[0]).toMatchObject({ summary: [], error: null });
  });

  it("summary pieces join into one passage; one for an unannounced compaction opens it without a status", () => {
    const blocks = reduce(
      { kind: "compactionSummaryAppended", patchbaySessionId: S, blockId: "compaction-c", part: { kind: "text", text: "We " } },
      { kind: "compactionSummaryAppended", patchbaySessionId: S, blockId: "compaction-c", part: { kind: "text", text: "kept this." } },
    );
    expect(blocks).toEqual([{ kind: "compaction", id: "compaction-c", status: null, summary: [{ kind: "text", text: "We kept this." }], error: null, interrupted: false }]);
    const prev: AgentViewEvent = { kind: "compactionSummaryAppended", patchbaySessionId: S, blockId: "compaction-c", part: { kind: "text", text: "We " } };
    const next: AgentViewEvent = { kind: "compactionSummaryAppended", patchbaySessionId: S, blockId: "compaction-c", part: { kind: "text", text: "kept." } };
    expect(coalesceAgentViewEvent(prev, next)).toMatchObject({ part: { kind: "text", text: "We kept." } });
  });

  it("interrupted when nothing runs, until the agent speaks of it again", () => {
    const stranded = reduce(
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "in_progress" },
      { kind: "compactionInterrupted", patchbaySessionId: S, blockId: "compaction-c" },
    );
    expect(stranded[0]).toMatchObject({ interrupted: true });
    const resumed = reduce(
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "in_progress" },
      { kind: "compactionInterrupted", patchbaySessionId: S, blockId: "compaction-c" },
      { kind: "compactionUpserted", patchbaySessionId: S, blockId: "compaction-c", status: "completed" },
    );
    expect(resumed[0]).toMatchObject({ status: "completed", interrupted: false });
  });
});

describe("notices (#100)", () => {
  it("a notice is its own block where it arrived", () => {
    const state = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: [], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} } as AgentViewEvent,
      { kind: "agentTextDelta", patchbaySessionId: S, blockId: "text-1", text: "answer" } as AgentViewEvent,
      { kind: "noticeAppended", patchbaySessionId: S, blockId: "notice-1", severity: "warning", title: "Model fallback", description: null } as AgentViewEvent,
    ].reduce(reduceAgentView, initialAgentViewState);
    expect(state.transcripts[S]!.map((b) => b.kind)).toEqual(["text", "notice"]);
    expect(state.transcripts[S]![1]).toEqual({ kind: "notice", id: "notice-1", severity: "warning", title: "Model fallback", description: null });
  });
});

describe("a tool's own name (#80)", () => {
  it("rides the block and survives an update that leaves it out — in the reducer and through the bus", () => {
    const named: AgentViewEvent = { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", title: "Run tests", status: "in_progress", name: "bash" };
    const later: AgentViewEvent = { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", status: "completed" };
    expect(coalesceAgentViewEvent(named, later)).toMatchObject({ name: "bash", status: "completed" });
    const state = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: [], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} } as AgentViewEvent,
      named,
      later,
    ].reduce(reduceAgentView, initialAgentViewState);
    expect(state.transcripts[S]![0]).toMatchObject({ name: "bash", status: "completed" });
  });
});

describe("usage cost (#80)", () => {
  it("an update without a cost keeps the standing cost — in the reducer and through the bus", () => {
    const costed: AgentViewEvent = { kind: "usageReported", patchbaySessionId: S, used: 1, size: 9, cost: { amount: 0.5, currency: "USD" } };
    const tick: AgentViewEvent = { kind: "usageReported", patchbaySessionId: S, used: 2, size: 9 };
    expect(coalesceAgentViewEvent(costed, tick)).toMatchObject({ used: 2, cost: { amount: 0.5, currency: "USD" } });
    const state = [costed, tick].reduce(reduceAgentView, initialAgentViewState);
    expect(state.sessionUsage[S]).toMatchObject({ used: 2, cost: { amount: 0.5, currency: "USD" } });
  });
});

describe("deriveTranscript: per-turn rollups", () => {
  const turnEnd = (id: string): ChatBlock => ({
    kind: "turnEnd", id, startedAt: "2026-07-07T10:00:00Z", endedAt: "2026-07-07T10:01:29Z",
    stopReason: "end_turn", usage: null,
  });
  const user = (id: string): ChatBlock => ({ kind: "user", id, parts: [{ kind: "text", text: "go" }] });

  it("counts tool calls and DEDUPES files — 3 edits to one file is 1 file, not 3", () => {
    const blocks: ChatBlock[] = [
      user("u1"),
      tool("t1", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }] }),
      tool("t2", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }] }),
      tool("t3", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }, { path: "/ws/b.ts", line: null }] }),
      tool("t4", { toolKind: "read", locations: [{ path: "/ws/c.ts", line: null }] }), // reads never count as touched
      turnEnd("e1"),
    ];
    const r = deriveTranscript(blocks, false, DEFAULT_PREFERENCES).rollups.get("e1")!;
    expect(r.toolCalls).toBe(4);
    expect(r.filesTouched).toBe(2);
    expect(r.byKind).toEqual({ edit: 3, read: 1 });
  });

  it("the rollup spans only its own turn — earlier turns are behind a boundary", () => {
    const blocks: ChatBlock[] = [
      user("u1"),
      tool("t1", { toolKind: "execute" }),
      turnEnd("e1"),
      user("u2"),
      tool("t2", { toolKind: "search" }),
      tool("t3", { toolKind: "search" }),
      turnEnd("e2"),
    ];
    const { rollups } = deriveTranscript(blocks, false, DEFAULT_PREFERENCES);
    expect(rollups.get("e2")).toEqual({ toolCalls: 2, filesTouched: 0, byKind: { search: 2 } });
    expect(rollups.get("e1")).toEqual({ toolCalls: 1, filesTouched: 0, byKind: { execute: 1 } });
  });

  it("liveRollup exposes the trailing open segment — the ticker's counts, same accumulator, no second traversal", () => {
    const blocks: ChatBlock[] = [
      user("u1"),
      tool("t1", { toolKind: "execute" }),
      turnEnd("e1"),
      user("u2"), // in-flight turn: no turnEnd yet
      tool("t2", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }], status: "in_progress" }),
      tool("t3", { toolKind: "read" }),
    ];
    const { liveRollup, rollups } = deriveTranscript(blocks, true, DEFAULT_PREFERENCES);
    expect(liveRollup).toEqual({ toolCalls: 2, filesTouched: 1, byKind: { edit: 1, read: 1 } });
    // the settled turn is untouched by the open segment
    expect(rollups.get("e1")).toEqual({ toolCalls: 1, filesTouched: 0, byKind: { execute: 1 } });
  });

  it("totals span the whole session — prompts counted, files deduped ACROSS turns, live turn included", () => {
    const blocks: ChatBlock[] = [
      user("u1"),
      tool("t1", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }] }),
      turnEnd("e1"),
      user("u2"),
      tool("t2", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }] }), // same file, later turn: still 1
      tool("t3", { toolKind: "edit", locations: [{ path: "/ws/b.ts", line: null }] }),
      turnEnd("e2"),
      user("u3"), // in-flight turn ticks the totals too
      tool("t4", { toolKind: "read", status: "in_progress" }),
    ];
    const { totals } = deriveTranscript(blocks, true, DEFAULT_PREFERENCES);
    // files list is deduped in first-touch order — the read-out strip's panel
    expect({ ...totals, prompts: totals.prompts.map((p) => p.id) }).toEqual({
      prompts: ["u1", "u2", "u3"],
      toolCalls: 4,
      files: ["/ws/a.ts", "/ws/b.ts"],
    });
  });

  it("edited files: edit calls by location, gate writes only once accepted", () => {
    const diff = (id: string, file: string, accepted: boolean | null): ChatBlock => ({
      kind: "diff", id: id as PatchbayAskId, file, additions: 1, deletions: 0, preview: [],
      resolution: accepted === null ? null : { status: "decided", by: "user", choice: { accepted } },
    });
    const blocks: ChatBlock[] = [
      user("u1"),
      tool("t1", { toolKind: "edit", locations: [{ path: "/ws/plain.ts", line: null }] }),
      tool("t2", { toolKind: "edit", locations: [{ path: "/ws/rich.ts", line: null }], diffs: { "/ws/rich.ts": { additions: 2, deletions: 1, preview: null } } }),
      // gate cards: accepted counts as a touched file; rejected and pending
      // don't (nothing was written)
      diff("d1", "/ws/gate.ts", true),
      diff("d2", "/ws/rejected.ts", false),
      diff("d3", "/ws/pending.ts", null),
      turnEnd("e1"),
    ];
    expect(deriveTranscript(blocks, false, DEFAULT_PREFERENCES).totals.files).toEqual(["/ws/plain.ts", "/ws/rich.ts", "/ws/gate.ts"]);
  });

  it("injected user envelopes reset the turn but never count as prompts", () => {
    const injected = (id: string): ChatBlock => ({
      kind: "user", id, parts: [{ kind: "text", text: "<task-notification>done</task-notification>" }], injected: true,
    });
    const blocks: ChatBlock[] = [
      user("u1"),
      tool("t1", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }] }),
      turnEnd("e1"),
      injected("i1"), // harness woke the agent — a turn, not a prompt
      tool("t2", { toolKind: "edit", locations: [{ path: "/ws/a.ts", line: null }] }),
      turnEnd("e2"),
      user("u2"),
    ];
    const { totals, rollups } = deriveTranscript(blocks, false, DEFAULT_PREFERENCES);
    expect(totals.prompts.map((p) => p.id)).toEqual(["u1", "u2"]);
    // the injected boundary still scopes the turn segment
    expect(rollups.get("e2")).toEqual({ toolCalls: 1, filesTouched: 1, byKind: { edit: 1 } });
  });

  it("formatDuration: seconds, minutes, hours", () => {
    expect(formatDuration("2026-07-07T10:00:00Z", "2026-07-07T10:00:12Z")).toBe("12s");
    expect(formatDuration("2026-07-07T10:00:00Z", "2026-07-07T10:01:29Z")).toBe("1m 29s");
    expect(formatDuration("2026-07-07T10:00:00Z", "2026-07-07T11:02:00Z")).toBe("1h 02m");
  });
});

describe("turn lifecycle reducer (P13c)", () => {
  it("turnStarted sets the ticker basis; turnEnded clears it and appends the block", () => {
    const events: AgentViewEvent[] = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: ["prompt"], updatedAt: "2026-07-09T00:00:00Z" , hasTurns: false} },
      { kind: "turnStarted", patchbaySessionId: S, at: "2026-07-07T10:00:00Z" },
    ];
    const mid = events.reduce(reduceAgentView, initialAgentViewState);
    expect(mid.activeTurn[S]).toBe("2026-07-07T10:00:00Z");

    const done = reduceAgentView(mid, {
      kind: "turnEnded", patchbaySessionId: S, blockId: "e1",
      startedAt: "2026-07-07T10:00:00Z", at: "2026-07-07T10:00:05Z",
      stopReason: "cancelled", usage: null,
    });
    expect(done.activeTurn[S]).toBeUndefined();
    expect(done.transcripts[S]![done.transcripts[S]!.length - 1]).toMatchObject({
      kind: "turnEnd",
      stopReason: "cancelled",
    });
  });

  it("a stranded tool call stays interrupted once a later turn starts in the same session", () => {
    // Regression for the bug where "interrupted" was derived from session-
    // wide turnActive: a cancelled turn's stuck tool call would revive its
    // spinner the moment a *new* turn began, because turnActive is session-
    // scoped, not turn-scoped. The orchestrator now marks the call once, at
    // its own turn's real end (toolCallInterrupted) — a later turnStarted
    // must not touch it.
    const events: AgentViewEvent[] = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: ["prompt"], updatedAt: "2026-07-11T00:00:00Z" , hasTurns: false} },
      { kind: "turnStarted", patchbaySessionId: S, at: "2026-07-11T10:00:00Z" },
      { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", title: "Write", status: "in_progress", toolKind: "edit" },
      // The orchestrator's turn-end sweep fires before turnEnded lands.
      { kind: "toolCallInterrupted", patchbaySessionId: S, blockId: "t1" },
      {
        kind: "turnEnded", patchbaySessionId: S, blockId: "e1",
        startedAt: "2026-07-11T10:00:00Z", at: "2026-07-11T10:00:12Z",
        stopReason: "cancelled", usage: null,
      },
      // A new turn begins in the same session — must not resurrect t1.
      { kind: "turnStarted", patchbaySessionId: S, at: "2026-07-11T10:00:20Z" },
    ];
    const state = events.reduce(reduceAgentView, initialAgentViewState);
    const t1 = assertKind(state.transcripts[S]!.find((b) => b.id === "t1")!, "toolCall");
    expect(t1.interrupted).toBe(true);
    expect(t1.status).toBe("in_progress");
    expect(state.activeTurn[S]).toBe("2026-07-11T10:00:20Z");
  });

  it("a trailing tool_call_update still wins over a stale interrupted flag", () => {
    const events: AgentViewEvent[] = [
      { kind: "sessionCreated", session: { id: S, patchbayAgentId: "a" as PatchbayAgentId, title: "t", busy: ["prompt"], updatedAt: "2026-07-11T00:00:00Z" , hasTurns: false} },
      { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", title: "Write", status: "in_progress", toolKind: "edit" },
      { kind: "toolCallInterrupted", patchbaySessionId: S, blockId: "t1" },
      { kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", status: "completed" },
    ];
    const state = events.reduce(reduceAgentView, initialAgentViewState);
    const t1 = assertKind(state.transcripts[S]!.find((b) => b.id === "t1")!, "toolCall");
    expect(t1.interrupted).toBe(false);
    expect(t1.status).toBe("completed");
  });
});

describe("transcriptSeeded normalization", () => {
  it("legacy persisted toolCall blocks (pre-P13b/c schema) gain the fields the live model grew", () => {
    const legacy = { kind: "toolCall", id: "t1", title: "Read", status: "completed" } as unknown as ChatBlock;
    const state = reduceAgentView(initialAgentViewState, {
      kind: "transcriptSeeded",
      patchbaySessionId: S,
      blocks: [legacy],
    });
    expect(state.transcripts[S]![0]).toEqual({
      kind: "toolCall", id: "t1", title: "Read", status: "completed",
      toolKind: "other", input: null, output: null, locations: [], content: [], diffs: {}, denied: false,
      interrupted: false,
    });
  });

  it("a change stored before it carried its preview is one that shows none", () => {
    const legacy = { kind: "toolCall", id: "t1", title: "Edit", status: "completed", diffs: { "/a": { additions: 1, deletions: 0 } } } as unknown as ChatBlock;
    const state = reduceAgentView(initialAgentViewState, { kind: "transcriptSeeded", patchbaySessionId: S, blocks: [legacy] });
    expect(state.transcripts[S]![0]).toMatchObject({ diffs: { "/a": { additions: 1, deletions: 0, preview: null } } });
  });

  it("a legacy persisted block still pending/in_progress is interrupted on sight — no live turn survives a reload", () => {
    const legacy = { kind: "toolCall", id: "t1", title: "Write", status: "in_progress" } as unknown as ChatBlock;
    const state = reduceAgentView(initialAgentViewState, {
      kind: "transcriptSeeded",
      patchbaySessionId: S,
      blocks: [legacy],
    });
    expect(state.transcripts[S]![0]).toMatchObject({ status: "in_progress", interrupted: true });
  });
});

// Issue #41: a tool call's details list one row per file — its reported
// lines and its diff are the same file, never two rows.
describe("toolFileRows", () => {
  it("merges a file's locations and its diff into one row, lines deduped in order", () => {
    expect(
      toolFileRows({
        locations: [
          { path: "/ws/a.ts", line: 12 },
          { path: "/ws/b.ts", line: null },
          { path: "/ws/a.ts", line: 40 },
          { path: "/ws/a.ts", line: 12 },
        ],
        diffs: { "/ws/a.ts": { additions: 3, deletions: 1, preview: null } },
      }),
    ).toEqual([
      { path: "/ws/a.ts", lines: [12, 40], diff: { additions: 3, deletions: 1, preview: null } },
      { path: "/ws/b.ts", lines: [], diff: null },
    ]);
  });

  it("a file known only from diff content still gets its row, after the reported ones", () => {
    expect(toolFileRows({ locations: [{ path: "/ws/a.ts", line: 3 }], diffs: { "/ws/z.ts": { additions: 1, deletions: 0, preview: null } } })).toEqual([
      { path: "/ws/a.ts", lines: [3], diff: null },
      { path: "/ws/z.ts", lines: [], diff: { additions: 1, deletions: 0, preview: null } },
    ]);
  });

  it("the card total sums every file's diff, and is absent without one", () => {
    const rows = toolFileRows({
      locations: [{ path: "/ws/a.ts", line: 1 }],
      diffs: { "/ws/a.ts": { additions: 3, deletions: 1, preview: null }, "/ws/b.ts": { additions: 0, deletions: 2, preview: null } },
    });
    expect(diffTotal(rows)).toEqual({ additions: 3, deletions: 3 });
    expect(diffTotal(toolFileRows({ locations: [{ path: "/ws/a.ts", line: 1 }], diffs: {} }))).toBeNull();
  });
});

// Issue #44: a terminal a tool call runs in renders inside that call's card,
// so it leaves the stream — and never splits a run of tool calls.
describe("deriveTranscript: embedded terminals", () => {
  const term = (id: string): ChatBlock => ({
    kind: "terminal", id, command: "npm test", output: "ok", running: false, exitCode: 0,
  });

  it("a terminal a tool call embeds leaves the stream; one no call claims stays", () => {
    const blocks: ChatBlock[] = [
      tool("t1", { content: [{ kind: "terminal", terminalId: "term-1" }] }),
      term("term-block-term-1"),
      tool("t2"),
      tool("t3"),
      term("term-block-term-2"),
    ];
    const items = deriveTranscript(blocks, false, DEFAULT_PREFERENCES).items;
    // t1..t3 stay one run: the embedded terminal no longer sits between them
    expect(items.map((i) => (i.kind === "toolRun" ? `run:${i.calls.length}` : i.kind === "single" ? i.block.id : i.id))).toEqual([
      "run:3",
      "term-block-term-2",
    ]);
  });
});

// ACP: an update's `content` replaces the collection; an update without it
// leaves it alone — through the reducer and the bus coalescer alike (#44).
describe("tool-call content merge", () => {
  const upsert = (content?: ToolCallBlock["content"]): AgentViewEvent => ({
    kind: "toolCallUpserted", patchbaySessionId: S, blockId: "t1", status: "in_progress",
    ...(content !== undefined ? { content } : {}),
  });
  const first: ToolCallBlock["content"] = [{ kind: "text", text: "a" }];
  const second: ToolCallBlock["content"] = [{ kind: "text", text: "b" }];
  const contentAfter = (events: AgentViewEvent[]) => {
    const state = events.reduce(reduceAgentView, initialAgentViewState);
    return assertKind(state.transcripts[S]![0], "toolCall").content;
  };

  it("an update without content keeps it; an update with content replaces it", () => {
    expect(contentAfter([upsert(first), upsert()])).toEqual(first);
    expect(contentAfter([upsert(first), upsert(second)])).toEqual(second);
    expect(contentAfter([upsert(first), upsert([])])).toEqual([]);
  });

  it("the coalescer keeps the same rule when it folds two updates into one", () => {
    expect(coalesceAgentViewEvent(upsert(first), upsert())).toMatchObject({ content: first });
    expect(coalesceAgentViewEvent(upsert(first), upsert(second))).toMatchObject({ content: second });
  });
});

// One wording for a content kind nothing renders, in the chat and in copied
// text alike; audio names the player that doesn't exist yet.
describe("unrenderedLabel", () => {
  it("audio says it can't be played; other kinds say they aren't shown", () => {
    expect(unrenderedLabel("audio")).toBe("audio · not playable here");
    expect(unrenderedLabel("blob resource")).toBe("blob resource · not shown here");
  });

  it("copied text spells it the way the chat does", () => {
    expect(userPartsText([{ kind: "text", text: "listen " }, { kind: "unrendered", type: "audio" }])).toBe(
      "listen [audio · not playable here]",
    );
  });
});

