// Wire-log gate: redaction happens at the seam (an injected secret never
// reaches the sink), the TTL turns it off by itself, and oversized frames
// are truncated honestly — plus the pool tap end-to-end over the fake agent.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAgent } from "./support/fake-agent";
import { stopsAtTestEnd, tempDir } from "./support/teardown";
import { nullLogger } from "../src/orchestrator/logger";
import { AgentPool, type LaunchSpec } from "../src/orchestrator/pool";
import { WireLog, WIRE_LOG_TTL_MS, withAccountsMasked } from "../src/orchestrator/wire-log";
import type { FakeAgentScript } from "./fake-agent/main";
import { stubFsTerminalHooks } from "./support/stub-hooks";
import type { PatchbayAgentId } from "../src/shared/ids";

function harness() {
  const lines: string[] = [];
  const states: { active: boolean; until: string | null }[] = [];
  const log = new WireLog(
    () => ({ appendLine: (l: string) => lines.push(l) }),
    (active, until) => states.push({ active, until }),
  );
  return { log, lines, states };
}

describe("WireLog", () => {
  it("masks registered secrets before a byte reaches the sink", () => {
    const { log, lines } = harness();
    log.registerSecret("sk-super-secret-value");
    log.enable();
    log.frame("claude" as PatchbayAgentId, "→", '{"env":[{"name":"KEY","value":"sk-super-secret-value"}]}');
    const frame = lines.find((l) => l.includes("claude"))!;
    expect(frame).not.toContain("sk-super-secret-value");
    expect(frame).toContain("•••");
  });

  it("masks longest-first: a value prefixed by another registered value never leaks its tail", () => {
    // A short value that prefixes a longer one: replacing it first would
    // rewrite "ctx-10" as "•••0", printing the long one's tail in clear.
    const { log, lines } = harness();
    log.registerSecret("ctx-1");
    log.registerSecret("ctx-10");
    log.enable();
    log.frame("claude" as PatchbayAgentId, "→", '{"env":[{"name":"SID","value":"ctx-10"}]}');
    const frame = lines.find((l) => l.includes("claude"))!;
    expect(frame).not.toContain("•••0");
    expect(frame).toContain('"•••"');
  });

  it("masks the JSON-escaped spelling too — the frame is JSON, secrets with quotes ride escaped", () => {
    const { log, lines } = harness();
    log.registerSecret('pa"ss\\word');
    log.enable();
    log.frame("claude" as PatchbayAgentId, "→", JSON.stringify({ env: [{ name: "KEY", value: 'pa"ss\\word' }] }));
    const frame = lines.find((l) => l.includes("claude"))!;
    expect(frame).not.toContain('pa\\"ss');
    expect(frame).toContain("•••");
  });

  it("skips masking tiny values — they would shred unrelated content", () => {
    const { log, lines } = harness();
    log.registerSecret("ab"); // too short to be a credential
    log.enable();
    log.frame("claude" as PatchbayAgentId, "→", '{"x":"ab"}');
    expect(lines.find((l) => l.includes("claude"))).toContain('"ab"');
  });

  it("drops frames while inactive and turns itself off at the TTL", () => {
    vi.useFakeTimers();
    try {
      const { log, lines, states } = harness();
      log.frame("claude" as PatchbayAgentId, "→", "{}"); // inactive — dropped
      expect(lines).toEqual([]);
      log.enable();
      expect(states.at(-1)).toMatchObject({ active: true });
      expect(states.at(-1)!.until).not.toBeNull();
      vi.advanceTimersByTime(WIRE_LOG_TTL_MS + 1);
      expect(states.at(-1)).toEqual({ active: false, until: null });
      log.frame("claude" as PatchbayAgentId, "→", "{}");
      expect(lines.some((l) => l.includes("{}"))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("extend re-arms the deadline; extending while off is a no-op", () => {
    vi.useFakeTimers();
    try {
      const { log, states } = harness();
      log.extend(); // off — nothing happens
      expect(states).toEqual([]);
      log.enable();
      vi.advanceTimersByTime(WIRE_LOG_TTL_MS - 1000);
      log.extend();
      vi.advanceTimersByTime(WIRE_LOG_TTL_MS - 1000);
      expect(log.active).toBe(true); // would have expired without the extend
      vi.advanceTimersByTime(2000);
      expect(log.active).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("truncates oversized frames with an honest marker", () => {
    const { log, lines } = harness();
    log.enable();
    log.frame("claude" as PatchbayAgentId, "←", "x".repeat(10_000));
    const frame = lines.find((l) => l.includes("claude"))!;
    expect(frame).toContain("[truncated — 10000 chars total]");
    expect(frame.length).toBeLessThan(9_000);
  });
});

// ── pool tap, end-to-end over the fake agent ────────────────────────────────


let cwd: string;
beforeEach(async () => {
  cwd = await tempDir("patchbay-wire-");
});

const spec = (script: FakeAgentScript, patchbayAgentId: string): LaunchSpec => fakeAgent(script, patchbayAgentId, cwd);

describe("the accounts an agent reports (auth/status)", () => {
  it("their person — name, email, organization — is masked wherever such a list rides a frame; the label and the rest stay", () => {
    const answer = JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      result: { state: "authenticated", accounts: [{ label: "Claude subscription", description: "OAuth token", active: true, name: "Ann", email: "ann@example.com", organization: "Example Org" }] },
    });
    const masked = withAccountsMasked(answer);
    expect(masked).not.toContain("ann@example.com");
    expect(masked).not.toContain("Example Org");
    expect(masked).not.toContain('"Ann"');
    expect(JSON.parse(masked).result.accounts[0]).toEqual({ label: "Claude subscription", description: "OAuth token", active: true, name: "•••", email: "•••", organization: "•••" });
    // an update rides the same shape
    const update = JSON.stringify({ jsonrpc: "2.0", method: "auth/status_update", params: { state: "authenticated", accounts: [{ label: "API key", email: "x@y.z" }] } });
    expect(withAccountsMasked(update)).not.toContain("x@y.z");
    // anything else, and a frame that doesn't parse, as it came
    const other = '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s"}}';
    expect(withAccountsMasked(other)).toBe(other);
    expect(withAccountsMasked('{"accounts": [')).toBe('{"accounts": [');
  });
});

describe("AgentPool wire tap", () => {
  it("hands complete frames in both directions to onWireFrame while active", async () => {
    const frames: { direction: string; line: string }[] = [];
    let active = false;
    const pool = new AgentPool({
      onStatusChanged: () => {},
      onDeclaredCaptured: () => {},
      onSessionUpdate: () => {},
      wireLogActive: () => active,
      onWireFrame: (_patchbayAgentId, direction, line) => frames.push({ direction, line }),
      ...stubFsTerminalHooks(),
    });
    stopsAtTestEnd(pool);
    await pool.connect(spec({}, "tap" as PatchbayAgentId)); // tap inactive during connect — nothing captured
    expect(frames).toEqual([]);

    active = true;
    await pool.newSession("tap" as PatchbayAgentId, cwd);
    const out = frames.filter((f) => f.direction === "→");
    const back = frames.filter((f) => f.direction === "←");
    expect(out.some((f) => f.line.includes('"session/new"'))).toBe(true);
    expect(back.some((f) => f.line.includes("sessionId"))).toBe(true);
    // every captured frame is a whole JSON document, never a torn chunk
    for (const f of frames) expect(() => JSON.parse(f.line)).not.toThrow();

    await pool.stop("tap" as PatchbayAgentId);
  });

  it("names an agent that writes non-protocol lines, once per connection, with no content — the session goes on", async () => {
    const logged: string[] = [];
    const log = { ...nullLogger, warn: (m: string) => logged.push(m) };
    const pool = new AgentPool(
      {
        onStatusChanged: () => {},
        onDeclaredCaptured: () => {},
        onSessionUpdate: () => {},
        wireLogActive: () => false,
        onWireFrame: () => {},
        ...stubFsTerminalHooks(),
      },
      log,
    );
    stopsAtTestEnd(pool);
    await pool.connect(spec({ stdoutNoise: ["Starting agent v1 secret=abc", "42", "{not json"] }, "noisy" as PatchbayAgentId));
    const { sessionId } = await pool.newSession("noisy" as PatchbayAgentId, cwd);
    expect(sessionId).toBeTruthy(); // not interrupted

    const notes = logged.filter((m) => m.includes("noisy"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("wire log");
    expect(notes[0]).not.toContain("secret");
    await pool.stop("noisy" as PatchbayAgentId);
  });
});
