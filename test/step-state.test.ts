// The turn's line: how each step stands — the one judgement its dot and its
// card's words both read — and which steps the line joins.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PREFERENCES,
  optionAllows,
  type ChatBlock,
  type ElicitationBlock,
  type PermissionOptionView,
  type SubagentStateView,
  type SubagentView,
  type ToolCallBlock,
  type WriteChoice,
} from "../src/shared/protocol";
import { writeAllows } from "../src/webview/agent-view/chat/settlement";
import {
  callEnd,
  callState,
  compactionState,
  delegationLook,
  itemLook,
  itemRank,
  noticeLook,
  questionLook,
  runState,
  settlementLook,
  terminalState,
} from "../src/webview/agent-view/chat/step-state";
import { deriveTranscript, itemId, type TranscriptItem } from "../src/webview/agent-view/chat/view-model";

const call = (id: string, over: Partial<ToolCallBlock> = {}): ToolCallBlock => ({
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
});
const text = (id: string): ChatBlock => ({ kind: "text", id, text: "prose" });
const user = (id: string, injected = false): ChatBlock => ({ kind: "user", id, parts: [{ kind: "text", text: "go" }], ...(injected ? { injected: true } : {}) });
const turnEnd = (id: string): ChatBlock => ({ kind: "turnEnd", id, startedAt: null, endedAt: null, stopReason: "end_turn", usage: null });
const ownNotice = (id: string): ChatBlock => ({ kind: "patchbayNotice", id, text: "resumed here" });

