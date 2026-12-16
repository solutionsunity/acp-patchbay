// P4 gate: session/new → prompt → streamed session/update → transcript;
// stop turn; close; slash-command advertisement; render cache rebuilt
// wholesale from session/load replay after a crash. Sessions are the
// agent's truth: patchbay persists no index and no transcripts.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { echoed } from "./support/transcript";
import { crashSwitch, fakeAgent, fakeConfig, fakeSessionRecord, heldFakeSession } from "./support/fake-agent";
import { atTestEnd, tempDir } from "./support/teardown";
import { SETTLE, waitFor } from "./support/wait-for";
import { assertKind } from "./support/assert-kind";
import { ATTACHMENTS_DIR, imageFileName } from "../src/orchestrator/attachments";
import type { LaunchSpec } from "../src/orchestrator/pool";
import { harnessEnvelopeTag } from "../src/orchestrator/session-stream";
import { sessionsActiveToday } from "../src/orchestrator/session-stats";
import { MemoryKV } from "../src/orchestrator/stores/kv";
import { SessionContinuityStore } from "../src/orchestrator/stores/session-continuity";
import {
  attaching,
  DEFAULT_PREFERENCES,
  type AgentViewEvent,
  type ChatBlock,
  userPartsText,
} from "../src/shared/protocol";
import type { FakeAgentScript } from "./fake-agent/main";
import { readUpdate } from "./support/read-update";
import { orchestratorHarness, type OrchestratorHarnessOptions } from "./support/orchestrator-harness";
import { methods, type SessionUpdate } from "../src/orchestrator/acp";
import type { PatchbayAgentId, PatchbayMcpServerId, PatchbaySessionId } from "../src/shared/ids";
import { deriveTranscript } from "../src/webview/agent-view/chat/view-model";
import { STORAGE_KEYS } from "../src/orchestrator/stores/storage-keys";


// A fresh cwd per test: the fake agent's session ids restart at "fake-1" on
// every spawn, so a shared cwd would let unrelated tests' persisted replay
// files collide on disk.
let cwd: string;
beforeEach(async () => {
  cwd = await tempDir("patchbay-sm-");
  for (const root of ROOTS) await mkdir(at(root), { recursive: true });
});

const spec = (script: FakeAgentScript, patchbayAgentId = "fake"): LaunchSpec => fakeAgent(script, patchbayAgentId, cwd);

/** Words that place the staged chips of these ids ahead of them — the way
 * the composer sends a prompt whose tokens sit in front of its text. */
const placing = (text: string, ...chipIds: string[]) => ({
  text,
  parts: [...chipIds.map((id) => ({ kind: "chip" as const, id })), { kind: "text" as const, text }],
});

/** The window's orchestrator, its sessions side under the names these
 * tests read. `machineKV` is shared to play a window reload; `inPanels` are
 * the sessions shown in their own panels. */
function harness(opts: Pick<OrchestratorHarnessOptions, "machineKV" | "workspaceRoots" | "ports"> = {}) {
  const h = orchestratorHarness(cwd, opts);
  const o = h.orchestrator;
  // the chat view open, following the active session: a turn finished
  // anywhere else is unseen
  o.noteSurface("chat-view", { visible: true, own: null });
  const told = vi.spyOn(o.ipcHost, "notifyRootsChanged");
  // Every event the view's state took, in order — patched, or in a
  // replay's window folded in silently and closed by one resync. Wrapped by
  // hand: a test's own spy on either then wraps this.
  const took: AgentViewEvent[] = [];
  const silent: AgentViewEvent[] = [];
  const emit = o.agentView.emit.bind(o.agentView);
  const emitSilent = o.agentView.emitSilent.bind(o.agentView);
  o.agentView.emit = (...events) => (took.push(...events), emit(...events));
  o.agentView.emitSilent = (...events) => (took.push(...events), silent.push(...events), emitSilent(...events));
  return {
    orchestrator: o,
    pool: o.pool,
    /** The agent up, as a user meets it: connected, its list synced. */
    connect: async (launch: LaunchSpec) => {
      await o.pool.connect(launch);
      await o.listsSynced();
    },
    sessions: o.sessions,
    gates: o.sessionGates,
    capabilityTracker: o.capabilityTracker,
    files: h.stores.sessionFiles,
    stores: h.stores,
    events: () => [...took],
    state: h.agentView.state,
    settings: h.settings,
    workspaceRoots: h.workspaceRoots,
    saveAgent: h.saveAgent,
    inPanels: h.inPanels,
    /** The free-check probes the window opened — sessions of its own. */
    probes: h.probes,
    /** The attach tokens whose servers were told their roots moved, in order. */
    rootsTold: () => told.mock.calls.map(([token]) => token),
    /** The sessions those tokens name. */
    rootsChanged: () => told.mock.calls.map(([token]) => o.sessions.sessionOfToken(token)),
    /** Events folded into the view's state without a patch — a replay's. */
    silentEvents: () => [...silent],
    /** Whole-state swaps the view was sent. */
    resyncCount: h.agentView.snapshots,
    /** The missing saved roots in each saved-roots change Settings was sent. */
    savedRootsMissing: () =>
      h.settings.events().flatMap((e) => (e.kind === "savedRootsChanged" ? [e.savedRoots.missing] : [])),
  };
}
type Harness = ReturnType<typeof harness>;

/** A logout the window witnessed: the agent's lock, raised through its one
 * writer. */
function logOut(h: Harness, patchbayAgentId: string): void {
  h.orchestrator.agents.noteAuthWireFact(patchbayAgentId as PatchbayAgentId, methods.agent.logout, "ok", new Date().toISOString());
}

/** A login that went out after the lock: the evidence that clears it. */
function logIn(h: Harness, patchbayAgentId: string): void {
  const lockedAt = Date.parse(h.stores.authLocks.lockFor(patchbayAgentId as PatchbayAgentId)!.at);
  h.orchestrator.agents.noteAuthWireFact(patchbayAgentId as PatchbayAgentId, methods.agent.authenticate, "ok", new Date(lockedAt + 1).toISOString());
}

/** A window whose idle reaper is set to one minute, on a clock the test
 * moves. The reaper sweeps once a minute on the window's own count, so a
 * session left alone is released by the first sweep after its idle minute:
 * `idlePasses` moves the clock by both. */
async function reaperHarness() {
  vi.useFakeTimers({ toFake: ["setInterval", "Date"], shouldAdvanceTime: true });
  atTestEnd(() => vi.useRealTimers());
  const h = harness();
  await h.orchestrator.preferences.set({ idleCloseMinutes: 1 });
  return { ...h, idlePasses: () => vi.advanceTimersByTimeAsync(120_000) };
}

/** A root the tests name, as a real folder in the test's own: every root
 * is checked on disk. Those in ROOTS exist; any other is gone. */
const at = (path: string): string => join(cwd, ...path.split("/").filter(Boolean));
const ROOTS = ["/repo/backend", "/repo/extra", "/repo/second", "/repo/third", "/src/odoo", "/src/lib", "/other/root", "/third", "/stale/root"];

/** Settles once the session's turn is on the wire: its user message written
 * and its prompt sent (the two happen together), its end not yet landed. A
 * test acting mid-turn waits here, never on a guessed delay. */
async function untilTurnOnWire(h: ReturnType<typeof harness>, patchbaySessionId: PatchbaySessionId): Promise<void> {
  await vi.waitFor(() => expect(h.state().activeTurn[patchbaySessionId]).toBeDefined(), SETTLE);
}

function textOf(block: ChatBlock | undefined): string {
  return block !== undefined && (block.kind === "text" || block.kind === "thought")
    ? block.text
    : "";
}

/** An agent on which roots work end to end: it advertises
 * `additionalDirectories` (the spec forbids sending the field otherwise)
 * and `session/resume` (the one re-apply rung after a turn). */
const ROOTS_CAPS = { sessionCapabilities: { additionalDirectories: {}, resume: {} } } as const;
const LIST_CAPS = { sessionCapabilities: { list: {}, delete: {} } } as const;
const LOAD_LIST_ROOTS_CAPS = { loadSession: true, sessionCapabilities: { list: {}, additionalDirectories: {}, resume: {} } } as const;

