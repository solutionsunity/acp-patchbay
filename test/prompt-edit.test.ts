// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Editing a sent prompt (#185, #91): a fork before it, at a cursor the agent
// announced there (ACP's session cursors), the prompt's words put in the
// fork's composer — never sent. One rule says where (prompt-edit.ts); the
// stream places each cursor on the block its anchor names, and never by a
// guess; the agent's refusal of a cursor takes it out of the offer.
import { beforeEach, describe, expect, it } from "vitest";
import { fakeAgent, fakeConfig } from "./support/fake-agent";
import { tempDir } from "./support/teardown";
import { orchestratorHarness } from "./support/orchestrator-harness";
import { readUpdate } from "./support/read-update";
import { waitFor } from "./support/wait-for";
import type { FakeAgentScript } from "./fake-agent/main";
import type { SessionUpdate } from "../src/orchestrator/acp";
import { promptEdit } from "../src/shared/prompt-edit";
import { initialAgentViewState, reduceAgentView, type ChatBlock, type CursorView, type UserBlock } from "../src/shared/protocol";
import type { PatchbayAgentId, PatchbaySessionId } from "../src/shared/ids";

let cwd: string;
beforeEach(async () => {
  cwd = await tempDir("patchbay-edit-");
});

const user = (id: string, text: string): ChatBlock => ({ kind: "user", id, parts: [{ kind: "text", text }] });
const said = (id: string): ChatBlock => ({ kind: "text", id, text: "answer" });
const turnEnd = (id: string): ChatBlock => ({ kind: "turnEnd", id, startedAt: null, endedAt: null, stopReason: "end_turn", usage: null });
const cursor = (over: Partial<CursorView>): CursorView => ({ cursorId: "c", blockId: "u2", position: "before", fork: true, ...over });

describe("promptEdit — where a prompt can be edited", () => {
  const blocks = [user("u1", "first"), said("t1"), turnEnd("e1"), user("u2", "second"), said("t2")];

  it("at a fork cursor before the prompt, or after the last entity before it — a turn's end is no entity", () => {
    expect(promptEdit(blocks, [cursor({})], "u2", true)).toEqual({ kind: "fork", cursorId: "c" });
    expect(promptEdit(blocks, [cursor({ blockId: "t1", position: "after" })], "u2", true)).toEqual({ kind: "fork", cursorId: "c" });
  });

  it("the first prompt has nothing to fork at: a new session", () => {
    expect(promptEdit(blocks, [], "u1", true)).toEqual({ kind: "new" });
  });

  it("nowhere else: no cursor there, one the agent no longer forks at, one after an earlier entity, a block that is no prompt, an agent that doesn't fork", () => {
    expect(promptEdit(blocks, [], "u2", true)).toBeNull();
    expect(promptEdit(blocks, [cursor({ fork: false })], "u2", true)).toBeNull();
    expect(promptEdit(blocks, [cursor({ blockId: "u1", position: "after" })], "u2", true)).toBeNull();
    expect(promptEdit(blocks, [cursor({ blockId: "t1" })], "t1", true)).toBeNull();
    const injected: ChatBlock = { kind: "user", id: "inj", parts: [{ kind: "text", text: "<task-notification/>" }], injected: true };
    expect(promptEdit([...blocks, injected], [cursor({ blockId: "inj" })], "inj", true)).toBeNull();
    expect(promptEdit(blocks, [cursor({})], "u2", false)).toBeNull();
    expect(promptEdit(blocks, [], "u1", false)).toBeNull();
  });
});

describe("the edited prompt waiting for its composer", () => {
  it("waits until a composer takes it; a taking of an older one leaves a newer one waiting", () => {
    const prompt: UserBlock = { kind: "user", id: "u1", parts: [{ kind: "text", text: "x" }] };
    const at = "s2" as PatchbaySessionId;
    let s = reduceAgentView(initialAgentViewState, { kind: "composerPrefilled", patchbaySessionId: at, from: "s1" as PatchbaySessionId, prompt });
    expect(s.composerPrefill).toMatchObject({ seq: 1, patchbaySessionId: at });
    s = reduceAgentView(s, { kind: "composerPrefilled", patchbaySessionId: at, from: "s1" as PatchbaySessionId, prompt });
    s = reduceAgentView(s, { kind: "composerPrefillTaken", seq: 1 });
    expect(s.composerPrefill?.seq).toBe(2);
    s = reduceAgentView(s, { kind: "composerPrefillTaken", seq: 2 });
    expect(s.composerPrefill).toBeNull();
  });
});

const AGENT = "edit" as PatchbayAgentId;
const chunk = (sessionUpdate: "user_message_chunk" | "agent_message_chunk", messageId: string, text: string): SessionUpdate => ({
  sessionUpdate,
  messageId,
  content: { type: "text", text },
});
const forkCursor = (cursorId: string, anchor: Record<string, unknown>): SessionUpdate =>
  ({ sessionUpdate: "cursor_update", cursorId, capabilities: { fork: {} }, anchor }) as SessionUpdate;

/** A session the agent replays with message ids and a fork cursor before
 * its second prompt — as Claude's adapter does after a load. */