describe("how a step stands", () => {
  it("a tool call: its words go with its look, and a block is not a failure whatever the status", () => {
    expect(callState(call("c"))).toEqual({ look: "ok", words: null });
    expect(callState(call("c", { status: "pending" }))).toEqual({ look: "running", words: "pending" });
    expect(callState(call("c", { status: "in_progress" }))).toEqual({ look: "running", words: "running" });
    expect(callState(call("c", { status: "failed" }))).toEqual({ look: "err", words: "failed" });
    expect(callState(call("c", { status: "in_progress", interrupted: true }))).toEqual({ look: "void", words: "interrupted" });
    for (const status of ["pending", "in_progress", "failed"] as const)
      expect(callState(call("c", { status, denied: true }))).toEqual({ look: "warn", words: "blocked by permission" });
  });

  it("a folded run says all that went wrong in it, each counted, and its dot the worst", () => {
    const going = call("a", { status: "in_progress" });
    const stalled = call("b", { status: "in_progress", interrupted: true });
    const blocked = call("c", { status: "failed", denied: true });
    const failed = call("d", { status: "failed" });
    const err = { look: "err", words: "1 failed" };
    const warn = { look: "warn", words: "1 blocked" };
    const cut = { look: "void", words: "1 interrupted" };
    // at work while any is, and what already went wrong said meanwhile
    expect(runState([going, blocked, stalled, failed])).toEqual({ look: "running", wrong: [err, warn, cut] });
    expect(runState([stalled, blocked, failed])).toEqual({ look: "err", wrong: [err, warn, cut] });
    expect(runState([stalled, blocked, call("e")])).toEqual({ look: "warn", wrong: [warn, cut] });
    expect(runState([stalled, call("e")])).toEqual({ look: "void", wrong: [cut] });
    expect(runState([failed, failed, call("e")])).toEqual({ look: "err", wrong: [{ look: "err", words: "2 failed" }] });
    expect(runState([going, call("f")])).toEqual({ look: "running", wrong: [] });
    expect(runState([call("e"), call("f")])).toEqual({ look: "ok", wrong: [] });
  });

  // The defect: a call just rejected, its status still open, read "blocked by
  // permission" on its own card while the run around it spun — and, when the
  // agent never closed it, read "interrupted" for good.
  it("a run never disagrees with the call it holds", () => {
    for (const interrupted of [false, true])
      expect(runState([call("a"), call("b", { status: "pending", denied: true, interrupted }), call("c")])).toEqual({ look: "warn", wrong: [{ look: "warn", words: "1 blocked" }] });
  });

  it("a command, by how it exited", () => {
    expect(terminalState({ running: true, exitCode: null })).toEqual({ look: "running", words: null });
    expect(terminalState({ running: false, exitCode: 0 })).toEqual({ look: "ok", words: null });
    expect(terminalState({ running: false, exitCode: 2 })).toEqual({ look: "err", words: "Exit code 2" });
    expect(terminalState({ running: false, exitCode: null, signal: "SIGTERM" })).toEqual({ look: "warn", words: "Killed by SIGTERM" });
    expect(terminalState({ running: false, exitCode: null })).toEqual({ look: "void", words: null });
  });

  it("a call says how its command ended, where that says more than its own state", () => {
    const exit = (exitCode: number | null, signal?: string) => ({ running: false, exitCode, ...(signal !== undefined ? { signal } : {}) });
    expect(callEnd(call("a", { status: "failed" }), [exit(2)])).toEqual({ look: "err", words: "Exit code 2" });
    expect(callEnd(call("a", { status: "failed" }), [exit(null, "SIGTERM")])).toEqual({ look: "err", words: "Killed by SIGTERM" });
    // the agent calls it done: so does its dot, beside what the command said
    expect(callEnd(call("a"), [exit(0), exit(1)])).toEqual({ look: "ok", words: "Exit code 1" });
    // nothing more to say than the call does
    expect(callEnd(call("a"), [exit(0)])).toEqual({ look: "ok", words: null });
    expect(callEnd(call("a", { status: "failed" }), [exit(null)])).toEqual({ look: "err", words: "failed" });
    expect(callEnd(call("a", { status: "failed" }), [])).toEqual({ look: "err", words: "failed" });
    // held back, cut off or still open, the call's own words stand
    expect(callEnd(call("a", { status: "failed", denied: true }), [exit(1)]).words).toBe("blocked by permission");
    expect(callEnd(call("a", { status: "in_progress", interrupted: true }), [exit(1)]).words).toBe("interrupted");
    expect(callEnd(call("a", { status: "in_progress" }), [exit(1)]).words).toBe("running");
  });

  it("a compaction: verdicts read as verdicts, an open status shows as sent", () => {
    expect(compactionState({ status: "in_progress", interrupted: false })).toEqual({ look: "running", words: "Compacting context" });
    expect(compactionState({ status: "in_progress", interrupted: true })).toEqual({ look: "void", words: "Context compaction interrupted" });
    expect(compactionState({ status: "completed", interrupted: false })).toEqual({ look: "ok", words: "Context compacted" });
    expect(compactionState({ status: "failed", interrupted: false })).toEqual({ look: "err", words: "Context compaction failed" });
    expect(compactionState({ status: "cancelled", interrupted: false })).toEqual({ look: "warn", words: "Context compaction cancelled" });
    expect(compactionState({ status: null, interrupted: false })).toEqual({ look: "void", words: "Context compaction" });
    expect(compactionState({ status: "paused", interrupted: false })).toEqual({ look: "void", words: "Context compaction · paused" });
  });

  it("a notice: a warning and an error read as verdicts; info and an open hint stay quiet", () => {
    expect(["warning", "error", "info", "debug"].map(noticeLook)).toEqual(["warn", "err", "quiet", "quiet"]);
  });

  it("a card the user decides on: waiting, what went through, what was refused, what no one decided", () => {
    const allow: PermissionOptionView = { optionId: "a", label: "Allow once", kind: "allow_once" };
    const reject: PermissionOptionView = { optionId: "r", label: "Reject", kind: "reject_once" };
    expect(settlementLook<PermissionOptionView>(null, optionAllows)).toBe("waiting");
    expect(settlementLook<PermissionOptionView>({ status: "decided", by: "rule", choice: allow, why: [] }, optionAllows)).toBe("ok");
    expect(settlementLook<PermissionOptionView>({ status: "decided", by: "user", choice: reject }, optionAllows)).toBe("warn");
    expect(settlementLook<WriteChoice>({ status: "decided", by: "user", choice: { accepted: true } }, writeAllows)).toBe("ok");
    expect(settlementLook<WriteChoice>({ status: "decided", by: "user", choice: { accepted: false } }, writeAllows)).toBe("warn");
    expect(settlementLook<WriteChoice>({ status: "stopped" }, writeAllows)).toBe("void");
    expect(settlementLook<WriteChoice>({ status: "withdrawn" }, writeAllows)).toBe("void");
  });

  it("a question: what the user answered, apart from what no one did", () => {
    const look = (outcome: NonNullable<ElicitationBlock["resolution"]>["outcome"] | null, linkState?: ElicitationBlock["linkState"]) =>
      questionLook({ resolution: outcome === null ? null : { outcome }, linkState });
    expect(look(null)).toBe("waiting");
    expect(look("accepted")).toBe("ok");
    expect(look("declined")).toBe("warn");
    expect(look("cancelled")).toBe("warn");
    expect(look("withdrawn")).toBe("void");
    expect(look("stopped")).toBe("void");
    // an opened page: the agent waits on it, then is done or moved on
    expect(look("accepted", "waiting")).toBe("running");
    expect(look("accepted", "completed")).toBe("ok");
    expect(look("accepted", "ended")).toBe("ok");
    expect(look("completed", "completed")).toBe("ok");
  });

  it("a delegation, by its sub-agent's work now; an earlier one stays quiet", () => {
    const look = (state: SubagentStateView | null, lastKnown: SubagentStateView | null = state, current = true) =>
      delegationLook({ subagent: { state, lastKnown } as SubagentView, current });
    expect(look({ state: "running" })).toBe("running");
    expect(look({ state: "requires_action" })).toBe("waiting");
    expect(look({ state: "idle", stopReason: "end_turn" })).toBe("ok");
    expect(look({ state: "idle", stopReason: "error" })).toBe("err");
    expect(look({ state: "idle", stopReason: "cancelled" })).toBe("warn");
    expect(look({ state: "idle", stopReason: "max_tokens" })).toBe("warn");
    expect(look({ state: "idle" })).toBe("quiet");
    expect(look({ state: "unknown" }, { state: "running" })).toBe("void");
    expect(look({ state: "sleeping" })).toBe("void");
    expect(look(null, { state: "running" })).toBe("void");
    expect(look(null, { state: "idle", stopReason: "end_turn" })).toBe("void");
    expect(look(null, null)).toBe("void");
    expect(look({ state: "running" }, { state: "running" }, false)).toBe("quiet");
  });

  it("the agent's own words are quiet; a prompt, a turn's end and patchbay's notice are no step", () => {
    const look = (block: ChatBlock) => itemLook({ kind: "single", block });
    const quiet: ChatBlock[] = [
      text("t"),
      { kind: "thought", id: "th", text: "…" },
      { kind: "agentPart", id: "p", part: { kind: "text", text: "x" }, thought: false } as ChatBlock,
      { kind: "carried", id: "c", updateKind: "x", payload: "{}" },
      { kind: "sessionMessage", id: "m", direction: "from", peer: null, parts: [] },
    ];
    expect(quiet.map(look)).toEqual(quiet.map(() => "quiet"));
    expect([user("u"), turnEnd("e"), ownNotice("n")].map(look)).toEqual([null, null, null]);
  });

  it("the agent's own words, the main entries beside them, and the small steps on the way", () => {
    const rank = (block: ChatBlock) => itemRank({ kind: "single", block });
    const part = (thought: boolean) => ({ kind: "agentPart", id: "p", part: { kind: "text", text: "x" }, thought }) as ChatBlock;
    expect([text("t"), part(false)].map(rank)).toEqual(["said", "said"]);
    const way: ChatBlock[] = [call("c"), { kind: "carried", id: "car" } as ChatBlock, { kind: "terminal", id: "x" } as ChatBlock, { kind: "thought", id: "th", text: "…" }, part(true)];
    expect(way.map(rank)).toEqual(way.map(() => "small"));
    expect(itemRank({ kind: "toolRun", id: "run-a", calls: [call("a"), call("b"), call("c")] })).toBe("small");
    const main = ["permission", "diff", "elicitation", "sessionMessage", "notice", "compaction"].map((kind) => ({ kind, id: kind }) as unknown as ChatBlock);
    expect(main.map(rank)).toEqual(main.map(() => "main"));
    expect(itemRank({ kind: "subagentCard" } as TranscriptItem)).toBe("main");
  });
});