describe("SessionsStore", () => {
  // The roots chip read "has turns" from the transcript it had loaded,
  // while the store re-applies by its own fact — the two disagreed on a
  // session whose transcript wasn't loaded yet. The row now carries the
  // store's fact, and one reading decides from it on both sides.
  it("the erase takes every session's saved facts and the files it was given (#135)", async () => {
    const kv = new MemoryKV();
    const h = harness({ machineKV: kv });
    await h.connect(spec({}, "er1"));
    const patchbaySessionId = await h.gates.create("er1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "keep me" });
    const file = await h.files.put("er1" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!, cwd, "chip-1.png", "cG5n");
    await h.sessions.eraseAll();
    await expect(stat(file)).rejects.toThrow();
    expect(new SessionContinuityStore(kv).list()).toEqual([]);
    await h.pool.stop("er1" as PatchbayAgentId);
  });

  // New chat on an empty session whose connection died revives that row —
  // and the pane waited for a sessionCreated a revive never sends.
  it("a New chat that revives the agent's empty session closes its connect pane (#135)", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("nc1", {}));
    await h.orchestrator.startChat("nc1" as PatchbayAgentId);
    const draft = h.state().activePatchbaySessionId!;
    expect(h.state().chatConnect).toBeNull();
    await h.orchestrator.gates.stop("nc1" as PatchbayAgentId);

    await h.orchestrator.startChat("nc1" as PatchbayAgentId);
    expect(h.state().activePatchbaySessionId).toBe(draft);
    expect(h.state().sessions).toHaveLength(1);
    expect(h.state().chatConnect).toBeNull();
    await h.pool.stop("nc1" as PatchbayAgentId);
  });

  it("a session's row says whether it has had a turn — the store's fact, from its first prompt on (#135)", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "ok" }] }, "ht1"));
    const patchbaySessionId = await h.gates.create("ht1" as PatchbayAgentId, "Fake Agent", cwd);
    expect(h.state().sessions[0]).toMatchObject({ id: patchbaySessionId, hasTurns: false });
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    expect(h.state().sessions[0]).toMatchObject({ hasTurns: true, title: "first" });
    await h.gates.prompt(patchbaySessionId, { text: "second" });
    // said once: the second prompt moves nothing
    expect(h.events().filter((e) => e.kind === "sessionRefreshed" && e.hasTurns === true)).toHaveLength(1);
    await h.pool.stop("ht1" as PatchbayAgentId);
  });

  it("streams a full turn into the transcript and clears live on completion", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "hi " }, { type: "chunk", text: "there" }] }, "sm1"));
    const patchbaySessionId = await h.gates.create("sm1" as PatchbayAgentId, "Fake Agent", cwd);

    const state1 = h.state();
    expect(state1.sessions).toHaveLength(1);
    expect(state1.activePatchbaySessionId).toBe(patchbaySessionId);
    expect(state1.transcripts[patchbaySessionId]).toEqual([]);

    await h.gates.prompt(patchbaySessionId, { text: "go go go" });

    const state2 = h.state();
    const blocks = state2.transcripts[patchbaySessionId]!;
    expect(blocks[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "go go go" }] });
    expect(textOf(blocks[1])).toBe("hi there");
    expect(state2.sessions[0]?.busy).toEqual([]);
    // first prompt on an untitled session derives its title
    expect(state2.sessions[0]?.title).toBe("go go go");

    await h.pool.stop("sm1" as PatchbayAgentId);
  });

  // A chat started twice before the first lands (a double click, the
  // palette and "+") is one new session, not two blank shells.
  it("a second new session asked for while the first is on the wire is the same session", async () => {
    const h = harness();
    await h.connect(spec({}, "sm-join"));
    const newSessions = vi.spyOn(h.pool, "newSession");
    const [first, second] = await Promise.all([
      h.gates.create("sm-join" as PatchbayAgentId, "Fake Agent", cwd),
      h.gates.create("sm-join" as PatchbayAgentId, "Fake Agent", cwd),
    ]);
    expect(second).toBe(first);
    // in the window's folder — the agent's free check opens its own elsewhere
    expect(newSessions.mock.calls.filter(([, sessionCwd]) => sessionCwd === cwd)).toHaveLength(1);
    expect(h.state().sessions.map((s) => s.id)).toEqual([first]);
    await h.pool.stop("sm-join" as PatchbayAgentId);
  });

  it("renders tool calls, plans, and advertised commands", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            { type: "toolCall", id: "t1", title: "Reading file" },
            { type: "toolDone", id: "t1" },
            { type: "plan", entries: [{ content: "step one", status: "completed" }, { content: "step two", status: "in_progress" }] },
            { type: "commands", names: ["review", "deploy"] },
          ],
        },
        "sm2",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm2" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "do the thing" });

    const state = h.state();
    const blocks = state.transcripts[patchbaySessionId]!;
    const toolBlock = blocks.find((b) => b.kind === "toolCall");
    expect(toolBlock).toMatchObject({ title: "Reading file", status: "completed" });

    // A plan is session-level state (ui-rendering-strategy § Plans): it
    // replaces the session's checklist and never enters the transcript.
    expect(state.plans[patchbaySessionId]).toEqual([
      {
        planId: null,
        type: "items",
        entries: [
          { content: "step one", status: "completed", priority: "medium" },
          { content: "step two", status: "in_progress", priority: "medium" },
        ],
      },
    ]);
    expect(state.commandsBySession[patchbaySessionId]).toEqual([
      { name: "review", description: "fake review" },
      { name: "deploy", description: "fake deploy" },
    ]);

    await h.pool.stop("sm2" as PatchbayAgentId);
  });

  it("plans by their ids: each update its id's whole plan, newest first, even of another type; a removal drops one, an unknown id nothing; a reload rebuilds them", async () => {
    const h = harness();
    const agent = "pl1" as PatchbayAgentId;
    const step = (update: SessionUpdate) => ({ type: "update" as const, update });
    const a = { content: "step a", status: "completed" as const, priority: "medium" as const };
    const b = { content: "step b", status: "pending" as const, priority: "medium" as const };
    await h.connect(
      spec(
        {
          declare: { loadSession: true },
          turn: [
            step({ sessionUpdate: "plan_update", plan: { type: "items", planId: "plan", entries: [{ ...a, status: "in_progress" }, b] } }),
            step({ sessionUpdate: "plan_update", plan: { type: "markdown", planId: "plan-mode", content: "## Do it" } }),
            step({ sessionUpdate: "plan_update", plan: { type: "items", planId: "plan", entries: [a, b] } }),
            step({ sessionUpdate: "plan_update", plan: { type: "markdown", planId: "design", content: "## Shape" } }),
            step({ sessionUpdate: "plan_update", plan: { type: "items", planId: "design", entries: [b] } }),
            step({ sessionUpdate: "plan_removed", planId: "never-sent" }),
            step({ sessionUpdate: "plan_removed", planId: "plan-mode" }),
          ],
        },
        "pl1",
      ),
    );
    const id = await h.gates.create(agent, "Fake Agent", cwd);
    await h.gates.prompt(id, { text: "plan it" });
    const expected = [
      { planId: "design", type: "items", entries: [b] },
      { planId: "plan", type: "items", entries: [a, b] },
    ];
    expect(h.state().plans[id]).toEqual(expected);
    expect(h.state().transcripts[id]!.some((block) => block.kind === "carried")).toBe(false);

    await h.gates.reload(id);
    expect(h.state().plans[id]).toEqual(expected);
    await h.pool.stop(agent);
  });

  it("stop turn cancels and reports live=false with no crash", async () => {
    const h = harness();
    await h.connect(
      spec(
        { turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }, { type: "chunk", text: "c" }], stepDelayMs: 150 },
        "sm3",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm3" as PatchbayAgentId, "Fake Agent", cwd);

    const promptDone = h.gates.prompt(patchbaySessionId, { text: "long turn" }).catch((err: unknown) => err);
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.stop(patchbaySessionId);
    expect(await promptDone).toMatchObject({ by: "stop" });

    expect(h.state().sessions[0]?.busy).toEqual([]);
    await h.pool.stop("sm3" as PatchbayAgentId);
  });

  // A Stop pauses what is held (#196): the words written behind the stopped
  // turn stay, unsent, until the user sends them — or a prompt the user
  // sends goes first, and they follow it.
  describe("a Stop pauses the held prompts (#196)", () => {
    const users = (h: ReturnType<typeof harness>, id: PatchbaySessionId) =>
      (h.state().transcripts[id] ?? []).flatMap((b) => (b.kind === "user" ? [userPartsText(b.parts)] : []));
    const stopWithHeld = async (h: ReturnType<typeof harness>, agent: string) => {
      await h.connect(spec({ turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }], stepDelayMs: 150 }, agent));
      const id = await h.gates.create(agent as PatchbayAgentId, "Fake Agent", cwd);
      const first = h.gates.prompt(id, { text: "first" }).catch(() => {});
      await untilTurnOnWire(h, id);
      await h.gates.prompt(id, { text: "held one" });
      await h.gates.prompt(id, { text: "held two" });
      await h.gates.stop(id);
      await first;
      return id;
    };

    it("the held words stay, the front one waiting for the user — nothing goes on its own", async () => {
      const h = harness();
      const id = await stopWithHeld(h, "sp1");
      await new Promise((r) => setTimeout(r, 400));
      expect(h.state().promptQueue[id]).toMatchObject([{ text: "held one", stopped: true }, { text: "held two" }]);
      expect(h.state().promptQueue[id]![1]!.stopped).toBeUndefined();
      expect(users(h, id)).toEqual(["first"]);
      // the user's Send: the queue goes on as it would have
      h.gates.sendHeld(id, h.state().promptQueue[id]![0]!.id);
      await vi.waitFor(() => expect(users(h, id)).toEqual(["first", "held one", "held two"]), SETTLE);
      expect(h.state().promptQueue[id] ?? []).toEqual([]);
      await h.pool.stop("sp1" as PatchbayAgentId);
    }, 15000);

    it("a prompt sent while they wait goes first, and the held words after it", async () => {
      const h = harness();
      const id = await stopWithHeld(h, "sp2");
      await h.gates.prompt(id, { text: "new" });
      await vi.waitFor(() => expect(users(h, id)).toEqual(["first", "new", "held one", "held two"]), SETTLE);
      expect(h.state().promptQueue[id] ?? []).toEqual([]);
      await h.pool.stop("sp2" as PatchbayAgentId);
    }, 15000);

    it("removing the waiting words passes the wait to the next — removing the last ends it", async () => {
      const h = harness();
      const id = await stopWithHeld(h, "sp3");
      h.gates.removeHeld(id, h.state().promptQueue[id]![0]!.id);
      expect(h.state().promptQueue[id]).toMatchObject([{ text: "held two", stopped: true }]);
      await new Promise((r) => setTimeout(r, 400));
      expect(users(h, id)).toEqual(["first"]);
      h.gates.removeHeld(id, h.state().promptQueue[id]![0]!.id);
      expect(h.state().promptQueue[id] ?? []).toEqual([]);
      // nothing held: the next prompt is a turn at once
      await h.gates.prompt(id, { text: "next" });
      expect(users(h, id)).toEqual(["first", "next"]);
      await h.pool.stop("sp3" as PatchbayAgentId);
    }, 15000);

    it("the wait outlives the window: the saved row keeps it", async () => {
      const kv = new MemoryKV();
      const h = harness({ machineKV: kv });
      await stopWithHeld(h, "sp4");
      const row = new SessionContinuityStore(kv).list()[0]!;
      expect(row.queue).toMatchObject([{ text: "held one", stopped: true }, { text: "held two" }]);
      await h.pool.stop("sp4" as PatchbayAgentId);
    }, 15000);
  });

  // ACP: after session/cancel the agent MUST answer the prompt — the turn
  // waits for that answer, however long the agent takes to wind down; no
  // clock ends it. It reads "stopping" meanwhile.
  it("a stopped turn waits for its agent's answer, reading stopping meanwhile", async () => {
    const h = harness();
    await h.connect(
      spec({ turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }], stepDelayMs: 150, cancelDelayMs: 1200 }, "slowstop"),
    );
    const patchbaySessionId = await h.gates.create("slowstop" as PatchbayAgentId, "Fake Agent", cwd);
    const promptDone = h.gates.prompt(patchbaySessionId, { text: "long turn" }).catch((err: unknown) => err);
    await untilTurnOnWire(h, patchbaySessionId);
    const stopped = Date.now();
    const stop = h.gates.stop(patchbaySessionId);
    await vi.waitFor(() => expect(h.state().sessions[0]?.busy).toEqual(["stopping"]), SETTLE);
    await stop;
    expect(Date.now() - stopped).toBeGreaterThanOrEqual(1200);
    expect(await promptDone).toMatchObject({ by: "stop" });
    expect(h.events().filter((e) => e.kind === "turnEnded").at(-1)).toMatchObject({ stopReason: "cancelled" });
    expect(h.state().sessions[0]?.busy).toEqual([]);
    await h.pool.stop("slowstop" as PatchbayAgentId);
  });

  it("Stop again ends a stopping turn here — and a close never waits for the agent's answer", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }],
          stepDelayMs: 150,
          cancelDelayMs: 30_000,
          declare: { sessionCapabilities: { close: {} } },
        },
        "nostop",
      ),
    );
    const first = await h.gates.create("nostop" as PatchbayAgentId, "Fake Agent", cwd);
    const firstDone = h.gates.prompt(first, { text: "long turn" }).catch((err: unknown) => err);
    await untilTurnOnWire(h, first);
    void h.gates.stop(first);
    await vi.waitFor(() => expect(h.state().sessions.find((s) => s.id === first)?.busy).toEqual(["stopping"]), SETTLE);
    let at = Date.now();
    await h.gates.stop(first);
    expect(Date.now() - at).toBeLessThan(1000);
    expect(await firstDone).toMatchObject({ by: "stop" });

    const second = await h.gates.create("nostop" as PatchbayAgentId, "Fake Agent", cwd);
    const secondDone = h.gates.prompt(second, { text: "long turn" }).catch((err: unknown) => err);
    await untilTurnOnWire(h, second);
    at = Date.now();
    await h.gates.close(second);
    expect(Date.now() - at).toBeLessThan(1000);
    expect(await secondDone).toMatchObject({ by: "close" });
    const kinds = h.events().map((e) => e.kind);
    expect(kinds.lastIndexOf("turnEnded")).toBeLessThan(kinds.lastIndexOf("sessionClosed"));
    await h.pool.stop("nostop" as PatchbayAgentId);
  });

  // ACP is one prompt per turn: a send landing mid-turn queues (removable
  // row), drains one per turn end, and Stop clears the whole queue.
  it("a prompt sent mid-turn queues and fires when the turn ends", async () => {
    const h = harness();
    await h.connect(
      spec(
        { turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }], stepDelayMs: 150 },
        "smq1",
      ),
    );
    const patchbaySessionId = await h.gates.create("smq1" as PatchbayAgentId, "Fake Agent", cwd);

    const promptDone = h.gates.prompt(patchbaySessionId, { text: "first" });
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.prompt(patchbaySessionId, { text: "second" }); // resolves immediately: queued
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "second" }]);
    await promptDone;

    // the drain fired the queued prompt as a real turn
    const users = () => h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "user");
    await vi.waitFor(() => expect(users().map((b) => b.kind === "user" && userPartsText(b.parts))).toEqual(["first", "second"]), SETTLE);
    expect(h.state().promptQueue[patchbaySessionId] ?? []).toEqual([]);
    await h.pool.stop("smq1" as PatchbayAgentId);
  });

  it("a held prompt carries the composer's draft; take-back is tail-only, draft-only, and leaves the rest in order", async () => {
    const h = harness();
    await h.connect(
      spec(
        { turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }], stepDelayMs: 150 },
        "smq4",
      ),
    );
    const patchbaySessionId = await h.gates.create("smq4" as PatchbayAgentId, "Fake Agent", cwd);

    const promptDone = h.gates.prompt(patchbaySessionId, { text: "first" });
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.prompt(patchbaySessionId, { text: "second", draft: '{"editor":"second"}' });
    await h.gates.prompt(patchbaySessionId, { text: "third" }); // held before the composer sent drafts
    await h.gates.prompt(patchbaySessionId, { text: "fourth", draft: '{"editor":"fourth"}' });
    const [a, b, c] = h.state().promptQueue[patchbaySessionId]!;
    expect([a, b, c]).toMatchObject([
      { text: "second", draft: '{"editor":"second"}' },
      { text: "third" },
      { text: "fourth", draft: '{"editor":"fourth"}' },
    ]);

    // not the tail — refused, nothing moves
    h.sessions.takeBack(patchbaySessionId, a!.id);
    expect(h.state().promptQueue[patchbaySessionId]).toHaveLength(3);
    // the tail, into a composer already holding words — refused: merging
    // two messages is the user's call, made with Copy
    h.sessions.saveDraft(patchbaySessionId, '{"editor":"typing"}');
    h.sessions.takeBack(patchbaySessionId, c!.id);
    expect(h.state().promptQueue[patchbaySessionId]).toHaveLength(3);
    // into an empty one — it comes back as the draft, the rest keep their order
    h.sessions.saveDraft(patchbaySessionId, "");
    h.sessions.takeBack(patchbaySessionId, c!.id);
    expect(h.state().drafts[patchbaySessionId]).toBe('{"editor":"fourth"}');
    expect(h.state().promptQueue[patchbaySessionId]!.map((q) => q.text)).toEqual(["second", "third"]);
    // the new tail has nothing to come back as — refused, it copies and fires
    h.sessions.saveDraft(patchbaySessionId, "");
    h.sessions.takeBack(patchbaySessionId, b!.id);
    expect(h.state().promptQueue[patchbaySessionId]).toHaveLength(2);

    await promptDone;
    // the held two drain one per turn end
    const users = () => h.state().transcripts[patchbaySessionId]!.filter((x) => x.kind === "user");
    await vi.waitFor(() => expect(users().map((x) => x.kind === "user" && userPartsText(x.parts))).toEqual(["first", "second", "third"]), SETTLE);
    await h.pool.stop("smq4" as PatchbayAgentId);
  });

  // The turn-start door: a sign-out is a running turn's peer — words sent
  // into a signed-out agent hold as visible queue rows (no fabricated user
  // message, nothing on the wire) and fire when a sign-in releases them.
  // The live-caught shape: prompting a reconnected-but-logged-out agent
  // fabricated a phantom "Hi" plus an error turn.
  it("a prompt into a signed-out agent holds at the door and fires on release", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("smq3" as PatchbayAgentId, {}));
    logOut(h, "smq3");
    await h.connect(spec({ turn: [{ type: "chunk", text: "served" }] }, "smq3"));
    const patchbaySessionId = await h.gates.create("smq3" as PatchbayAgentId, "Fake Agent", cwd);

    await h.gates.prompt(patchbaySessionId, { text: "held words" }); // resolves immediately: held
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "held words" }]);
    // nothing fabricated: no user message, no turn
    expect(h.state().transcripts[patchbaySessionId]).toEqual([]);

    logIn(h, "smq3");
    const users = () => h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "user");
    await vi.waitFor(() => expect(users().map((b) => b.kind === "user" && userPartsText(b.parts))).toEqual(["held words"]), SETTLE);
    expect(h.state().promptQueue[patchbaySessionId] ?? []).toEqual([]);
    await h.pool.stop("smq3" as PatchbayAgentId);
  });

  // Issue #202: only a sign-out holds prompts. Any other lock is a word
  // about credentials patchbay can't read — kept in the agent's own config,
  // fixed outside patchbay — and a prompt is the one thing that reads them.
  // The lock below is the reporter's record: a sign-in terminal closed
  // midway (exit 143), restored from the machine store at the next window.
  const FAILED_SIGN_IN = {
    kind: "authRequired" as const,
    method: "terminal-login",
    reason: "login command failed (exit 143) — check the terminal output and try again",
    at: new Date(Date.now() - 1000).toISOString(),
  };
  const restoreLock = async (h: Harness, patchbayAgentId: string) => {
    await h.stores.authLocks.upsert({ id: patchbayAgentId as PatchbayAgentId, lock: { ...FAILED_SIGN_IN } });
    h.orchestrator.agents.publish(patchbayAgentId as PatchbayAgentId);
  };

  it("a prompt under a lock a failed sign-in left goes, completes, and clears it (#202)", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("auth202a" as PatchbayAgentId, {}));
    await restoreLock(h, "auth202a");
    await h.connect(spec({ turn: [{ type: "chunk", text: "served" }] }, "auth202a"));
    const patchbaySessionId = await h.gates.create("auth202a" as PatchbayAgentId, "Fake Agent", cwd);
    const row = () => h.state().agents.find((a) => a.id === "auth202a");
    expect(row()).toMatchObject({ needsAuth: true, promptsHeld: false });

    await h.gates.prompt(patchbaySessionId, { text: "works now" });
    const users = h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "user");
    expect(users.map((b) => b.kind === "user" && userPartsText(b.parts))).toEqual(["works now"]);
    expect(h.state().promptQueue[patchbaySessionId] ?? []).toEqual([]);
    expect(h.stores.authLocks.lockFor("auth202a" as PatchbayAgentId)).toBeNull();
    expect(row()).toMatchObject({ needsAuth: false, promptsHeld: false });
    await h.pool.stop("auth202a" as PatchbayAgentId);
  });

  it("a prompt the agent refuses for its sign-in leaves the lock standing and holds nothing (#202)", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("auth202b" as PatchbayAgentId, {}));
    await restoreLock(h, "auth202b");
    await h.connect(spec({ promptError: { code: -32000, message: "Authentication required" } }, "auth202b"));
    const patchbaySessionId = await h.gates.create("auth202b" as PatchbayAgentId, "Fake Agent", cwd);

    await h.gates.prompt(patchbaySessionId, { text: "still broken" }).catch(() => {});
    // the prompt went: it reached the agent, and the agent's refusal is the lock now
    expect(h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "user")).toHaveLength(1);
    expect(h.stores.authLocks.lockFor("auth202b" as PatchbayAgentId)).toMatchObject({
      kind: "authRequired",
      method: methods.agent.session.prompt,
    });
    expect(h.state().agents.find((a) => a.id === "auth202b")).toMatchObject({ needsAuth: true, promptsHeld: false });
    expect(h.state().promptQueue[patchbaySessionId] ?? []).toEqual([]);
    await h.pool.stop("auth202b" as PatchbayAgentId);
  });

  it("words held by a sign-out go when a lock that holds nothing takes its place", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("auth202c" as PatchbayAgentId, {}));
    logOut(h, "auth202c");
    await h.connect(spec({ turn: [{ type: "chunk", text: "served" }] }, "auth202c"));
    const patchbaySessionId = await h.gates.create("auth202c" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "held words" });
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "held words" }]);

    // The agent's own refusal replaces the sign-out: a lock, but one a
    // prompt reads — the held words go to read it.
    h.orchestrator.agents.noteAuthWireFact("auth202c" as PatchbayAgentId, methods.agent.session.new, "auth_required", new Date().toISOString(), "log in");
    const users = () => h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "user");
    await vi.waitFor(() => expect(users().map((b) => b.kind === "user" && userPartsText(b.parts))).toEqual(["held words"]), SETTLE);
    await h.pool.stop("auth202c" as PatchbayAgentId);
  });

  it("the turn-end drain holds queued words under a sign-out that landed mid-turn", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("smq4" as PatchbayAgentId, {}));
    await h.connect(
      spec(
        { turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }], stepDelayMs: 150 },
        "smq4",
      ),
    );
    const patchbaySessionId = await h.gates.create("smq4" as PatchbayAgentId, "Fake Agent", cwd);

    const promptDone = h.gates.prompt(patchbaySessionId, { text: "first" });
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.prompt(patchbaySessionId, { text: "second" }); // queued mid-turn
    logOut(h, "smq4"); // witnessed while the turn streamed
    // A turn that ends cleanly settles only after its drain has run — under
    // the lock, that drain held the words.
    await promptDone;

    // held, not fired — and not dropped
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "second" }]);
    expect(h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "user")).toHaveLength(1);

    // login ends the sign-out: the release valve fires the held words
    logIn(h, "smq4");
    await vi.waitFor(() => expect(h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "user")).toHaveLength(2), SETTLE);
    expect(h.state().promptQueue[patchbaySessionId] ?? []).toEqual([]);
    await h.pool.stop("smq4" as PatchbayAgentId);
  });

  // Closing mid-stream stops the turn (spec cancel) and lets it settle —
  // turnEnded lands before sessionClosed: a session never leaves, and a
  // delete never goes, under a live turn.
  it("closing mid-turn cancels first — turnEnded lands before sessionClosed", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }, { type: "chunk", text: "c" }],
          stepDelayMs: 150,
          declare: { sessionCapabilities: { close: {} } },
        },
        "sm3c",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm3c" as PatchbayAgentId, "Fake Agent", cwd);

    const promptDone = h.gates.prompt(patchbaySessionId, { text: "long turn" }).catch((err: unknown) => err);
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.close(patchbaySessionId);
    expect(await promptDone).toMatchObject({ by: "close" });

    const kinds = h.events().map((e) => e.kind);
    expect(kinds).toContain("turnEnded");
    expect(kinds.indexOf("turnEnded")).toBeLessThan(kinds.indexOf("sessionClosed"));
    await h.pool.stop("sm3c" as PatchbayAgentId);
  });

  it("reloading mid-turn cancels first — the replay never interleaves a live stream", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          declare: { loadSession: true },
          turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }, { type: "chunk", text: "c" }],
          stepDelayMs: 150,
        },
        "sm3d",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm3d" as PatchbayAgentId, "Fake Agent", cwd);

    const promptDone = h.gates.prompt(patchbaySessionId, { text: "long turn" }).catch((err: unknown) => err);
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.reload(patchbaySessionId);
    expect(await promptDone).toMatchObject({ by: "reload" });

    // The cancelled turn ended before the replay's transcriptReset — nothing
    // streamed into the rebuilt cache.
    const kinds = h.events().map((e) => e.kind);
    expect(kinds.indexOf("turnEnded")).toBeLessThan(kinds.indexOf("transcriptReset"));
    expect(h.state().sessions[0]?.busy).toEqual([]);
    await h.pool.stop("sm3d" as PatchbayAgentId);
  });

  it("marks a tool call left open by a cancelled turn interrupted, once, at turn end", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          // No toolDone: the call is still pending/in_progress when the
          // cancel lands mid-turn.
          turn: [{ type: "toolCall", id: "t1", title: "Write" }, { type: "chunk", text: "a" }, { type: "chunk", text: "b" }],
          stepDelayMs: 150,
        },
        "sm3b",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm3b" as PatchbayAgentId, "Fake Agent", cwd);

    // Stopped once the call has landed and before the next step's own
    // delay runs out — otherwise there's nothing yet to strand.
    const promptDone = h.gates.prompt(patchbaySessionId, { text: "long turn" }).catch((err: unknown) => err);
    await vi.waitFor(() => expect(h.state().transcripts[patchbaySessionId]!.some((b) => b.id === "t1")).toBe(true), SETTLE);
    await h.gates.stop(patchbaySessionId);
    expect(await promptDone).toMatchObject({ by: "stop" });

    const toolBlock = assertKind(
      h.state().transcripts[patchbaySessionId]!.find((b) => b.id === "t1")!,
      "toolCall",
    );
    expect(toolBlock.interrupted).toBe(true);
    expect(toolBlock.status).toBe("in_progress");

    await h.pool.stop("sm3b" as PatchbayAgentId);
  });

  it("closes sessions — row and transcript leave the view", async () => {
    const h = harness();
    await h.connect(spec({ declare: { sessionCapabilities: { close: {} } } }, "sm4"));
    const patchbaySessionId = await h.gates.create("sm4" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "some words" });

    await h.gates.close(patchbaySessionId);
    expect(h.state().sessions).toHaveLength(0);
    expect(h.state().transcripts[patchbaySessionId]).toBeUndefined();
    expect(h.sessions.sessionIdOf(patchbaySessionId)).toBeUndefined();

    await h.pool.stop("sm4" as PatchbayAgentId);
  });

  // Issue #48: agents send whole files (Gemini, Codex) or just the changed
  // regions (Claude, OpenCode's edit input). Each diff is counted against
  // its own counterpart — a region measured against the file on disk, or
  // against another edit's region, counted lines nobody touched (+41 −1 for
  // two one-line edits to a 40-line file).
  it("an edit counts its own diff — regions against their counterparts, never the file (#48)", async () => {
    const h = harness();
    const target = "/ws/forty.txt";
    await h.connect(
      spec(
        {
          turn: [
            { type: "toolCall", id: "e1", title: "Edit", kind: "edit" },
            { type: "toolDone", id: "e1", diff: { path: target, oldText: "line 10", newText: "LINE 10" } },
            { type: "toolCall", id: "e2", title: "Edit", kind: "edit" },
            // the post-edit shape: one hunk with its unchanged context
            { type: "toolDone", id: "e2", diff: { path: target, oldText: "line 29\nline 30\nline 31", newText: "line 29\nLINE 30\nline 31" } },
          ],
        },
        "sm48a",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm48a" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "edit" });
    const tools = h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "toolCall");
    expect(tools.map((t) => assertKind(t, "toolCall").diffs)).toMatchObject([
      { [target]: { additions: 1, deletions: 1 } },
      { [target]: { additions: 1, deletions: 1 } },
    ]);
    await h.pool.stop("sm48a" as PatchbayAgentId);
  });

  it("several regions of one file sum, and open as one diff joined by a shared marker (#48)", async () => {
    const h = harness();
    const target = "/ws/multi.ts";
    await h.connect(
      spec(
        {
          turn: [
            { type: "toolCall", id: "m1", title: "Edit", kind: "edit" },
            {
              type: "toolDone",
              id: "m1",
              content: [
                { type: "diff", path: target, oldText: "a\nb", newText: "a\nB" },
                { type: "diff", path: target, oldText: "x\ny\nz", newText: "x\nz" },
                { type: "diff", path: "/ws/other.ts", oldText: "k", newText: "k\nl" },
              ],
            },
          ],
        },
        "sm48b",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm48b" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "edit" });
    const tool = assertKind(h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "toolCall"), "toolCall");
    expect(tool.diffs).toMatchObject({
      [target]: { additions: 1, deletions: 2 },
      "/ws/other.ts": { additions: 1, deletions: 0 },
    });
    // no region is keyed away — both open, side by side, marker on each side
    expect(h.sessions.toolCallDiff(patchbaySessionId, "m1", target)).toEqual({
      oldText: "a\nb\n⋯\nx\ny\nz",
      newText: "a\nB\n⋯\nx\nz",
    });
    await h.pool.stop("sm48b" as PatchbayAgentId);
  });

  // The overwrite shape: announced as a creation (no oldText, the whole
  // new file), then corrected by the post-edit update to the real hunk.
  // The update's content is the whole collection — its diffs replace the
  // announcement's, counts and openable texts alike.
  it("an update's diffs replace the announced ones — counts and texts (#48)", async () => {
    const h = harness();
    const target = "/ws/over.txt";
    await h.connect(
      spec(
        {
          turn: [
            {
              type: "toolCall",
              id: "o1",
              title: "Write",
              kind: "edit",
              content: [{ type: "diff", path: target, oldText: null, newText: "hello\nworld\n" }],
            },
            { type: "toolDone", id: "o1", diff: { path: target, oldText: "a\nb\nc", newText: "hello\nworld" } },
          ],
          stepDelayMs: 150,
        },
        "sm48d",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm48d" as PatchbayAgentId, "Fake Agent", cwd);
    const turn = h.gates.prompt(patchbaySessionId, { text: "overwrite" });
    const card = () => h.state().transcripts[patchbaySessionId]?.find((b) => b.kind === "toolCall");
    await vi.waitFor(() => expect(card(), "tool call never announced").toBeDefined(), SETTLE);
    // announced: what the agent said — a creation
    expect(assertKind(card(), "toolCall").diffs).toMatchObject({ [target]: { additions: 2, deletions: 0 } });
    await turn;
    // corrected: the update's hunk, and the texts the ± opens follow it
    expect(assertKind(card(), "toolCall").diffs).toMatchObject({ [target]: { additions: 2, deletions: 3 } });
    expect(h.sessions.toolCallDiff(patchbaySessionId, "o1", target)).toEqual({ oldText: "a\nb\nc", newText: "hello\nworld" });
    await h.pool.stop("sm48d" as PatchbayAgentId);
  });

  // A failed edit: announced with its diff, then an update whose content is
  // only the error. The update's content is the whole collection, so the
  // count goes — a card claiming +1 −1 for an edit that never happened is
  // the lie this replaces.
  it("an update carrying only text clears the call's diffs — a failed edit counts nothing (#48)", async () => {
    const h = harness();
    const target = "/ws/failed.md";
    await h.connect(
      spec(
        {
          turn: [
            {
              type: "toolCall",
              id: "f1",
              title: "Edit",
              kind: "edit",
              content: [{ type: "diff", path: target, oldText: "not there", newText: "never written" }],
            },
            {
              type: "toolDone",
              id: "f1",
              content: [{ type: "content", content: { type: "text", text: "String to replace not found in file." } }],
            },
          ],
          stepDelayMs: 150,
        },
        "sm48e",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm48e" as PatchbayAgentId, "Fake Agent", cwd);
    const turn = h.gates.prompt(patchbaySessionId, { text: "edit" });
    const card = () => h.state().transcripts[patchbaySessionId]?.find((b) => b.kind === "toolCall");
    await vi.waitFor(() => expect(card(), "tool call never announced").toBeDefined(), SETTLE);
    expect(assertKind(card(), "toolCall").diffs).toMatchObject({ [target]: { additions: 1, deletions: 1 } });
    await turn;
    expect(assertKind(card(), "toolCall").diffs).toEqual({});
    expect(h.sessions.toolCallDiff(patchbaySessionId, "f1", target)).toBeNull();
    await h.pool.stop("sm48e" as PatchbayAgentId);
  });

  it("a diff with no oldText counts every new line as added — what the agent said (#48)", async () => {
    const h = harness();
    const target = "/ws/written.txt";
    await h.connect(
      spec(
        {
          turn: [
            { type: "toolCall", id: "w1", title: "Write", kind: "edit" },
            { type: "toolDone", id: "w1", diff: { path: target, newText: "one\ntwo\nthree" } },
          ],
        },
        "sm48c",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm48c" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "write" });
    const tool = assertKind(h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "toolCall"), "toolCall");
    expect(tool.diffs).toMatchObject({ [target]: { additions: 3, deletions: 0 } });
    expect(h.sessions.toolCallDiff(patchbaySessionId, "w1", target)).toEqual({ oldText: "", newText: "one\ntwo\nthree" });
    await h.pool.stop("sm48c" as PatchbayAgentId);
  });

  it("held words survive an agent crash behind the cut turn's words, which wait on the user — removing them lets the rest fire", async () => {
    const h = harness();
    // The dying script serves one chunk then exits mid-turn; the reconnect
    // uses a healthy one — a crash is an event, not a personality trait.
    const dying: FakeAgentScript = {
      declare: { loadSession: true },
      turn: [{ type: "chunk", text: "a" }, { type: "crash" }],
      stepDelayMs: 200,
    };
    const healthy: FakeAgentScript = {
      declare: { loadSession: true },
      turn: [{ type: "chunk", text: "ok" }],
    };
    await h.connect(spec(dying, "smc1"));
    const patchbaySessionId = await h.gates.create("smc1" as PatchbayAgentId, "Fake Agent", cwd);
    const promptDone = h.gates.prompt(patchbaySessionId, { text: "first" }).catch(() => {});
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.prompt(patchbaySessionId, { text: "held words" }); // queued mid-turn
    await promptDone; // the crash step kills the process under the live turn
    await vi.waitFor(() => expect(h.sessions.isLive(patchbaySessionId)).toBe(false), SETTLE);

    // the cut turn's words wait in front, the held words behind them
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "first", cut: true }, { text: "held words" }]);

    // reconnect: nothing fires on its own — the next prompt joins the back
    await h.connect(spec(healthy, "smc1"));
    await h.gates.prompt(patchbaySessionId, { text: "after reconnect" });
    await new Promise((r) => setTimeout(r, 300));
    expect(h.state().promptQueue[patchbaySessionId]?.map((q) => q.text)).toEqual(["first", "held words", "after reconnect"]);

    // the user drops the cut words: what waited behind them goes, in order
    const cut = h.state().promptQueue[patchbaySessionId]![0]!;
    h.gates.removeHeld(patchbaySessionId, cut.id);
    let users: string[] = [];
    await vi.waitFor(
      () => {
        users = (h.state().transcripts[patchbaySessionId] ?? [])
          .filter((b) => b.kind === "user")
          .map((b) => (b.kind === "user" ? userPartsText(b.parts) : ""));
        expect((h.state().promptQueue[patchbaySessionId]?.length ?? 0) === 0 && users.length >= 2, JSON.stringify(users)).toBe(true);
      },
      SETTLE,
    );
    expect(users.slice(-2)).toEqual(["held words", "after reconnect"]);
    await h.pool.stop("smc1" as PatchbayAgentId);
  }, 15000);

  it("a turn its agent's death cut off: the reload says so after the agent's replay, and only the user's Send fires the words again (#120)", async () => {
    const h = harness();
    const dying: FakeAgentScript = { declare: { loadSession: true }, turn: [{ type: "chunk", text: "half" }, { type: "crash" }], stepDelayMs: 200 };
    await h.connect(spec(dying, "smc2"));
    const patchbaySessionId = await h.gates.create("smc2" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "do the thing" }).catch(() => {});
    await vi.waitFor(() => expect(h.sessions.isLive(patchbaySessionId)).toBe(false), SETTLE);
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "do the thing", cut: true }]);

    await h.connect(spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "done" }] }, "smc2"));
    await h.gates.reload(patchbaySessionId);
    const blocks = h.state().transcripts[patchbaySessionId]!;
    // the agent's replay first — what it kept of the cut turn — then the note
    expect(blocks[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "do the thing" }] });
    expect(blocks.at(-1)).toMatchObject({ kind: "patchbayNotice", text: expect.stringContaining("stopped before its last turn finished") });
    // the reload fired nothing
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "do the thing", cut: true }]);

    h.gates.sendHeld(patchbaySessionId, h.state().promptQueue[patchbaySessionId]![0]!.id);
    await vi.waitFor(() => expect(textOf(h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "text").at(-1))).toBe("done"), SETTLE);
    expect(h.state().promptQueue[patchbaySessionId] ?? []).toEqual([]);
    await h.pool.stop("smc2" as PatchbayAgentId);
  }, 15000);

  it("a turn the agent itself answers with an error holds nothing — only a dead connection cuts (#120)", async () => {
    const h = harness();
    await h.connect(spec({ promptError: { code: -32603, message: "Internal error" } }, "smc3"));
    const patchbaySessionId = await h.gates.create("smc3" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "go" }).catch(() => {});
    expect(h.state().promptQueue[patchbaySessionId] ?? []).toEqual([]);
    await h.pool.stop("smc3" as PatchbayAgentId);
  });

  // A Stop ends the agent's connection as a crash does, and the session
  // keeps what it holds as it does after a crash: detached, its held words
  // and roots still there, and on reconnect its own knob combination
  // re-seeded over the agent's load-time reset while the words fire.
  it("a Stop detaches a session like a crash — held words, roots and knobs come back after reconnect", async () => {
    const h = harness();
    const script: FakeAgentScript = {
      declare: { loadSession: true },
      turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }],
      stepDelayMs: 200,
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "default",
          options: [
            { value: "default", name: "Default" },
            { value: "sonnet", name: "Sonnet" },
          ],
        },
      ],
    };
    await h.connect(spec(script, "sms1"));
    const patchbaySessionId = await h.gates.create("sms1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.setKnob(patchbaySessionId, "model", "sonnet");
    await h.gates.addRoot(patchbaySessionId, at("/repo/extra"));
    const promptDone = h.gates.prompt(patchbaySessionId, { text: "first" }).catch(() => {});
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.prompt(patchbaySessionId, { text: "held words" }); // queued mid-turn
    await h.pool.stop("sms1" as PatchbayAgentId); // the agent's Stop, under the live turn
    await promptDone;

    expect(h.sessions.isLive(patchbaySessionId)).toBe(false);
    expect(h.state().promptQueue[patchbaySessionId]).toMatchObject([{ text: "held words" }]);
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/extra")]);

    await h.connect(spec({ ...script, stepDelayMs: 0 }, "sms1"));
    await h.gates.prompt(patchbaySessionId, { text: "after reconnect" });
    let users: string[] = [];
    await vi.waitFor(
      () => {
        users = (h.state().transcripts[patchbaySessionId] ?? [])
          .filter((b) => b.kind === "user")
          .map((b) => (b.kind === "user" ? userPartsText(b.parts) : ""));
        expect(
          (h.state().promptQueue[patchbaySessionId]?.length ?? 0) === 0 && users.length >= 3,
          `held words never fired — users: ${JSON.stringify(users)} queue: ${JSON.stringify(h.state().promptQueue[patchbaySessionId])}`,
        ).toBe(true);
      },
      SETTLE,
    );
    expect(users.slice(-2)).toEqual(["held words", "after reconnect"]);
    expect(h.state().sessionKnobs[patchbaySessionId]?.find((k) => k.id === "model")?.currentValue).toBe("sonnet");
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/extra")]);
    await h.pool.stop("sms1" as PatchbayAgentId);
  }, 15000);

  it("rebuilds the render cache wholesale from session/load replay after a crash", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          declare: { loadSession: true },
          turn: [{ type: "chunk", text: "before " }, { type: "chunk", text: "crash" }],
        },
        "sm5",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm5" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first turn" });
    expect(textOf(h.state().transcripts[patchbaySessionId]?.[1])).toBe("before crash");

    // simulate the agent process dying and being restarted
    await h.pool.restart("sm5" as PatchbayAgentId);
    expect(h.pool.get("sm5" as PatchbayAgentId)?.declared?.loadSession).toBe(true);

    // sending a prompt on the old sessionId must reopen via session/load first
    await h.gates.prompt(patchbaySessionId, { text: "second turn" });

    const blocks = h.state().transcripts[patchbaySessionId]!;
    // replay rebuilt the whole first turn — user message included (the spec
    // replays the *entire* conversation) — then the new user message, then
    // the new turn's text — never merged, always reset
    expect(blocks[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "first turn" }] });
    expect(textOf(blocks[1])).toBe("before crash");
    // the replayed turn keeps its boundary — synthesized, since the replay
    // wire carries no turn resolution: structure recovered, timing/stop/usage
    // honestly absent (never re-attached from a patchbay-side store)
    expect(blocks[2]).toMatchObject({
      kind: "turnEnd",
      startedAt: null,
      endedAt: null,
      stopReason: null,
      usage: null,
    });
    expect(blocks[3]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "second turn" }] });
    expect(textOf(blocks[4])).toBe("before crash"); // second turn uses the same script

    await h.pool.stop("sm5" as PatchbayAgentId);
  });

  it("session/load replay is delivered silently and closed by one resync — never a patch flood", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "hello" }] }, "sm5s"),
    );
    const patchbaySessionId = await h.gates.create("sm5s" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first turn" });
    expect(h.silentEvents()).toHaveLength(0); // live streaming patches normally
    expect(h.resyncCount()).toBe(0);

    await h.pool.restart("sm5s" as PatchbayAgentId);
    await h.gates.prompt(patchbaySessionId, { text: "second turn" });

    // The replay window went silent — reset + the whole replayed first turn,
    // closed by its synthesized boundary — and one wholesale resync; the
    // live second turn streamed as patches again.
    expect(h.silentEvents().map((e) => e.kind)).toEqual([
      "transcriptReset",
      "userPartAppended",
      "agentTextDelta",
      "turnEnded",
    ]);
    expect(h.resyncCount()).toBe(1);
    // canonical state is complete regardless of delivery path
    const blocks = h.state().transcripts[patchbaySessionId]!;
    expect(blocks[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "first turn" }] });
    expect(textOf(blocks[1])).toBe("hello");
    expect(blocks[2]).toMatchObject({ kind: "turnEnd", startedAt: null });
    expect(blocks[3]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "second turn" }] });
    await h.pool.stop("sm5s" as PatchbayAgentId);
  });

  it("a multi-turn replay gets a synthesized boundary per turn — the next user message flushes one, the end of the replay flushes the last", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "reply" }] }, "sm5m"),
    );
    const patchbaySessionId = await h.gates.create("sm5m" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "one" });
    await h.gates.prompt(patchbaySessionId, { text: "two" });

    await h.pool.restart("sm5m" as PatchbayAgentId);
    await h.gates.prompt(patchbaySessionId, { text: "three" });

    // two replayed turns, each closed by a synthesized boundary (nullable
    // timing), then the live third turn closed by its real one
    const shape = h.state().transcripts[patchbaySessionId]!.map((b) =>
      b.kind === "turnEnd" ? `turnEnd:${b.startedAt === null ? "synthesized" : "real"}` : b.kind,
    );
    expect(shape).toEqual([
      "user", "text", "turnEnd:synthesized",
      "user", "text", "turnEnd:synthesized",
      "user", "text", "turnEnd:real",
    ]);

    await h.pool.stop("sm5m" as PatchbayAgentId);
  });

  it("session/load replay ending on a still-open tool call marks it interrupted — live cancel and its replay render identically", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          declare: { loadSession: true },
          turn: [{ type: "toolCall", id: "t1", title: "Write" }, { type: "chunk", text: "a" }, { type: "chunk", text: "b" }],
          stepDelayMs: 150,
        },
        "sm5i",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm5i" as PatchbayAgentId, "Fake Agent", cwd);
    const promptDone = h.gates.prompt(patchbaySessionId, { text: "long turn" }).catch((err: unknown) => err);
    // stopped once the call has landed, before the next step's delay runs out
    await vi.waitFor(() => expect(h.state().transcripts[patchbaySessionId]!.some((b) => b.id === "t1")).toBe(true), SETTLE);
    await h.gates.stop(patchbaySessionId);
    expect(await promptDone).toMatchObject({ by: "stop" });

    // Reload: the recorded history replays and ends on the never-completed
    // call — no turn end follows, so only the replay-end sweep can mark it.
    await h.pool.restart("sm5i" as PatchbayAgentId);
    await h.gates.revive(patchbaySessionId);

    const t1 = assertKind(
      h.state().transcripts[patchbaySessionId]!.find((b) => b.id === "t1")!,
      "toolCall",
    );
    expect(t1.interrupted).toBe(true);
    expect(t1.status).toBe("in_progress");
    await h.pool.stop("sm5i" as PatchbayAgentId);
  });

  it("a compaction ends the prose it interrupts and, left running when the turn ends, stops claiming to run (#101)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            { type: "chunk", text: "before " },
            { type: "update", update: { sessionUpdate: "compaction_update", compactionId: "c1", status: "in_progress" } },
            { type: "update", update: { sessionUpdate: "compaction_summary_chunk", compactionId: "c1", content: { type: "text", text: "kept" } } },
            { type: "chunk", text: "after" },
          ],
        },
        "sm5c",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm5c" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "go" });
    const blocks = h.state().transcripts[patchbaySessionId]!;
    expect(blocks.map((b) => b.kind)).toEqual(["user", "text", "compaction", "text", "turnEnd"]);
    expect(blocks[2]).toMatchObject({ status: "in_progress", summary: [{ kind: "text", text: "kept" }], interrupted: true });
    await h.pool.stop("sm5c" as PatchbayAgentId);
  });

  it("a notice sits between the prose it interrupts, and a reload doesn't bring it back — it was never history (#100)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          declare: { loadSession: true },
          turn: [
            { type: "chunk", text: "before " },
            { type: "update", update: { sessionUpdate: "notice", severity: "warning", title: "Model fallback", description: "Using a smaller model" } },
            { type: "chunk", text: "after" },
          ],
        },
        "sm5n",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm5n" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "go" });
    const live = h.state().transcripts[patchbaySessionId]!;
    expect(live.map((b) => b.kind)).toEqual(["user", "text", "notice", "text", "turnEnd"]);
    expect(live[2]).toMatchObject({ severity: "warning", title: "Model fallback", description: "Using a smaller model" });
    await h.gates.reload(patchbaySessionId);
    expect(h.state().transcripts[patchbaySessionId]!.some((b) => b.kind === "notice")).toBe(false);
    await h.pool.stop("sm5n" as PatchbayAgentId);
  });

  it("a live user_message_chunk echo never duplicates the sent prompt", async () => {
    // Some agents echo the in-flight prompt back (slash-command expansion);
    // the turn already appended the user block, so the echo must drop.
    const h = harness();
    await h.connect(
      spec(
        { turn: [{ type: "userEcho", text: "/cmd expanded" }, { type: "chunk", text: "ok" }] },
        "sm5e",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm5e" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "/cmd" });
    const blocks = h.state().transcripts[patchbaySessionId]!;
    expect(blocks.filter((b) => b.kind === "user")).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "/cmd" }] });
    expect(textOf(blocks[1])).toBe("ok");
    await h.pool.stop("sm5e" as PatchbayAgentId);
  });

  it("without load or resume declared, a prompt on a dead session fails honestly — never a minted continuation", async () => {
    // A sessionId is connection-scoped; without replay there is no
    // protocol-legal way to continue it on the new connection. Patchbay
    // never mints a session and calls it a continuation: the prompt
    // rejects, the transcript stands untouched, no sibling appears.
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "only turn" }] }, "sm6"));
    const deadPatchbaySessionId = await h.gates.create("sm6" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(deadPatchbaySessionId, { text: "hello" });
    const before = h.state().transcripts[deadPatchbaySessionId]!;
    expect(before.length).toBeGreaterThan(0);

    await h.pool.restart("sm6" as PatchbayAgentId);
    expect(h.pool.get("sm6" as PatchbayAgentId)?.declared?.loadSession).toBe(false);

    await expect(h.gates.prompt(deadPatchbaySessionId, { text: "after restart" })).rejects.toThrow(
      /neither session\/load nor session\/resume/,
    );

    expect(h.state().transcripts[deadPatchbaySessionId]).toEqual(before);
    expect(h.state().sessions.map((s) => s.id)).toEqual([deadPatchbaySessionId]);
    // the words that never reached a turn are still the user's
    expect(h.state().promptQueue[deadPatchbaySessionId]).toMatchObject([{ text: "after restart" }]);

    await h.pool.stop("sm6" as PatchbayAgentId);
  });

  it("interleaved text/thought/tool updates render ordered, merged, and updated in place (P13b gate)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            { type: "chunk", text: "let me " },
            { type: "chunk", text: "look. " },
            { type: "thought", text: "hmm, " },
            { type: "thought", text: "grep first" },
            { type: "chunk", text: "searching now" },
            { type: "toolCall", id: "t1", title: "Grep pattern", kind: "search", rawInput: { pattern: "foo" } },
            { type: "toolDone", id: "t1", rawOutput: "3 matches" },
            { type: "chunk", text: "found it" },
          ],
        },
        "sm13b",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm13b" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "find foo" });

    const blocks = h.state().transcripts[patchbaySessionId]!;
    // Literal arrival order, chunks merged per run, interruptions split runs:
    // user · text · thought · text · one tool block · text — never re-bucketed
    // — then the turn's own metadata block (P13c) closing it.
    expect(blocks.map((b) => b.kind)).toEqual(["user", "text", "thought", "text", "toolCall", "text", "turnEnd"]);
    expect(textOf(blocks[1])).toBe("let me look. ");
    expect(textOf(blocks[2])).toBe("hmm, grep first");
    expect(textOf(blocks[3])).toBe("searching now");
    expect(textOf(blocks[5])).toBe("found it");
    // tool_call + tool_call_update landed on ONE block, updated in place,
    // with kind and raw input/output carried through.
    const search = assertKind(blocks[4], "toolCall");
    expect(search).toMatchObject({
      id: "t1",
      status: "completed",
      toolKind: "search",
      denied: false,
    });
    expect(search.input).toContain('"pattern": "foo"');
    expect(search.output).toBe("3 matches");

    await h.pool.stop("sm13b" as PatchbayAgentId);
  });

  it("oversized tool rawOutput is bounded with an honest truncation marker (P13b)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            { type: "toolCall", id: "big", title: "Read file", kind: "read" },
            { type: "toolDone", id: "big", rawOutput: "x".repeat(10_000) },
          ],
        },
        "sm13c",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm13c" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "read it" });

    const tool = assertKind(
      h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "toolCall"),
      "toolCall",
    );
    expect(tool.output).not.toBeNull();
    expect(tool.output!.length).toBeLessThan(4_200);
    expect(tool.output).toContain("… truncated (10,000 chars total)");

    await h.pool.stop("sm13c" as PatchbayAgentId);
  });

  it("a resolved turn appends a turnEnd block: send→stop duration, stop reason, usage when reported (P13c gate)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            { type: "chunk", text: "done" },
            { type: "toolCall", id: "e1", title: "Edit a.ts", kind: "edit", locations: [{ path: "/ws/a.ts" }] },
            { type: "toolDone", id: "e1" },
          ],
          usage: { totalTokens: 1200, inputTokens: 1000, outputTokens: 200, cachedReadTokens: 800 },
        },
        "sm13d",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm13d" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "edit it" });

    const state = h.state();
    const blocks = state.transcripts[patchbaySessionId]!;
    const end = assertKind(blocks[blocks.length - 1], "turnEnd");
    expect(end.stopReason).toBe("end_turn");
    expect(Date.parse(end.endedAt!)).toBeGreaterThanOrEqual(Date.parse(end.startedAt!));
    expect(end.usage).toEqual({ total: 1200, input: 1000, output: 200, cached: 800 });
    // the ticker's basis is cleared the moment the turn resolves
    expect(state.activeTurn[patchbaySessionId]).toBeUndefined();
    // locations rode in for the rollup's distinct-files count
    const tool = assertKind(blocks.find((b) => b.kind === "toolCall"), "toolCall");
    expect(tool.locations).toEqual([{ path: "/ws/a.ts", line: null }]);

    await h.pool.stop("sm13d" as PatchbayAgentId);
  });

  it("an agent's non-text chunks become parts between its prose, never a placeholder (issue #45)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            { type: "chunk", text: "Here is the screenshot:" },
            { type: "agentContent", content: { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" } },
            { type: "chunk", text: "and the notes:" },
            { type: "agentContent", content: { type: "resource", resource: { uri: "file:///ws/n.md", text: "note" } } },
            { type: "agentContent", content: { type: "audio", data: "AAAA", mimeType: "audio/wav" }, thought: true },
          ],
        },
        "sm45",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm45" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "show me" });

    const blocks = h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind !== "user" && b.kind !== "turnEnd");
    const shape = blocks.map((b) =>
      b.kind === "text" ? `text:${b.text}` : b.kind === "agentPart" ? `part:${b.part.kind}:${b.thought}` : b.kind,
    );
    expect(shape).toEqual([
      "text:Here is the screenshot:",
      "part:image:false",
      "text:and the notes:",
      "part:context:false",
      "part:unrendered:true",
    ]);
    const image = assertKind(blocks[1], "agentPart").part;
    // the bytes went to the attachments stash for the preview
    expect(image.kind === "image" && image.file !== undefined).toBe(true);
    await h.pool.stop("sm45" as PatchbayAgentId);
  });

  it("a tool call's content rides the block in the agent's order — text bounded, diffs left to the file rows (issue #44)", async () => {
    const h = harness();
    const long = "x".repeat(5_000);
    await h.connect(
      spec(
        {
          turn: [
            { type: "toolCall", id: "b1", title: "Run build", kind: "execute" },
            {
              type: "toolDone",
              id: "b1",
              rawOutput: { stdout: "ok" },
              content: [
                { type: "content", content: { type: "text", text: "```console\nok\n```" } },
                { type: "terminal", terminalId: "term-7" },
                { type: "diff", path: "/ws/a.ts", oldText: "a", newText: "b" },
                { type: "content", content: { type: "resource_link", name: "a.ts", uri: "file:///ws/a.ts" } },
                { type: "content", content: { type: "resource", resource: { uri: "file:///ws/n.md", text: "note" } } },
                { type: "content", content: { type: "audio", data: "AAAA", mimeType: "audio/wav" } },
                { type: "content", content: { type: "text", text: long } },
              ],
            },
          ],
        },
        "sm44",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm44" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "build" });

    const tool = assertKind(h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "toolCall"), "toolCall");
    expect(tool.content.slice(0, 5)).toEqual([
      { kind: "text", text: "```console\nok\n```" },
      { kind: "terminal", terminalId: "term-7" },
      { kind: "mention", name: "a.ts", uri: "file:///ws/a.ts" },
      { kind: "context", label: "file:///ws/n.md", text: "note" },
      { kind: "unrendered", type: "audio" },
    ]);
    const last = tool.content[5]!;
    expect(last.kind === "text" && last.text.endsWith("… truncated (5,000 chars total)")).toBe(true);
    expect(tool.diffs).toMatchObject({ "/ws/a.ts": { additions: 1, deletions: 1 } });
    // the raw payload stays on the block for the Raw section
    expect(tool.output).toContain('"stdout": "ok"');
    await h.pool.stop("sm44" as PatchbayAgentId);
  });

  it("a location's line rides the block, read 1-based: 0 is the first line, no line stays none (issue #41)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            {
              type: "toolCall",
              id: "r1",
              title: "Read a.ts",
              kind: "read",
              locations: [{ path: "/ws/a.ts", line: 42 }, { path: "/ws/b.ts", line: 0 }, { path: "/ws/c.ts" }],
            },
            { type: "toolDone", id: "r1" },
          ],
        },
        "sm41",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm41" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "read it" });

    const tool = assertKind(h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "toolCall"), "toolCall");
    expect(tool.locations).toEqual([
      { path: "/ws/a.ts", line: 42 },
      { path: "/ws/b.ts", line: 1 },
      { path: "/ws/c.ts", line: null },
    ]);
    await h.pool.stop("sm41" as PatchbayAgentId);
  });

  it("agent-reported diff content: counts ride the block, texts stay orchestrator-side for the native diff editor", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          turn: [
            { type: "toolCall", id: "d1", title: "Edit a.ts", kind: "edit" },
            { type: "toolDone", id: "d1", diff: { path: "/ws/a.ts", oldText: "old\n", newText: "new\n" } },
          ],
        },
        "sm13f",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm13f" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "edit" });

    const tool = assertKind(
      h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "toolCall"),
      "toolCall",
    );
    expect(tool.diffs).toMatchObject({ "/ws/a.ts": { additions: 1, deletions: 1 } });
    // texts never enter webview state — they come back through the stash
    expect(h.sessions.toolCallDiff(patchbaySessionId, "d1", "/ws/a.ts")).toEqual({
      oldText: "old\n",
      newText: "new\n",
    });
    expect(h.sessions.toolCallDiff(patchbaySessionId, "d1", "/nope")).toBeNull();

    await h.pool.stop("sm13f" as PatchbayAgentId);
  });

  it("a turn without reported usage gets usage: null — absence over fake (P13c)", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "hi" }] }, "sm13e"));
    const patchbaySessionId = await h.gates.create("sm13e" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "go" });

    const blocks = h.state().transcripts[patchbaySessionId]!;
    const end = assertKind(blocks[blocks.length - 1], "turnEnd");
    expect(end.usage).toBeNull();

    await h.pool.stop("sm13e" as PatchbayAgentId);
  });

  it("usage reporting is marked used opportunistically the moment it's first observed (P5)", async () => {
    const h = harness();
    await h.connect(
      spec({ turn: [{ type: "usage", used: 42, size: 200 }, { type: "chunk", text: "hi" }] }, "sm7"),
    );
    expect(h.capabilityTracker.matrix("sm7" as PatchbayAgentId)!.usage).toEqual({ declared: false, used: false });

    const patchbaySessionId = await h.gates.create("sm7" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "go" });

    expect(h.state().sessionUsage[patchbaySessionId]).toEqual({ used: 42, size: 200, cost: undefined });
    expect(h.capabilityTracker.matrix("sm7" as PatchbayAgentId)!.usage).toEqual({ declared: true, used: true });

    await h.pool.stop("sm7" as PatchbayAgentId);
  });

  it("session.load reopening marks the session.load row used (P5)", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "hi" }] }, "sm8"),
    );
    const patchbaySessionId = await h.gates.create("sm8" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    expect(h.capabilityTracker.matrix("sm8" as PatchbayAgentId)!["session.load"]).toEqual({ declared: true, used: false });

    await h.pool.restart("sm8" as PatchbayAgentId);
    await h.gates.prompt(patchbaySessionId, { text: "second" });

    expect(h.capabilityTracker.matrix("sm8" as PatchbayAgentId)!["session.load"]).toEqual({ declared: true, used: true });
    await h.pool.stop("sm8" as PatchbayAgentId);
  });

  it("attached context rides in as its own labeled blocks, where the words place it, then clears (P7)", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlocks" }] }, "sm9"));
    const patchbaySessionId = await h.gates.create("sm9" as PatchbayAgentId, "Fake Agent", cwd);

    await h.sessions.addContext(patchbaySessionId, {
      id: "chip-1",
      kind: "selection",
      label: "Selection: a.ts:1-2",
      content: "const x = 1;",
    });
    expect(h.state().contextChips[patchbaySessionId]).toEqual([
      { id: "chip-1", kind: "selection", label: "Selection: a.ts:1-2", content: "const x = 1;" },
    ]);

    await h.gates.prompt(patchbaySessionId, placing("what does this do?", "chip-1"));

    // chip cleared from state after being consumed by the prompt
    expect(h.state().contextChips[patchbaySessionId]).toEqual([]);

    const reply = h
      .state()
      .transcripts[patchbaySessionId]!.find((b) => b.kind === "text");
    expect(reply?.kind === "text" && reply.text.split("\n---BLOCK---\n")).toEqual([
      "[Selection: a.ts:1-2]\nconst x = 1;",
      "what does this do?",
    ]);

    await h.pool.stop("sm9" as PatchbayAgentId);
  });

  it("image chips ride as ImageContent when promptCapabilities.image is declared", async () => {
    const h = harness();
    await h.connect(
      spec(
        { declare: { promptCapabilities: { image: true } }, turn: [{ type: "echoBlockKinds" }] },
        "img1",
      ),
    );
    const patchbaySessionId = await h.gates.create("img1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(patchbaySessionId, {
      id: "chip-img",
      kind: "image",
      label: "Image (image/png)",
      content: Buffer.from("fake-png-bytes").toString("base64"),
      mimeType: "image/png",
    });
    await h.gates.prompt(patchbaySessionId, placing("what is this?", "chip-img"));

    const kinds = echoed(h.state(), patchbaySessionId) as Array<Record<string, string>>;
    expect(kinds).toEqual([{ type: "image", mimeType: "image/png" }, { type: "text" }]);
    await h.pool.stop("img1" as PatchbayAgentId);
  });

  it("text chips ride as embedded resources when promptCapabilities.embeddedContext is declared", async () => {
    const h = harness();
    await h.connect(
      spec(
        { declare: { promptCapabilities: { embeddedContext: true } }, turn: [{ type: "echoBlockKinds" }] },
        "emb1",
      ),
    );
    const patchbaySessionId = await h.gates.create("emb1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(patchbaySessionId, {
      id: "chip-sel",
      kind: "selection",
      label: "Selection: a.ts:1-2",
      content: "const x = 1;",
      sourceUri: "file:///ws/a.ts#L1-2",
    });
    await h.sessions.addContext(patchbaySessionId, {
      id: "chip-diag",
      kind: "diagnostics",
      label: "Problems (1)",
      content: "a.ts:3 [error] boom",
      // no single source — the chip itself is named (uri is wire-required)
    });
    await h.gates.prompt(patchbaySessionId, placing("context please", "chip-sel", "chip-diag"));

    const kinds = echoed(h.state(), patchbaySessionId) as Array<Record<string, string>>;
    expect(kinds).toEqual([
      { type: "resource", uri: "file:///ws/a.ts#L1-2" },
      { type: "resource", uri: "patchbay://context/diagnostics/chip-diag" },
      { type: "text" },
    ]);
    await h.pool.stop("emb1" as PatchbayAgentId);
  });

  it("image chips fall back to a temp-file ResourceLink when image support is undeclared — paste is never disabled", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlockKinds" }] }, "img2"));
    const patchbaySessionId = await h.gates.create("img2" as PatchbayAgentId, "Fake Agent", cwd);
    const bytes = Buffer.from("fake-jpeg-bytes");
    await h.sessions.addContext(patchbaySessionId, {
      id: "chip-img-fb",
      kind: "image",
      label: "Image (image/jpeg)",
      content: bytes.toString("base64"),
      mimeType: "image/jpeg",
    });
    await h.gates.prompt(patchbaySessionId, placing("and this?", "chip-img-fb"));

    const kinds = echoed(h.state(), patchbaySessionId) as Array<Record<string, string>>;
    expect(kinds).toHaveLength(2);
    expect(kinds[0]).toMatchObject({ type: "resource_link", mimeType: "image/jpeg" });
    expect(kinds[0]!.uri).toMatch(/^file:\/\/.*chip-img-fb\.jpg$/);
    // the link points at real bytes on disk, not a dangling uri
    const { fileURLToPath } = await import("node:url");
    const written = await readFile(fileURLToPath(kinds[0]!.uri!), null);
    expect(Buffer.from(written).equals(bytes)).toBe(true);
    await h.pool.stop("img2" as PatchbayAgentId);
  });

  it("attachment chips ride as resource_link to their real path — baseline, no capability consulted", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlockKinds" }] }, "att1"));
    const patchbaySessionId = await h.gates.create("att1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(patchbaySessionId, {
      id: "chip-att",
      kind: "attachment",
      label: "File: report.pdf",
      name: "report.pdf",
      path: "/ws/docs/report.pdf",
      mimeType: "application/pdf",
    });
    await h.sessions.addContext(patchbaySessionId, {
      id: "chip-att-2",
      kind: "attachment",
      label: "File: blob.bin",
      name: "blob.bin",
      path: "/ws/blob.bin",
      // no mimeType: the producer didn't know one — absent stays absent
    });
    await h.gates.prompt(patchbaySessionId, placing("what are these?", "chip-att", "chip-att-2"));

    const kinds = echoed(h.state(), patchbaySessionId) as Array<Record<string, string>>;
    expect(kinds).toEqual([
      { type: "resource_link", uri: pathToFileURL("/ws/docs/report.pdf").toString(), name: "report.pdf", mimeType: "application/pdf" },
      { type: "resource_link", uri: pathToFileURL("/ws/blob.bin").toString(), name: "blob.bin" },
      { type: "text" },
    ]);
    await h.pool.stop("att1" as PatchbayAgentId);
  });

  // A chip is the session's, not its connection's: staged while the session
  // is detached, it waits on the session's row and rides the next prompt.
  it("a chip staged while the session is detached waits on its row — and rides the next prompt", async () => {
    const h = harness();
    const script: FakeAgentScript = { declare: { loadSession: true }, turn: [{ type: "echoBlocks" }] };
    await h.connect(spec(script, "sm-late-chip"));
    const patchbaySessionId = await h.gates.create("sm-late-chip" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" }); // prompted: the load rung reopens it
    await h.pool.stop("sm-late-chip" as PatchbayAgentId);
    expect(h.sessions.isLive(patchbaySessionId)).toBe(false);

    await h.sessions.addContext(patchbaySessionId, { kind: "selection", id: "late-chip", label: "a.ts:1", content: "const late = 1;" });
    expect(h.state().contextChips[patchbaySessionId]).toMatchObject([{ id: "late-chip" }]);

    await h.connect(spec(script, "sm-late-chip"));
    await h.gates.prompt(patchbaySessionId, placing("with the chip", "late-chip"));
    const reply = h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "text").at(-1);
    expect(textOf(reply)).toContain("const late = 1;");
    expect(h.state().contextChips[patchbaySessionId]).toEqual([]);
    await h.pool.stop("sm-late-chip" as PatchbayAgentId);
  });

  // The box gives a chip its token once: that it did is said on the chip
  // and kept with it, so a token the user deleted is not handed out again.
  it("a chip a box placed says so — on its row, and again after a reload", async () => {
    const machineKV = new MemoryKV();
    const h = harness({ machineKV });
    await h.connect(spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "ok" }] }, "pl1"));
    const patchbaySessionId = await h.gates.create("pl1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(patchbaySessionId, { id: "a", kind: "selection", label: "Selection a", content: "x" });
    await h.sessions.addContext(patchbaySessionId, { id: "b", kind: "selection", label: "Selection b", content: "y" });
    h.sessions.markPlaced(patchbaySessionId, ["a", "not staged"]);
    expect(h.state().contextChips[patchbaySessionId]!.map((c) => [c.id, c.placed])).toEqual([["a", true], ["b", undefined]]);
    const stored = new SessionContinuityStore(machineKV).read("pl1" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!);
    expect(stored?.chips?.map((c) => [c.id, c.placed])).toEqual([["a", true], ["b", undefined]]);
    await h.pool.stop("pl1" as PatchbayAgentId);
  });

  // #163: an attachment is sent where its part places it in the words —
  // between them, not ahead of them.
  it("a chip rides at its place in the words, and one no part places is not sent", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlocks" }] }, "sm10"));
    const patchbaySessionId = await h.gates.create("sm10" as PatchbayAgentId, "Fake Agent", cwd);
    const stage = (id: string, content: string) =>
      h.sessions.addContext(patchbaySessionId, { id, kind: "selection", label: `Selection: ${id}`, content });
    await stage("first", "const a = 1;");
    await stage("deleted", "never sent");
    await stage("second", "const b = 2;");

    await h.gates.prompt(patchbaySessionId, {
      text: "@a needs abc @b needs def",
      parts: [
        { kind: "chip", id: "first" },
        { kind: "text", text: " needs abc " },
        { kind: "chip", id: "second" },
        { kind: "text", text: " needs def" },
        { kind: "chip", id: "nothing staged" },
      ],
    });
    // every staged chip left the session: the placed ones with the words,
    // the one whose token was deleted to nowhere
    expect(h.state().contextChips[patchbaySessionId]).toEqual([]);
    const reply = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "text");
    expect(reply?.kind === "text" && reply.text.split("\n---BLOCK---\n")).toEqual([
      "[Selection: first]\nconst a = 1;",
      " needs abc ",
      "[Selection: second]\nconst b = 2;",
      " needs def",
    ]);
    // the bubble reads in the same order
    const user = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "user");
    expect(user?.kind === "user" && user.parts.map((p) => (p.kind === "context" ? p.label : p.kind === "text" ? p.text : p.kind))).toEqual([
      "Selection: first",
      " needs abc ",
      "Selection: second",
      " needs def",
    ]);
    await h.pool.stop("sm10" as PatchbayAgentId);
  });

  it("context roots on a zero-turn session: minted again with the new list — the same session, path normalized", async () => {
    const h = harness();
    // Deliberately no load/resume declared: the zero-turn rung is session/new.
    await h.connect(spec({ declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] }, "sm11"));
    const patchbaySessionId = await h.gates.create("sm11" as PatchbayAgentId, "Fake Agent", cwd);
    const before = h.sessions.sessionIdOf(patchbaySessionId);

    await h.gates.addRoot(patchbaySessionId, `${at("/repo/backend")}${sep}`); // trailing slash normalized away
    // a fresh id on the agent's side; on patchbay's, the same session
    expect(h.sessions.sessionIdOf(patchbaySessionId)).not.toBe(before);
    expect(h.state().sessions.map((s) => s.id)).toEqual([patchbaySessionId]);
    expect(h.state().activePatchbaySessionId).toBe(patchbaySessionId);
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/backend")]);
    // each birth tells its servers once the session exists: at creation,
    // on the add, and at the re-mint — then every attach's servers, the
    // first one's included: an agent may keep one server for all its sessions
    const [first, second] = h.sessions.tokensOf(patchbaySessionId);
    expect(h.rootsTold()).toEqual([first, first, first, second]);

    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/repo/backend")]);

    await h.pool.stop("sm11" as PatchbayAgentId);
  });

  // A root has two readers (issue #34): the session's MCP servers, told at
  // once through the orchestrator, and the agent, told only on a lifecycle
  // request. So an add is always recorded; what the agent's rung decides
  // is when — or whether — the agent's own list moves.
  it("after a turn, an agent that advertises the field but not session/resume: the root is recorded and the servers told; the agent takes it at the next open (issue #34)", async () => {
    const h = harness();
    await h.connect(
      spec(
        { declare: { loadSession: true, sessionCapabilities: { additionalDirectories: {} } }, turn: [{ type: "echoRoots" }] },
        "sm11l",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm11l" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first turn" });

    // load would replay the whole session for one root — never used for a
    // re-apply; without resume the agent's copy waits, but the list is the
    // session's and the servers read it now
    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/backend")]);
    expect(h.rootsChanged()).toEqual([patchbaySessionId, patchbaySessionId]); // birth, then the add
    expect(h.sessions.rootsOf(patchbaySessionId)).toEqual([cwd, at("/repo/backend")]);
    expect(h.state().activePatchbaySessionId).toBe(patchbaySessionId);
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([]);

    // the next open — the reload the chip's note offers — carries the whole list
    await h.gates.reload(patchbaySessionId);
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/repo/backend")]);

    await h.pool.stop("sm11l" as PatchbayAgentId);
  });

  it("multi-root workspace: every folder beyond the cwd rides as an additional directory — at session/new, on a root change, and on a folder change (issue #28)", async () => {
    const h = harness({ workspaceRoots: [cwd, at("/repo/second"), at("/repo/third")] });
    await h.connect(
      spec({ declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] }, "sm28"),
    );
    const patchbaySessionId = await h.gates.create("sm28" as PatchbayAgentId, "Fake Agent", cwd);
    const wireRoots = async () => {
      await h.gates.prompt(patchbaySessionId, { text: "roots?" });
      return (echoed(h.state(), patchbaySessionId) as string[]);
    };
    // session/new: the folders the chip already counts — minus the cwd,
    // which travels as cwd — reached the agent
    expect(await wireRoots()).toEqual([at("/repo/second"), at("/repo/third")]);
    // a user-added external root joins the same list, never replaces it
    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));
    expect(await wireRoots()).toEqual([at("/repo/second"), at("/repo/third"), at("/repo/backend")]);
    // a workspace folder removed at runtime: the chip would update — the
    // wire must too, or the two lists diverge again by a rarer path
    h.workspaceRoots.splice(2, 1); // drop /repo/third
    await h.gates.reapplyWorkspaceRoots();
    expect(await wireRoots()).toEqual([at("/repo/second"), at("/repo/backend")]);
    // the durable row carries only the user-added root — folders are read
    // from reality, never stored
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/backend")]);
    await h.pool.stop("sm28" as PatchbayAgentId);
  });

  it("an agent that does not advertise additionalDirectories never receives the field (spec MUST) — folders and adds alike", async () => {
    const h = harness({ workspaceRoots: [cwd, at("/repo/second")] });
    await h.connect(
      spec({ declare: { sessionCapabilities: { resume: {} } }, turn: [{ type: "echoRoots" }] }, "sm28n"),
    );
    const patchbaySessionId = await h.gates.create("sm28n" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([]);
    // an add is recorded for the servers (issue #34) and never re-applied
    // on the agent: no field to send, so no re-attach is made for it
    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/backend")]);
    expect(h.rootsChanged()).toEqual([patchbaySessionId, patchbaySessionId]); // birth, then the add
    expect(h.sessions.rootsOf(patchbaySessionId)).toEqual([cwd, at("/repo/second"), at("/repo/backend")]);
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([]);
    // one session/new, one prompt, one prompt: nothing re-attached
    expect(h.state().sessions.map((s) => s.id)).toEqual([patchbaySessionId]);
    await h.pool.stop("sm28n" as PatchbayAgentId);
  });

  // The write scope's workspace and session roots (issues #56, #102): the
  // session's own root list by where each came from, minus a cwd no folder
  // backs.
  it("granted roots: the workspace folders apart from the session's own roots — a cwd no folder backs is neither", async () => {
    const h = harness({ workspaceRoots: [cwd, at("/repo/second")] });
    await h.connect(spec({ declare: ROOTS_CAPS }, "sm56"));
    const patchbaySessionId = await h.gates.create("sm56" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));
    const current = h.state().activePatchbaySessionId!;
    expect(h.sessions.grantedRoots(current)).toEqual({ workspace: [cwd, at("/repo/second")], added: [at("/repo/backend")] });

    // no folder open: the session still runs somewhere, but nobody handed
    // the agent that place
    h.workspaceRoots.splice(0);
    expect(h.sessions.grantedRoots(current)).toEqual({ workspace: [], added: [at("/repo/backend")] });
    await h.pool.stop("sm56" as PatchbayAgentId);
  });

  // Saved roots (issue #32): a preference that shapes a session's birth and
  // nothing after — the session owns its list from then on.
  it("saved roots seed a new session: sent at session/new, then the session's own list — each once, never what it already has (issue #32)", async () => {
    const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
    const h = harness({ machineKV: kv, workspaceRoots: [cwd, at("/repo/second")] });
    // saved for this workspace, then for every one — one root both ways
    for (const root of [at("/src/odoo"), cwd, at("/repo/second")]) await h.orchestrator.savedRoots.save(root, h.orchestrator.workspace!);
    for (const root of [at("/src/lib"), at("/src/odoo")]) await h.orchestrator.savedRoots.save(root, "auto");
    // Resume deliberately not declared: nothing after birth re-applies in
    // place, so an echo that carries them proves session/new did. List +
    // load make the session's row durable.
    await h.connect(
      spec(
        {
          declare: { loadSession: true, sessionCapabilities: { list: {}, additionalDirectories: {} } },
          turn: [{ type: "echoRoots" }],
        },
        "sm32",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm32" as PatchbayAgentId, "Fake Agent", cwd);

    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/src/odoo"), at("/src/lib")]);
    expect(store.read("sm32" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!)?.roots).toEqual([at("/src/odoo"), at("/src/lib")]);
    // servers spawned during session/new could only ask before the id was
    // known — they are told once the session and its list exist
    expect(h.rootsChanged()).toEqual([patchbaySessionId]);
    expect(h.sessions.rootsOf(patchbaySessionId)).toEqual([cwd, at("/repo/second"), at("/src/odoo"), at("/src/lib")]);
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/repo/second"), at("/src/odoo"), at("/src/lib")]);
    expect(h.state().sessions.map((s) => s.id)).toEqual([patchbaySessionId]); // no re-attach

    // the session's own act from here: removing one leaves the others
    await h.gates.removeRoot(patchbaySessionId, at("/src/odoo"));
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/src/lib")]);
    await h.pool.stop("sm32" as PatchbayAgentId);
  });

  it("saved roots reach the servers of an agent that does not advertise the field — the field itself is never sent (issue #32)", async () => {
    const h = harness();
    await h.orchestrator.savedRoots.save(at("/src/odoo"), h.orchestrator.workspace!);
    await h.connect(
      spec({ declare: { sessionCapabilities: { resume: {} } }, turn: [{ type: "echoRoots" }] }, "sm32n"),
    );
    const patchbaySessionId = await h.gates.create("sm32n" as PatchbayAgentId, "Fake Agent", cwd);
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/src/odoo")]);
    expect(h.sessions.rootsOf(patchbaySessionId)).toEqual([cwd, at("/src/odoo")]);
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([]);
    await h.pool.stop("sm32n" as PatchbayAgentId);
  });

  // A root is a folder on disk: every lifecycle request checks, skips a
  // folder that is gone, and says so in the session (issue #32).
  it("a saved root gone from disk: not seeded, not sent, not served — the session says which, and the saved list is told (issue #32)", async () => {
    const h = harness();
    for (const root of [at("/src/odoo"), at("/src/gone")]) await h.orchestrator.savedRoots.save(root, h.orchestrator.workspace!);
    await h.connect(spec({ declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] }, "sm32m"));
    const patchbaySessionId = await h.gates.create("sm32m" as PatchbayAgentId, "Fake Agent", cwd);

    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/src/odoo")]);
    expect(h.sessions.rootsOf(patchbaySessionId)).toEqual([cwd, at("/src/odoo")]);
    expect(h.savedRootsMissing()).toEqual([[at("/src/gone")]]);
    const notice = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "patchbayNotice");
    expect(notice?.kind === "patchbayNotice" && notice.text).toContain(at("/src/gone"));
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/src/odoo")]);
    await h.pool.stop("sm32m" as PatchbayAgentId);
  });

  it("a session's own root gone from disk: kept on its list, skipped at the next open and by its servers, with a notice (issue #32)", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          declare: LOAD_LIST_ROOTS_CAPS,
          turn: [{ type: "echoRoots" }],
        },
        "sm32g",
      ),
    );
    const firstId = await h.gates.create("sm32g" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.addRoot(firstId, at("/repo/backend")); // zero-turn: re-minted
    const patchbaySessionId = h.state().activePatchbaySessionId!;
    await h.gates.prompt(patchbaySessionId, { text: "first turn" });

    await rm(at("/repo/backend"), { recursive: true });
    expect(h.sessions.rootsOf(patchbaySessionId)).toEqual([cwd]);
    await h.gates.reload(patchbaySessionId);
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/backend")]); // the user's list, untouched
    expect(h.savedRootsMissing()).toEqual([[]]); // Settings re-read its saved list: none of them gone
    const notice = h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "patchbayNotice").at(-1);
    expect(notice?.kind === "patchbayNotice" && notice.text).toContain(at("/repo/backend"));
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([]);
    await h.pool.stop("sm32g" as PatchbayAgentId);
  });

  // The agent's own roots report (issue #33): a session/list row may carry
  // the complete list the last lifecycle request set — whichever client
  // sent it. A present list replaces patchbay's intended list for a session
  // not open here (replaced, never merged), minus the workspace folders
  // patchbay composes itself, so the row keeps only what the user added.
  // An omitted field says nothing: the report is optional, and the agents
  // that declare the field omit it on every row today — the reload case
  // below ("held words, roots, chips, and draft survive") pins that the
  // row stands then.
  describe("a session/list row reporting the session's roots (issue #33)", () => {
    const reportFile = () => join(cwd, "reported-roots.json");
    const report = (roots: string[]) => writeFile(reportFile(), JSON.stringify(roots));

    it("a listed session enters with the reported list, the row following it; a later report replaces again, and an empty one clears", async () => {
      const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
      const script: FakeAgentScript = {
        declare: LOAD_LIST_ROOTS_CAPS,
        listRootsFrom: reportFile(),
        turn: [{ type: "chunk", text: "x" }],
      };
      const h1 = harness({ machineKV: kv });
      await h1.connect(spec(script, "c33"));
      const patchbaySessionId = await h1.gates.create("c33" as PatchbayAgentId, "Fake Agent", cwd);
      await h1.gates.prompt(patchbaySessionId, { text: "first turn" });
      await h1.gates.addRoot(patchbaySessionId, at("/repo/extra"));
      const sessionId = h1.sessions.sessionIdOf(patchbaySessionId)!;
      expect(store.read("c33" as PatchbayAgentId, sessionId)?.roots).toEqual([at("/repo/extra")]);
      await h1.pool.stop("c33" as PatchbayAgentId);

      // another client set the roots while no window was open: first sight
      await report([at("/other/root")]);
      const h2 = harness({ machineKV: kv });
      await h2.connect(spec(script, "c33"));
      await h2.sessions.syncAgentSessions("c33" as PatchbayAgentId);
      const listed = h2.sessions.rowFor("c33" as PatchbayAgentId, sessionId)!;
      expect(h2.state().contextRoots[listed]).toEqual([at("/other/root")]);
      expect(store.read("c33" as PatchbayAgentId, sessionId)?.roots).toEqual([at("/other/root")]);

      // a known session, still not open here: the next walk's report wins again
      await report([at("/other/root"), at("/third")]);
      await h2.sessions.syncAgentSessions("c33" as PatchbayAgentId);
      expect(h2.state().contextRoots[listed]).toEqual([at("/other/root"), at("/third")]);

      // an empty report is a report
      await report([]);
      await h2.sessions.syncAgentSessions("c33" as PatchbayAgentId);
      expect(h2.state().contextRoots[listed]).toEqual([]);
      expect(store.read("c33" as PatchbayAgentId, sessionId)?.roots).toBeUndefined(); // the row carries no empty list
      await h2.pool.stop("c33" as PatchbayAgentId);
    });

    it("a session open here is not adopted — patchbay is its last writer", async () => {
      const script: FakeAgentScript = {
        declare: LOAD_LIST_ROOTS_CAPS,
        listRootsFrom: reportFile(),
        turn: [{ type: "chunk", text: "x" }],
      };
      const h = harness();
      await h.connect(spec(script, "c33o"));
      const patchbaySessionId = await h.gates.create("c33o" as PatchbayAgentId, "Fake Agent", cwd);
      await h.gates.prompt(patchbaySessionId, { text: "first turn" });
      await h.gates.addRoot(patchbaySessionId, at("/repo/extra"));
      await report([at("/stale/root")]);
      await h.sessions.syncAgentSessions("c33o" as PatchbayAgentId);
      expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/extra")]);
      await h.pool.stop("c33o" as PatchbayAgentId);
    });

    it("the agent reports the composed list — workspace folders are subtracted, the row keeps only the user's roots, and the wire gets the same composition back", async () => {
      const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
      const script: FakeAgentScript = {
        declare: LOAD_LIST_ROOTS_CAPS,
        listRootsFrom: reportFile(),
        turn: [{ type: "echoRoots" }],
      };
      const h1 = harness({ machineKV: kv, workspaceRoots: [cwd, at("/repo/second")] });
      await h1.connect(spec(script, "c33w"));
      const patchbaySessionId = await h1.gates.create("c33w" as PatchbayAgentId, "Fake Agent", cwd);
      await h1.gates.prompt(patchbaySessionId, { text: "first turn" });
      const sessionId = h1.sessions.sessionIdOf(patchbaySessionId)!;
      await h1.pool.stop("c33w" as PatchbayAgentId);

      await report([at("/repo/second"), at("/repo/extra")]);
      const h2 = harness({ machineKV: kv, workspaceRoots: [cwd, at("/repo/second")] });
      await h2.connect(spec(script, "c33w"));
      await h2.sessions.syncAgentSessions("c33w" as PatchbayAgentId);
      const listed = h2.sessions.rowFor("c33w" as PatchbayAgentId, sessionId)!;
      expect(h2.state().contextRoots[listed]).toEqual([at("/repo/extra")]);
      expect(store.read("c33w" as PatchbayAgentId, sessionId)?.roots).toEqual([at("/repo/extra")]);
      await h2.gates.prompt(listed, { text: "roots?" });
      expect(echoed(h2.state(), listed)).toEqual([at("/repo/second"), at("/repo/extra")]);
      await h2.pool.stop("c33w" as PatchbayAgentId);
    });
  });

  it("a root added during a live turn is applied before the held prompt fires — the next prompt runs on the new list", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: ROOTS_CAPS, stepDelayMs: 150, turn: [{ type: "echoRoots" }] }, "sm28t"),
    );
    const patchbaySessionId = await h.gates.create("sm28t" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "warm-up" }); // everPrompted: the resume rung, not recreate
    const slow = h.gates.prompt(patchbaySessionId, { text: "slow turn" });
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.addRoot(patchbaySessionId, at("/repo/backend")); // deferred to turn end
    const held = h.gates.prompt(patchbaySessionId, { text: "roots?" }); // held until the turn ends
    await Promise.all([slow, held]);
    // the held prompt's own echo: the third, after warm-up's and the slow turn's
    await vi.waitFor(() => expect(h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "text").length).toBeGreaterThanOrEqual(3), SETTLE);
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/repo/backend")]);
    await h.pool.stop("sm28t" as PatchbayAgentId);
  });

  it("a root added under a turn the user stops is applied once it has left — and words sent after the Stop go then, on the new list", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: ROOTS_CAPS, stepDelayMs: 150, turn: [{ type: "echoRoots" }] }, "sm28s"),
    );
    const patchbaySessionId = await h.gates.create("sm28s" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "warm-up" }); // everPrompted: the resume rung, not recreate
    const slow = h.gates.prompt(patchbaySessionId, { text: "slow turn" }).catch((err: unknown) => err);
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.addRoot(patchbaySessionId, at("/repo/backend")); // deferred to turn end
    const stopped = h.gates.stop(patchbaySessionId);
    // Asked after the Stop, while the stopped turn is still winding down:
    // held, and not among the words the Stop dropped.
    const after = h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(await slow).toMatchObject({ by: "stop" });
    await Promise.all([stopped, after]);
    // the words sent after the Stop echo second, after warm-up's
    await vi.waitFor(() => expect(h.state().transcripts[patchbaySessionId]!.filter((b) => b.kind === "text")).toHaveLength(2), SETTLE);
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/repo/backend")]);
    await h.pool.stop("sm28s" as PatchbayAgentId);
  });

  it("a root added under a turn that fails is still applied once it ends — the failure holds words, never the roots", async () => {
    const h = harness();
    await h.connect(spec({ declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] }, "sm28f"));
    const patchbaySessionId = await h.gates.create("sm28f" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "warm-up" }); // everPrompted: the resume rung, not recreate
    let fail!: () => void;
    const failed = new Promise<void>((r) => (fail = r));
    vi.spyOn(h.pool, "prompt").mockImplementationOnce(async () => {
      await failed; // the agent works until the test lets the turn fail
      throw new Error("the agent failed the turn");
    });
    const failing = h.gates.prompt(patchbaySessionId, { text: "failing turn" });
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.addRoot(patchbaySessionId, at("/repo/backend")); // deferred to turn end
    fail();
    await expect(failing).rejects.toThrow("the agent failed the turn");
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/repo/backend")]);
    await h.pool.stop("sm28f" as PatchbayAgentId);
  });

  it("root re-apply retains user-steered knobs — the re-attach resets agent defaults, patchbay re-seeds", async () => {
    const h = harness();
    await h.connect(
      spec(
        {
          declare: ROOTS_CAPS,
          turn: [{ type: "echoRoots" }],
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: "default",
              options: [
                { value: "default", name: "Default" },
                { value: "sonnet", name: "Sonnet" },
              ],
            },
          ],
        },
        "sm11k",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm11k" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.setKnob(patchbaySessionId, "model", "sonnet");
    await h.gates.prompt(patchbaySessionId, { text: "first turn" });

    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));

    // session/resume handed back the script defaults ("default") — the
    // re-seed must have restored the user's confirmed value.
    const model = h.state().sessionKnobs[patchbaySessionId]!.find((k) => k.id === "model");
    expect(model?.currentValue).toBe("sonnet");

    await h.pool.stop("sm11k" as PatchbayAgentId);
  });

  // The durable copy behind the reattach rule: a window reload wipes the
  // in-memory snapshot, but a restored session is not a deliberate fresh
  // entry — its own combination must come back, not the entry seed. The
  // persisted copy was lost when the session index was removed; this pins
  // its return.
  it("a session's knob combination survives a window reload — restored, not reseeded", async () => {
    const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
    const script: FakeAgentScript = {
      declare: { loadSession: true, sessionCapabilities: { list: {} } },
      turn: [{ type: "chunk", text: "x" }],
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "default",
          options: [
            { value: "default", name: "Default" },
            { value: "sonnet", name: "Sonnet" },
          ],
        },
      ],
    };
    // window 1: the user steers the knob, then the window goes away
    const h1 = harness({ machineKV: kv });
    await h1.connect(spec(script, "smk1"));
    const patchbaySessionId = await h1.gates.create("smk1" as PatchbayAgentId, "Fake Agent", cwd);
    await h1.gates.setKnob(patchbaySessionId, "model", "sonnet");
    await h1.gates.prompt(patchbaySessionId, { text: "first turn" });
    // the durable row keys on the agent's own id — what names the session
    // again after a reload
    const sessionId = h1.sessions.sessionIdOf(patchbaySessionId)!;
    expect(store.read("smk1" as PatchbayAgentId, sessionId)?.knobs).toMatchObject({ model: "sonnet" });
    await h1.pool.stop("smk1" as PatchbayAgentId);

    // window 2: fresh processes, fresh memory — only the durable copy survives
    const h2 = harness({ machineKV: kv });
    await h2.connect(spec(script, "smk1"));
    await h2.sessions.syncAgentSessions("smk1" as PatchbayAgentId);
    const restored = h2.sessions.rowFor("smk1" as PatchbayAgentId, sessionId)!;
    expect(restored).toBeDefined();
    h2.gates.activate(restored);
    // session/load hands back the script default; the involuntary-arm
    // reseed must restore the session's own confirmed value
    await vi.waitFor(
      () =>
        expect(
          h2.state().sessionKnobs[restored]?.find((k) => k.id === "model")?.currentValue,
          `knob never restored — surface: ${JSON.stringify(h2.state().sessionKnobs[restored])}`,
        ).toBe("sonnet"),
      SETTLE,
    );
    await h2.pool.stop("smk1" as PatchbayAgentId);
  });

  // The rest of the continuity row: held words, user-added roots, prepared
  // chips, and the composer draft all re-enter with the listed session —
  // and the held words release when the sign-out ends, exactly as they would
  // have in the window that queued them.
  it("held words, roots, chips, and draft survive a window reload", async () => {
    const kv = new MemoryKV();
    const script: FakeAgentScript = {
      declare: LOAD_LIST_ROOTS_CAPS,
      turn: [{ type: "chunk", text: "x" }],
    };
    const h1 = harness({ machineKV: kv });
    await h1.saveAgent(fakeConfig("smq6" as PatchbayAgentId, {}));
    await h1.connect(spec(script, "smq6"));
    const patchbaySessionId = await h1.gates.create("smq6" as PatchbayAgentId, "Fake Agent", cwd);
    await h1.gates.prompt(patchbaySessionId, { text: "real turn" }); // persists agent-side
    await h1.gates.addRoot(patchbaySessionId, at("/repo/extra"));
    await h1.sessions.addContext(patchbaySessionId, {
      kind: "selection",
      id: "chip-1",
      label: "main.ts:1-3",
      content: "const x = 1;",
    });
    logOut(h1, "smq6");
    await h1.gates.prompt(patchbaySessionId, placing("held words", "chip-1")); // → held row, carrying chip-1
    await h1.sessions.addContext(patchbaySessionId, {
      kind: "selection",
      id: "chip-2",
      label: "util.ts:4",
      content: "const y = 2;",
    }); // staged after: the composer's own
    h1.sessions.saveDraft(patchbaySessionId, "half-typed thought"); // the composer's debounced save
    const sessionId = h1.sessions.sessionIdOf(patchbaySessionId)!;
    await h1.pool.stop("smq6" as PatchbayAgentId);

    // window 2: fresh memory, lock still standing — the row restores everything
    const h2 = harness({ machineKV: kv });
    await h2.connect(spec(script, "smq6"));
    await h2.sessions.syncAgentSessions("smq6" as PatchbayAgentId);
    const listed = h2.sessions.rowFor("smq6" as PatchbayAgentId, sessionId)!;
    expect(h2.state().promptQueue[listed]).toMatchObject([{ text: "held words", chips: [{ id: "chip-1" }] }]);
    expect(h2.state().contextRoots[listed]).toEqual([at("/repo/extra")]);
    expect(h2.state().drafts[listed]).toBe("half-typed thought");
    // chips decode async (stash read)
    await vi.waitFor(() => expect(h2.state().contextChips[listed]?.length ?? 0, "chip never rehydrated").toBeGreaterThan(0), SETTLE);
    expect(h2.state().contextChips[listed]).toMatchObject([{ id: "chip-2", label: "util.ts:4" }]);

    // login clears the lock: the held words fire with their own chip, the
    // staged one stays the composer's
    logIn(h2, "smq6");
    await vi.waitFor(
      () => expect(h2.state().transcripts[listed]?.filter((b) => b.kind === "user").length ?? 0, "held words never fired after unlock").toBeGreaterThanOrEqual(2),
      SETTLE,
    );
    expect(h2.state().promptQueue[listed] ?? []).toEqual([]);
    const fired = h2.state().transcripts[listed]!.filter((b) => b.kind === "user").at(-1)!;
    expect(fired.kind === "user" && fired.parts.flatMap((p) => (p.kind === "context" ? [p.label] : []))).toEqual(["main.ts:1-3"]);
    expect(h2.state().contextChips[listed]).toMatchObject([{ id: "chip-2" }]);
    await h2.pool.stop("smq6" as PatchbayAgentId);
  });

  // The row's lifetime (issue #29, refined by the sessions store): the row
  // is the one home of what the user staged, so every session has one; it
  // leaves when nothing can name its session again.
  describe("a continuity row per session, gone when nothing can name it again (issue #29)", () => {
    const CONTINUITY_KEY = STORAGE_KEYS.sessionContinuity;
    const MODEL_KNOB = [
      {
        id: "model",
        name: "Model",
        category: "model" as const,
        type: "select" as const,
        currentValue: "default",
        options: [
          { value: "default", name: "Default" },
          { value: "sonnet", name: "Sonnet" },
        ],
      },
    ];

    it("every session's staging lives on its row, whatever its agent declares — knobs, roots, chips, held words, draft alike", async () => {
      const kv = new MemoryKV();
      const store = new SessionContinuityStore(kv);
      const h = harness({ machineKV: kv });
      const script = (list: boolean): FakeAgentScript => ({
        declare: {
          sessionCapabilities: { additionalDirectories: {}, resume: {}, ...(list ? { list: {} } : {}) },
        },
        configOptions: MODEL_KNOB,
        turn: [{ type: "chunk", text: "x" }],
      });
      const stage = async (patchbayAgentId: PatchbayAgentId) => {
        const patchbaySessionId = await h.gates.create(patchbayAgentId, "Fake Agent", cwd);
        await h.gates.prompt(patchbaySessionId, { text: "first turn" });
        await h.gates.setKnob(patchbaySessionId, "model", "sonnet");
        await h.gates.addRoot(patchbaySessionId, at("/repo/extra"));
        await h.sessions.addContext(patchbaySessionId, { kind: "selection", id: `${patchbayAgentId}-chip`, label: "a.ts:1", content: "x" });
        logOut(h, patchbayAgentId);
        await h.gates.prompt(patchbaySessionId, placing("held words", `${patchbayAgentId}-chip`)); // carries the chip staged with it
        await h.sessions.addContext(patchbaySessionId, { kind: "selection", id: `${patchbayAgentId}-staged`, label: "b.ts:2", content: "y" });
        h.sessions.saveDraft(patchbaySessionId, "half a thought");
        return patchbaySessionId;
      };

      for (const [patchbayAgentId, list] of [["c29-nolist" as PatchbayAgentId, false], ["c29-list" as PatchbayAgentId, true]] as const) {
        await h.saveAgent(fakeConfig(patchbayAgentId, {}));
        await h.connect(spec(script(list), patchbayAgentId));
        const patchbaySessionId = await stage(patchbayAgentId);
        expect(store.read(patchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!)).toMatchObject({
          knobs: { model: "sonnet" },
          roots: [at("/repo/extra")],
          chips: [{ id: `${patchbayAgentId}-staged` }],
          queue: [{ text: "held words", chips: [{ id: `${patchbayAgentId}-chip` }] }],
          draft: "half a thought",
        });
      }
      expect(store.list().map((r) => r.cwd)).toEqual([cwd, cwd]);

      await h.pool.stop("c29-nolist" as PatchbayAgentId);
      await h.pool.stop("c29-list" as PatchbayAgentId);
    });

    it("an agent that cannot list drops, at its connect, the rows of this workspace no session here holds — older builds' included; this window's stay", async () => {
      const kv = new MemoryKV();
      const store = new SessionContinuityStore(kv);
      await store.patch("c29-load" as PatchbayAgentId, "stale", cwd, { draft: "old words" });
      await store.patch("c29-load" as PatchbayAgentId, "stale-elsewhere", "/elsewhere", { draft: "old words" });
      await store.patch("c29-other" as PatchbayAgentId, "other", cwd, { draft: "stays" });
      await kv.update(CONTINUITY_KEY, [
        ...(kv.get<unknown[]>(CONTINUITY_KEY) ?? []),
        { patchbayAgentId: "c29-load", sessionId: "legacy", draft: "no cwd" },
      ]);
      const h = harness({ machineKV: kv });
      // load without list: a rung, but nothing will ever name an earlier
      // window's sessions again
      await h.connect(spec({ declare: { loadSession: true } }, "c29-load"));
      await h.sessions.syncAgentSessions("c29-load" as PatchbayAgentId);
      expect(store.list().map((r) => `${r.patchbayAgentId}:${r.sessionId}`).sort()).toEqual(["c29-load:stale-elsewhere", "c29-other:other"]);

      // a session of this window keeps its row across the agent's reconnect
      const patchbaySessionId = await h.gates.create("c29-load" as PatchbayAgentId, "Fake Agent", cwd);
      h.sessions.saveDraft(patchbaySessionId, "half a thought");
      await h.pool.stop("c29-load" as PatchbayAgentId);
      await h.connect(spec({ declare: { loadSession: true } }, "c29-load"));
      await h.sessions.syncAgentSessions("c29-load" as PatchbayAgentId);
      expect(store.read("c29-load" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!)).toEqual({ draft: "half a thought" });
      await h.pool.stop("c29-load" as PatchbayAgentId);
    });

    it("a complete list walk reconciles this workspace's rows: unreported rows leave, an older row the walk names is stamped and rehydrated, other workspaces untouched", async () => {
      const kv = new MemoryKV();
      const store = new SessionContinuityStore(kv);
      const script: FakeAgentScript = {
        declare: { loadSession: true, sessionCapabilities: { list: {} } },
        turn: [{ type: "chunk", text: "x" }],
      };
      const h1 = harness({ machineKV: kv });
      await h1.connect(spec(script, "c29-walk"));
      const patchbaySessionId = await h1.gates.create("c29-walk" as PatchbayAgentId, "Fake Agent", cwd);
      await h1.gates.prompt(patchbaySessionId, { text: "persisted agent-side" });
      const sessionId = h1.sessions.sessionIdOf(patchbaySessionId)!;
      await h1.pool.stop("c29-walk" as PatchbayAgentId);

      // while patchbay was closed: one session deleted in the agent's own
      // store, one row from a build that recorded no cwd
      await store.patch("c29-walk" as PatchbayAgentId, "deleted-while-closed", cwd, { draft: "gone" });
      await store.patch("c29-walk" as PatchbayAgentId, "other-ws", "/elsewhere", { draft: "stays" });
      await kv.update(CONTINUITY_KEY, [
        ...(kv.get<unknown[]>(CONTINUITY_KEY) ?? []),
        { patchbayAgentId: "c29-walk", sessionId, draft: "legacy draft" },
      ]);

      const h2 = harness({ machineKV: kv });
      await h2.connect(spec(script, "c29-walk"));
      await h2.sessions.syncAgentSessions("c29-walk" as PatchbayAgentId);
      expect(store.read("c29-walk" as PatchbayAgentId, "deleted-while-closed")).toBeUndefined();
      expect(store.read("c29-walk" as PatchbayAgentId, "other-ws")).toEqual({ draft: "stays" });
      expect(store.read("c29-walk" as PatchbayAgentId, sessionId)).toEqual({ draft: "legacy draft" });
      expect(store.list().find((r) => r.patchbayAgentId === "c29-walk" && r.sessionId === sessionId)?.cwd).toBe(cwd);
      expect(h2.state().drafts[h2.sessions.rowFor("c29-walk" as PatchbayAgentId, sessionId)!]).toBe("legacy draft");
      await h2.pool.stop("c29-walk" as PatchbayAgentId);
    });

    it("a live zero-turn session's row survives a walk that does not report it yet", async () => {
      const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
      const h = harness({ machineKV: kv });
      await h.connect(
        spec({ declare: { loadSession: true, sessionCapabilities: { list: {} } }, configOptions: MODEL_KNOB }, "c29-live"),
      );
      const patchbaySessionId = await h.gates.create("c29-live" as PatchbayAgentId, "Fake Agent", cwd);
      await h.gates.setKnob(patchbaySessionId, "model", "sonnet");
      const sessionId = h.sessions.sessionIdOf(patchbaySessionId)!;
      expect(store.read("c29-live" as PatchbayAgentId, sessionId)?.knobs).toEqual({ model: "sonnet" });
      await h.sessions.syncRunningAgents(); // the agent persists nothing until the first turn
      expect(store.read("c29-live" as PatchbayAgentId, sessionId)?.knobs).toEqual({ model: "sonnet" });
      await h.pool.stop("c29-live" as PatchbayAgentId);
    });

    it("agent removal drops rows the index never saw, in every workspace", async () => {
      const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
      await store.patch("c29-rm" as PatchbayAgentId, "never-indexed", "/elsewhere", { draft: "x" });
      await store.patch("c29-keep" as PatchbayAgentId, "keep", cwd, { draft: "y" });
      const h = harness({ machineKV: kv });
      h.sessions.forgetAgentSessions("c29-rm" as PatchbayAgentId);
      expect(store.list().map((r) => r.patchbayAgentId)).toEqual(["c29-keep"]);
    });

    it("a zero-turn re-mint keeps the composer draft — an agent that writes no row still keeps the words, on the same session", async () => {
      const h = harness();
      await h.connect(spec({ declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] }, "c29-draft"));
      const patchbaySessionId = await h.gates.create("c29-draft" as PatchbayAgentId, "Fake Agent", cwd);
      const before = h.sessions.sessionIdOf(patchbaySessionId);
      h.sessions.saveDraft(patchbaySessionId, "typed before any turn");
      await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));
      expect(h.sessions.sessionIdOf(patchbaySessionId)).not.toBe(before);
      expect(h.state().activePatchbaySessionId).toBe(patchbaySessionId);
      expect(h.state().drafts[patchbaySessionId]).toBe("typed before any turn");
      await h.pool.stop("c29-draft" as PatchbayAgentId);
    });
  });

  it("a failed root re-apply detaches the session — the next prompt re-enters the ladder, never a corpse", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: ROOTS_CAPS, failResume: true, turn: [{ type: "echoRoots" }] }, "sm11f"),
    );
    const patchbaySessionId = await h.gates.create("sm11f" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first turn" });
    expect(h.sessions.isLive(patchbaySessionId)).toBe(true);

    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));
    expect(h.state().contextRoots[patchbaySessionId]).toEqual([at("/repo/backend")]); // canonical list stands
    expect(h.sessions.isLive(patchbaySessionId)).toBe(false); // detached, not a zombie

    await h.pool.stop("sm11f" as PatchbayAgentId);
  });

  it("context roots after a turn re-apply in place via session/resume — same sessionId, transcript untouched", async () => {
    const h = harness();
    await h.connect(
      spec(
        { declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] },
        "sm11r",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm11r" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first turn" });
    const before = h.state().transcripts[patchbaySessionId]!.length;

    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));

    // Resume rung: no replay, so the render cache must not have been reset.
    expect(h.state().transcripts[patchbaySessionId]!.length).toBeGreaterThanOrEqual(before);
    await h.gates.prompt(patchbaySessionId, { text: "roots?" });
    expect(echoed(h.state(), patchbaySessionId)).toEqual([at("/repo/backend")]);

    await h.pool.stop("sm11r" as PatchbayAgentId);
  });

  it("prompt parts: inline file mentions ride as resource_link blocks at their position", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlockKinds" }] }, "sm11p"));
    const patchbaySessionId = await h.gates.create("sm11p" as PatchbayAgentId, "Fake Agent", cwd);

    await h.gates.prompt(patchbaySessionId, { text: "look at @app.ts please", parts: [
      { kind: "text", text: "look at " },
      { kind: "fileRef", path: "/repo/src/app.ts" },
      { kind: "text", text: " please" },
    ] });

    expect(echoed(h.state(), patchbaySessionId)).toEqual([
      { type: "text" },
      { type: "resource_link", uri: pathToFileURL("/repo/src/app.ts").toString(), name: "app.ts" },
      { type: "text" },
    ]);
    // the transcript records the prompt in the part vocabulary — the
    // mention is a structured part, rendered as an inline @app.ts token
    const user = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "user");
    expect(user?.kind === "user" && user.parts).toEqual([
      { kind: "text", text: "look at " },
      { kind: "mention", name: "app.ts", uri: pathToFileURL("/repo/src/app.ts").toString() },
      { kind: "text", text: " please" },
    ]);

    await h.pool.stop("sm11p" as PatchbayAgentId);
  });

  // Issue #30: a never-prompted session whose connection died is still the
  // agent's new session. The agent persisted nothing for it, so no rung can
  // bring the id back — but the row, and everything the user staged on it,
  // is patchbay's. The next use mints the session again from the row.
  describe("a never-prompted session whose connection died (issue #30)", () => {
    async function untilStatus(h: ReturnType<typeof harness>, patchbayAgentId: PatchbayAgentId, status: string): Promise<void> {
      await vi.waitFor(() => expect(h.pool.get(patchbayAgentId)?.status, `${patchbayAgentId} never reached ${status}`).toBe(status), SETTLE);
    }

    it("new-session focus still finds the row, and the first prompt mints it again — the same session, its draft in place, no sibling", async () => {
      const h = harness();
      const crash = crashSwitch(cwd);
      await h.connect(spec({ exitWhen: crash.exitWhen }, "c30a"));
      const patchbaySessionId = await h.gates.create("c30a" as PatchbayAgentId, "Fake Agent", cwd);
      const before = h.sessions.sessionIdOf(patchbaySessionId);
      h.sessions.saveDraft(patchbaySessionId, "typed before the crash"); // the composer's debounced save
      await crash.pull();
      await untilStatus(h, "c30a" as PatchbayAgentId, "crashed");
      expect(h.sessions.isLive(patchbaySessionId)).toBe(false);
      expect(h.sessions.findNeverPrompted("c30a" as PatchbayAgentId)).toBe(patchbaySessionId);

      await h.connect(spec({ turn: [{ type: "chunk", text: "ok" }] }, "c30a"));
      await h.gates.prompt(patchbaySessionId, { text: "first words" });
      const rows = h.state().sessions.filter((s) => s.patchbayAgentId === "c30a");
      expect(rows.map((s) => s.id)).toEqual([patchbaySessionId]);
      // minted again on the agent's side only
      expect(h.sessions.sessionIdOf(patchbaySessionId)).not.toBe(before);
      expect(h.state().transcripts[patchbaySessionId]?.some((b) => b.kind === "user")).toBe(true);
      expect(textOf(h.state().transcripts[patchbaySessionId]?.at(-2))).toBe("ok");
      expect(h.state().drafts[patchbaySessionId]).toBe("typed before the crash");
      // the first prompt ended newness, and named it
      expect(h.sessions.findNeverPrompted("c30a" as PatchbayAgentId)).toBeUndefined();
      expect(rows[0]!.title).toBe("first words");
      await h.pool.stop("c30a" as PatchbayAgentId);
    });

    // An agent that lists its sessions lists none it kept nothing of — and
    // a list is the truth for which sessions exist. Not for this one: it
    // was never the agent's to keep. Its row, its draft and what was staged
    // on it are patchbay's, and a list that doesn't name it says only what
    // was already known.
    it("an agent that lists its sessions, back after a crash, does not take the still-new session with its list", async () => {
      const h = harness();
      const listing = { loadSession: true, sessionCapabilities: { list: {} } } as const;
      const crash = crashSwitch(cwd);
      await h.connect(spec({ exitWhen: crash.exitWhen, declare: listing }, "c30d"));
      const patchbaySessionId = await h.gates.create("c30d" as PatchbayAgentId, "Fake Agent", cwd);
      h.sessions.saveDraft(patchbaySessionId, "typed before the crash");
      await h.sessions.addContext(patchbaySessionId, { kind: "selection", id: "c30d-chip", label: "a.ts:1", content: "x" });
      await crash.pull();
      await untilStatus(h, "c30d" as PatchbayAgentId, "crashed");

      // back, and its list — of a fresh process, naming nothing — is read
      await h.connect(spec({ declare: listing, turn: [{ type: "chunk", text: "ok" }] }, "c30d"));
      expect(h.sessions.findNeverPrompted("c30d" as PatchbayAgentId)).toBe(patchbaySessionId);
      expect(h.state().sessions.filter((s) => s.patchbayAgentId === "c30d").map((s) => s.id)).toEqual([patchbaySessionId]);
      expect(h.state().drafts[patchbaySessionId]).toBe("typed before the crash");
      expect(h.state().contextChips[patchbaySessionId]).toMatchObject([{ id: "c30d-chip" }]);

      // and its next use brings it back, the same session
      await h.gates.prompt(patchbaySessionId, { text: "first words" });
      expect(h.state().sessions.filter((s) => s.patchbayAgentId === "c30d").map((s) => s.id)).toEqual([patchbaySessionId]);
      await h.pool.stop("c30d" as PatchbayAgentId);
    });

    it("opening the dead row mints it again — one live session, the same one, focused, chips in place", async () => {
      const h = harness();
      const crash = crashSwitch(cwd);
      await h.connect(spec({ exitWhen: crash.exitWhen }, "c30b"));
      const patchbaySessionId = await h.gates.create("c30b" as PatchbayAgentId, "Fake Agent", cwd);
      const before = h.sessions.sessionIdOf(patchbaySessionId);
      await h.sessions.addContext(patchbaySessionId, { kind: "selection", id: "c30-chip", label: "a.ts:1", content: "x" });
      await crash.pull();
      await untilStatus(h, "c30b" as PatchbayAgentId, "crashed");

      await h.connect(spec({}, "c30b"));
      h.gates.activate(patchbaySessionId);
      await vi.waitFor(() => expect(h.sessions.isLive(patchbaySessionId)).toBe(true), SETTLE);
      expect(h.sessions.sessionIdOf(patchbaySessionId)).not.toBe(before);
      expect(h.state().sessions.filter((s) => s.patchbayAgentId === "c30b").map((s) => s.id)).toEqual([patchbaySessionId]);
      expect(h.state().activePatchbaySessionId).toBe(patchbaySessionId);
      expect(h.state().contextChips[patchbaySessionId]).toMatchObject([{ id: "c30-chip" }]);
      await h.pool.stop("c30b" as PatchbayAgentId);
    });

    it("a Close while the dead row is minted again leaves it closed — the fresh session is freed, nothing comes back", async () => {
      const h = harness();
      const crash = crashSwitch(cwd);
      await h.connect(spec({ exitWhen: crash.exitWhen, declare: { sessionCapabilities: { close: {} } } }, "c30c"));
      const patchbaySessionId = await h.gates.create("c30c" as PatchbayAgentId, "Fake Agent", cwd);
      await crash.pull();
      await untilStatus(h, "c30c" as PatchbayAgentId, "crashed");

      // the agent answers a creation late, so the Close lands mid-mint
      await h.connect(spec({ newSessionReplyDelayMs: 200, declare: { sessionCapabilities: { close: {} } } }, "c30c"));
      const prompt = h.gates.prompt(patchbaySessionId, { text: "first words" }).catch((err: unknown) => err);
      await h.gates.close(patchbaySessionId);
      expect(await prompt).toMatchObject({ by: "close" });

      expect(h.state().sessions).toEqual([]);
      expect(h.state().promptQueue[patchbaySessionId]).toBeUndefined();
      // the session the agent minted for it is let go — the free check's own
      // is all the connection holds
      const probed = new Set(h.probes.map((p) => p.sessionId));
      expect(h.pool.get("c30c" as PatchbayAgentId)?.sessions.filter((id) => !probed.has(id))).toEqual([]);
      await h.pool.stop("c30c" as PatchbayAgentId);
    });
  });

  it("a still-new session is findable for add-session focus; the first prompt ends that", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "ok" }] }, "sm14"));
    const patchbaySessionId = await h.gates.create("sm14" as PatchbayAgentId, "Fake Agent", cwd);
    expect(h.sessions.findNeverPrompted("sm14" as PatchbayAgentId)).toBe(patchbaySessionId);
    expect(h.sessions.findNeverPrompted("other-agent" as PatchbayAgentId)).toBeUndefined();

    await h.gates.prompt(patchbaySessionId, { text: "first words" });
    expect(h.sessions.findNeverPrompted("sm14" as PatchbayAgentId)).toBeUndefined();

    await h.pool.stop("sm14" as PatchbayAgentId);
  });

  it("open work counts conversations a stop would disconnect — never-prompted ones cost nothing (issue #47)", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "ok" }], stepDelayMs: 300 }, "w47"));
    const fresh = await h.gates.create("w47" as PatchbayAgentId, "Fake Agent", cwd);
    expect(h.sessions.openWork("w47" as PatchbayAgentId)).toEqual({ conversations: 0, turns: 0 });

    const turn = h.gates.prompt(fresh, { text: "go" });
    await vi.waitFor(() => expect(h.sessions.openWork("w47" as PatchbayAgentId)).toEqual({ conversations: 1, turns: 1 }), SETTLE);
    await turn;
    expect(h.sessions.openWork("w47" as PatchbayAgentId)).toEqual({ conversations: 1, turns: 0 });

    await h.gates.create("w47" as PatchbayAgentId, "Fake Agent", cwd);
    expect(h.sessions.openWork("w47" as PatchbayAgentId)).toEqual({ conversations: 1, turns: 0 });
    expect(h.sessions.openWork("other-agent" as PatchbayAgentId)).toEqual({ conversations: 0, turns: 0 });

    await h.pool.stop("w47" as PatchbayAgentId);
  });
});