async function replayed(script: Partial<FakeAgentScript> = {}) {
  const full: FakeAgentScript = {
    declare: { loadSession: true, sessionCapabilities: { fork: {} } },
    turn: [{ type: "chunk", text: "answer" }],
    forkCursors: { "before:u-2": 1 },
    loadReplay: {
      replay: [
        { update: chunk("user_message_chunk", "u-1", "first question") },
        { update: chunk("agent_message_chunk", "a-1", "first answer") },
        { update: chunk("user_message_chunk", "u-2", "second question") },
        { update: forkCursor("before:u-2", { type: "user_message", messageId: "u-2", position: "before" }) },
        { update: chunk("agent_message_chunk", "a-2", "second answer") },
        // anchored to nothing this transcript holds: never placed
        { update: forkCursor("before:u-9", { type: "user_message", messageId: "u-9", position: "before" }) },
      ],
      after: [],
    },
    ...script,
  };
  const h = orchestratorHarness(cwd);
  await h.saveAgent(fakeConfig(AGENT, full));
  await h.orchestrator.gates.connect(AGENT);
  const id = await h.orchestrator.sessionGates.create(AGENT, "Fake Agent", cwd);
  await h.orchestrator.sessionGates.prompt(id, { text: "first question" });
  await h.orchestrator.sessionGates.reload(id);
  const state = () => h.agentView.state();
  const prompts = () => (state().transcripts[id] ?? []).filter((b): b is UserBlock => b.kind === "user");
  return { h, id, state, prompts };
}

describe("editing a sent prompt, end to end", () => {
  it("a replayed cursor is placed before its prompt; Edit forks there and puts the prompt in the fork's composer, sending nothing", async () => {
    const { h, id, state, prompts } = await replayed();
    const second = prompts()[1]!;
    expect(state().cursors[id]).toEqual([{ cursorId: "before:u-2", blockId: second.id, position: "before", fork: true }]);

    const sessionsBefore = state().sessions.length;
    await h.orchestrator.editPrompt(id, second.id);
    const fork = state().sessions.find((s) => s.forkedFrom === id)!;
    expect(state().sessions).toHaveLength(sessionsBefore + 1);
    expect(state().activePatchbaySessionId).toBe(fork.id);
    expect(state().composerPrefill).toMatchObject({ patchbaySessionId: fork.id, from: id, prompt: { id: second.id } });
    // nothing was sent in the fork (its history is the agent's: this fake
    // replays one script for every session it loads), and the original is
    // as it was
    expect(state().activeTurn[fork.id]).toBeUndefined();
    expect(prompts()).toHaveLength(2);
    await h.orchestrator.pool.stop(AGENT);
  });

  it("the first prompt opens a new session with its words", async () => {
    const { h, id, state, prompts } = await replayed();
    await h.orchestrator.editPrompt(id, prompts()[0]!.id);
    const opened = state().activePatchbaySessionId!;
    expect(opened).not.toBe(id);
    expect(state().sessions.find((s) => s.id === opened)?.forkedFrom).toBeUndefined();
    expect(state().composerPrefill).toMatchObject({ patchbaySessionId: opened, from: id, prompt: { id: prompts()[0]!.id } });
    await h.orchestrator.pool.stop(AGENT);
  });

  it("live: a prompt the agent doesn't report back is edited at the cursor after what came before it", async () => {
    const { h, id, state, prompts } = await replayed();
    const sessionId = h.orchestrator.sessions.sessionIdOf(id)!;
    h.orchestrator.sessions.handleUpdate(AGENT, sessionId, readUpdate(chunk("agent_message_chunk", "a-3", "a later word")));
    await h.orchestrator.sessionGates.prompt(id, { text: "third question" });
    h.orchestrator.sessions.handleUpdate(AGENT, sessionId, readUpdate(forkCursor("before:u-3", { type: "agent_message", messageId: "a-3", position: "after" })));
    const third = prompts().at(-1)!;
    expect(promptEdit(state().transcripts[id]!, state().cursors[id]!, third.id, true)).toEqual({ kind: "fork", cursorId: "before:u-3" });
    await h.orchestrator.pool.stop(AGENT);
  });

  it("a cursor the agent refuses (-32602) is no longer offered, and no session is opened", async () => {
    const { h, id, state, prompts } = await replayed({ forkCursors: {} });
    const sessionsBefore = state().sessions.length;
    await h.orchestrator.editPrompt(id, prompts()[1]!.id);
    await waitFor(() => state().cursors[id]?.[0]?.fork === false);
    expect(state().sessions).toHaveLength(sessionsBefore);
    expect(state().composerPrefill).toBeNull();
    await h.orchestrator.pool.stop(AGENT);
  });

  it("a later update changes only whether the agent forks there — the cursor never moves", async () => {
    const { h, id, state, prompts } = await replayed();
    const sessionId = h.orchestrator.sessions.sessionIdOf(id)!;
    h.orchestrator.sessions.handleUpdate(AGENT, sessionId, readUpdate({ sessionUpdate: "cursor_update", cursorId: "before:u-2", capabilities: null, anchor: { type: "agent_message", messageId: "a-1", position: "after" } }));
    expect(state().cursors[id]).toEqual([{ cursorId: "before:u-2", blockId: prompts()[1]!.id, position: "before", fork: false }]);
    await h.orchestrator.pool.stop(AGENT);
  });
});

describe("a fork at a cursor patchbay never offered", () => {
  it("is refused before anything reaches the agent", async () => {
    const h = orchestratorHarness(cwd);
    await h.orchestrator.pool.connect(fakeAgent({ declare: { sessionCapabilities: { fork: {} } }, forkCursors: { x: 0 } }, AGENT, cwd));
    const id: PatchbaySessionId = await h.orchestrator.sessionGates.create(AGENT, "Fake Agent", cwd);
    await expect(h.orchestrator.sessionGates.fork(id, "t", "x")).rejects.toThrow("doesn't fork at cursor x");
    await h.orchestrator.pool.stop(AGENT);
  });
});