describe("a turn's line", () => {
  /** Each item's place: the line up from it, down from it, or no place. */
  const line = (blocks: readonly ChatBlock[]) => {
    const { items, line: places } = deriveTranscript(blocks, false, DEFAULT_PREFERENCES);
    return items.map((item) => {
      const place = places.get(itemId(item));
      return `${itemId(item)}${place === undefined ? "" : ` ${place.up ? "↑" : "·"}${place.down ? "↓" : "·"}`}`;
    });
  };

  it("joins the turn's first step to its last; a prompt and a turn's end stand off it", () => {
    expect(line([user("u1"), text("a"), call("c1"), text("b"), turnEnd("e1"), user("u2"), text("c"), turnEnd("e2")])).toEqual([
      "u1",
      "a ·↓",
      "c1 ↑↓",
      "b ↑·",
      "e1",
      "u2",
      "c ··",
      "e2",
    ]);
  });

  it("an envelope the harness sent opens a turn as a prompt does; a turn with no end stops at the next", () => {
    expect(line([text("a"), text("b"), user("env", true), text("c"), text("d")])).toEqual(["a ·↓", "b ↑·", "env", "c ·↓", "d ↑·"]);
  });

  it("passes patchbay's own notice between two steps, and never starts or ends on one", () => {
    expect(line([ownNotice("n1"), text("a"), ownNotice("n2"), text("b"), ownNotice("n3")])).toEqual(["n1 ··", "a ·↓", "n2 ↑↓", "b ↑·", "n3 ··"]);
  });

  it("a folded run is one step of it", () => {
    expect(line([user("u"), text("a"), call("c1"), call("c2"), call("c3"), text("b")])).toEqual(["u", "a ·↓", "run-c1 ↑↓", "b ↑·"]);
  });
});