// ── session history: the agent's own session/list is the only list there
// is — patchbay persists no session records (no index, no transcripts).
// A held prompt owns the chips staged with it (#83): each held prompt sends
// what was staged when it was written, never what is staged when it fires.
describe("held prompts and their chips", () => {
  const selection = (id: string) => ({ id, kind: "selection" as const, label: `Selection ${id}`, content: `content of ${id}` });
  const contextLabels = (b: ChatBlock) =>
    b.kind === "user" ? b.parts.flatMap((p) => (p.kind === "context" ? [p.label] : [])) : [];

  it("each held prompt sends the chips staged with it — not the ones staged after", async () => {
    const h = harness();
    const agent = "hc1" as PatchbayAgentId;
    await h.connect(spec({ turn: [{ type: "chunk", text: "ok" }], stepDelayMs: 150 }, "hc1"));
    const id = await h.gates.create(agent, "Fake Agent", cwd);
    const first = h.gates.prompt(id, { text: "first" }); // a turn underway
    await untilTurnOnWire(h, id);
    await h.sessions.addContext(id, selection("A"));
    await h.gates.prompt(id, placing("second", "A")); // held, with A
    await h.sessions.addContext(id, selection("B"));
    await h.gates.prompt(id, placing("third", "B")); // held, with B
    expect(h.state().promptQueue[id]!.map((q) => q.chips?.map((c) => c.id))).toEqual([["A"], ["B"]]);
    expect(h.state().contextChips[id]).toEqual([]);
    await first;
    await vi.waitFor(() => expect(h.state().transcripts[id]!.filter((b) => b.kind === "user")).toHaveLength(3), SETTLE);
    await vi.waitFor(() => expect(h.state().promptQueue[id] ?? []).toEqual([]), SETTLE);
    const users = h.state().transcripts[id]!.filter((b) => b.kind === "user");
    expect(users.map(contextLabels)).toEqual([[], ["Selection A"], ["Selection B"]]);
    await h.pool.stop(agent);
  });

  it("taking the tail back stages its chips again, with its words", async () => {
    const h = harness();
    const agent = "hc2" as PatchbayAgentId;
    await h.connect(spec({ turn: [{ type: "chunk", text: "ok" }], stepDelayMs: 300 }, "hc2"));
    const id = await h.gates.create(agent, "Fake Agent", cwd);
    const first = h.gates.prompt(id, { text: "first" });
    await untilTurnOnWire(h, id);
    await h.sessions.addContext(id, selection("A"));
    await h.gates.prompt(id, { ...placing("second", "A"), draft: "the second, as typed" });
    const held = h.state().promptQueue[id]![0]!;
    h.sessions.takeBack(id, held.id);
    expect(h.state().promptQueue[id] ?? []).toEqual([]);
    expect(h.state().drafts[id]).toBe("the second, as typed");
    await vi.waitFor(() => expect(h.state().contextChips[id]!.map((c) => c.id)).toEqual(["A"]), SETTLE);
    await first;
    await h.pool.stop(agent);
  });
});

