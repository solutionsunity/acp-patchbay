// What a session's sub-agents read as: marks in the session vocabulary, a
// last-known look for work no longer confirmed, the words for each state,
// the roster's tree order, and the chip's summary.
import { describe, expect, it } from "vitest";
import { atWorkRows, atWorkSummary, cancelOffered, knobText, ownSubagent, rosterLabel, rosterRows, subagentAncestors, subagentAsk, subagentLook, subagentName, subagentStateText } from "../src/webview/agent-view/subagent-controls";
import { subagentDoing } from "../src/webview/agent-view/chat/step-state";
import type { PatchbaySessionId } from "../src/shared/ids";
import type { ChatBlock, SubagentView } from "../src/shared/protocol";

const ROOT = "root" as PatchbaySessionId;
const view = (over: Partial<SubagentView> = {}): SubagentView => ({
  id: "root/c" as PatchbaySessionId,
  parentId: ROOT,
  title: "Explore",
  description: null,
  conversationTitle: null,
  state: null,
  lastKnown: null,
  cancel: false,
  cwd: null,
  additionalDirectories: null,
  config: [],
  ...over,
});

describe("subagentLook — the session marks, and one look of its own", () => {
  it("at work is the session's mark: waiting on you, running", () => {
    expect(subagentLook(view({ state: { state: "requires_action" } }))).toEqual({ mark: "waiting" });
    expect(subagentLook(view({ state: { state: "running" } }))).toEqual({ mark: "running" });
  });

  it("work no longer confirmed is never shown live — it keeps what it was last seen doing", () => {
    expect(subagentLook(view({ state: { state: "unknown" }, lastKnown: { state: "running" } }))).toEqual({ mark: "unknown", last: "running" });
    expect(subagentLook(view({ state: null, lastKnown: { state: "requires_action" } }))).toEqual({ mark: "unknown", last: "waiting" });
    expect(subagentLook(view({ state: { state: "unknown" }, lastKnown: null }))).toEqual({ mark: "unknown", last: null });
  });

  it("idle, history, or a state the spec leaves open carries no mark", () => {
    expect(subagentLook(view({ state: { state: "idle", stopReason: "end_turn" } }))).toEqual({ mark: null });
    expect(subagentLook(view({ state: null, lastKnown: { state: "idle" } }))).toEqual({ mark: null });
    expect(subagentLook(view({ state: { state: "_paused" } }))).toEqual({ mark: null });
  });
});

describe("subagentStateText", () => {
  it("says what it does, or why it stopped", () => {
    expect(subagentStateText(view({ state: { state: "running" } }))).toBe("running");
    expect(subagentStateText(view({ state: { state: "requires_action" } }))).toBe("waiting on you");
    expect(subagentStateText(view({ state: { state: "idle", stopReason: "end_turn" } }))).toBe("finished");
    expect(subagentStateText(view({ state: { state: "idle" } }))).toBe("idle");
    expect(subagentStateText(view({ state: { state: "idle", stopReason: "cancelled" } }))).toBe("cancelled");
    expect(subagentStateText(view({ state: { state: "idle", stopReason: "error", error: "Authentication required" } }))).toBe("failed: Authentication required");
    expect(subagentStateText(view({ state: { state: "idle", stopReason: "max_tokens" } }))).toBe("idle · max_tokens");
    expect(subagentStateText(view({ state: { state: "_paused" } }))).toBe("_paused");
  });

  it("an unconfirmed or unknown state says what was last known", () => {
    expect(subagentStateText(view({ state: null, lastKnown: null }))).toBe("nothing reported");
    expect(subagentStateText(view({ state: null, lastKnown: { state: "running" } }))).toBe("not confirmed — last running");
    expect(subagentStateText(view({ state: { state: "unknown" }, lastKnown: { state: "requires_action" } }))).toBe("unknown — last waiting on you");
    expect(subagentStateText(view({ state: null, lastKnown: { state: "idle", stopReason: "end_turn" } }))).toBe("not confirmed — last finished");
  });
});

describe("what a sub-agent's card adds while it works", () => {
  const call = (id: string, status: string, over = {}) => ({ kind: "toolCall", id, title: id, status, ...over }) as unknown as ChatBlock;
  const running = view({ state: { state: "running" } });

  it("names the latest call still open in its transcript", () => {
    expect(subagentDoing(running, [call("Read a", "completed"), call("Read b", "in_progress"), { kind: "text", id: "t", text: "…" }])).toBe("Read b");
    expect(subagentDoing(running, [call("Read a", "in_progress"), call("Read b", "pending"), call("Read c", "failed")])).toBe("Read b");
  });

  it("nothing where no call is open, or none is known", () => {
    expect(subagentDoing(running, [])).toBeNull();
    expect(subagentDoing(running, [call("a", "completed"), call("b", "in_progress", { denied: true }), call("c", "in_progress", { interrupted: true })])).toBeNull();
  });

  it("only of one confirmed running: a call left open says nothing of one waiting, stopped or out of sight", () => {
    const open = [call("Read a", "in_progress")];
    for (const state of [{ state: "requires_action" }, { state: "idle" }, { state: "unknown" }, null]) {
      expect(subagentDoing(view({ state, lastKnown: { state: "running" } }), open)).toBeNull();
    }
  });

  it("points to the first request of its own still open", () => {
    const ask = (id: string, from: string | undefined, resolution: unknown = null) =>
      ({ kind: "permission", id, title: id, resolution, ...(from !== undefined ? { subagent: { id: from, title: null } } : {}) }) as unknown as ChatBlock;
    const mine = running.id;
    expect(subagentAsk(running, [ask("session's", undefined), ask("other's", "root/d"), ask("answered", mine, { status: "withdrawn" }), ask("p1", mine), ask("p2", mine)])?.id).toBe("p1");
    expect(subagentAsk(running, [ask("session's", undefined)])).toBeNull();
  });
});

