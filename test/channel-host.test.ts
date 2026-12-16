// ChannelHost against a fake webview: ready → snapshot, patches carry
// consecutive revs, resnapshot after gap, snapshot discards buffered events.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertKind } from "./support/assert-kind";
import { FLUSH_INTERVAL_MS } from "../src/orchestrator/bus";
import { ChannelHost, type WebviewLike } from "../src/orchestrator/channel";
import {
  coalesceAgentViewEvent,
  initialAgentViewState,
  reduceAgentView,
  type AgentViewEvent,
  type AgentViewState,
  type HostToView,
} from "../src/shared/protocol";
import type { PatchbayAgentId } from "../src/shared/ids";

class FakeWebview implements WebviewLike {
  messages: HostToView<AgentViewState, AgentViewEvent>[] = [];
  postMessage(message: unknown): Thenable<boolean> {
    this.messages.push(message as HostToView<AgentViewState, AgentViewEvent>);
    return Promise.resolve(true);
  }
  last(): HostToView<AgentViewState, AgentViewEvent> | undefined {
    return this.messages[this.messages.length - 1];
  }
}

function makeHost() {
  const actions: unknown[] = [];
  const host = new ChannelHost<AgentViewState, AgentViewEvent>(
    initialAgentViewState,
    reduceAgentView,
    coalesceAgentViewEvent,
    (a) => actions.push(a),
  );
  return { host, actions };
}

const upsert = (id: string): AgentViewEvent => ({
  kind: "agentUpserted",
  agent: { id: id as PatchbayAgentId, name: id, origin: null, status: "running", needsAuth: false, promptsHeld: false, authMethods: [], version: {}, busy: [] },
});

describe("ChannelHost", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("responds to ready with a snapshot of canonical state", () => {
    const { host } = makeHost();
    host.emit(upsert("claude"));
    host.flushNow();

    const view = new FakeWebview();
    host.attach(view);
    host.handleViewMessage({ kind: "ready" });

    expect(view.last()).toEqual({
      kind: "snapshot",
      rev: 1,
      state: {
        ...initialAgentViewState,
        agents: [{ id: "claude", name: "claude", origin: null, status: "running", needsAuth: false, promptsHeld: false, authMethods: [], version: {}, busy: [] }],
      },
    });
  });

  // Detached panels: several webviews mirror one canonical state. Patches
  // broadcast; a snapshot rebroadcasts to all (it discards the shared patch
  // buffer, so a one-view snapshot would silently starve the others).
  it("broadcasts patches and snapshots to every attached view", () => {
    const { host } = makeHost();
    const sidebar = new FakeWebview();
    const panel = new FakeWebview();
    host.attach(sidebar);
    host.attach(panel);

    host.emit(upsert("a"));
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS);
    expect(sidebar.last()).toMatchObject({ kind: "patch", rev: 1 });
    expect(panel.last()).toMatchObject({ kind: "patch", rev: 1 });

    // one view remounting resnapshots — both views land on the same rev
    host.handleViewMessage({ kind: "resnapshot" });
    expect(sidebar.last()).toMatchObject({ kind: "snapshot", rev: 1 });
    expect(panel.last()).toMatchObject({ kind: "snapshot", rev: 1 });

    // detaching one leaves the other attached and receiving
    host.detach(panel);
    expect(host.attached).toBe(true);
    host.emit(upsert("b"));
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS);
    expect(sidebar.last()).toMatchObject({ kind: "patch", rev: 2 });
    expect(panel.last()).toMatchObject({ kind: "snapshot", rev: 1 });
  });

  it("sends patches with consecutive revisions", () => {
    const { host } = makeHost();
    const view = new FakeWebview();
    host.attach(view);
    host.handleViewMessage({ kind: "ready" });

    host.emit(upsert("a"));
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS);
    host.emit(upsert("b"));
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS);

    const patches = view.messages.filter((m) => m.kind === "patch");
    expect(patches.map((p) => p.rev)).toEqual([1, 2]);
  });

  it("a snapshot request discards buffered events — no double apply", () => {
    const { host } = makeHost();
    const view = new FakeWebview();
    host.attach(view);

    host.emit(upsert("a")); // buffered, not yet flushed
    host.handleViewMessage({ kind: "ready" }); // snapshot folds it in

    const snap = assertKind(view.last(), "snapshot");
    expect(snap.state.agents).toHaveLength(1);

    vi.advanceTimersByTime(FLUSH_INTERVAL_MS * 2);
    expect(view.messages.filter((m) => m.kind === "patch")).toHaveLength(0);

    // next event patches at rev+1 relative to the snapshot
    host.emit(upsert("b"));
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS);
    const patch = assertKind(view.last(), "patch");
    expect(patch.rev).toBe(snap.rev + 1);
  });

  it("resnapshot (gap recovery) sends a fresh snapshot", () => {
    const { host } = makeHost();
    const view = new FakeWebview();
    host.attach(view);
    host.handleViewMessage({ kind: "ready" });

    host.emit(upsert("a"));
    host.flushNow();
    host.handleViewMessage({ kind: "resnapshot" });

    const snap = assertKind(view.last(), "snapshot");
    expect(snap.rev).toBe(1);
    expect(snap.state.agents).toHaveLength(1);
  });

  it("canonical revision advances while no webview is attached; remount rehydrates", () => {
    const { host } = makeHost();
    host.emit(upsert("a"));
    host.flushNow();
    host.emit(upsert("b"));
    host.flushNow();
    expect(host.revision).toBe(2);

    const view = new FakeWebview();
    host.attach(view);
    host.handleViewMessage({ kind: "ready" });
    const snap = assertKind(view.last(), "snapshot");
    expect(snap.rev).toBe(2);
    expect(snap.state.agents).toHaveLength(2);
  });

  it("routes actions to the handler and resolves waitForApplied on ack", async () => {
    const { host, actions } = makeHost();
    host.handleViewMessage({ kind: "action", action: { kind: "openSettings" } });
    expect(actions).toEqual([{ kind: "openSettings" }]);

    host.emit(upsert("a"));
    host.flushNow();
    const wait = host.waitForApplied(1);
    host.handleViewMessage({ kind: "applied", rev: 1 });
    await expect(wait).resolves.toBe(1);
  });

  it("emitSilent advances canonical state without a patch; resync delivers it wholesale", () => {
    const { host } = makeHost();
    const view = new FakeWebview();
    host.attach(view);
    host.handleViewMessage({ kind: "ready" });
    const before = view.messages.length;

    host.emitSilent(upsert("a"), upsert("b"));
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS + 1);
    expect(view.messages.length).toBe(before); // silent: nothing rode the bus
    expect(host.current.agents.map((a) => a.id)).toEqual(["a", "b"]); // canonical is truthful

    host.resync();
    const last = assertKind(view.last(), "snapshot");
    expect(last.state.agents.map((a) => a.id)).toEqual(["a", "b"]);
  });

  it("emitSilent still notifies onChange (native surfaces track canonical, not patches)", () => {
    const { host } = makeHost();
    let calls = 0;
    host.onChange(() => calls++);
    host.emitSilent(upsert("a"));
    expect(calls).toBe(1);
  });

  it("onChange fires on every emit, independent of any webview attachment (P11 native surfaces)", () => {
    const { host } = makeHost();
    let calls = 0;
    const unsubscribe = host.onChange(() => calls++);
    host.emit(upsert("a"));
    host.emit(upsert("b"));
    expect(calls).toBe(2);
    unsubscribe();
    host.emit(upsert("c"));
    expect(calls).toBe(2);
  });
});