describe("session history (list / resume / delete)", () => {

  it("surfaces externally-created sessions from session/list, without stealing focus", async () => {
    // A session that exists only in the agent's own durable store — made by
    // "another client" (here: a previous fake-agent process would have).
    await heldFakeSession(cwd, "ext-1");

    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "sh1"));
    const mine = await h.gates.create("sh1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.syncAgentSessions("sh1" as PatchbayAgentId);

    const state = h.state();
    const ext = h.sessions.rowFor("sh1" as PatchbayAgentId, "ext-1");
    expect(ext).toBeDefined();
    expect(state.sessions.map((s) => s.id)).toContain(ext);
    expect(state.sessions.map((s) => s.id)).toContain(mine);
    expect(state.sessions.find((s) => s.id === ext)).toMatchObject({ busy: [] });
    // the sync never activates anything — the user's focus is theirs
    expect(state.activePatchbaySessionId).toBe(mine);
    // the wire round-trip proved the row
    expect(h.capabilityTracker.matrix("sh1" as PatchbayAgentId)?.["session.list"]).toMatchObject({ declared: true, used: true });

    await h.pool.stop("sh1" as PatchbayAgentId);
  });

  it("malformed list rows degrade at the boundary: metadata to absent, identity-less rows dropped", async () => {
    // acp-matrix fixture finding: rows with epoch-seconds updatedAt used to
    // reach the drawer typed as ISO strings and blank the webview on sort.
    await heldFakeSession(cwd, "ext-bad");

    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS, lies: { malformedListRows: true } }, "shm"));
    await h.sessions.syncAgentSessions("shm" as PatchbayAgentId);

    const state = h.state();
    const row = state.sessions.find((s) => s.id === h.sessions.rowFor("shm" as PatchbayAgentId, "ext-bad"));
    // The row survives with its bad sort key degraded to a real ISO string…
    expect(row).toBeDefined();
    expect(typeof row!.updatedAt).toBe("string");
    expect(() => row!.updatedAt.localeCompare("2026-01-01T00:00:00Z")).not.toThrow();
    // …and the identity-less row never entered the snapshot.
    expect(state.sessions.some((s) => s.title === "no identity")).toBe(false);

    await h.pool.stop("shm" as PatchbayAgentId);
  });

  it("prunes rows the agent no longer reports — wire truth wins", async () => {
    const { rm: rmFile } = await import("node:fs/promises");
    await heldFakeSession(cwd, "gone-1");

    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "sh2"));
    await h.sessions.syncAgentSessions("sh2" as PatchbayAgentId);
    const gone = h.sessions.rowFor("sh2" as PatchbayAgentId, "gone-1");
    expect(gone).toBeDefined();

    // deleted externally (CLI, another editor) — the next sync drops it
    await rmFile(fakeSessionRecord(cwd, "gone-1"));
    await h.sessions.syncAgentSessions("sh2" as PatchbayAgentId);

    expect(h.sessions.rowFor("sh2" as PatchbayAgentId, "gone-1")).toBeUndefined();
    expect(h.events().some((e) => e.kind === "sessionClosed" && e.patchbaySessionId === gone)).toBe(true);

    await h.pool.stop("sh2" as PatchbayAgentId);
  });

  it("a load-declared agent that lost the session: the prompt fails honestly, nothing is minted", async () => {
    await heldFakeSession(cwd, "lost-1");

    // failLoad: load 404s and drops the session — the corpse-leaving agent
    const h = harness();
    await h.connect(
      spec(
        { declare: { ...LIST_CAPS, loadSession: true }, failLoad: true, turn: [{ type: "chunk", text: "ok" }] },
        "sh2c",
      ),
    );
    await h.sessions.syncAgentSessions("sh2c" as PatchbayAgentId);
    const before = h.state().sessions.map((s) => s.id);

    await expect(h.gates.prompt(h.sessions.rowFor("sh2c" as PatchbayAgentId, "lost-1")!, { text: "continue please" })).rejects.toThrow();

    // no sibling appeared, nothing activated itself
    expect(h.state().sessions.map((s) => s.id)).toEqual(before);
    expect(h.events().some((e) => e.kind === "sessionActivated")).toBe(false);

    await h.pool.stop("sh2c" as PatchbayAgentId);
  });

  // The composer lets its words go the moment it sends them — a turn that
  // never starts must not take them along: only the user discards words.
  it("a prompt whose turn never started keeps its words — held, with the editor state to take back", async () => {
    await heldFakeSession(cwd, "lost-2");
    const kv = new MemoryKV();
    const continuityStore = new SessionContinuityStore(kv);
    const h = harness({ machineKV: kv });
    await h.connect(
      spec({ declare: { ...LIST_CAPS, loadSession: true }, failLoad: true }, "sh2d"),
    );
    await h.sessions.syncAgentSessions("sh2d" as PatchbayAgentId);

    const lost = h.sessions.rowFor("sh2d" as PatchbayAgentId, "lost-2")!;
    await expect(h.gates.prompt(lost, { text: "continue please", draft: "{editor}" })).rejects.toThrow();

    expect(h.state().promptQueue[lost]).toMatchObject([{ text: "continue please", draft: "{editor}" }]);
    expect(continuityStore.read("sh2d" as PatchbayAgentId, "lost-2")?.queue).toMatchObject([{ text: "continue please" }]);
    // nothing reached the transcript — no user message for a turn that never was
    expect(h.state().transcripts[lost]).toEqual([]);

    await h.pool.stop("sh2d" as PatchbayAgentId);
  });

  it("held words drained into a turn that never started go back to the front — the order is the firing order", async () => {
    await heldFakeSession(cwd, "lost-3");
    // words held in an earlier window, waiting on the session's row
    const kv = new MemoryKV();
    const continuityStore = new SessionContinuityStore(kv);
    await continuityStore.patch("sh2e" as PatchbayAgentId, "lost-3", cwd, { queue: [{ id: "q-earlier", text: "first" }] });
    const h = harness({ machineKV: kv });
    await h.connect(
      spec({ declare: { ...LIST_CAPS, loadSession: true }, failLoad: true }, "sh2e"),
    );
    await h.sessions.syncAgentSessions("sh2e" as PatchbayAgentId);

    // a prompt behind held words releases the front — whose load then fails
    const lost = h.sessions.rowFor("sh2e" as PatchbayAgentId, "lost-3")!;
    await h.gates.prompt(lost, { text: "second" });
    await vi.waitFor(
      () => expect(h.events().filter((e) => e.kind === "promptQueueCleared" && e.patchbaySessionId === lost)).toHaveLength(1),
      SETTLE,
    );

    expect(h.state().promptQueue[lost]?.map((q) => q.text)).toEqual(["first", "second"]);
    expect(continuityStore.read("sh2e" as PatchbayAgentId, "lost-3")?.queue?.map((q) => q.text)).toEqual(["first", "second"]);

    await h.pool.stop("sh2e" as PatchbayAgentId);
  });

  it("the agent's title always wins — patchbay-side rename is gone", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS, listWithTitles: true }, "sh3"));
    const patchbaySessionId = await h.gates.create("sh3" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "derive me a title" });
    expect(h.state().sessions[0]?.title).toBe("derive me a title");

    await h.sessions.syncAgentSessions("sh3" as PatchbayAgentId);
    // the fake agent titles a row after its own id for the session
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe(`fake:${h.sessions.sessionIdOf(patchbaySessionId)}`);

    await h.pool.stop("sh3" as PatchbayAgentId);
  });

  it("a listed session the agent gave no title takes its first prompt's, like one made here (#80)", async () => {
    const first = harness();
    await first.connect(spec({ declare: { ...LIST_CAPS, loadSession: true } }, "sh3u"));
    const made = await first.gates.create("sh3u" as PatchbayAgentId, "Fake Agent", cwd);
    await first.gates.prompt(made, { text: "first" });
    const wireId = first.sessions.sessionIdOf(made)!;
    await first.pool.stop("sh3u" as PatchbayAgentId);

    // another window: the agent lists the session, with no title
    const h = harness();
    await h.connect(spec({ declare: { ...LIST_CAPS, loadSession: true } }, "sh3u"));
    await h.sessions.syncAgentSessions("sh3u" as PatchbayAgentId);
    const listed = h.sessions.rowFor("sh3u" as PatchbayAgentId, wireId)!;
    expect(h.state().sessions.find((s) => s.id === listed)?.title).toBe("Untitled session");
    await h.gates.prompt(listed, { text: "name me after this" });
    expect(h.state().sessions.find((s) => s.id === listed)?.title).toBe("name me after this");
    await h.pool.stop("sh3u" as PatchbayAgentId);
  });

  it("session_info_update retitles live", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: LIST_CAPS, turn: [{ type: "infoUpdate", title: "agent named me" }] }, "sh4"),
    );
    const patchbaySessionId = await h.gates.create("sh4" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "hello" });
    // noteInfoUpdate is fire-and-forget off the notification — wait for it
    await vi.waitFor(() => expect(h.state().sessions[0]?.title).toBe("agent named me"), SETTLE);

    await h.pool.stop("sh4" as PatchbayAgentId);
  });

  it("resume rung: same session continues without replay, behind a seam notice", async () => {
    const h = harness();
    await h.connect(
      spec(
        { declare: { sessionCapabilities: { resume: {} } }, turn: [{ type: "chunk", text: "turn done" }] },
        "sh5",
      ),
    );
    const patchbaySessionId = await h.gates.create("sh5" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    const before = h.state().transcripts[patchbaySessionId]!.length;
    expect(before).toBeGreaterThan(0);

    // the connection died from patchbay's perspective; the agent still has it
    h.sessions.invalidateAgent("sh5" as PatchbayAgentId);
    await h.gates.prompt(patchbaySessionId, { text: "second" });

    const state = h.state();
    // same id — a real continuation, not an emulated sibling
    expect(state.sessions.map((s) => s.id)).toEqual([patchbaySessionId]);
    const blocks = state.transcripts[patchbaySessionId]!;
    // cached view kept, seam notice marks where the unreplayed memory begins
    const noticeAt = blocks.findIndex((b) => b.kind === "patchbayNotice");
    expect(noticeAt).toBeGreaterThanOrEqual(before);
    expect(blocks.filter((b) => b.kind === "user").map((b) => b.kind === "user" && userPartsText(b.parts))).toEqual([
      "first",
      "second",
    ]);
    expect(h.capabilityTracker.matrix("sh5" as PatchbayAgentId)?.["session.resume"]).toMatchObject({ declared: true, used: true });

    await h.pool.stop("sh5" as PatchbayAgentId);
  });

  it("opening a dead session hydrates via load replay — no prompt, no reload needed", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "remembered" }] }, "sh7"),
    );
    const patchbaySessionId = await h.gates.create("sh7" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    h.sessions.invalidateAgent("sh7" as PatchbayAgentId);
    const resetsBefore = h.events().filter((e) => e.kind === "transcriptReset").length;

    h.gates.activate(patchbaySessionId); // a click, nothing more
    await vi.waitFor(
      () => expect(h.events().filter((e) => e.kind === "transcriptReset").length, "hydrate never replayed").toBeGreaterThan(resetsBefore),
      SETTLE,
    );

    // The fake agent's durable record replays its own updates (its store
    // holds no user_message_chunk) — the agent prose coming back after the
    // reset is the proof.
    await vi.waitFor(
      () => {
        const blocks = h.state().transcripts[patchbaySessionId]!;
        expect(blocks.some((b) => b.kind === "text" && b.text.includes("remembered"))).toBe(true);
        expect(h.sessions.isLive(patchbaySessionId)).toBe(true);
      },
      SETTLE,
    );

    await h.pool.stop("sh7" as PatchbayAgentId);
  });

  it("opening a session neither load nor resume can reach says so — a notice, never faked content", async () => {
    await heldFakeSession(cwd, "dead-1");

    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "sh8")); // list only — no load, no resume
    await h.sessions.syncAgentSessions("sh8" as PatchbayAgentId);

    const dead = h.sessions.rowFor("sh8" as PatchbayAgentId, "dead-1")!;
    h.gates.activate(dead);
    await vi.waitFor(
      () => expect(h.events().some((e) => e.kind === "transcriptSeeded" && e.patchbaySessionId === dead), "notice never seeded").toBe(true),
      SETTLE,
    );
    const blocks = h.state().transcripts[dead]!;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind === "patchbayNotice" && blocks[0].text).toContain("can't be reopened");
    expect(h.sessions.isLive(dead)).toBe(false);

    await h.pool.stop("sh8" as PatchbayAgentId);
  });

  it("opening a resume-only session attaches it, saying load isn't supported", async () => {
    const h = harness();
    await h.connect(
      spec({ declare: { sessionCapabilities: { resume: {} } }, turn: [{ type: "chunk", text: "ok" }] }, "sh9"),
    );
    const patchbaySessionId = await h.gates.create("sh9" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "before" });
    h.sessions.invalidateAgent("sh9" as PatchbayAgentId);

    h.gates.activate(patchbaySessionId); // a click
    // The open's own end, not isLive: a rung claims the session before its
    // wire call, so isLive turns true while the resume is still in flight.
    await vi.waitFor(
      () => expect(attaching(h.state().sessions.find((s) => s.id === patchbaySessionId)!), "open never resumed").toBe(false),
      SETTLE,
    );
    expect(h.sessions.isLive(patchbaySessionId)).toBe(true);
    const blocks = h.state().transcripts[patchbaySessionId]!;
    const notice = blocks.find((b) => b.kind === "patchbayNotice");
    expect(notice?.kind === "patchbayNotice" && notice.text).toContain("doesn't support replaying history");
    // ready to prompt straight away — same session, context attached
    await h.gates.prompt(patchbaySessionId, { text: "after" });
    expect(h.state().sessions.map((s) => s.id)).toEqual([patchbaySessionId]);

    await h.pool.stop("sh9" as PatchbayAgentId);
  });

  it("release frees an attached session on the wire; the next open re-attaches", async () => {
    const h = await reaperHarness();
    await h.connect(
      spec(
        { declare: { loadSession: true, sessionCapabilities: { close: {} } }, turn: [{ type: "chunk", text: "x" }] },
        "sh10",
      ),
    );
    const patchbaySessionId = await h.gates.create("sh10" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "work" });
    const shown = await h.gates.create("sh10" as PatchbayAgentId, "Fake Agent", cwd); // takes the view

    await h.idlePasses(); // the reaper releases it
    // released, and the release's own work done — its close answered
    const busy = () => h.state().sessions.find((s) => s.id === patchbaySessionId)?.busy;
    await vi.waitFor(() => expect([h.sessions.isLive(patchbaySessionId), busy()], "reaper never finished").toEqual([false, []]), SETTLE);
    expect(h.capabilityTracker.matrix("sh10" as PatchbayAgentId)?.["session.close"]).toMatchObject({ declared: true, used: true });
    // the row survives — release frees resources, it never closes the chat
    expect(h.state().sessions.map((s) => s.id)).toEqual([patchbaySessionId, shown]);

    h.gates.activate(patchbaySessionId);
    await vi.waitFor(() => expect(h.sessions.isLive(patchbaySessionId), "re-open never re-attached").toBe(true), SETTLE);

    await h.pool.stop("sh10" as PatchbayAgentId);
  });

  it("release requires declared session/load — resume alone is not enough (no saved history to fall back on)", async () => {
    const h = await reaperHarness();
    await h.connect(
      spec({ declare: { sessionCapabilities: { close: {}, resume: {} } } }, "sh11"),
    );
    await h.connect(
      spec({ declare: { loadSession: true, sessionCapabilities: { close: {} } }, turn: [{ type: "chunk", text: "x" }] }, "sh11c"),
    );
    const patchbaySessionId = await h.gates.create("sh11" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "irreplaceable transcript" });
    // A control the reaper may take, on an agent that can bring it back.
    const control = await h.gates.create("sh11c" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(control, { text: "the reaper's" });
    await h.gates.create("sh11c" as PatchbayAgentId, "Fake Agent", cwd); // takes the view

    // resume would bring back the context but not the visible history —
    // and patchbay persists none, so closing would destroy the only copy.
    await h.idlePasses();
    await vi.waitFor(() => expect(h.sessions.isLive(control), "reaper never fired").toBe(false), SETTLE);
    expect(h.sessions.isLive(patchbaySessionId)).toBe(true);
    await h.pool.stop("sh11c" as PatchbayAgentId);

    await h.pool.stop("sh11" as PatchbayAgentId);
  });

  it("the idle reaper releases idle sessions — but never the one open in the view", async () => {
    const h = await reaperHarness();
    await h.connect(
      spec(
        { declare: { loadSession: true, sessionCapabilities: { close: {} } }, turn: [{ type: "chunk", text: "x" }] },
        "sh12",
      ),
    );
    const idle = await h.gates.create("sh12" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(idle, { text: "then silence" });
    const active = await h.gates.create("sh12" as PatchbayAgentId, "Fake Agent", cwd); // activates itself
    await h.gates.prompt(active, { text: "also silent, but visible" });
    expect(h.state().activePatchbaySessionId).toBe(active);

    await h.idlePasses();
    await vi.waitFor(() => expect(h.sessions.isLive(idle), "reaper never fired").toBe(false), SETTLE);
    // long past its own idle threshold, the visible session is still attached
    expect(h.sessions.isLive(active)).toBe(true);
    // the reaped row survives in the list — released, not closed
    expect(h.state().sessions.map((s) => s.id)).toEqual([idle, active]);

    h.gates.dispose();
    await h.pool.stop("sh12" as PatchbayAgentId);
  });

  it("the reaper spares a session holding words — held prompts are unfinished user work", async () => {
    const h = await reaperHarness();
    await h.saveAgent(fakeConfig("smq5" as PatchbayAgentId, {}));
    await h.connect(
      spec(
        { declare: { loadSession: true, sessionCapabilities: { close: {} } }, turn: [{ type: "chunk", text: "x" }] },
        "smq5",
      ),
    );
    const victim = await h.gates.create("smq5" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(victim, { text: "reapable" });
    const holding = await h.gates.create("smq5" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(holding, { text: "prompted once" });
    logOut(h, "smq5");
    await h.gates.prompt(holding, { text: "held words" }); // auth-held row
    const active = await h.gates.create("smq5" as PatchbayAgentId, "Fake Agent", cwd); // takes the view

    // the reaper proves it ran by releasing the queue-less idle session…
    await h.idlePasses();
    await vi.waitFor(() => expect(h.sessions.isLive(victim), "reaper never fired").toBe(false), SETTLE);
    // …while the one holding words stays attached, words intact
    expect(h.sessions.isLive(holding)).toBe(true);
    expect(h.state().promptQueue[holding]).toMatchObject([{ text: "held words" }]);
    expect(h.state().sessions.map((s) => s.id)).toEqual([victim, holding, active]);

    h.gates.dispose();
    await h.pool.stop("smq5" as PatchbayAgentId);
  });

  it("the reaper never touches a still-new session — new sessions never close, period", async () => {
    const h = await reaperHarness();
    await h.connect(
      spec(
        { declare: { loadSession: true, sessionCapabilities: { close: {} } }, turn: [{ type: "chunk", text: "x" }] },
        "sh13",
      ),
    );
    const fresh = await h.gates.create("sh13" as PatchbayAgentId, "Fake Agent", cwd);
    // A control the reaper may take: prompted after `fresh` was made, so the
    // sweep that releases it has `fresh` past the idle threshold too.
    const control = await h.gates.create("sh13" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(control, { text: "idle, seen, prompted — the reaper's" });
    const active = await h.gates.create("sh13" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(active, { text: "make this one the visible, prompted one" });
    expect(h.state().activePatchbaySessionId).toBe(active);

    await h.idlePasses();
    await vi.waitFor(() => expect(h.sessions.isLive(control)).toBe(false), SETTLE);
    expect(h.sessions.isLive(fresh)).toBe(true); // the never-prompted session is untouched

    h.gates.dispose();
    await h.pool.stop("sh13" as PatchbayAgentId);
  });

  it("the reaper never closes under an unseen result — the blue mark blocks it", async () => {
    const h = await reaperHarness();
    await h.connect(
      spec(
        { declare: { loadSession: true, sessionCapabilities: { close: {} } }, turn: [{ type: "chunk", text: "x" }] },
        "sh14",
      ),
    );
    const idle = await h.gates.create("sh14" as PatchbayAgentId, "Fake Agent", cwd);
    // A control the reaper may take: finished while on screen, so only the
    // mark tells the two apart.
    const control = await h.gates.create("sh14" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(control, { text: "seen" });
    const active = await h.gates.create("sh14" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(idle, { text: "finished while looking away" });
    expect(h.state().sessions.find((s) => s.id === idle)?.unseen).toBe(true);
    await h.gates.prompt(active, { text: "the visible one" });

    await h.idlePasses();
    await vi.waitFor(() => expect(h.sessions.isLive(control)).toBe(false), SETTLE);
    expect(h.sessions.isLive(idle)).toBe(true); // blue mark holds it open

    // the user looked — first reap after that may release it
    h.gates.activate(idle);
    h.gates.activate(active);
    expect(h.state().sessions.find((s) => s.id === idle)?.unseen).toBeUndefined();
    await h.idlePasses();
    await vi.waitFor(() => expect(h.sessions.isLive(idle), "reaper never fired after unseen cleared").toBe(false), SETTLE);

    h.gates.dispose();
    await h.pool.stop("sh14" as PatchbayAgentId);
  });

  it("delete removes the session from the agent's own list where the agent declares it — no resurrection on resync", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "sh6"));

    const patchbaySessionId = await h.gates.create("sh6" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "leave a durable record" });
    const sessionId = h.sessions.sessionIdOf(patchbaySessionId);
    expect((await h.pool.listSessions("sh6" as PatchbayAgentId, { cwd })).sessions.map((s) => s.sessionId)).toContain(sessionId);
    await h.gates.delete(patchbaySessionId);

    // the agent's own list must no longer report it — else the next sync
    // would resurrect a session the user asked to remove
    const listed = await h.pool.listSessions("sh6" as PatchbayAgentId, { cwd });
    expect(listed.sessions.map((s) => s.sessionId)).not.toContain(sessionId);
    await h.sessions.syncAgentSessions("sh6" as PatchbayAgentId);
    expect(h.state().sessions.map((s) => s.id)).not.toContain(patchbaySessionId);

    await h.pool.stop("sh6" as PatchbayAgentId);
  });

  it("close, where the agent lists its sessions: the session leaves the list and the agent frees it, patchbay keeps what it saved, and the next read brings it back", async () => {
    const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
    const h = harness({ machineKV: kv });
    const agent = "sh7" as PatchbayAgentId;
    await h.connect(spec({ declare: { loadSession: true, sessionCapabilities: { list: {}, close: {} } } }, "sh7"));
    const patchbaySessionId = await h.gates.create(agent, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "keep me" });
    h.sessions.saveDraft(patchbaySessionId, "half-typed thought");
    await h.sessions.addDroppedFile(patchbaySessionId, { chipId: "chip-1", name: "notes.txt", mimeType: "text/plain", base64: "aGk=" });
    const sessionId = h.sessions.sessionIdOf(patchbaySessionId)!;
    expect(h.pool.get(agent)?.sessions).toContain(sessionId);

    await h.gates.close(patchbaySessionId);

    expect(h.state().sessions.map((s) => s.id)).not.toContain(patchbaySessionId);
    expect(h.pool.get(agent)?.sessions).not.toContain(sessionId); // session/close freed the agent's side
    expect(store.read(agent, sessionId)?.draft).toBe("half-typed thought");
    expect(existsSync(h.files.dirOf(agent, sessionId, cwd))).toBe(true);
    // the agent still lists it: the next read of its history brings it back
    expect((await h.pool.listSessions(agent, { cwd })).sessions.map((s) => s.sessionId)).toContain(sessionId);
    await h.sessions.syncAgentSessions(agent);
    const back = h.sessions.rowFor(agent, sessionId)!;
    expect(back).toBeDefined();
    expect(h.state().drafts[back]).toBe("half-typed thought");
    await h.pool.stop(agent);
  });

  it("close is refused where the agent doesn't offer it — nothing of the session ends", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "sh7b"));
    const patchbaySessionId = await h.gates.create("sh7b" as PatchbayAgentId, "Fake Agent", cwd);

    await expect(h.gates.close(patchbaySessionId)).rejects.toThrow(/doesn't offer session\/close/);
    expect(h.state().sessions.map((s) => s.id)).toContain(patchbaySessionId);
    expect(h.sessions.isLive(patchbaySessionId)).toBe(true);
    await h.pool.stop("sh7b" as PatchbayAgentId);
  });

  it("fork, where the agent declares it: a new session carrying the original's history and roots opens — the original stays as it is", async () => {
    const h = harness();
    const agent = "sf1" as PatchbayAgentId;
    await h.connect(
      spec({ declare: { loadSession: true, sessionCapabilities: { fork: {}, list: {}, additionalDirectories: {} } }, turn: [{ type: "chunk", text: "an answer" }] }, "sf1"),
    );
    const original = await h.gates.create(agent, "Fake Agent", cwd);
    await h.gates.addRoot(original, at("/repo/extra"));
    await h.gates.prompt(original, { text: "the first question" });
    const originalId = h.sessions.sessionIdOf(original);
    const before = h.state().transcripts[original];

    const forked = await h.gates.fork(original, "find foo", "end");

    expect(forked).not.toBe(original);
    expect(h.sessions.sessionIdOf(forked)).toMatch(/-fork-/);
    expect(h.state().sessions.find((s) => s.id === forked)?.title).toBe("find foo (fork)");
    expect(h.state().activePatchbaySessionId).toBe(forked);
    expect(h.state().contextRoots[forked]).toEqual([at("/repo/extra")]);
    // its earlier messages, read back from the agent
    const users = (h.state().transcripts[forked] ?? []).filter((b) => b.kind === "user");
    expect(users.map((b) => b.kind === "user" && userPartsText(b.parts))).toEqual(["the first question"]);
    // the original, untouched
    expect(h.sessions.sessionIdOf(original)).toBe(originalId);
    expect(h.state().transcripts[original]).toEqual(before);
    expect(h.pool.get(agent)?.sessions).toEqual(expect.arrayContaining([originalId, h.sessions.sessionIdOf(forked)]));
    await h.pool.stop(agent);
  });

  it("a fork keeps the link to its original — saved, and named to the original's row again after a later window's list read", async () => {
    const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
    const agent = "sf5" as PatchbayAgentId;
    const script: FakeAgentScript = {
      declare: { loadSession: true, sessionCapabilities: { fork: {}, list: {} } },
      turn: [{ type: "chunk", text: "an answer" }],
    };
    const h1 = harness({ machineKV: kv });
    await h1.connect(spec(script, "sf5"));
    const original = await h1.gates.create(agent, "Fake Agent", cwd);
    await h1.gates.prompt(original, { text: "the first question" });
    const forked = await h1.gates.fork(original, "first", "end");
    expect(h1.state().sessions.find((s) => s.id === forked)?.forkedFrom).toBe(original);
    const originalId = h1.sessions.sessionIdOf(original)!;
    expect(store.read(agent, h1.sessions.sessionIdOf(forked)!)?.forkedFrom).toBe(originalId);
    const forkId = h1.sessions.sessionIdOf(forked)!;
    await h1.pool.stop(agent);

    // a later window: both rows minted again from the agent's own list
    const h2 = harness({ machineKV: kv });
    await h2.connect(spec(script, "sf5"));
    await h2.sessions.syncAgentSessions(agent);
    const fork2 = h2.sessions.rowFor(agent, forkId)!;
    const original2 = h2.sessions.rowFor(agent, originalId)!;
    expect(h2.state().sessions.find((s) => s.id === fork2)?.forkedFrom).toBe(original2);
    expect(h2.state().sessions.find((s) => s.id === original2)?.forkedFrom).toBeUndefined();
    await h2.pool.stop(agent);
  });

  it("a pin is saved, comes back with the agent's list, and one moved in another window shows after the next read", async () => {
    const kv = new MemoryKV();
    const store = new SessionContinuityStore(kv);
    const agent = "pin1" as PatchbayAgentId;
    const script: FakeAgentScript = {
      declare: { loadSession: true, sessionCapabilities: { fork: {}, list: {}, close: {} } },
      turn: [{ type: "chunk", text: "an answer" }],
    };
    const h1 = harness({ machineKV: kv });
    await h1.connect(spec(script, "pin1"));
    const id = await h1.gates.create(agent, "Fake Agent", cwd);
    await h1.gates.prompt(id, { text: "the first question" });
    const sessionId = h1.sessions.sessionIdOf(id)!;
    const shown = (h: typeof h1, of = sessionId) => h.state().sessions.find((s) => s.id === h.sessions.rowFor(agent, of))?.pinned === true;
    await h1.sessions.setPinned(id, true);
    expect([shown(h1), store.read(agent, sessionId)?.pinned]).toEqual([true, true]);
    // a fork starts unpinned
    const fork = await h1.gates.fork(id, "first", "end");
    expect(shown(h1, h1.sessions.sessionIdOf(fork)!)).toBe(false);

    // unpinned in another window, whose write this one's next list read meets
    await store.patch(agent, sessionId, cwd, { pinned: undefined });
    expect(shown(h1)).toBe(true);
    await h1.sessions.syncAgentSessions(agent);
    expect(shown(h1)).toBe(false);

    // closed, it keeps its pin: listed again, it is back at the top
    await h1.sessions.setPinned(id, true);
    await h1.gates.close(id);
    await h1.sessions.syncAgentSessions(agent);
    expect(shown(h1)).toBe(true);
    await h1.pool.stop(agent);

    // a later window lists it pinned at once
    const h2 = harness({ machineKV: kv });
    await h2.connect(spec(script, "pin1"));
    await h2.sessions.syncAgentSessions(agent);
    expect(shown(h2)).toBe(true);
    await h2.pool.stop(agent);
  });

  it("a pin that can't be saved throws, and the view keeps what it shows", async () => {
    const kv = new MemoryKV();
    const h = harness({ machineKV: kv });
    const agent = "pin2" as PatchbayAgentId;
    await h.connect(spec({}, "pin2"));
    const id = await h.gates.create(agent, "Fake Agent", cwd);
    const write = vi.spyOn(kv, "update").mockRejectedValue(new Error("disk full"));
    await expect(h.sessions.setPinned(id, true)).rejects.toThrow("disk full");
    expect(h.state().sessions.find((s) => s.id === id)?.pinned).not.toBe(true);
    write.mockRestore();
    await h.pool.stop(agent);
  });

  it("a fork is refused while a turn is underway, and never ends it", async () => {
    const h = harness();
    const agent = "sf2" as PatchbayAgentId;
    await h.connect(
      spec({ declare: { loadSession: true, sessionCapabilities: { fork: {} } }, turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }], stepDelayMs: 150 }, "sf2"),
    );
    const original = await h.gates.create(agent, "Fake Agent", cwd);
    const turn = h.gates.prompt(original, { text: "go" }).then(() => "finished", (err: unknown) => err);
    await untilTurnOnWire(h, original);
    const count = h.state().sessions.length;
    await expect(h.gates.fork(original, "go", "end")).rejects.toThrow(/turn is underway/);
    expect(await turn).toBe("finished");
    expect(h.state().sessions).toHaveLength(count);
    await h.pool.stop(agent);
  });

  it("a fork where the agent can't replay a session says so — patchbay copies no transcript", async () => {
    const h = harness();
    const agent = "sf3" as PatchbayAgentId;
    await h.connect(spec({ declare: { sessionCapabilities: { fork: {} } }, turn: [{ type: "chunk", text: "x" }] }, "sf3"));
    const original = await h.gates.create(agent, "Fake Agent", cwd);
    await h.gates.prompt(original, { text: "go" });
    const forked = await h.gates.fork(original, "go", "end");
    const blocks = h.state().transcripts[forked] ?? [];
    expect(blocks.filter((b) => b.kind === "user")).toEqual([]);
    expect(blocks.some((b) => b.kind === "patchbayNotice" && b.text.includes("can't replay a session"))).toBe(true);
    await h.pool.stop(agent);
  });

  it("fork is refused where the agent doesn't offer it — nothing moves", async () => {
    const h = harness();
    await h.connect(spec({ declare: { sessionCapabilities: { list: {} } } }, "sf4"));
    const original = await h.gates.create("sf4" as PatchbayAgentId, "Fake Agent", cwd);
    const sessionsBefore = h.state().sessions.length;
    await expect(h.gates.fork(original, "x", "end")).rejects.toThrow(/doesn't offer session\/fork/);
    expect(h.state().sessions).toHaveLength(sessionsBefore);
    await h.pool.stop("sf4" as PatchbayAgentId);
  });

  it("rename, where the agent declares it: the title shown is the one the agent stored, and neither the first prompt nor a list read replaces it", async () => {
    const h = harness();
    const agent = "st1" as PatchbayAgentId;
    // The answer alone names the title — no info update follows it.
    await h.connect(spec({ declare: { sessionCapabilities: { list: {}, title: {} } }, titleSetRepliesOnly: true }, "st1"));
    const patchbaySessionId = await h.gates.create(agent, "Fake Agent", cwd);
    const titleOf = () => h.state().sessions.find((s) => s.id === patchbaySessionId)?.title;

    // the agent collapses the spaces: what it stored is what shows
    await h.gates.setTitle(patchbaySessionId, "  Investigate   OAuth timeout ");
    expect(titleOf()).toBe("Investigate OAuth timeout");

    await h.gates.prompt(patchbaySessionId, { text: "the first question" });
    expect(titleOf()).toBe("Investigate OAuth timeout");
    await h.sessions.syncAgentSessions(agent);
    expect(titleOf()).toBe("Investigate OAuth timeout");
    await h.pool.stop(agent);
  });

  it("a session the agent lists can be renamed without being opened", async () => {
    const kv = new MemoryKV();
    const agent = "st2" as PatchbayAgentId;
    const script: FakeAgentScript = { declare: { sessionCapabilities: { list: {}, title: {} } } };
    const h1 = harness({ machineKV: kv });
    await h1.connect(spec(script, "st2"));
    const first = await h1.gates.create(agent, "Fake Agent", cwd);
    await h1.gates.prompt(first, { text: "the first question" });
    const sessionId = h1.sessions.sessionIdOf(first)!;
    await h1.pool.stop(agent);

    // a later window: the row comes from the agent's list, nothing attached
    const h2 = harness({ machineKV: kv });
    await h2.connect(spec(script, "st2"));
    await h2.sessions.syncAgentSessions(agent);
    const row = h2.sessions.rowFor(agent, sessionId)!;
    expect(h2.sessions.isLive(row)).toBe(false);

    await h2.gates.setTitle(row, "Named from the list");
    expect(h2.state().sessions.find((s) => s.id === row)?.title).toBe("Named from the list");
    expect(h2.sessions.isLive(row)).toBe(false);
    await h2.sessions.syncAgentSessions(agent);
    expect(h2.state().sessions.find((s) => s.id === row)?.title).toBe("Named from the list");
    await h2.pool.stop(agent);
  });

  it("a rename lands mid-turn and never ends the turn", async () => {
    const h = harness();
    const agent = "st3" as PatchbayAgentId;
    await h.connect(
      spec({ declare: { sessionCapabilities: { title: {} } }, turn: [{ type: "chunk", text: "a" }, { type: "chunk", text: "b" }], stepDelayMs: 150 }, "st3"),
    );
    const patchbaySessionId = await h.gates.create(agent, "Fake Agent", cwd);
    const turn = h.gates.prompt(patchbaySessionId, { text: "go" }).then(() => "finished", (err: unknown) => err);
    await untilTurnOnWire(h, patchbaySessionId);
    await h.gates.setTitle(patchbaySessionId, "Renamed mid-turn");
    expect(h.state().activeTurn[patchbaySessionId]).toBeDefined();
    expect(await turn).toBe("finished");
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe("Renamed mid-turn");
    await h.pool.stop(agent);
  });

  it("a rename the agent refuses leaves the title, and its reason comes back", async () => {
    const h = harness();
    const agent = "st4" as PatchbayAgentId;
    await h.connect(spec({ declare: { sessionCapabilities: { title: {} } } }, "st4"));
    const patchbaySessionId = await h.gates.create(agent, "Fake Agent", cwd);
    const before = h.state().sessions.find((s) => s.id === patchbaySessionId)?.title;

    await expect(h.gates.setTitle(patchbaySessionId, "   ")).rejects.toThrow(/Title must not be empty/);
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe(before);
    await h.pool.stop(agent);
  });

  it("rename is refused where the agent doesn't offer it — nothing reaches the agent", async () => {
    const h = harness();
    const agent = "st5" as PatchbayAgentId;
    await h.connect(spec({ declare: { sessionCapabilities: { list: {} } } }, "st5"));
    const patchbaySessionId = await h.gates.create(agent, "Fake Agent", cwd);
    const before = h.state().sessions.find((s) => s.id === patchbaySessionId)?.title;

    await expect(h.gates.setTitle(patchbaySessionId, "x")).rejects.toThrow(/doesn't offer session\/set_title/);
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe(before);
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.busy).toEqual([]);
    await h.pool.stop(agent);
  });

  it("the prompts the agent predicts after a turn are offered, most likely first, a linked file as a mention — and the next prompt takes them away at once", async () => {
    const h = harness();
    const agent = "sg1" as PatchbayAgentId;
    const parser = pathToFileURL(at("src/parser.rs")).href;
    await h.connect(
      spec(
        {
          promptSuggestions: [
            { prompt: [{ type: "text", text: "Run the tests" }] },
            { prompt: [{ type: "text", text: "Add tests for " }, { type: "resource_link", uri: parser, name: "parser.rs" }] },
          ],
        },
        "sg1",
      ),
    );
    const id = await h.gates.create(agent, "Fake Agent", cwd);
    const offered = () => h.state().promptSuggestions[id] ?? [];

    await h.gates.prompt(id, { text: "the first question" });
    expect(await waitFor(() => offered().length > 0 && offered())).toEqual([
      [{ kind: "text", text: "Run the tests" }],
      [
        { kind: "text", text: "Add tests for " },
        { kind: "mention", name: "parser.rs", uri: parser },
      ],
    ]);

    // gone with the send, before the agent withdraws them
    const next = h.gates.prompt(id, { text: "the second question" });
    expect(offered()).toEqual([]);
    await next;
    // the agent's next prediction is offered again
    await waitFor(() => offered().length === 2);
    await h.pool.stop(agent);
  });

  it("with the preference off, an agent started since is not asked for predictions, and none is offered", async () => {
    const h = harness();
    await h.orchestrator.preferences.set({ promptSuggestions: false });
    const agent = "sg2" as PatchbayAgentId;
    await h.connect(spec({ promptSuggestions: [{ prompt: [{ type: "text", text: "Run the tests" }] }] }, "sg2"));
    const id = await h.gates.create(agent, "Fake Agent", cwd);
    await h.gates.prompt(id, { text: "the first question" });
    // the second turn starts after anything the first would have predicted
    await h.gates.prompt(id, { text: "the second question" });
    expect(h.events().filter((e) => e.kind === "promptSuggestionsUpdated" && e.suggestions.length > 0)).toEqual([]);
    await h.pool.stop(agent);
  });

  it("a reloaded session offers nothing: the list before goes, and one replayed with the conversation is not offered", async () => {
    const h = harness();
    const agent = "sg3" as PatchbayAgentId;
    const suggestion = { prompt: [{ type: "text" as const, text: "Run the tests" }] };
    await h.connect(
      spec(
        {
          declare: { loadSession: true },
          promptSuggestions: [suggestion],
          loadReplay: {
            replay: [
              { update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "the first question" } } },
              { update: { sessionUpdate: "prompt_suggestions_update", suggestions: [{ prompt: [{ type: "text", text: "From the past" }] }] } },
            ],
            after: [],
          },
        },
        "sg3",
      ),
    );
    const id = await h.gates.create(agent, "Fake Agent", cwd);
    await h.gates.prompt(id, { text: "the first question" });
    await waitFor(() => h.state().promptSuggestions[id]?.length === 1);

    await h.gates.reload(id);
    expect(h.state().promptSuggestions[id]).toBeUndefined();
    await h.pool.stop(agent);
  });

  it("delete is refused where the agent never offered it — nothing of the session ends", async () => {
    const h = harness();
    await h.connect(spec({ declare: { sessionCapabilities: { list: {} } } }, "sh8"));
    const patchbaySessionId = await h.gates.create("sh8" as PatchbayAgentId, "Fake Agent", cwd);

    await expect(h.gates.delete(patchbaySessionId)).rejects.toThrow(/doesn't offer session\/delete/);
    expect(h.state().sessions.map((s) => s.id)).toContain(patchbaySessionId);
    expect(h.sessions.isLive(patchbaySessionId)).toBe(true);
    await h.pool.stop("sh8" as PatchbayAgentId);
  });

  it("a delete that fails leaves the session where it was — the agent goes first", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "sh9"));
    const patchbaySessionId = await h.gates.create("sh9" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "still mine" });
    await h.pool.stop("sh9" as PatchbayAgentId);

    // its agent is gone: the wire can't take the delete
    await expect(h.gates.delete(patchbaySessionId)).rejects.toThrow();
    expect(h.state().sessions.map((s) => s.id)).toContain(patchbaySessionId);
    expect(h.sessions.sessionIdOf(patchbaySessionId)).toBeDefined();
  });

  it("close, where the agent lists no sessions: the session leaves, and session/close frees the agent's side", async () => {
    const h = harness();
    await h.connect(spec({ declare: { sessionCapabilities: { close: {} } } }, "sh10"));
    const patchbaySessionId = await h.gates.create("sh10" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "done here" });
    const sessionId = h.sessions.sessionIdOf(patchbaySessionId)!;
    expect(h.pool.get("sh10" as PatchbayAgentId)?.sessions).toContain(sessionId);

    await h.gates.close(patchbaySessionId);

    expect(h.state().sessions.map((s) => s.id)).not.toContain(patchbaySessionId);
    expect(h.pool.get("sh10" as PatchbayAgentId)?.sessions).not.toContain(sessionId);
    await h.pool.stop("sh10" as PatchbayAgentId);
  });
});