describe("cancelOffered", () => {
  it("only where the agent granted it, and only while there is work to cancel", () => {
    expect(cancelOffered(view({ cancel: true, state: { state: "running" } }))).toBe(true);
    expect(cancelOffered(view({ cancel: true, state: { state: "unknown" }, lastKnown: { state: "running" } }))).toBe(true);
    expect(cancelOffered(view({ cancel: false, state: { state: "running" } }))).toBe(false);
    expect(cancelOffered(view({ cancel: true, state: { state: "idle", stopReason: "end_turn" } }))).toBe(false);
  });
});

describe("subagentName", () => {
  it("the parent's label, then its own title, then its role — never blank", () => {
    expect(subagentName(view())).toBe("Explore");
    expect(subagentName(view({ title: null, conversationTitle: "Own" }))).toBe("Own");
    expect(subagentName(view({ title: null, description: "general-purpose" }))).toBe("general-purpose");
    expect(subagentName(view({ title: null }))).toBe("Sub-agent");
  });
});

describe("rosterRows", () => {
  it("tree order: each in announced order, its own under it", () => {
    const a = view({ id: "root/a" as PatchbaySessionId, title: "a" });
    const b = view({ id: "root/b" as PatchbaySessionId, title: "b" });
    const a1 = view({ id: "root/a1" as PatchbaySessionId, parentId: a.id, title: "a1" });
    expect(rosterRows([a, b, a1], ROOT).map((r) => [r.subagent.title, r.depth])).toEqual([
      ["a", 0],
      ["a1", 1],
      ["b", 0],
    ]);
  });
});

describe("where a sub-agent hangs", () => {
  const a = view({ id: "root/a" as PatchbaySessionId });
  const b = view({ id: "root/a/b" as PatchbaySessionId, parentId: a.id });
  const c = view({ id: "root/a/b/c" as PatchbaySessionId, parentId: b.id });
  const roster = [a, c, b];

  it("its parents, the outermost first, the session itself not one of them", () => {
    expect(subagentAncestors(roster, a)).toEqual([]);
    expect(subagentAncestors(roster, c)).toEqual([a, b]);
  });

  it("a transcript's own sub-agent is one this session started — not a nested one's, not its parent", () => {
    expect(ownSubagent(roster, ROOT)(a.id)).toBe(a);
    expect(ownSubagent(roster, ROOT)(b.id)).toBeUndefined();
    expect(ownSubagent(roster, a.id)(b.id)).toBe(b);
    expect(ownSubagent(roster, a.id)(ROOT)).toBeUndefined();
  });
});

describe("the two chips", () => {
  const running = view({ state: { state: "running" } });
  const waiting = view({ state: { state: "requires_action" } });
  const lost = view({ state: { state: "unknown" }, lastKnown: { state: "running" } });
  const done = view({ state: { state: "idle" } });

  it("the full roster's chip only counts them", () => {
    expect(rosterLabel([done])).toBe("1 sub-agent");
    expect(rosterLabel([running, waiting, done])).toBe("3 sub-agents");
  });

  it("the at-work chip says what they do, with the most urgent look: waiting, then running, then unconfirmed", () => {
    expect(atWorkSummary([running])).toEqual({ label: "1 running", look: { mark: "running" } });
    expect(atWorkSummary([running, waiting])).toEqual({ label: "1 running · 1 waiting on you", look: { mark: "waiting" } });
    expect(atWorkSummary([running, lost])).toEqual({ label: "1 running · 1 not confirmed", look: { mark: "running" } });
    expect(atWorkSummary([lost])).toEqual({ label: "1 not confirmed", look: { mark: "unknown", last: "running" } });
  });

  it("at work means every one with a mark, flat, in the full roster's order", () => {
    const parent = view({ id: "root/p" as PatchbaySessionId, state: { state: "idle" } });
    const nested = view({ id: "root/p/n" as PatchbaySessionId, parentId: parent.id, state: { state: "running" } });
    const later = view({ id: "root/l" as PatchbaySessionId, state: { state: "requires_action" } });
    const never = view({ id: "root/x" as PatchbaySessionId, state: null, lastKnown: null });
    const gone = view({ id: "root/g" as PatchbaySessionId, state: null, lastKnown: { state: "requires_action" } });
    expect(atWorkRows([parent, later, nested, never, gone], ROOT)).toEqual([
      { subagent: nested, depth: 0 },
      { subagent: later, depth: 0 },
      { subagent: gone, depth: 0 },
    ]);
    expect(atWorkRows([parent], ROOT)).toEqual([]);
  });
});

describe("knobText", () => {
  it("the setting's name and the chosen value's — or the value as sent", () => {
    const options = [
      { value: "haiku", name: "Haiku" },
      { value: "opus", name: "Opus" },
    ];
    expect(knobText({ id: "model", name: "Model", type: "select", currentValue: "haiku", options })).toBe("Model: Haiku");
    expect(knobText({ id: "agent", name: "Agent", type: "select", currentValue: "general-purpose", options: [] })).toBe("Agent: general-purpose");
    expect(knobText({ id: "t", name: "Think", type: "boolean", currentValue: true })).toBe("Think: on");
  });
});
