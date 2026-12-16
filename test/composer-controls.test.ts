// The composer gate (composer-controls.ts): every reachable state of the
// facts it consumes, named — the running-but-signed-out case is the one a
// live test caught after the auth authority made that state durable; the
// new-chat-in-flight case is the one that let words typed during
// "Connecting…" land in the previous session's draft.
import { describe, expect, it } from "vitest";
import { composerControls, newChatInFlight } from "../src/webview/agent-view/composer/composer-controls";
import type { AgentSummary, SessionSummary } from "../src/shared/protocol";
import type { PatchbayAgentId, PatchbaySessionId } from "../src/shared/ids";

const session: SessionSummary = {
  id: "s1" as PatchbaySessionId,
  patchbayAgentId: "a1" as PatchbayAgentId,
  title: "T",
  busy: [],
  updatedAt: "2026-07-21T00:00:00Z", hasTurns: false,
};
const agent = (over: Partial<AgentSummary>): AgentSummary => ({
  id: "a1" as PatchbayAgentId,
  name: "Claude",
  status: "running",
  origin: null, needsAuth: false, promptsHeld: false,
  authMethods: [],
  version: {},
  busy: [],
  ...over,
});

describe("composerControls", () => {
  it("running + signed out locks the box with the login pointer — the reconnected-but-logged-out state (caught live)", () => {
    const c = composerControls(session, agent({ needsAuth: true, promptsHeld: true }), false);
    expect(c.enabled).toBe(false);
    expect(c.placeholder).toContain("needs login");
    expect(c.placeholder).toContain("Claude");
  });

  // Issue #202: a lock that holds no prompts — a failed request's, a
  // cancelled sign-in's, the agent's own word — leaves the box open, the
  // login pointer beside the words: the prompt is what tells.
  it("running + a lock that holds no prompts: enabled, the login pointer in the placeholder", () => {
    const c = composerControls(session, agent({ needsAuth: true, promptsHeld: false }), false);
    expect(c.enabled).toBe(true);
    expect(c.button).toEqual({ role: "send", disabled: false });
    expect(c.placeholder).toContain("may need login");
    expect(c.placeholder).toContain("Claude");
  });

  it("running + clean auth: enabled, message placeholder", () => {
    const c = composerControls(session, agent({}), false);
    expect(c.enabled).toBe(true);
    expect(c.placeholder).toContain("Message Claude");
  });

  it("no session, or a non-running agent, locks with the connect hint — whatever needsAuth says", () => {
    expect(composerControls(null, agent({}), false)).toEqual({
      enabled: false,
      stop: false,
      button: { role: "send", disabled: true },
      placeholder: "Connect an agent to start",
    });
    expect(composerControls(session, agent({ status: "stopped" }), false).enabled).toBe(false);
    expect(composerControls(session, null, false)).toEqual({
      enabled: false,
      stop: false,
      button: { role: "send", disabled: true },
      placeholder: "Connect an agent to start",
    });
    // Stopped + logged out (the card right after Logout): the login hint
    // still wins over the generic connect hint — it names the real next step.
    const stoppedLocked = composerControls(session, agent({ status: "stopped", needsAuth: true, promptsHeld: true }), false);
    expect(stoppedLocked.enabled).toBe(false);
    expect(stoppedLocked.placeholder).toContain("needs login");
  });

  it("auth resolving re-enables — the login-then-prompt recovery", () => {
    const locked = composerControls(session, agent({ needsAuth: true, promptsHeld: true }), false);
    const cleared = composerControls(session, agent({ needsAuth: false }), false);
    expect(locked.enabled).toBe(false);
    expect(cleared.enabled).toBe(true);
  });

  // Send and Stop have opposite preconditions: Send needs a healthy agent
  // ready for a prompt, Stop needs only a turn underway on a live process.
  // The lock is per agent, a turn is per session — a sign-out witnessed
  // while this session's prompt is still streaming holds the next prompt,
  // and that turn's only exit is Stop (issue #24).
  it("a turn underway on a running-but-signed-out agent keeps Stop open while Send stays shut", () => {
    const c = composerControls({ ...session, busy: ["prompt"] }, agent({ needsAuth: true, promptsHeld: true }), false);
    expect(c.enabled).toBe(false);
    expect(c.stop).toBe(true);
  });

  it("Stop follows the turn, not the lock: closed with no turn underway, closed on a dead process", () => {
    expect(composerControls(session, agent({}), false).stop).toBe(false);
    expect(composerControls({ ...session, busy: ["prompt"] }, agent({}), false).stop).toBe(true);
    // Told to stop and still owed its agent's answer: Stop again ends it here.
    expect(composerControls({ ...session, busy: ["stopping"] }, agent({}), false).stop).toBe(true);
    // The process is gone, so there is nothing to cancel — the turn will
    // settle on its own teardown path.
    expect(composerControls({ ...session, busy: ["prompt"] }, agent({ status: "stopped" }), false).stop).toBe(false);
    expect(composerControls(null, agent({}), false).stop).toBe(false);
  });

  it("a turn still waiting for its session to attach can be stopped; an attach alone cannot", () => {
    expect(composerControls({ ...session, busy: ["open", "prompt"] }, agent({}), false).stop).toBe(true);
    expect(composerControls({ ...session, busy: ["reload"] }, agent({}), false).stop).toBe(false);
  });

  // The button's role and its gate lived inline in the composer's render
  // (#135): Send gated by `enabled`, Stop by `stop`, "stopping" while the
  // agent still owes the turn's end.
  it("the button is Send with no turn, Stop while one is underway, stopping once told — each behind its own gate", () => {
    expect(composerControls(session, agent({}), false).button).toEqual({ role: "send", disabled: false });
    expect(composerControls(session, agent({ needsAuth: true, promptsHeld: true }), false).button).toEqual({ role: "send", disabled: true });
    expect(composerControls({ ...session, busy: ["prompt"] }, agent({ needsAuth: true, promptsHeld: true }), false).button).toEqual({ role: "stop", disabled: false });
    expect(composerControls({ ...session, busy: ["stopping"] }, agent({}), false).button).toEqual({ role: "stopping", disabled: false });
    expect(composerControls({ ...session, busy: ["prompt"] }, agent({ status: "crashed" }), false).button).toEqual({ role: "stop", disabled: true });
    expect(composerControls(null, agent({}), false).button).toEqual({ role: "send", disabled: true });
  });

  it("a new chat in flight locks the box and names the starting agent — no session exists yet", () => {
    // The agent is still spawning (reconnecting) or already running and
    // waiting on session/new: either way the box is locked with the reason.
    for (const status of ["reconnecting", "running"] as const) {
      const c = composerControls(null, agent({ status }), true);
      expect(c.enabled).toBe(false);
      expect(c.placeholder).toBe("Starting Claude…");
    }
    // Agent row gone mid-start (removed in Settings): still locked, generic name.
    expect(composerControls(null, null, true).placeholder).toBe("Starting a chat…");
  });
});

describe("newChatInFlight", () => {
  it("a New-chat connect (connecting or failed, not yet dismissed) is in flight; a session-click connect is not", () => {
    expect(newChatInFlight({ patchbayAgentId: "a1" as PatchbayAgentId })).toBe(true);
    expect(newChatInFlight({ patchbayAgentId: "a1" as PatchbayAgentId, reason: "boom" })).toBe(true);
    expect(newChatInFlight({ patchbayAgentId: "a1" as PatchbayAgentId, forPatchbaySessionId: "s1" as PatchbaySessionId })).toBe(false);
    expect(newChatInFlight(null)).toBe(false);
    expect(newChatInFlight(undefined)).toBe(false); // snapshots minted before the field existed
  });
});