// ── the activity stamp has one home: the view's canonical row. The
// sessions-store reports evidence (prompt send, turn end, a wire stamp);
// the reducer judges (newest wins); the Settings tile projects it.
describe("session activity stamp — one home", () => {
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  it("a wire row stamped yesterday, prompted today: active today — and a re-read cannot move it back", async () => {
    await heldFakeSession(cwd, "old-1");

    const h = harness();
    await h.connect(
      spec(
        { declare: { ...LIST_CAPS, loadSession: true }, listUpdatedAt: yesterday, turn: [{ type: "chunk", text: "hi" }] },
        "st1",
      ),
    );
    await h.sessions.syncAgentSessions("st1" as PatchbayAgentId);
    const old = h.sessions.rowFor("st1" as PatchbayAgentId, "old-1")!;
    const before = h.state().sessions.find((s) => s.id === old);
    expect(before?.updatedAt).toBe(yesterday);
    expect(sessionsActiveToday(h.state().sessions)).toBe(0);

    await h.gates.prompt(old, { text: "wake up" }); // attaches on demand, then prompts
    const prompted = h.state().sessions.find((s) => s.id === old)!;
    expect(prompted.updatedAt > yesterday).toBe(true);
    // creation-day counting would still say 0 here — the row was born yesterday
    expect(sessionsActiveToday(h.state().sessions)).toBe(1);

    // the wire still says yesterday; newest wins, in the one place it is judged
    await h.sessions.syncAgentSessions("st1" as PatchbayAgentId);
    expect(h.state().sessions.find((s) => s.id === old)!.updatedAt).toBe(prompted.updatedAt);

    await h.pool.stop("st1" as PatchbayAgentId);
  });

  it("a wire row without a stamp: the re-read says nothing, the row keeps its own", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS, turn: [{ type: "chunk", text: "hi" }] }, "st2"));
    const patchbaySessionId = await h.gates.create("st2" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "go" });
    const after = h.state().sessions.find((s) => s.id === patchbaySessionId)!.updatedAt;

    const before = h.events().length;
    await h.sessions.syncAgentSessions("st2" as PatchbayAgentId);
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)!.updatedAt).toBe(after);
    // silence is no event at all — neither a second listing nor an empty refresh
    const during = h.events().slice(before);
    expect(during.some((e) => e.kind === "sessionListed" && e.session.id === patchbaySessionId)).toBe(false);
    expect(during.some((e) => e.kind === "sessionRefreshed" && e.patchbaySessionId === patchbaySessionId)).toBe(false);

    await h.pool.stop("st2" as PatchbayAgentId);
  });

  it("session_info_update with a null title and no stamp is a clear, not a rename — nothing moves", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "hi" }] }, "st2n"));
    const patchbaySessionId = await h.gates.create("st2n" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "derive me" });
    const before = h.events().length;
    h.sessions.handleUpdate(
      "st2n" as PatchbayAgentId,
      h.sessions.sessionIdOf(patchbaySessionId)!,
      readUpdate({ sessionUpdate: "session_info_update", title: null }),
    );
    expect(h.events().slice(before).some((e) => e.kind === "sessionRefreshed")).toBe(false);
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe("derive me");

    await h.pool.stop("st2n" as PatchbayAgentId);
  });

  it("walks coalesce per agent: a re-read asked mid-walk joins it — one session/list on the wire", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "st6"));
    const listSessions = vi.spyOn(h.pool, "listSessions");
    await Promise.all([h.sessions.syncAgentSessions("st6" as PatchbayAgentId), h.sessions.syncRunningAgents()]);
    expect(listSessions).toHaveBeenCalledTimes(1);
    // …and a later read walks again
    await h.sessions.syncRunningAgents();
    expect(listSessions).toHaveBeenCalledTimes(2);

    await h.pool.stop("st6" as PatchbayAgentId);
  });

  it("a wire list without titles leaves the derived title alone — the refresh carries no title", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS, turn: [{ type: "chunk", text: "hi" }] }, "st4"));
    const patchbaySessionId = await h.gates.create("st4" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "derive me" });
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe("derive me");

    const before = h.events().length;
    await h.sessions.syncAgentSessions("st4" as PatchbayAgentId);
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe("derive me");
    // the wire said nothing about this row — no refresh rode at all
    expect(h.events().slice(before).some((e) => e.kind === "sessionRefreshed" && e.patchbaySessionId === patchbaySessionId)).toBe(false);

    await h.pool.stop("st4" as PatchbayAgentId);
  });

  it("a zero-turn re-mint keeps the session's title — the row stays, the store keeps no copy", async () => {
    const h = harness();
    await h.connect(spec({ declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] }, "st5"));
    const patchbaySessionId = await h.gates.create("st5" as PatchbayAgentId, "Fake Agent", cwd);
    const before = h.sessions.sessionIdOf(patchbaySessionId);
    // an agent-pushed title lands on the row only (session_info_update path)
    h.sessions.handleUpdate(
      "st5" as PatchbayAgentId,
      before!,
      readUpdate({ sessionUpdate: "session_info_update", title: "agent named me" }),
    );
    await vi.waitFor(
      () => expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe("agent named me"),
      SETTLE,
    );

    await h.gates.addRoot(patchbaySessionId, at("/repo/backend"));
    expect(h.sessions.sessionIdOf(patchbaySessionId)).not.toBe(before);
    expect(h.state().sessions.find((s) => s.id === patchbaySessionId)?.title).toBe("agent named me");

    await h.pool.stop("st5" as PatchbayAgentId);
  });

  it("syncRunningAgents re-reads every running list-capable agent — another window's session appears", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "st3"));
    await h.connect(spec({}, "st3-nolist")); // no session/list: skipped, not an error
    await h.sessions.syncAgentSessions("st3" as PatchbayAgentId);
    expect(h.sessions.rowFor("st3" as PatchbayAgentId, "other-window-1")).toBeUndefined();

    // "another window" writes into the agent's own store after our connect
    await heldFakeSession(cwd, "other-window-1");
    await h.sessions.syncRunningAgents();
    const other = h.sessions.rowFor("st3" as PatchbayAgentId, "other-window-1");
    expect(other).toBeDefined();
    expect(h.state().sessions.some((s) => s.id === other)).toBe(true);

    await h.pool.stop("st3" as PatchbayAgentId);
    await h.pool.stop("st3-nolist" as PatchbayAgentId);
  });

  it("a list page naming a new session before its creation lands is that session — one row, the created one", async () => {
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "st-cross"));
    // An agent that persists at creation can name the session in a list
    // page that overtakes the creation's own reply — replayed here at the
    // pool, between the reply's arrival and the store reading it.
    let listedFirst: string | undefined;
    const createOnWire = h.pool.newSession.bind(h.pool);
    vi.spyOn(h.pool, "newSession").mockImplementation(async (...args) => {
      const reply = await createOnWire(...args);
      // The creation's alone: the agent's free check may land at any moment
      // of this test, and a page forged naming its session would make a row
      // no list of the window's folder can.
      if (args[1] !== cwd) return reply;
      vi.spyOn(h.pool, "listSessions").mockResolvedValueOnce({ sessions: [{ sessionId: reply.sessionId }], next: { kind: "end" } });
      await h.sessions.syncAgentSessions("st-cross" as PatchbayAgentId);
      listedFirst = h.state().sessions[0]?.id;
      return reply;
    });
    const patchbaySessionId = await h.gates.create("st-cross" as PatchbayAgentId, "Fake Agent", cwd);

    expect(listedFirst).toBeDefined();
    expect(patchbaySessionId).not.toBe(listedFirst);
    expect(h.state().sessions.map((s) => s.id)).toEqual([patchbaySessionId]);
    expect(h.sessions.rowFor("st-cross" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!)).toBe(patchbaySessionId);
    expect(h.state().activePatchbaySessionId).toBe(patchbaySessionId);
    await h.pool.stop("st-cross" as PatchbayAgentId);
  });

  it("two agents naming their sessions by one id are two rows — an id is only unique per agent", async () => {
    await heldFakeSession(cwd, "same-1");
    const h = harness();
    await h.connect(spec({ declare: LIST_CAPS }, "twin-a"));
    await h.connect(spec({ declare: LIST_CAPS }, "twin-b"));
    await h.sessions.syncAgentSessions("twin-a" as PatchbayAgentId);
    await h.sessions.syncAgentSessions("twin-b" as PatchbayAgentId);

    const a = h.sessions.rowFor("twin-a" as PatchbayAgentId, "same-1");
    const b = h.sessions.rowFor("twin-b" as PatchbayAgentId, "same-1");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
    expect(h.state().sessions.find((s) => s.id === a)?.patchbayAgentId).toBe("twin-a");
    expect(h.state().sessions.find((s) => s.id === b)?.patchbayAgentId).toBe("twin-b");
    await h.pool.stop("twin-a" as PatchbayAgentId);
    await h.pool.stop("twin-b" as PatchbayAgentId);
  });
});

describe("context tokens — what the IPC socket admits (#72)", () => {
  /** The window with one server reached through the bridge and one handed
   * through, and each token an attach's composition was handed. */
  async function composed() {
    const h = harness();
    const configs = h.stores.mcpServerConfigs;
    const routed = { routing: "auto", workspaces: "auto", transport: "auto" } as const;
    await configs.upsert({ id: "remote" as PatchbayMcpServerId, name: "Remote", source: { kind: "custom-http", url: "http://127.0.0.1:9/mcp", oauth: false }, ...routed });
    await configs.upsert({ id: "local" as PatchbayMcpServerId, name: "Local", source: { kind: "custom-stdio", command: process.execPath, args: [] }, ...routed });
    const composing = vi.spyOn(h.orchestrator.mcpServers, "mcpServersFor");
    return { ...h, minted: () => composing.mock.calls.map(([, contextToken]) => contextToken) };
  }
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  it("an attach's token is unguessable, admitted from the mint, and names its session once it has a row", async () => {
    const h = await composed();
    await h.connect(spec({ newSessionReplyDelayMs: 200 }, "ct1"));
    const newSession = vi.spyOn(h.pool, "newSession");
    const born = h.gates.create("ct1" as PatchbayAgentId, "Fake Agent", cwd);
    // session/new is on the wire: the creation's, in the window's folder — the
    // agent's free check may have made one of its own already
    await vi.waitFor(() => expect(newSession.mock.calls.some(([, sessionCwd]) => sessionCwd === cwd)).toBe(true), SETTLE);
    const [token] = h.minted();
    expect(token).toMatch(UUID);
    // the agent may start the session's servers before it answers
    expect(h.sessions.admits(token!)).toBe(true);
    expect(h.sessions.sessionOfToken(token!)).toBeUndefined();
    const patchbaySessionId = await born;
    expect(h.sessions.sessionOfToken(token!)).toBe(patchbaySessionId);
    expect(h.sessions.tokensOf(patchbaySessionId)).toEqual([token]);
    expect(h.sessions.admits("ctx-1")).toBe(false);
    await h.pool.stop("ct1" as PatchbayAgentId);
  });

  it("a credential's bridge is the server's: only a server given through the bridge under that token names the agent", async () => {
    const h = await composed();
    await h.connect(spec({}, "ct2"));
    await h.gates.create("ct2" as PatchbayAgentId, "Fake Agent", cwd);
    const [token] = h.minted();
    expect(h.sessions.bridgedTo(token!, "remote" as PatchbayMcpServerId)).toBe("ct2");
    expect(h.sessions.bridgedTo(token!, "local" as PatchbayMcpServerId)).toBeUndefined(); // handed through: asks for nothing
    expect(h.sessions.bridgedTo(token!, "never-given" as PatchbayMcpServerId)).toBeUndefined();
    expect(h.sessions.bridgedTo("forged", "remote" as PatchbayMcpServerId)).toBeUndefined();
    await h.pool.stop("ct2" as PatchbayAgentId);
  });

  it("a bridge's word on its server reaches its session's view — only its own server's, only as it changes (#175)", async () => {
    const h = await composed();
    await h.connect(spec({}, "ct5"));
    const patchbaySessionId = await h.gates.create("ct5" as PatchbayAgentId, "Fake Agent", cwd);
    const [token] = h.minted();
    const remote = "remote" as PatchbayMcpServerId;
    const mcp = () => h.state().sessionMcp[patchbaySessionId]!;
    // what the open gave: the remote one through the bridge, the local one the agent's own
    expect(mcp().bridged).toEqual([remote]);
    expect(mcp().given).toContain("local");
    expect(mcp().failing).toEqual({});

    h.sessions.noteBridgedServer(token!, remote, "HTTP 401");
    expect(mcp().failing).toEqual({ remote: { at: expect.any(String), reason: "HTTP 401" } });
    // said again, nothing moves — the first sight of it keeps its time
    const seen = mcp();
    h.sessions.noteBridgedServer(token!, remote, "HTTP 401");
    expect(mcp()).toBe(seen);
    // not a bridge's to say: a server the agent connects to itself, a token nobody was given
    h.sessions.noteBridgedServer(token!, "local" as PatchbayMcpServerId, "made up");
    h.sessions.noteBridgedServer("forged", remote, "made up");
    expect(mcp().failing).toEqual({ remote: { at: expect.any(String), reason: "HTTP 401" } });
    // a request got through: it is failing no longer
    h.sessions.noteBridgedServer(token!, remote, null);
    expect(mcp().failing).toEqual({});
    await h.pool.stop("ct5" as PatchbayAgentId);
  });

  it("a token outlives its session's close while the connection is up, and ends with the connection", async () => {
    const h = await composed();
    await h.connect(spec({ declare: { sessionCapabilities: { close: {} } } }, "ct3"));
    const patchbaySessionId = await h.gates.create("ct3" as PatchbayAgentId, "Fake Agent", cwd);
    const [token] = h.minted();
    await h.gates.close(patchbaySessionId);
    // an agent that keeps one server for all its sessions still calls with
    // it — but the closed session has no roots or transcript to answer from
    expect(h.sessions.admits(token!)).toBe(true);
    expect(h.sessions.sessionOfToken(token!)).toBeUndefined();
    await h.pool.stop("ct3" as PatchbayAgentId);
    expect(h.sessions.admits(token!)).toBe(false);
  });

  it("every attach mints its own token, each naming the session; erase drops them all", async () => {
    const h = await composed();
    await h.connect(spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "hi" }] }, "ct4"));
    const patchbaySessionId = await h.gates.create("ct4" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    await h.gates.reload(patchbaySessionId);
    expect(h.minted()).toHaveLength(2);
    expect(new Set(h.minted()).size).toBe(2);
    expect(h.sessions.tokensOf(patchbaySessionId).sort()).toEqual([...h.minted()].sort());
    h.sessions.reset();
    expect(h.minted().some((t) => h.sessions.admits(t))).toBe(false);
    await h.pool.stop("ct4" as PatchbayAgentId);
  });
});

describe("a session's work enters behind its agent's", () => {
  /** A login the agent declares, run in a terminal. */
  const LOGIN: FakeAgentScript = {
    authMethods: [{ id: "terminal", name: "Log in", _meta: { "terminal-auth": { command: "fake-login" } } }],
  };

  /** The window, with work the test holds on an agent's row: `hold` starts
   * a login whose terminal stays open until `finish`. */
  function rowHarness() {
    const opened: Array<(exit: (code: number) => void) => void> = [];
    const h = harness({ ports: { runLoginTask: () => new Promise((exit) => opened.shift()?.(exit)) } });
    const gates = h.orchestrator.gates;
    const parkWaiters: Array<() => void> = [];
    const settled = gates.settled.bind(gates);
    vi.spyOn(gates, "settled").mockImplementation((patchbayAgentId) => {
      const row = settled(patchbayAgentId);
      // Waited on through `then`, by `await` and `Promise.all` alike: its
      // first reading is the moment work parks behind the row.
      const waitedOn: PromiseLike<void> = {
        then: (onSettled, onFailed) => {
          for (const parked of parkWaiters.splice(0)) parked();
          return row.then(onSettled, onFailed);
        },
      };
      return waitedOn as Promise<void>;
    });
    return {
      ...h,
      /** Settles once something asked after this call waits on the agent's
       * row. Past that point it can't move until the test finishes the row's
       * work — merely asking about the row, and going on, never settles it. */
      nextPark: () => new Promise<void>((r) => parkWaiters.push(r)),
      async hold(patchbayAgentId: PatchbayAgentId): Promise<{ finish(): Promise<void> }> {
        const terminal = new Promise<(code: number) => void>((r) => opened.push(r));
        const login = gates.login(patchbayAgentId, "terminal");
        const exit = await terminal;
        return { finish: () => (exit(0), login) };
      },
    };
  }

  it("a reload asked while the agent's row holds work runs after it — never against a connection being replaced", async () => {
    const h = rowHarness();
    await h.connect(spec({ ...LOGIN, declare: { loadSession: true }, turn: [{ type: "chunk", text: "hi" }] }, "sw1"));
    const patchbaySessionId = await h.gates.create("sw1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    const restart = await h.hold("sw1" as PatchbayAgentId);
    const parked = h.nextPark();
    const reloaded = h.gates.reload(patchbaySessionId);
    await parked; // no replay may start against the held row
    expect(h.events().some((e) => e.kind === "transcriptReset")).toBe(false);
    expect(h.state().sessions[0]!.busy).toEqual(["reload"]);
    await restart.finish();
    await reloaded;
    expect(h.events().some((e) => e.kind === "transcriptReset")).toBe(true);
    expect(h.state().sessions[0]!.busy).toEqual([]);
    await h.pool.stop("sw1" as PatchbayAgentId);
  });

  it("a prompt sent meanwhile is underway at once and reaches the wire after it; a close waits on nothing", async () => {
    const h = rowHarness();
    await h.connect(spec({ ...LOGIN, turn: [{ type: "chunk", text: "hi" }], declare: { sessionCapabilities: { close: {} } } }, "sw2"));
    const patchbaySessionId = await h.gates.create("sw2" as PatchbayAgentId, "Fake Agent", cwd);
    const restart = await h.hold("sw2" as PatchbayAgentId);
    const parked = h.nextPark();
    const turn = h.gates.prompt(patchbaySessionId, { text: "go" });
    await parked; // the prompt may not reach the wire meanwhile
    expect(h.state().transcripts[patchbaySessionId]).toEqual([]);
    expect(h.state().sessions[0]!.busy).toEqual(["prompt"]);
    await restart.finish();
    await turn;
    expect(textOf(h.state().transcripts[patchbaySessionId]![1])).toBe("hi");

    const stuck = await h.hold("sw2" as PatchbayAgentId); // still running when the close comes
    await h.gates.close(patchbaySessionId);
    expect(h.state().sessions).toEqual([]);
    await stuck.finish();
    await h.pool.stop("sw2" as PatchbayAgentId);
  });

  it("an open while the agent's row holds work attaches once it is done", async () => {
    const h = rowHarness();
    await h.connect(spec({ ...LOGIN, declare: { loadSession: true }, turn: [{ type: "chunk", text: "hi" }] }, "sw3"));
    const patchbaySessionId = await h.gates.create("sw3" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    h.sessions.invalidateAgent("sw3" as PatchbayAgentId); // its sessions detach, as a restart's would
    const restart = await h.hold("sw3" as PatchbayAgentId);
    const parked = h.nextPark();
    h.gates.activate(patchbaySessionId);
    await parked; // the open may not attach meanwhile
    expect(h.sessions.isLive(patchbaySessionId)).toBe(false);
    expect(h.state().sessions[0]!.busy).toEqual(["open"]);
    await restart.finish();
    await vi.waitFor(() => expect(h.sessions.isLive(patchbaySessionId)).toBe(true), SETTLE);
    await h.pool.stop("sw3" as PatchbayAgentId);
  });
});

describe("open — one ceremony for every entrance", () => {
  const LOAD: FakeAgentScript = { declare: { loadSession: true }, turn: [{ type: "chunk", text: "remembered" }] };

  async function untilLive(h: Harness, patchbaySessionId: PatchbaySessionId): Promise<void> {
    await vi.waitFor(() => expect(h.sessions.isLive(patchbaySessionId), `${patchbaySessionId} never attached`).toBe(true), SETTLE);
  }

  /** The sessions an open asked their agent's Connect for, in order. */
  const connectsAsked = (h: Harness) =>
    h.events().flatMap((e) => (e.kind === "chatConnectStarted" ? [e.forPatchbaySessionId] : []));

  it("an open apart hydrates the session without moving the pointer, and asks for its agent", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("op1" as PatchbayAgentId, LOAD));
    await h.connect(spec(LOAD, "op1"));
    const older = await h.gates.create("op1" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(older, { text: "first" });
    const current = await h.gates.create("op1" as PatchbayAgentId, "Fake Agent", cwd);
    expect(h.state().activePatchbaySessionId).toBe(current);
    await h.pool.stop("op1" as PatchbayAgentId); // nothing to attach to but its Connect

    h.inPanels.add(older);
    h.gates.open(older, { apart: true }); // "Open in new window"
    await untilLive(h, older);
    expect(h.state().activePatchbaySessionId).toBe(current); // the sidebar didn't move
    expect(connectsAsked(h)).toEqual([older]);

    await h.pool.stop("op1" as PatchbayAgentId);
  });

  it("plain open is a click: pointer, ladder, and the connect ask", async () => {
    const h = harness();
    await h.saveAgent(fakeConfig("op2" as PatchbayAgentId, LOAD));
    await h.connect(spec(LOAD, "op2"));
    const patchbaySessionId = await h.gates.create("op2" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    await h.pool.stop("op2" as PatchbayAgentId);

    h.gates.open(patchbaySessionId); // the palette pick, the drawer click
    await untilLive(h, patchbaySessionId);
    expect(h.state().activePatchbaySessionId).toBe(patchbaySessionId);
    expect(connectsAsked(h)).toEqual([patchbaySessionId]);

    await h.pool.stop("op2" as PatchbayAgentId);
  });

  it("an agent coming up hydrates every session on view — one in a panel of its own included, not only the pointer", async () => {
    const h = harness();
    await h.connect(spec(LOAD, "op3"));
    const shown = await h.gates.create("op3" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(shown, { text: "first" });
    const other = await h.gates.create("op3" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(other, { text: "second" });
    expect(h.state().activePatchbaySessionId).toBe(other);
    // The agent goes down; the session's window opens while it's off — nothing
    // to attach to yet, so open can only ask for the connect.
    await h.pool.stop("op3" as PatchbayAgentId);
    h.sessions.invalidateAgent("op3" as PatchbayAgentId);
    h.inPanels.add(shown);
    h.gates.open(shown, { apart: true });
    expect(h.sessions.isLive(shown)).toBe(false);

    await h.connect(spec(LOAD, "op3"));
    await h.gates.reattachViewed("op3" as PatchbayAgentId); // what the status-running hook runs after its list sync
    expect(h.sessions.isLive(shown)).toBe(true); // in its panel
    expect(h.sessions.isLive(other)).toBe(true); // the pointer
    expect(h.state().activePatchbaySessionId).toBe(other);

    await h.pool.stop("op3" as PatchbayAgentId);
  });
});

describe("chunk rendering honesty (G4/G10/G11)", () => {
  async function chunkHarness(patchbayAgentId: PatchbayAgentId) {
    const h = harness();
    await h.connect(spec({ declare: {}, turn: [] }, patchbayAgentId));
    const patchbaySessionId = await h.gates.create(patchbayAgentId, "Fake Agent", cwd);
    // the agent names its session its own way on the wire
    const sessionId = h.sessions.sessionIdOf(patchbaySessionId)!;
    const push = (update: Record<string, unknown>) => h.sessions.handleUpdate(patchbayAgentId, sessionId, readUpdate(update));
    return { h, patchbaySessionId, handle: sessionId, push, blocks: () => h.state().transcripts[patchbaySessionId] ?? [] };
  }

  it("an update from a different agent under the same session id is dropped — ids are only unique per connection", async () => {
    const { h, handle: sessionId, push, blocks } = await chunkHarness("ch-owner" as PatchbayAgentId);
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "mine" } });
    expect(blocks()).toHaveLength(1);
    // Same agent id string, different agent: spec-legal collision — must
    // never write into this transcript.
    h.sessions.handleUpdate(
      "intruder" as PatchbayAgentId,
      sessionId,
      readUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "not mine" } }),
    );
    expect(blocks()).toHaveLength(1);
    await h.pool.stop("ch-owner" as PatchbayAgentId);
  });

  it("a failed turn says why on its turn line — the error's data included (#80)", async () => {
    const h = harness();
    await h.connect(spec({ promptError: { code: -32603, message: "Internal error", data: { details: "process exited with code 1" } } }, "ch-err"));
    const patchbaySessionId = await h.gates.create("ch-err" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "go" }).catch(() => {});
    const end = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "turnEnd");
    expect(end).toMatchObject({ stopReason: "error", error: "Internal error — process exited with code 1" });
    await h.pool.stop("ch-err" as PatchbayAgentId);
  });

  it("an update without a status leaves the call's status as it was; one for a call never announced is pending (#80)", async () => {
    const { h, push, blocks } = await chunkHarness("ch-status" as PatchbayAgentId);
    push({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run", kind: "execute", status: "in_progress" });
    // progress only — input streaming in, output arriving: still running
    push({ sessionUpdate: "tool_call_update", toolCallId: "t1", rawInput: { command: "ls" } });
    push({ sessionUpdate: "tool_call_update", toolCallId: "t1", rawOutput: "a\nb" });
    expect(blocks()[0]).toMatchObject({ kind: "toolCall", status: "in_progress", title: "Run", toolKind: "execute", output: "a\nb" });
    push({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
    expect(blocks()[0]).toMatchObject({ status: "completed" });
    push({ sessionUpdate: "tool_call_update", toolCallId: "never-announced", title: "Late" });
    expect(blocks()[1]).toMatchObject({ kind: "toolCall", title: "Late", status: "pending", toolKind: "other" });
    await h.pool.stop("ch-status" as PatchbayAgentId);
  });

  it("a command the agent runs itself fills a terminal inside its card, from the call's _meta (#80)", async () => {
    const { h, push, blocks } = await chunkHarness("ch-term" as PatchbayAgentId);
    push({ sessionUpdate: "tool_call", toolCallId: "c1", title: "npm test", kind: "execute", status: "in_progress", content: [{ type: "terminal", terminalId: "c1" }] });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", _meta: { terminal_output_delta: { terminal_id: "c1", data: "running…\n" } } });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", _meta: { terminal_output_delta: { terminal_id: "c1", data: "1 passed\n" } } });
    const live = blocks().find((b) => b.kind === "terminal");
    expect(live).toMatchObject({ id: "term-block-c1", command: null, output: "running…\n1 passed\n", running: true });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", _meta: { terminal_exit: { terminal_id: "c1", exit_code: 0, signal: null } } });
    expect(blocks().find((b) => b.kind === "terminal")).toMatchObject({ running: false, exitCode: 0 });
    // the card still embeds it by the agent's id — no ghost line
    expect(blocks().find((b) => b.kind === "toolCall")).toMatchObject({ content: [{ kind: "terminal", terminalId: "c1" }] });
    await h.pool.stop("ch-term" as PatchbayAgentId);
  });

  // claude-agent-acp 0.118.0 to a client declaring the delta key, as recorded:
  // the terminal named before the command is, its output in chunks, then the
  // whole of it again in their place.
  it("a command's terminal is there before it says anything, and output sent whole replaces the chunks", async () => {
    const { h, push, blocks } = await chunkHarness("ch-term-whole" as PatchbayAgentId);
    const terminal = () => blocks().find((b) => b.kind === "terminal");
    push({ sessionUpdate: "tool_call", toolCallId: "c1", title: "Terminal", kind: "execute", status: "pending", content: [{ type: "terminal", terminalId: "c1" }], _meta: { terminal_info: { terminal_id: "c1" } } });
    expect(terminal()).toMatchObject({ command: null, output: "", running: true });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", title: "for i in 1 2; do echo $i; done" });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", _meta: { terminal_output_delta: { terminal_id: "c1", data: "tick 1\n" } } });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", _meta: { terminal_output: { terminal_id: "c1", data: "tick 1\ntick 2" } } });
    expect(terminal()).toMatchObject({ output: "tick 1\ntick 2" });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed", _meta: { terminal_exit: { terminal_id: "c1", exit_code: 3, signal: null } } });
    expect(terminal()).toMatchObject({ output: "tick 1\ntick 2", running: false, exitCode: 3 });
    // one terminal, however often the agent names it
    expect(blocks().filter((b) => b.kind === "terminal")).toHaveLength(1);
    await h.pool.stop("ch-term-whole" as PatchbayAgentId);
  });

  // a Stop mid-command: claude-agent-acp closes the call with words alone
  it("a command's terminal stays with its call when later content leaves it out", async () => {
    const { h, push, blocks } = await chunkHarness("ch-term-cut" as PatchbayAgentId);
    const call = () => blocks().find((b) => b.kind === "toolCall");
    const cut = { type: "content", content: { type: "text", text: "The turn was cancelled before this tool call returned a result." } };
    push({ sessionUpdate: "tool_call", toolCallId: "c1", title: "sleep 60", kind: "execute", status: "pending", content: [{ type: "terminal", terminalId: "c1" }], _meta: { terminal_info: { terminal_id: "c1" } } });
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed", content: [cut], _meta: { terminal_exit: { terminal_id: "c1", exit_code: null, signal: null } } });
    expect(call()).toMatchObject({ content: [{ kind: "text" }, { kind: "terminal", terminalId: "c1" }] });
    // named again, it is there once
    push({ sessionUpdate: "tool_call_update", toolCallId: "c1", content: [{ type: "terminal", terminalId: "c1" }] });
    expect(call()).toHaveProperty("content", [{ kind: "terminal", terminalId: "c1" }]);
    await h.pool.stop("ch-term-cut" as PatchbayAgentId);
  });

  it("what the agent addresses to the model alone is its own part, never woven into its prose (#80)", async () => {
    const { h, push, blocks } = await chunkHarness("ch-model" as PatchbayAgentId);
    push({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "Here is the plan. " } });
    push({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "context dump", annotations: { audience: ["assistant"] } } });
    push({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "Done.", annotations: { audience: ["user", "assistant"] } } });
    push({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "Read",
      content: [{ type: "content", content: { type: "text", text: "raw for the model", annotations: { audience: ["assistant"] } } }],
    });
    expect(blocks().map((b) => b.kind)).toEqual(["text", "agentPart", "text", "toolCall"]);
    expect(blocks()[1]).toMatchObject({ part: { kind: "text", text: "context dump", forModel: true } });
    expect(textOf(blocks()[2])).toBe("Done.");
    expect(blocks()[3]).toMatchObject({ content: [{ kind: "text", text: "raw for the model", forModel: true }] });
    await h.pool.stop("ch-model" as PatchbayAgentId);
  });

  it("a link in an agent's message stays one link — brackets in its name, spaces in its target", async () => {
    const { h, push, blocks } = await chunkHarness("ch-link" as PatchbayAgentId);
    push({ sessionUpdate: "agent_message_chunk", content: { type: "resource_link", name: "notes [draft].md", uri: "file:///w/my notes (1).md" } });
    expect(textOf(blocks()[0])).toBe("[notes \\[draft\\].md](<file:///w/my notes (1).md>)");
    await h.pool.stop("ch-link" as PatchbayAgentId);
  });

  it("replayed image and embedded-resource chunks land as structured parts in the SAME bubble", async () => {
    const { h, push, blocks } = await chunkHarness("ch-parts" as PatchbayAgentId);
    const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "see " }, messageId: "m1" });
    push({ sessionUpdate: "user_message_chunk", content: { type: "image", data: png, mimeType: "image/png" }, messageId: "m1" });
    push({
      sessionUpdate: "user_message_chunk",
      content: { type: "resource", resource: { uri: "file:///ws/ctx.ts", text: "const c = 1;" } },
      messageId: "m1",
    });
    push({ sessionUpdate: "user_message_chunk", content: { type: "audio", data: "x", mimeType: "audio/wav" }, messageId: "m1" });
    expect(blocks()).toHaveLength(1);
    const user = blocks()[0]!;
    expect(user.kind).toBe("user");
    const parts = user.kind === "user" ? user.parts : [];
    expect(parts[0]).toEqual({ kind: "text", text: "see " });
    expect(parts[1]).toMatchObject({ kind: "image", mimeType: "image/png" });
    expect((parts[1] as { file?: string }).file).toMatch(/\.png$/);
    expect(parts[2]).toEqual({ kind: "context", label: "file:///ws/ctx.ts", text: "const c = 1;" });
    expect(parts[3]).toEqual({ kind: "unrendered", type: "audio" });
    await h.pool.stop("ch-parts" as PatchbayAgentId);
  });

  // A pasted image's bytes are a file in the session's folder until the
  // prompt leaves. One gone by then can't be sent — and the prompt on
  // screen still shows it, so the transcript says what the agent didn't get.
  it("a pasted image whose file is gone when the prompt leaves is said, under the prompt, not to have been sent", async () => {
    const h = harness();
    await h.connect(spec({ declare: { promptCapabilities: { image: true } }, turn: [{ type: "chunk", text: "ok" }] }, "sm-gone"));
    const patchbaySessionId = await h.gates.create("sm-gone" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(patchbaySessionId, {
      id: "img-gone",
      kind: "image",
      label: "Image: shot.png",
      content: Buffer.from("89504e470d0a1a0a", "hex").toString("base64"),
      mimeType: "image/png",
    });
    // the session's own copy goes, while the chip waits to be sent
    const path = join(h.files.dirOf("sm-gone" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!, cwd), "img-gone.png");
    expect(existsSync(path)).toBe(true);
    await rm(path);

    await h.gates.prompt(patchbaySessionId, placing("what is this?", "img-gone"));
    const blocks = h.state().transcripts[patchbaySessionId]!;
    const at = blocks.findIndex((b) => b.kind === "user");
    expect(blocks[at + 1]).toMatchObject({
      kind: "patchbayNotice",
      text: "Not sent with the message above — its file is gone from disk: Image: shot.png. The agent got the rest. Paste it again to send it.",
    });
    // the turn went on with what was left
    expect(blocks.some((b) => b.kind === "text" && b.text === "ok")).toBe(true);
    await h.pool.stop("sm-gone" as PatchbayAgentId);
  });

  it("live chips ride the sent bubble as parts — image, attachment, context, then prose", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "chunk", text: "ok" }] }, "sm-parts"));
    const patchbaySessionId = await h.gates.create("sm-parts" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(patchbaySessionId, {
      id: "img-1",
      kind: "image",
      label: "pasted image",
      content: Buffer.from("89504e470d0a1a0a", "hex").toString("base64"),
      mimeType: "image/png",
    });
    await h.sessions.addContext(patchbaySessionId, {
      id: "att-1",
      kind: "attachment",
      label: "notes.md",
      name: "notes.md",
      path: "/ws/notes.md",
    });
    await h.sessions.addContext(patchbaySessionId, {
      id: "sel-1",
      kind: "selection",
      label: "Selection: a.ts:1-2",
      content: "const x = 1;",
    });
    await h.gates.prompt(patchbaySessionId, placing("what is this?", "img-1", "att-1", "sel-1"));
    const user = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "user");
    expect(user?.kind === "user" && user.parts).toEqual([
      { kind: "image", mimeType: "image/png", file: "img-1.png" },
      { kind: "attachment", name: "notes.md", path: "/ws/notes.md" },
      { kind: "context", label: "Selection: a.ts:1-2", text: "const x = 1;" },
      { kind: "text", text: "what is this?" },
    ]);
    await h.pool.stop("sm-parts" as PatchbayAgentId);
  });

  it("whitespace-only chunks never open a run — no blank Thought accordion (G11)", async () => {
    const { h, push, blocks } = await chunkHarness("ch1" as PatchbayAgentId);
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "" } });
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "\n\n  " } });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "" } });
    expect(blocks()).toEqual([]);
    // …but an open run still takes mid-stream whitespace: real spacing
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "part one" } });
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "\n\n" } });
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "part two" } });
    expect(blocks()).toHaveLength(1);
    expect(textOf(blocks()[0])).toBe("part one\n\npart two");
    // and a no-op chunk must not sever a neighboring prose run
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer " } });
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "" } });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "continues" } });
    expect(blocks()).toHaveLength(2);
    expect(textOf(blocks()[1])).toBe("answer continues");
    await h.pool.stop("ch1" as PatchbayAgentId);
  });

  it("non-text thought content is never a silent drop: it renders as a part that stays a thought (G11, #45)", async () => {
    const { h, push, blocks } = await chunkHarness("ch2" as PatchbayAgentId);
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "image", data: "x", mimeType: "image/png" } });
    expect(blocks()).toHaveLength(1);
    expect(blocks()[0]).toMatchObject({ kind: "agentPart", thought: true, part: { kind: "image", mimeType: "image/png" } });
    await h.pool.stop("ch2" as PatchbayAgentId);
  });

  it("agent prose rides the wire-extension rewriter: a chunk-split vendor wrapper lands as fence attributes", async () => {
    // The rewrite itself is gated in augment-code-snippet.test.ts; this
    // locks the DOOR — deltas route through the run's rewriter (split
    // anywhere), and sealRun flushes a withheld tail when a tool call
    // interrupts the run instead of letting it vanish.
    const { h, push, blocks } = await chunkHarness("ch7" as PatchbayAgentId);
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Look:\n\n<augment_code_sni" } });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: 'ppet path="a.ts" mode="EXCERPT">\n```ts\n1\n' } });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "```\n</augment_code_snippet>" } });
    expect(textOf(blocks()[0])).toBe('Look:\n\n```ts path="a.ts" excerpt\n1\n```\n');
    // a tail the rewriter is still withholding when prose is interrupted:
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n\ntail <augment_code" } });
    expect(textOf(blocks()[0])).toBe('Look:\n\n```ts path="a.ts" excerpt\n1\n```\n\n\ntail ');
    push({ sessionUpdate: "tool_call", toolCallId: "t1", title: "read", status: "pending" });
    expect(textOf(blocks()[0])).toBe('Look:\n\n```ts path="a.ts" excerpt\n1\n```\n\n\ntail <augment_code');
    await h.pool.stop("ch7" as PatchbayAgentId);
  });

  it("a replayed user resource_link mention merges INTO the prompt bubble as @name (G10b)", async () => {
    // Parts of one message share a messageId on the wire (verified:
    // claude-agent-acp replays composer positional parts under one id).
    const { h, push, blocks } = await chunkHarness("ch3" as PatchbayAgentId);
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "please read " }, messageId: "m1" });
    push({
      sessionUpdate: "user_message_chunk",
      content: { type: "resource_link", uri: "file:///ws/a.ts", name: "a.ts" },
      messageId: "m1",
    });
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: " and fix it" }, messageId: "m1" });
    expect(blocks()).toHaveLength(1);
    // One wire message, one bubble: the mention is its own structured part
    // between the merged prose spans.
    expect(blocks()[0]).toMatchObject({
      kind: "user",
      parts: [
        { kind: "text", text: "please read " },
        { kind: "mention", name: "a.ts", uri: "file:///ws/a.ts" },
        { kind: "text", text: " and fix it" },
      ],
    });
    await h.pool.stop("ch3" as PatchbayAgentId);
  });

  it("a messageId change splits adjacent user messages — cancelled turns never fuse", async () => {
    // The cancelled-turn shape: two prompts with nothing between them (the
    // turn produced no output). Claude additionally interleaves its own
    // interruption marker as a separate message — the marker is a turn
    // fact, never a bubble (outside a replay window it adds nothing: the
    // live turn's own turnEnded already said cancelled).
    const { h, push, blocks } = await chunkHarness("ch5" as PatchbayAgentId);
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "in this starting" }, messageId: "m1" });
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "[Request interrupted by user]" }, messageId: "m2" });
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "again?" }, messageId: "m3" });
    expect(blocks()).toHaveLength(2);
    expect(blocks()[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "in this starting" }] });
    expect(blocks()[1]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "again?" }] });
    await h.pool.stop("ch5" as PatchbayAgentId);
  });

  it("a replayed interruption marker closes its turn as cancelled — the chip, not the raw text", async () => {
    // Live cancel shows the real turnEnded's "cancelled" line; the marker
    // the agent stores instead must replay to the same rendering (live
    // cancel and its later replay render identically).
    const h = harness();
    await h.connect(
      spec(
        {
          declare: { loadSession: true },
          // the agent echoes the marker as its own user-role message during
          // the turn — dropped live (a turn is running), durably recorded for replay
          turn: [{ type: "userEcho", text: "[Request interrupted by user]" }],
        },
        "sm-int",
      ),
    );
    const patchbaySessionId = await h.gates.create("sm-int" as PatchbayAgentId, "Fake Agent", cwd);
    await h.gates.prompt(patchbaySessionId, { text: "do the thing" });

    await h.pool.restart("sm-int" as PatchbayAgentId);
    await h.gates.reload(patchbaySessionId);

    const blocks = h.state().transcripts[patchbaySessionId]!;
    // prompt bubble, then the cancelled boundary — the marker text nowhere
    expect(blocks[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "do the thing" }] });
    expect(blocks[1]).toMatchObject({ kind: "turnEnd", stopReason: "cancelled", startedAt: null });
    expect(
      blocks.some(
        (b) => b.kind === "user" && b.parts.some((p) => p.kind === "text" && p.text.includes("interrupted")),
      ),
    ).toBe(false);
    await h.pool.stop("sm-int" as PatchbayAgentId);
  });

  it("id-less user chunks never merge — one bubble per message (auggie shape)", async () => {
    // Agents that omit messageId replay whole messages per chunk; merging
    // them fused adjacent cancelled prompts into one bubble.
    const { h, push, blocks } = await chunkHarness("ch6" as PatchbayAgentId);
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "still same?" } });
    push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "?" } });
    expect(blocks()).toHaveLength(2);
    expect(blocks()[0]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "still same?" }] });
    expect(blocks()[1]).toMatchObject({ kind: "user", parts: [{ kind: "text", text: "?" }] });
    await h.pool.stop("ch6" as PatchbayAgentId);
  });

  it("a messageId change splits adjacent agent messages — a closing fence never glues to the next heading", async () => {
    // The mermaid-corruption shape: message N ends with ``` (no trailing
    // newline — models end fenced blocks at the fence), message N+1 opens
    // with a heading. Fused into one block, the glued ```## line un-closes
    // the fence and the code block swallows the following prose.
    const { h, push, blocks } = await chunkHarness("ch7" as PatchbayAgentId);
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "```mermaid\nflowchart TD\n" }, messageId: "a1" });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "A --> B\n```" }, messageId: "a1" });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "## 4. Next section" }, messageId: "a2" });
    expect(blocks()).toHaveLength(2);
    expect(textOf(blocks()[0])).toBe("```mermaid\nflowchart TD\nA --> B\n```");
    expect(textOf(blocks()[1])).toBe("## 4. Next section");
    await h.pool.stop("ch7" as PatchbayAgentId);
  });

  it("a messageId change splits adjacent thought messages the same way", async () => {
    const { h, push, blocks } = await chunkHarness("ch8" as PatchbayAgentId);
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "first thought" }, messageId: "t1" });
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "second thought" }, messageId: "t2" });
    expect(blocks()).toHaveLength(2);
    expect(textOf(blocks()[0])).toBe("first thought");
    expect(textOf(blocks()[1])).toBe("second thought");
    await h.pool.stop("ch8" as PatchbayAgentId);
  });

  it("a thought and its answer under one messageId stay two blocks — the answer folds the thought (Hermes shape, #92)", async () => {
    // Hermes Agent draws one messageId per assistant message for both
    // streams, so the reasoning and the answer after it share it: the kind
    // change alone is the boundary.
    const { h, push, blocks } = await chunkHarness("ch10" as PatchbayAgentId);
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking " }, messageId: "m1" });
    push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "the callers." }, messageId: "m1" });
    expect(deriveTranscript(blocks(), true, DEFAULT_PREFERENCES).liveBlockId).toBe(blocks()[0]!.id);
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Found " }, messageId: "m1" });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "it." }, messageId: "m1" });
    expect(blocks().map((b) => b.kind)).toEqual(["thought", "text"]);
    expect(textOf(blocks()[0])).toBe("Checking the callers.");
    expect(textOf(blocks()[1])).toBe("Found it.");
    expect(deriveTranscript(blocks(), true, DEFAULT_PREFERENCES).liveBlockId).toBe(blocks()[1]!.id);
    await h.pool.stop("ch10" as PatchbayAgentId);
  });

  it("id-less agent chunks keep merging — no boundary on the wire means no guessed split", async () => {
    // Live they're stream deltas; replayed they may lawfully be the recorded
    // chunk log played back. Splitting on a guess shreds prose mid-fence —
    // only a proven messageId change splits (runBlockFor).
    const { h, push, blocks } = await chunkHarness("ch9" as PatchbayAgentId);
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "one " } });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "message" } });
    expect(blocks()).toHaveLength(1);
    expect(textOf(blocks()[0])).toBe("one message");
    // …and an id arriving mid-run pins the run: the next id change splits
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " with id" }, messageId: "a1" });
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "new message" }, messageId: "a2" });
    expect(blocks()).toHaveLength(2);
    expect(textOf(blocks()[0])).toBe("one message with id");
    expect(textOf(blocks()[1])).toBe("new message");
    await h.pool.stop("ch9" as PatchbayAgentId);
  });

  it("an agent resource_link renders as a markdown link in the prose run (G10b)", async () => {
    const { h, push, blocks } = await chunkHarness("ch4" as PatchbayAgentId);
    push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "see " } });
    push({
      sessionUpdate: "agent_message_chunk",
      content: { type: "resource_link", uri: "file:///ws/b.ts", name: "b.ts" },
    });
    expect(blocks()).toHaveLength(1);
    expect(textOf(blocks()[0])).toBe("see [b.ts](file:///ws/b.ts)");
    await h.pool.stop("ch4" as PatchbayAgentId);
  });
});

describe("harnessEnvelopeTag — injected user-role envelope classification", () => {
  it("matches a single harness envelope (nested foreign tags included)", () => {
    const text =
      "<task-notification>\n<task-id>abc</task-id>\n<output-file>/tmp/x.output</output-file>\n<result>done</result>\n</task-notification>";
    expect(harnessEnvelopeTag(text)).toBe("task-notification");
  });

  it("matches a sequence of sibling envelopes (slash-command echo shape)", () => {
    const text =
      '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>\n<local-command-stdout>Set model</local-command-stdout>';
    expect(harnessEnvelopeTag(text)).toBe("command-name");
  });

  it("matches system-reminder with surrounding whitespace and self-closing elements", () => {
    expect(harnessEnvelopeTag("  <system-reminder>context</system-reminder>\n")).toBe("system-reminder");
    expect(harnessEnvelopeTag("<command-args/>")).toBe("command-args");
  });

  it("rejects anything a human plausibly typed — conservative by design", () => {
    expect(harnessEnvelopeTag("fix the login bug")).toBeNull();
    expect(harnessEnvelopeTag("what does <b>bold</b> mean here, in this html?")).toBeNull();
    expect(harnessEnvelopeTag("<div>some pasted html</div> plus my question")).toBeNull();
    expect(harnessEnvelopeTag("<unclosed>never ends")).toBeNull();
    expect(harnessEnvelopeTag("")).toBeNull();
  });
});

// ── a session's files live with it (#78): what the user gives a session —
// a pasted image, a dropped file — sits in the session's own folder on
// patchbay's disk, not the OS temp directory, and leaves with the session.
describe("a session's files live with the session", () => {
  const PNG = Buffer.from("fake-png-bytes").toString("base64");
  /** Folder removals are fire-and-forget from the store's operations. */
  const gone = async (path: string) => {
    await vi.waitFor(() => expect(existsSync(path), `${path} never removed`).toBe(false), SETTLE);
    return !existsSync(path);
  };
  const echoedKinds = (h: ReturnType<typeof harness>, patchbaySessionId: PatchbaySessionId) => {
    return echoed(h.state(), patchbaySessionId) as Array<Record<string, string>>;
  };

  it("a staged image is sent from the session's folder — a temp cleanup meanwhile costs only its preview", async () => {
    const h = harness();
    await h.connect(spec({ declare: { promptCapabilities: { image: true } }, turn: [{ type: "echoBlockKinds" }] }, "f78a"));
    const patchbaySessionId = await h.gates.create("f78a" as PatchbayAgentId, "Fake Agent", cwd);
    const chipId = `chip-f78a-${Date.now()}`;
    await h.sessions.addContext(patchbaySessionId, { id: chipId, kind: "image", label: "Image", content: PNG, mimeType: "image/png" });
    // the OS empties its temp directory while the chip waits
    await rm(join(ATTACHMENTS_DIR, imageFileName(chipId, "image/png")), { force: true });

    await h.gates.prompt(patchbaySessionId, placing("what is this?", chipId));
    expect(echoedKinds(h, patchbaySessionId)).toEqual([{ type: "image", mimeType: "image/png" }, { type: "text" }]);
    await h.pool.stop("f78a" as PatchbayAgentId);
  });

  it("an image an agent takes only as a link points at the session's own copy, which outlives the turn", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlockKinds" }] }, "f78b"));
    const patchbaySessionId = await h.gates.create("f78b" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(patchbaySessionId, { id: "chip-f78b", kind: "image", label: "Image", content: PNG, mimeType: "image/png" });
    const path = join(h.files.dirOf("f78b" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!, cwd), "chip-f78b.png");

    await h.gates.prompt(patchbaySessionId, placing("look", "chip-f78b"));
    expect(echoedKinds(h, patchbaySessionId)[0]).toMatchObject({ type: "resource_link", uri: pathToFileURL(path).toString() });
    expect(existsSync(path)).toBe(true);
    await h.pool.stop("f78b" as PatchbayAgentId);
  });

  it("a dropped file lands in the session's folder, and its chip links it there — under its own name", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlockKinds" }] }, "f78c"));
    const patchbaySessionId = await h.gates.create("f78c" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addDroppedFile(patchbaySessionId, {
      chipId: "chip-f78c",
      name: "my notes.txt",
      mimeType: "text/plain",
      base64: Buffer.from("notes").toString("base64"),
    });
    const path = join(h.files.dirOf("f78c" as PatchbayAgentId, h.sessions.sessionIdOf(patchbaySessionId)!, cwd), "chip-f78c-my_notes.txt");
    expect(await readFile(path, "utf8")).toBe("notes");
    expect(h.state().contextChips[patchbaySessionId]).toEqual([
      { id: "chip-f78c", kind: "attachment", label: "File: my notes.txt", name: "my notes.txt", path, mimeType: "text/plain" },
    ]);

    await h.gates.prompt(patchbaySessionId, placing("read it", "chip-f78c"));
    // the copy's name keeps two drops apart; the prompt and the agent read
    // the file's own
    expect(echoedKinds(h, patchbaySessionId)[0]).toMatchObject({ type: "resource_link", uri: pathToFileURL(path).toString(), name: "my notes.txt" });
    const sent = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "user");
    expect(sent?.kind === "user" && sent.parts[0]).toEqual({ kind: "attachment", name: "my notes.txt", path });
    await h.pool.stop("f78c" as PatchbayAgentId);
  });

  it("a reused prompt's files are staged again; a snapshot and a gone file are named instead (#59)", async () => {
    const h = harness();
    await h.connect(spec({ turn: [{ type: "echoBlockKinds" }] }, "f59a"));
    const patchbaySessionId = await h.gates.create("f59a" as PatchbayAgentId, "Fake Agent", cwd);
    const notes = join(cwd, "f59a-notes.txt");
    await writeFile(notes, "notes");
    const gonePath = join(cwd, "f59a-gone.txt");
    await h.sessions.addContext(patchbaySessionId, { id: "chip-f59a-img", kind: "image", label: "Image", content: PNG, mimeType: "image/png" });
    await h.sessions.addContext(patchbaySessionId, { id: "chip-f59a-file", kind: "attachment", label: "File: notes", name: basename(notes), path: notes });
    await h.sessions.addContext(patchbaySessionId, { id: "chip-f59a-gone", kind: "attachment", label: "File: gone", name: basename(gonePath), path: gonePath });
    await h.sessions.addContext(patchbaySessionId, { id: "chip-f59a-sel", kind: "selection", label: "a.ts:1-2", content: "x" });
    await h.gates.prompt(patchbaySessionId, placing("look", "chip-f59a-img", "chip-f59a-file", "chip-f59a-gone", "chip-f59a-sel"));
    expect(h.state().contextChips[patchbaySessionId] ?? []).toEqual([]);
    const prompt = h.state().transcripts[patchbaySessionId]!.find((b) => b.kind === "user")!;

    // the ids the composer placed the tokens under, one per image or file in
    // order — the gone file's included, so the ones after it keep theirs
    const placed = ["chip-reuse-img", "chip-reuse-file", "chip-reuse-gone"];
    const missed = await h.sessions.restagePromptFiles(patchbaySessionId, prompt.id, placed);
    expect(missed).toEqual([`${basename(gonePath)}, no longer at ${gonePath}`, 'the snapshot "a.ts:1-2" — take a fresh one']);
    const staged = h.state().contextChips[patchbaySessionId]!;
    expect(staged.map((c) => [c.kind, c.label])).toEqual([
      ["image", "Image (image/png)"],
      ["attachment", `File: ${basename(notes)}`],
    ]);
    // fresh chips under the placed ids — the sent ones are history, never re-pointed
    expect(staged.map((c) => c.id)).toEqual(["chip-reuse-img", "chip-reuse-file"]);
    expect(staged[0]).toMatchObject({ content: PNG });
    // an id that isn't a fresh chip id — taken already, or not one at all — is replaced
    await h.sessions.restagePromptFiles(patchbaySessionId, prompt.id, ["chip-reuse-img", "not a chip"]);
    const again = h.state().contextChips[patchbaySessionId]!.slice(2).map((c) => c.id);
    expect(again).toHaveLength(2);
    expect(again.every((id) => id.startsWith("chip-") && id !== "chip-reuse-img")).toBe(true);
    expect(await h.sessions.restagePromptFiles(patchbaySessionId, "no-such-block", [])).toEqual([]);
    await h.pool.stop("f59a" as PatchbayAgentId);
  });

  it("the folder leaves with its session — deleted, or its agent removed — and stays through a close", async () => {
    const h = harness();
    const agent = "f78d" as PatchbayAgentId;
    await h.connect(spec({ turn: [{ type: "echoBlockKinds" }], declare: { sessionCapabilities: { list: {}, delete: {}, close: {} } } }, "f78d"));
    const deleted = await h.gates.create(agent, "Fake Agent", cwd);
    const closed = await h.gates.create(agent, "Fake Agent", cwd);
    const removed = await h.gates.create(agent, "Fake Agent", cwd);
    const folderOf = (patchbaySessionId: PatchbaySessionId) => h.files.dirOf(agent, h.sessions.sessionIdOf(patchbaySessionId)!, cwd);
    for (const patchbaySessionId of [deleted, closed, removed]) {
      await h.sessions.addContext(patchbaySessionId, { id: `chip-${patchbaySessionId}`, kind: "image", label: "Image", content: PNG, mimeType: "image/png" });
    }
    await h.gates.prompt(deleted, { text: "a record the agent keeps" }); // the agent deletes what it stored
    const [deletedFolder, closedFolder, removedFolder] = [deleted, closed, removed].map(folderOf);

    await h.gates.delete(deleted);
    expect(await gone(deletedFolder!)).toBe(true);
    await h.gates.close(closed);
    expect(existsSync(closedFolder!)).toBe(true);
    expect(existsSync(removedFolder!)).toBe(true);

    h.sessions.forgetAgentSessions(agent);
    expect(await gone(removedFolder!)).toBe(true);
    expect(await gone(closedFolder!)).toBe(true);
    await h.pool.stop(agent);
  });

  it("a session gone from its agent's list loses its folder at the walk — even one no window held", async () => {
    const h = harness();
    await h.connect(spec({ declare: { sessionCapabilities: { list: {} } } }, "f78e"));
    // a session the agent no longer has, whose folder an earlier window left
    const stray = await h.files.put("f78e" as PatchbayAgentId, "deleted-elsewhere", cwd, "chip.png", PNG);
    const kept = await h.gates.create("f78e" as PatchbayAgentId, "Fake Agent", cwd);
    await h.sessions.addContext(kept, { id: "chip-f78e", kind: "image", label: "Image", content: PNG, mimeType: "image/png" });

    await h.sessions.syncAgentSessions("f78e" as PatchbayAgentId);
    expect(await gone(stray)).toBe(true);
    expect(existsSync(join(h.files.dirOf("f78e" as PatchbayAgentId, h.sessions.sessionIdOf(kept)!, cwd), "chip-f78e.png"))).toBe(true);
    await h.pool.stop("f78e" as PatchbayAgentId);
  });

  it("a never-prompted session minted again keeps its staged file, now under its new id", async () => {
    const kv = new MemoryKV();
    const continuity = new SessionContinuityStore(kv);
    const h = harness({ machineKV: kv });
    await h.connect(spec({ declare: ROOTS_CAPS, turn: [{ type: "echoRoots" }] }, "f78f"));
    const patchbaySessionId = await h.gates.create("f78f" as PatchbayAgentId, "Fake Agent", cwd);
    const before = h.sessions.sessionIdOf(patchbaySessionId)!;
    await h.sessions.addContext(patchbaySessionId, { id: "chip-f78f", kind: "image", label: "Image", content: PNG, mimeType: "image/png" });

    await h.gates.addRoot(patchbaySessionId, at("/repo/backend")); // a zero-turn session takes new roots by a fresh mint
    const after = h.sessions.sessionIdOf(patchbaySessionId)!;
    expect(after).not.toBe(before);
    const path = join(h.files.dirOf("f78f" as PatchbayAgentId, after, cwd), "chip-f78f.png");
    expect(continuity.read("f78f" as PatchbayAgentId, after)?.chips).toEqual([
      { kind: "image", id: "chip-f78f", label: "Image", mimeType: "image/png", path },
    ]);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(h.files.dirOf("f78f" as PatchbayAgentId, before, cwd))).toBe(false);
    await h.pool.stop("f78f" as PatchbayAgentId);
  });
});

// #70: a server given to one session only — the MCP chip's. A session's
// servers ride its open, so the chip's add reaches the agent at the
// session's next open, and the bridge answers for it while the session
// keeps it.
describe("a session's own MCP servers", () => {
  it("one added for this session alone rides its every open from the next — the chip hears what each open gave", async () => {
    const h = harness();
    const configs = h.stores.mcpServerConfigs;
    // off in this workspace: no session here gets it by itself
    await configs.upsert({
      id: "elsewhere" as PatchbayMcpServerId,
      name: "Elsewhere",
      source: { kind: "custom-http", url: "http://127.0.0.1:9/mcp", oauth: false },
      routing: "auto",
      workspaces: [],
      transport: "bridge",
    });
    const composing = vi.spyOn(h.orchestrator.mcpServers, "mcpServersFor");
    await h.connect(spec({ declare: { loadSession: true }, turn: [{ type: "chunk", text: "hi" }] }, "own1"));
    const patchbaySessionId = await h.gates.create("own1" as PatchbayAgentId, "Fake Agent", cwd);
    expect(h.state().sessionMcp[patchbaySessionId]).toEqual({ given: ["patchbay:editor"], added: [], bridged: [], failing: {} });

    h.sessions.addMcpServer(patchbaySessionId, "elsewhere" as PatchbayMcpServerId);
    // given at the next open, not before
    expect(h.state().sessionMcp[patchbaySessionId]).toEqual({ given: ["patchbay:editor"], added: ["elsewhere"], bridged: [], failing: {} });
    await h.gates.prompt(patchbaySessionId, { text: "first" });
    await h.gates.reload(patchbaySessionId);
    expect(composing.mock.calls.at(-1)?.[3]).toEqual(["elsewhere"]);
    // through the bridge, as it is set to go: what its bridge sees, the session can show
    expect(h.state().sessionMcp[patchbaySessionId]).toEqual({ given: ["patchbay:editor", "elsewhere"], added: ["elsewhere"], bridged: ["elsewhere"], failing: {} });
    // the bridge it was given through answers for it while the session keeps it
    const token = composing.mock.calls.at(-1)![1];
    expect(h.sessions.ownMcpServers(token)).toEqual(["elsewhere"]);

    // taken back: gone from its next open
    h.sessions.removeMcpServer(patchbaySessionId, "elsewhere" as PatchbayMcpServerId);
    await h.gates.reload(patchbaySessionId);
    expect(composing.mock.calls.at(-1)?.[3]).toEqual([]);
    expect(h.state().sessionMcp[patchbaySessionId]).toEqual({ given: ["patchbay:editor"], added: [], bridged: [], failing: {} });
    await h.pool.stop("own1" as PatchbayAgentId);
  });
});
