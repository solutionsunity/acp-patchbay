// P6 gate: automated broker tests — rule precedence, audit trail.
import { gateRefusal } from "../src/orchestrator/client-replies";
import { DEFAULT_COMMAND_POLICY, DEFAULT_PERMISSION_POLICY_LAYERS, PERMISSION_KINDS, type PermissionPolicyLayersView } from "../src/shared/protocol";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "./support/teardown";
import { SETTLE, waitFor } from "./support/wait-for";
import { AsksStore } from "../src/orchestrator/asks-store";
import { PermissionBroker } from "../src/orchestrator/broker";
import { sliceTextFileRead } from "../src/orchestrator/client-host";
import type { CreateTerminalParams } from "../src/orchestrator/terminal-runner";
import { parseCommandLine } from "../src/shared/command-line";
import { DecisionAuditStore } from "../src/orchestrator/stores/decision-audit";
import { MemoryKV } from "../src/orchestrator/stores/kv";
import { MachineRulesStore, PermissionRulesStore } from "../src/orchestrator/stores/permission-rules";
import { MachineWriteScopeStore } from "../src/orchestrator/stores/write-scope";
import { ShellReader } from "../src/orchestrator/shell-reading";
import { SHELL_GRAMMAR } from "./support/shell-grammar";
import type { AgentViewEvent, PermissionCallView, PermissionOptionView, ToolCallKind } from "../src/shared/protocol";
import type { PatchbayAgentId, PatchbayAskId, PatchbaySessionId } from "../src/shared/ids";

let dir: string;
let workspaceRoot: string;
/** The roots the session under test was granted — the workspace folder
 * alone, nothing added, unless a test hands it more. */
let granted: string[];
let added: string[];
beforeEach(async () => {
  dir = await tempDir("patchbay-broker-");
  workspaceRoot = join(dir, "workspace");
  await mkdir(workspaceRoot);
  granted = [workspaceRoot];
  added = [];
});

/** A value patchbay handed an agent — masked wherever a card shows it. */
const HANDED_OUT = "sk-handed-out-token";

const reader = new ShellReader(SHELL_GRAMMAR);
const allow = (pattern: string) => ({ kind: "command" as const, pattern, verdict: "allow" as const });
const deny = (pattern: string) => ({ kind: "command" as const, pattern, verdict: "deny" as const });

/** A terminal/create as the gate receives it: the command line read the
 * way a person writes it, run in the workspace, nothing set. */
function run(line: string, over: Partial<CreateTerminalParams> = {}): CreateTerminalParams {
  const parsed = parseCommandLine(line)!;
  return { ...parsed, env: {}, cwd: workspaceRoot, outputByteLimit: null, ...over };
}

/** The agent a session's asks come from, by the session's name: "sA…" is
 * agent A's, "sB…" agent B's — two agents side by side on one host. */
const TWO_AGENTS: Record<string, { id: PatchbayAgentId; name: string }> = {
  A: { id: "agent-a" as PatchbayAgentId, name: "Hermes" },
  B: { id: "agent-b" as PatchbayAgentId, name: "OpenCode" },
};
const sA = { patchbaySessionId: "sA" as PatchbaySessionId };
const sB = { patchbaySessionId: "sB" as PatchbaySessionId };

function harness(agents: "none" | "one" | "two" = "none") {
  const rules = new PermissionRulesStore(new MemoryKV());
  const machineRules = new MachineRulesStore(new MemoryKV());
  const machineWriteScope = new MachineWriteScopeStore(new MemoryKV());
  const audit = new DecisionAuditStore(dir);
  const events: AgentViewEvent[] = [];
  const opened: string[] = [];
  let auditRefreshes = 0;
  const asks = new AsksStore(audit, {
    emit: (...evs) => events.push(...evs),
    emitAgent: () => {},
    turnOf: () => null,
    onAuditWritten: () => auditRefreshes++,
    // every session the agent "a1" holds, under its own id for it
    pairOf: (patchbaySessionId) => ({ patchbayAgentId: "a1" as PatchbayAgentId, sessionId: `agent-${patchbaySessionId}` }),
    openLink: (href) => opened.push(href),
  });
  const roots = () => ({ workspace: granted, added });
  const agentOf =
    agents === "none"
      ? undefined
      : ({ patchbaySessionId }: { patchbaySessionId: PatchbaySessionId }) => {
          const agent = TWO_AGENTS[patchbaySessionId.charAt(1)];
          return agent === undefined ? null : { ...agent, amongOthers: agents === "two" };
        };
  // what stands around the rules, as a test sets it — asking, until it does
  const policy = { now: DEFAULT_COMMAND_POLICY };
  // what the agent's own requests get, as a test sets it — asking, until it does
  const permissions: { now: PermissionPolicyLayersView } = { now: DEFAULT_PERMISSION_POLICY_LAYERS };
  const broker = new PermissionBroker(
    rules,
    asks,
    roots,
    (text) => text.split(HANDED_OUT).join("•••"),
    reader,
    machineRules,
    machineWriteScope,
    undefined,
    agentOf,
    () => policy.now,
    () => permissions.now,
  );
  return { broker, asks, roots, rules, machineRules, machineWriteScope, audit, events, opened, policy, permissions, refreshCount: () => auditRefreshes };
}

describe("PermissionBroker.judgeRun", () => {
  const verdictOf = async (broker: PermissionBroker, line: string) => (await broker.judgeRun(run(line))).verdict;

  it("returns ask when no rule matches — never a silent allow", async () => {
    const { broker } = harness();
    expect(await verdictOf(broker, "rm -rf /")).toBe("ask");
  });

  it("matches glob patterns", async () => {
    const { broker, rules } = harness();
    await rules.set({ commandRules: [allow("npm run *")], writeScope: [] });
    expect(await verdictOf(broker, "npm run build")).toBe("allow");
    expect(await verdictOf(broker, "npm test")).toBe("ask");
  });

  // #95: a deny added after an overlapping allow used to be shadowed by it.
  it("within a layer the list order decides nothing — a later deny beats an earlier allow", async () => {
    const { broker, rules } = harness();
    await rules.set({ commandRules: [allow("npm *"), deny("npm publish*")], writeScope: [] });
    expect(await verdictOf(broker, "npm publish")).toBe("deny");
    expect(await verdictOf(broker, "npm test")).toBe("allow");
  });

  it("machine layer answers only where the workspace layer stays silent", async () => {
    const { broker, machineRules } = harness();
    await machineRules.set([allow("npm test")]);
    expect(await verdictOf(broker, "npm test")).toBe("allow");
    expect(await verdictOf(broker, "rm -rf /")).toBe("ask");
  });

  it("a workspace rule beats the machine floor wherever both match — tighten or loosen", async () => {
    const { broker, rules, machineRules } = harness();
    await machineRules.set([allow("npm *"), deny("./deploy.sh")]);
    await rules.set({ commandRules: [deny("npm publish*"), allow("./deploy.sh")], writeScope: [] });
    expect(await verdictOf(broker, "npm publish --tag next")).toBe("deny");
    expect(await verdictOf(broker, "npm run build")).toBe("allow");
    expect(await verdictOf(broker, "./deploy.sh")).toBe("allow");
  });

  it("a draft rule is judged as if added at its layer — and nothing is stored", async () => {
    const { broker, rules, machineRules } = harness();
    await machineRules.set([allow("npm *")]);
    const draft = { rule: { kind: "word" as const, pattern: "publish", verdict: "deny" as const }, layer: "machine" as const };
    expect((await broker.judgeRun(run("npm publish"), draft)).commands[0]).toMatchObject({ verdict: "deny", by: draft });
    expect(machineRules.get().commandRules).toEqual([allow("npm *")]);
    expect(rules.get().commandRules).toEqual([]);
  });
});

describe("PermissionBroker.evaluateFileWrites", () => {
  it("allows paths under the workspace root", async () => {
    const { broker } = harness();
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "src", "a.ts")])).verdict).toBe("allow");
  });

  it("asks for paths outside the workspace by default", async () => {
    const { broker } = harness();
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, ["/etc/passwd"])).verdict).toBe("ask");
  });

  it("temp switched on also allows the system temp dir", async () => {
    const { broker, rules } = harness();
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(tmpdir(), "scratch.txt")])).verdict).toBe("ask");
    await rules.set({ commandRules: [], writeScope: [{ location: { kind: "temp" }, on: true }] });
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(tmpdir(), "scratch.txt")])).verdict).toBe("allow");
  });

  it("always ask overrides everything, even inside the workspace — every place kept as set", async () => {
    const { broker, rules } = harness();
    await rules.set({ commandRules: [], writeScope: [{ location: { kind: "alwaysAsk" }, on: true }, { location: { kind: "temp" }, on: true }] });
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "a.ts")])).verdict).toBe("ask");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(tmpdir(), "scratch.txt")])).verdict).toBe("ask");
  });

  // #102: a folder outside the workspace and temp — an agent's own config
  // under home — approved where the user says, at either layer.
  it("a folder the machine added is approved in every workspace", async () => {
    const { broker, machineWriteScope } = harness();
    const hermes = join(dir, "home", ".hermes");
    await mkdir(hermes, { recursive: true });
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(hermes, "config.yaml")])).verdict).toBe("ask");
    await machineWriteScope.set([{ location: { kind: "path", path: hermes }, on: true }]);
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(hermes, "config.yaml")])).verdict).toBe("allow");
    // judged where it lands, as the roots are
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [`${hermes}/../escaped.txt`])).verdict).toBe("ask");
  });

  it("a folder one project added is approved there and asks everywhere else", async () => {
    const infra = join(dir, "infra");
    await mkdir(infra);
    const here = harness();
    // another workspace on the same machine: its own rules, the machine's places
    const elsewhere = new PermissionBroker(new PermissionRulesStore(new MemoryKV()), here.asks, here.roots, (text) => text, reader, null, here.machineWriteScope);
    await here.rules.set({ commandRules: [], writeScope: [{ location: { kind: "path", path: infra }, on: true }] });
    expect((await here.broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(infra, "main.tf")])).verdict).toBe("allow");
    expect((await elsewhere.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(infra, "main.tf")])).verdict).toBe("ask");
    // the machine never listed it
    expect(here.machineWriteScope.get()).toEqual([]);
  });

  it("this workspace's answer overrides the machine's, either way", async () => {
    const { broker, rules, machineWriteScope } = harness();
    const hermes = join(dir, "hermes");
    await mkdir(hermes);
    await machineWriteScope.set([{ location: { kind: "path", path: hermes }, on: true }, { location: { kind: "alwaysAsk" }, on: true }]);
    await rules.set({ commandRules: [], writeScope: [{ location: { kind: "alwaysAsk" }, on: false }, { location: { kind: "workspace" }, on: false }] });
    // the machine's mute lifted here, the workspace switched off here, the folder as the machine has it
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(hermes, "a")])).verdict).toBe("allow");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "a.ts")])).verdict).toBe("ask");
    await rules.set({ commandRules: [], writeScope: [{ location: { kind: "path", path: hermes }, on: false }] });
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(hermes, "a")])).verdict).toBe("ask");
  });

  // Judged where the write lands, never by the text the agent sent
  // (issue #56).
  it("a `..` that climbs out of the workspace asks — through existing folders and ones the write would create", async () => {
    const { broker } = harness();
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [`${workspaceRoot}/../escaped.txt`])).verdict).toBe("ask");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [`${workspaceRoot}/new/../../escaped.txt`])).verdict).toBe("ask");
    // a `..` that stays inside is still inside
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [`${workspaceRoot}/new/../a.ts`])).verdict).toBe("allow");
  });

  // "junction": the link Windows lets anyone make (a symlink there needs
  // admin or Developer Mode); everywhere else the type is ignored.
  it("a symlink inside the workspace that points outside asks — and so does a link to nowhere", async () => {
    const { broker } = harness();
    await mkdir(join(dir, "elsewhere"));
    await symlink(join(dir, "elsewhere"), join(workspaceRoot, "link"), "junction");
    await symlink(join(dir, "nowhere.txt"), join(workspaceRoot, "dangling"), "junction");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "link", "x.txt")])).verdict).toBe("ask");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "dangling")])).verdict).toBe("ask");
  });

  it("a workspace opened through a symlink is its real folder, whichever spelling the agent uses", async () => {
    const { broker } = harness();
    await symlink(workspaceRoot, join(dir, "ws-link"), "junction");
    granted = [join(dir, "ws-link")];
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "a.ts")])).verdict).toBe("allow");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(dir, "ws-link", "a.ts")])).verdict).toBe("allow");
  });

  it("a relative path names no location — it asks", async () => {
    const { broker } = harness();
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, ["a.ts"])).verdict).toBe("ask");
  });

  it("every path must land inside: one outside, or none named, asks", async () => {
    const { broker } = harness();
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "a.ts"), "/etc/passwd"])).verdict).toBe("ask");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [])).verdict).toBe("ask");
  });

  // A root added to the session — a framework's source beside the module
  // being written — is read, not edited, unless the user says so.
  it("a root added to the session asks by default — approved only with session roots on", async () => {
    const { broker, rules } = harness();
    const odoo = join(dir, "odoo");
    await mkdir(odoo);
    added = [odoo];
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(odoo, "models.py")])).verdict).toBe("ask");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "a.py")])).verdict).toBe("allow");
    await rules.set({ commandRules: [], writeScope: [{ location: { kind: "sessionRoots" }, on: true }, { location: { kind: "workspace" }, on: false }] });
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(odoo, "models.py")])).verdict).toBe("allow");
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(workspaceRoot, "a.py")])).verdict).toBe("ask");
  });

  it("every workspace folder counts — not only the first", async () => {
    const { broker } = harness();
    const second = join(dir, "second");
    await mkdir(second);
    granted = [workspaceRoot, second];
    expect((await broker.evaluateFileWrites({ patchbaySessionId: "s1" as PatchbaySessionId }, [join(second, "b.ts")])).verdict).toBe("allow");
  });
});

/** An agent's permission request as the broker gets it: the call it asks
 * about, naming `paths` as locations (and `diffs` as its diffs' paths). */
function request(
  title: string,
  toolKind: ToolCallKind,
  paths: readonly string[],
  options: readonly PermissionOptionView[],
  more: Partial<PermissionCallView> = {},
): { title: string; call: PermissionCallView; options: readonly PermissionOptionView[]; proposals: [] } {
  return {
    title,
    call: { toolCallId: "t1", toolKind, locations: paths.map((path) => ({ path, line: null })), content: [], diffs: {}, input: null, ...more },
    options,
    proposals: [],
  };
}

/** The card the request raised — waited for, never slept on: a request
 * that settles before any card shows was answered without asking. */
async function cardOf(
  events: readonly AgentViewEvent[],
  pending: Promise<unknown>,
): Promise<Extract<AgentViewEvent, { kind: "permissionRequested" }>> {
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  return waitFor(() => {
    const asked = events.find((e) => e.kind === "permissionRequested");
    if (asked?.kind === "permissionRequested") return asked;
    if (settled) throw new Error("no card — the request was auto-allowed");
    return undefined;
  });
}

describe("PermissionBroker.resolveAgentPermissionRequest — an edit or a read is judged by every file it names", () => {
  const options = [
    { optionId: "y", label: "Allow", kind: "allow_once" as const },
    { optionId: "n", label: "Reject", kind: "reject_once" as const },
  ];

  it("auto-allows only when every location lands inside — and the card shows, settled by the rule", async () => {
    const { broker, events } = harness();
    const inside = [join(workspaceRoot, "a.ts"), join(workspaceRoot, "b.ts")];
    await expect(broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Edit", "edit", inside, options))).resolves.toEqual({
      optionId: "y",
    });
    // a rule changes who answers, never what can be read — and the card
    // names the place that answered, as every standing answer is named
    const why = '"Workspace" is approved on Edits';
    expect(events.find((e) => e.kind === "permissionRequested")).toMatchObject({
      title: "Edit",
      call: { toolKind: "edit" },
      facts: [{ label: "allowed", value: why }],
    });
    expect(events.find((e) => e.kind === "permissionResolved")).toMatchObject({
      settlement: { status: "decided", by: "rule", choice: { kind: "allow_once" }, why: [why] },
    });
  });

  it("a read is judged as a write would be — where writes go unasked, so do reads (#177)", async () => {
    const { broker, rules, events } = harness();
    await rules.set({ commandRules: [], writeScope: [{ location: { kind: "temp" }, on: true }] });
    const inTemp = [join(tmpdir(), "ref801", "MIR - 00801.pdf")];
    await expect(broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Read", "read", inTemp, options))).resolves.toEqual({
      optionId: "y",
    });
    expect(events.find((e) => e.kind === "permissionResolved")).toMatchObject({
      settlement: { status: "decided", by: "rule", choice: { kind: "allow_once" }, why: ['"Temp" is approved on Edits'] },
    });
  });

  it("a read outside every place, or under always ask, asks — reads are never freer than writes", async () => {
    const outside = harness();
    const pending = outside.broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Read", "read", ["/etc/passwd"], options));
    outside.asks.answerOption((await cardOf(outside.events, pending)).patchbayAskId, "n");
    await expect(pending).resolves.toEqual({ optionId: "n" });

    const muted = harness();
    await muted.rules.set({ commandRules: [], writeScope: [{ location: { kind: "alwaysAsk" }, on: true }] });
    const inside = muted.broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Read", "read", [join(workspaceRoot, "a.ts")], options));
    muted.asks.answerOption((await cardOf(muted.events, inside)).patchbayAskId, "n");
    await expect(inside).resolves.toEqual({ optionId: "n" });
  });

  it("only an edit or a read is judged by its locations — any other kind asks, even when every one is inside", async () => {
    const { broker, asks, events } = harness();
    const pending = broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Delete", "delete", [join(workspaceRoot, "a.ts")], options));
    const asked = await cardOf(events, pending);
    expect(asked.title).toBe("Delete");
    // the card names the file, whatever the kind
    expect(asked.call?.locations.map((l) => l.path)).toEqual([join(workspaceRoot, "a.ts")]);
    asks.answerOption(asked.patchbayAskId, "n");
    await expect(pending).resolves.toEqual({ optionId: "n" });
  });

  it("a first location inside never carries a later one outside — it asks, naming both", async () => {
    const { broker, asks, events } = harness();
    const mixed = [join(workspaceRoot, "a.ts"), `${workspaceRoot}/../escaped.txt`];
    const pending = broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Edit", "edit", mixed, options));
    const asked = await cardOf(events, pending);
    expect(asked.call?.locations.map((l) => l.path)).toEqual(mixed);
    asks.answerOption(asked.patchbayAskId, "n");
    await expect(pending).resolves.toEqual({ optionId: "n" });
  });

  it("a diff writing outside is judged by its own path, whatever the locations say (#80)", async () => {
    const { broker, asks, events } = harness();
    const pending = broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId },
      request("Edit", "edit", [join(workspaceRoot, "a.ts")], options, { diffs: { "/etc/hosts": { additions: 1, deletions: 0, preview: null } } }),
    );
    const asked = await cardOf(events, pending);
    expect(asked.call?.diffs).toEqual({ "/etc/hosts": { additions: 1, deletions: 0, preview: null } });
    asks.answerOption(asked.patchbayAskId, "n");
    await expect(pending).resolves.toEqual({ optionId: "n" });
  });

  it("the card shows what the call will do — its content and input, handed-out values masked (#80)", async () => {
    const { broker, asks, events } = harness();
    const pending = broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId },
      request(`curl -H ${HANDED_OUT}`, "execute", [], options, {
        content: [{ kind: "text", text: `will send ${HANDED_OUT}` }],
        input: `{ "command": "curl -H ${HANDED_OUT}" }`,
      }),
    );
    const asked = await cardOf(events, pending);
    expect(JSON.stringify(asked)).not.toContain(HANDED_OUT);
    expect(asked.title).toBe("curl -H •••");
    expect(asked.call).toMatchObject({ content: [{ kind: "text", text: "will send •••" }], input: '{ "command": "curl -H •••" }' });
    asks.answerOption(asked.patchbayAskId, "y");
    await expect(pending).resolves.toEqual({ optionId: "y" });
  });

  it("a request the agent takes back settles its card as withdrawn, answered request-cancelled — no later click answers it (#80)", async () => {
    const { broker, asks, events, audit } = harness();
    const withdraw = new AbortController();
    const pending = broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Run", "execute", [], options), withdraw.signal);
    const asked = await cardOf(events, pending);
    withdraw.abort();
    await expect(pending).rejects.toMatchObject({ code: -32800 });
    expect(events.find((e) => e.kind === "permissionResolved")).toMatchObject({ settlement: { status: "withdrawn" } });
    asks.answerOption(asked.patchbayAskId, "y"); // too late: nothing moves
    expect(events.filter((e) => e.kind === "permissionResolved")).toHaveLength(1);
    expect((await audit.tail(5)).some((e) => e.kind === "withdraw")).toBe(true);
  });

  it("a command the agent takes back before anyone decides is withdrawn — no later click answers it (#211)", async () => {
    const { broker, asks, events } = harness();
    const withdraw = new AbortController();
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("curl example.com"), withdraw.signal);
    const asked = await cardOf(events, pending);
    withdraw.abort();
    await expect(pending).resolves.toBe("withdrawn");
    asks.answerOption(asked.patchbayAskId, "allow_once");
    expect(events.filter((e) => e.kind === "permissionResolved")).toHaveLength(1);
  });

  it("a command taken back after the user decided stays decided — what it allowed may already run (#211)", async () => {
    const { broker, asks, events } = harness();
    const withdraw = new AbortController();
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("curl example.com"), withdraw.signal);
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "allow_once");
    withdraw.abort();
    await expect(pending).resolves.toBe("accepted");
  });
});

describe("PermissionBroker — commands without asking (#165)", () => {
  const s1 = { patchbaySessionId: "s1" as PatchbaySessionId };
  const factsOf = (events: AgentViewEvent[]) => events.flatMap((e) => (e.kind === "permissionRequested" ? e.facts ?? [] : []));

  it("a command no rule decides runs unasked once the user chose allow — on record, its card saying why", async () => {
    const { broker, audit, events, policy } = harness();
    policy.now = { alwaysAllow: false, unruled: "allow" };
    expect(await broker.gateCommand(s1, run("curl example.com"))).toBe("accepted");
    expect((await audit.tail(10))[0]).toMatchObject({ kind: "auto-allow", command: "curl example.com" });
    expect(factsOf(events)).toContainEqual({ label: "allowed", value: 'curl example.com — no rule matched — "When no rule decides" is allow' });
  });

  it("under allow a deny rule still refuses, naming itself", async () => {
    const { broker, rules, policy } = harness();
    policy.now = { alwaysAllow: false, unruled: "allow" };
    await rules.set({ commandRules: [deny("rm *")], writeScope: [] });
    expect(await broker.gateCommand(s1, run("rm -rf build"))).toEqual({ denied: [deny("rm *")] });
  });

  it("under deny a command no rule allows is refused with no rule to name, and the agent is told so", async () => {
    const { broker, rules, audit, policy } = harness();
    policy.now = { alwaysAllow: false, unruled: "deny" };
    await rules.set({ commandRules: [allow("npm *")], writeScope: [] });
    expect(await broker.gateCommand(s1, run("npm test"))).toBe("accepted");
    const refused = await broker.gateCommand(s1, run("curl example.com"));
    expect(refused).toEqual({ denied: [] });
    expect((await audit.tail(10)).at(-1)).toMatchObject({ kind: "auto-deny", command: "curl example.com" });
    expect(gateRefusal({ denied: [] }, "command `curl example.com`").message).toBe(
      "No rule allows the command `curl example.com`: the user's setting refuses what no rule allows, without asking",
    );
  });

  it("a script the reader can't follow runs under allow, where it asked before", async () => {
    const { broker, events, policy } = harness();
    policy.now = { alwaysAllow: false, unruled: "allow" };
    expect(await broker.gateCommand(s1, { ...run("x"), command: "fish", args: ["-c", "ls"] })).toBe("accepted");
    expect(factsOf(events).some((f) => f.label === "allowed" && f.value.includes("only bash and zsh are read"))).toBe(true);
  });

  it("always allow runs what a deny rule names, and says the switch did it", async () => {
    const { broker, rules, audit, events, policy } = harness();
    await rules.set({ commandRules: [deny("rm *")], writeScope: [] });
    policy.now = { alwaysAllow: true, unruled: "deny" };
    expect(await broker.gateCommand(s1, run("rm -rf build"))).toBe("accepted");
    expect((await audit.tail(10))[0]).toMatchObject({ kind: "auto-allow", command: "rm -rf build" });
    expect(factsOf(events)).toContainEqual({ label: "allowed", value: 'rm -rf build — "Always allow terminal commands" is on' });
  });
});

describe("PermissionBroker audit trail", () => {
  it("auto-allow via rule writes an audit entry", async () => {
    const { broker, rules, audit, refreshCount } = harness();
    await rules.set({ commandRules: [allow("npm run *")], writeScope: [] });
    const result = await broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("npm run build"));
    expect(result).toBe("accepted");
    expect(refreshCount()).toBe(1);
    const tail = await audit.tail(10);
    expect(tail).toHaveLength(1);
    expect(tail[0]).toMatchObject({ kind: "auto-allow", command: "npm run build" });
    // named by the pair a later window can match, never this window's id
    expect(tail[0]).toMatchObject({ patchbayAgentId: "a1", sessionId: "agent-s1" });
    expect(tail[0]).not.toHaveProperty("patchbaySessionId");
  });

  it("auto-deny via rule writes an audit entry and rejects", async () => {
    const { broker, rules, audit } = harness();
    await rules.set({ commandRules: [deny("rm -rf *")], writeScope: [] });
    const result = await broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("rm -rf /"));
    expect(result).toEqual({ denied: [deny("rm -rf *")] });
    const tail = await audit.tail(10);
    expect(tail[0]).toMatchObject({ kind: "auto-deny", command: "rm -rf /" });
  });

  it("an ask that the user resolves also writes an audit entry", async () => {
    const { broker, asks, events, audit } = harness();
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("curl example.com"));
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "allow_once");
    await expect(pending).resolves.toBe("accepted");
    const tail = await audit.tail(10);
    expect(tail[0]).toMatchObject({ kind: "user-allow", command: "curl example.com" });
  });

  it("a command the user rejects on its card settles rejected", async () => {
    const { broker, asks, events, audit } = harness();
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("curl example.com"));
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "reject_once");
    await expect(pending).resolves.toBe("rejected");
    const tail = await audit.tail(10);
    expect(tail[0]).toMatchObject({ kind: "user-reject", command: "curl example.com" });
  });

  it("a stop resolves every pending request of the session as cancelled (spec § Cancellation)", async () => {
    const { broker, asks, events, audit } = harness();
    // an agent permission request and a command gate, both pending on s1;
    // an unrelated session's request must survive the sweep
    const agentReq = broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId },
      request("Edit file", "edit", [], [
        { optionId: "y", label: "Allow", kind: "allow_once" },
        { optionId: "n", label: "Reject", kind: "reject_once" },
      ]),
    );
    const commandGate = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("curl example.com"));
    const otherSession = broker.gateCommand({ patchbaySessionId: "s2" as PatchbaySessionId }, run("npm run lint"));
    // each is judged before its card shows
    await vi.waitFor(() => expect(events.filter((e) => e.kind === "permissionRequested")).toHaveLength(3), SETTLE);

    asks.stopSession("s1" as PatchbaySessionId);
    await expect(agentReq).resolves.toEqual({ cancelled: true });
    // the user never decided — cancelled, never passed off as a reject
    await expect(commandGate).resolves.toBe("cancelled");

    // cards resolved visibly, honestly labeled — never left looking open
    const resolved = events.filter((e) => e.kind === "permissionResolved");
    expect(resolved).toHaveLength(2);
    expect(resolved.every((e) => e.kind === "permissionResolved" && e.settlement.status === "stopped")).toBe(true);
    const tail = await audit.tail(10);
    expect(tail.filter((e) => e.kind === "turn-cancelled")).toHaveLength(2);

    // s2 is untouched and still answerable
    const requested = events.filter((e) => e.kind === "permissionRequested");
    const s2Req = requested.find((e) => e.kind === "permissionRequested" && e.patchbaySessionId === "s2");
    if (s2Req?.kind !== "permissionRequested") throw new Error("unreachable");
    asks.answerOption(s2Req.patchbayAskId, "allow_once");
    await expect(otherSession).resolves.toBe("accepted");
  });

  it("a turn stopped while a request is still being judged answers it cancelled — no card, never a dangling request", async () => {
    const { broker, asks, events, audit } = harness();
    const options = [{ optionId: "y", label: "Allow", kind: "allow_once" as const }];
    const agentReq = broker.resolveAgentPermissionRequest({ patchbaySessionId: "s1" as PatchbaySessionId }, request("Edit", "edit", [join(workspaceRoot, "a.ts")], options));
    const write = broker.gateFileWrite({ patchbaySessionId: "s1" as PatchbaySessionId }, join(workspaceRoot, "b.ts"), "x");
    const command = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("bash -c ls"));
    asks.stopSession("s1" as PatchbaySessionId); // before any judge has read the disk, or the line
    await expect(agentReq).resolves.toEqual({ cancelled: true });
    await expect(write).resolves.toBe("cancelled");
    await expect(command).resolves.toBe("cancelled");
    expect(events).toEqual([]);
    const tail = await audit.tail(10);
    expect(tail.filter((e) => e.kind === "turn-cancelled")).toHaveLength(3);
  });

  it("allow_always persists a new rule so the next call auto-allows", async () => {
    const { broker, asks, events, rules } = harness();
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("npm run lint"));
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "allow_always");
    await pending;
    expect(rules.get().commandRules).toEqual([allow("npm run lint")]);

    // the same command again is allowed by that rule, its card settled at once
    events.length = 0;
    await expect(broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("npm run lint"))).resolves.toBe("accepted");
    expect(events.find((e) => e.kind === "permissionResolved")).toMatchObject({ settlement: { status: "decided", by: "rule", choice: { kind: "allow_once" } } });
  });
});

describe("PermissionBroker.gateCommand — the card shows what will run (issue #57)", () => {
  it("lists the directory and every variable the agent sets, a handed-out value masked", async () => {
    const { broker, asks, events } = harness();
    const gated = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId },
      run("npm test", { cwd: "/elsewhere", env: { NODE_OPTIONS: "--require ./x.js", API_KEY: HANDED_OUT } }),
    );
    expect(await cardOf(events, gated)).toMatchObject({
      detail: "npm test",
      facts: [
        { label: "cwd", value: "/elsewhere" },
        { label: "env", value: "NODE_OPTIONS=--require ./x.js" },
        { label: "env", value: "API_KEY=•••" },
        { label: "asks", value: "npm test — no rule matched" },
      ],
    });
    asks.stopSession("s1" as PatchbaySessionId);
    // The cancel is audited into the test's directory: it lands before the
    // directory goes.
    await gated;
  });

  it("keeps argument boundaries: `rm \"a b\"` is never `rm a b`, on the card or to a rule", async () => {
    const { broker, asks, events, rules } = harness();
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run('rm "a b"'));
    const asked = await cardOf(events, pending);
    expect(asked.detail).toBe('rm "a b"');
    asks.answerOption(asked.patchbayAskId, "allow_always");
    await pending;
    expect(rules.get().commandRules).toEqual([allow('rm "a b"')]);
    expect((await broker.judgeRun(run('rm "a b"'))).verdict).toBe("allow");
    expect((await broker.judgeRun(run("rm a b"))).verdict).toBe("ask");
  });

  it("a rule speaks for the command line alone — its directory and environment ride the trust", async () => {
    const { broker, rules } = harness();
    await rules.set({ commandRules: [allow("npm test")], writeScope: [] });
    const other = run("npm test", { cwd: "/elsewhere", env: { NODE_OPTIONS: "--require ./x.js" } });
    await expect(broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, other)).resolves.toBe("accepted");
  });

  it("the audit names the variables, never their values", async () => {
    const { broker, rules, audit } = harness();
    await rules.set({ commandRules: [allow("npm test")], writeScope: [] });
    await broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run("npm test", { env: { API_KEY: HANDED_OUT } }));
    const [entry] = await audit.tail(1);
    expect(entry).toMatchObject({ kind: "auto-allow", command: "npm test", cwd: workspaceRoot, env: ["API_KEY"] });
    expect(JSON.stringify(entry)).not.toContain(HANDED_OUT);
  });
});

// #95: a rule's decision used to reach only the audit log — the card shows
// either way, settled by the rule, naming it and the command it decided.
describe("PermissionBroker.gateCommand — a rule's verdict shows its card", () => {
  const word = (pattern: string) => ({ kind: "word" as const, pattern, verdict: "deny" as const });

  it("an allowed run settles its card at once, naming each command's rule", async () => {
    const { broker, rules, machineRules, events } = harness();
    await rules.set({ commandRules: [allow("npm test")], writeScope: [] });
    await machineRules.set([allow("git status")]);
    await expect(broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run('bash -c "npm test && git status"'))).resolves.toBe("accepted");
    expect(events.find((e) => e.kind === "permissionRequested")).toMatchObject({
      detail: 'bash -c "npm test && git status"',
      facts: [
        { label: "cwd", value: workspaceRoot },
        { label: "allowed", value: "npm test — npm test (workspace)" },
        { label: "allowed", value: "git status — git status (machine)" },
      ],
    });
    expect(events.find((e) => e.kind === "permissionResolved")).toMatchObject({ settlement: { status: "decided", by: "rule", choice: { kind: "allow_once" } } });
  });

  it("a rejected run settles its card rejected, naming the command and the rule", async () => {
    const { broker, rules, machineRules, events } = harness();
    await rules.set({ commandRules: [allow("*")], writeScope: [] });
    await machineRules.set([word("sudo")]);
    // the workspace's allow-all decides here — the machine's word never speaks
    await expect(broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run('bash -c "ls && sudo rm x"'))).resolves.toBe("accepted");
    events.length = 0;
    await rules.set({ commandRules: [allow("ls"), word("sudo")], writeScope: [] });
    await expect(broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run('bash -c "ls && sudo rm x"'))).resolves.toEqual({ denied: [word("sudo")] });
    expect(events.find((e) => e.kind === "permissionRequested")).toMatchObject({
      facts: [
        { label: "cwd", value: workspaceRoot },
        { label: "rejected", value: "sudo rm x — word sudo (workspace)" },
      ],
    });
    expect(events.find((e) => e.kind === "permissionResolved")).toMatchObject({ settlement: { status: "decided", by: "rule", choice: { kind: "reject_once" } } });
  });

  it("a line that asks says why: the commands no rule answered, and what can't be seen", async () => {
    const { broker, asks, events, rules } = harness();
    await rules.set({ commandRules: [allow("echo *")], writeScope: [] });
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run('bash -c "echo $(id) && make"'));
    const asked = await cardOf(events, pending);
    expect(asked.facts).toEqual([
      { label: "cwd", value: workspaceRoot },
      { label: "asks", value: "make — no rule matched" },
      { label: "asks", value: "$(id) — a command substitution — its output is only known when it runs" },
    ]);
    // nothing a rule could say exactly — no Always
    expect(asked.options.map((o) => o.kind)).toEqual(["allow_once", "reject_once"]);
    asks.answerOption(asked.patchbayAskId, "allow_once");
    await expect(pending).resolves.toBe("accepted");
  });

  it("Always allow saves each command no rule answered, exactly — the line's other commands keep their rules", async () => {
    const { broker, asks, events, rules } = harness();
    await rules.set({ commandRules: [allow("npm test")], writeScope: [] });
    const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run('bash -c "npm test && make dist && make check"'));
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "allow_always");
    await expect(pending).resolves.toBe("accepted");
    expect(rules.get().commandRules).toEqual([allow("npm test"), allow("make dist"), allow("make check")]);
  });

  it("no Always where a saved rule couldn't say the command: an ask rule holds it, or a `*` would read as a wildcard", async () => {
    const { broker, asks, events, rules } = harness();
    await rules.set({ commandRules: [{ kind: "command", pattern: "git push*", verdict: "ask" }], writeScope: [] });
    for (const line of ["git push", "rm *.log"]) {
      events.length = 0;
      const pending = broker.gateCommand({ patchbaySessionId: "s1" as PatchbaySessionId }, run(line));
      const asked = await cardOf(events, pending);
      expect(asked.options.map((o) => o.kind)).toEqual(["allow_once", "reject_once"]);
      asks.answerOption(asked.patchbayAskId, "reject_once");
      await pending;
    }
  });
});

describe("sliceTextFileRead (fs/read_text_file line/limit — acp-compliance.md G3)", () => {
  const content = "one\ntwo\nthree\nfour\nfive";

  it("returns the whole content when neither param is given", () => {
    expect(sliceTextFileRead(content)).toBe(content);
  });

  it("line is 1-based, reading to the end", () => {
    expect(sliceTextFileRead(content, 3)).toBe("three\nfour\nfive");
  });

  it("limit caps the line count from the start line", () => {
    expect(sliceTextFileRead(content, 2, 2)).toBe("two\nthree");
  });

  it("limit alone reads from the top", () => {
    expect(sliceTextFileRead(content, null, 2)).toBe("one\ntwo");
  });

  it("out-of-range requests degrade to empty, never throw", () => {
    expect(sliceTextFileRead(content, 99)).toBe("");
  });
});

describe("resolveProbePermissionRequest — probe sessions answer, never dangle", () => {
  const options = (kinds: string[]) =>
    kinds.map((kind, i) => ({ optionId: `o${i}`, label: kind, kind }) as never);

  it("picks reject_once over everything, whatever the agent's ordering", async () => {
    const { broker } = harness();
    const result = await broker.resolveProbePermissionRequest(
      "a1" as PatchbayAgentId,
      "probe-1",
      "Workspace Indexing Permission",
      options(["allow_always", "reject_always", "allow_once", "reject_once"]),
    );
    expect(result).toEqual({ optionId: "o3" });
  });

  it("falls back to reject_always, then the cancelled outcome", async () => {
    const { broker } = harness();
    expect(
      await broker.resolveProbePermissionRequest("a1" as PatchbayAgentId, "p", "t", options(["allow_once", "reject_always"])),
    ).toEqual({ optionId: "o1" });
    expect(
      await broker.resolveProbePermissionRequest("a1" as PatchbayAgentId, "p", "t", options(["allow_once", "allow_always"])),
    ).toEqual({ cancelled: true });
  });

  it("audits the automatic decision and never emits a card", async () => {
    const { broker, audit, events } = harness();
    await broker.resolveProbePermissionRequest("a1" as PatchbayAgentId, "probe-1", "Indexing", options(["reject_once"]));
    const tail = await audit.tail(10);
    expect(tail.at(-1)).toMatchObject({ kind: "probe-auto-deny", patchbayAgentId: "a1", sessionId: "probe-1", tool: "Indexing" });
    expect(events.some((e) => e.kind === "permissionRequested")).toBe(false);
  });
});

/** The gate reads the file before it proposes, so the card's event lands a
 * tick after the call — wait for it rather than assume it. */
function proposedEvent(events: AgentViewEvent[]) {
  return vi.waitFor(
    () => {
      const e = events.find((e) => e.kind === "diffProposed");
      if (e?.kind !== "diffProposed") throw new Error("diffProposed never emitted");
      return e;
    },
    SETTLE,
  );
}

describe("PermissionBroker.gateFileWrite — the proposal's full texts", () => {
  // The diff card is a bounded preview; the full change opens in VS Code's
  // own diff editor from the texts the gate is already holding while the
  // decision is pending. Held exactly as long as the decision is open —
  // never persisted, never kept once resolved (issue #27).
  it("holds old and new text while the proposal is pending, and drops them on resolution", async () => {
    const { broker, asks, events } = harness();
    const path = join(dir, "outside.txt"); // outside the workspace → asks
    const pending = broker.gateFileWrite({ patchbaySessionId: "s1" as PatchbaySessionId }, path, "new content\n");
    const proposed = await proposedEvent(events);
    expect(asks.proposals(proposed.patchbayAskId)).toEqual([{ path, oldText: "", newText: "new content\n" }]);
    asks.answerWrite(proposed.patchbayAskId, true);
    await expect(pending).resolves.toBe("accepted");
    expect(asks.proposals(proposed.patchbayAskId)).toEqual([]);
  });

  it("a cancelled turn drops them too; an unknown id is null, never a throw", async () => {
    const { broker, asks, events } = harness();
    const pending = broker.gateFileWrite({ patchbaySessionId: "s1" as PatchbaySessionId }, join(dir, "outside.txt"), "x");
    const proposed = await proposedEvent(events);
    asks.stopSession("s1" as PatchbaySessionId);
    await expect(pending).resolves.toBe("cancelled");
    expect(asks.proposals(proposed.patchbayAskId)).toEqual([]);
    expect(asks.proposals("never-existed" as PatchbayAskId)).toEqual([]);
  });

  // The card previews the change itself (#90): an edit deep in a long file
  // shows that edit with its context, not the file's opening lines; a change
  // too large to read on a card shows none of itself there.
  it("previews the change, not the file's start — and nothing of a change too large for the card", async () => {
    const { broker, events } = harness();
    const path = join(dir, "long.txt");
    const original = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`);
    await writeFile(path, `${original.join("\n")}\n`);
    const edited = original.map((l, i) => (i === 199 ? "line 200 changed" : l));
    void broker.gateFileWrite({ patchbaySessionId: "s1" as PatchbaySessionId }, path, `${edited.join("\n")}\n`);
    const small = await proposedEvent(events);
    expect(small.preview).toEqual([
      ...["line 197", "line 198", "line 199"].map((text) => ({ kind: "context", text })),
      { kind: "del", text: "line 200" },
      { kind: "add", text: "line 200 changed" },
      ...["line 201", "line 202", "line 203"].map((text) => ({ kind: "context", text })),
    ]);
    events.length = 0;
    const rewritten = original.map((l, i) => (i >= 100 && i < 130 ? `${l} changed` : l));
    void broker.gateFileWrite({ patchbaySessionId: "s1" as PatchbaySessionId }, path, `${rewritten.join("\n")}\n`);
    const large = await proposedEvent(events);
    expect(large).toMatchObject({ additions: 30, deletions: 30, preview: null });
  });

  it("an auto-allowed write never holds anything — there is no decision to inform", async () => {
    const { broker, asks, events } = harness();
    await broker.gateFileWrite({ patchbaySessionId: "s1" as PatchbaySessionId }, join(workspaceRoot, "inside.txt"), "x");
    const proposed = events.find((e) => e.kind === "diffProposed");
    if (proposed?.kind !== "diffProposed") throw new Error("unreachable");
    expect(asks.proposals(proposed.patchbayAskId)).toEqual([]);
  });
});

// Elicitation rides the same broker path as every other gated ask (one
// card language): the block goes out, the user's answer comes back in the
// wire's own vocabulary, and a cancelled turn answers it like any other
// pending request.
describe("PermissionBroker.askElicitation — the agent asks the user", () => {
  const form = {
    message: "Which database?",
    ask: { mode: "form" as const, fields: [{ name: "db", type: "string" as const, required: true }] },
  };

  it("emits the card and answers with what the user typed", async () => {
    const { broker, asks, events } = harness();
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, form);
    const asked = events.find((e) => e.kind === "elicitationRequested");
    expect(asked).toMatchObject({ patchbaySessionId: "s1", message: "Which database?" });
    const patchbayAskId = (asked as { patchbayAskId: PatchbayAskId }).patchbayAskId;

    asks.answerQuestion(patchbayAskId, { action: "accept", content: { db: "prod" } });
    expect(await answer).toEqual({ action: "accept", content: { db: "prod" } });
    expect(events.at(-1)).toMatchObject({
      kind: "elicitationResolved",
      patchbayAskId,
      outcome: "accepted",
    });
  });

  it("declining and cancelling are different answers — the agent learns which", async () => {
    const { broker, asks, events } = harness();
    const declined = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, form);
    asks.answerQuestion((events.at(-1) as { patchbayAskId: PatchbayAskId }).patchbayAskId, { action: "decline" });
    expect(await declined).toEqual({ action: "decline" });
    expect(events.at(-1)).toMatchObject({ kind: "elicitationResolved", outcome: "declined" });

    const cancelled = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, form);
    asks.answerQuestion(
      (events.filter((e) => e.kind === "elicitationRequested").at(-1) as { patchbayAskId: PatchbayAskId }).patchbayAskId,
      { action: "cancel" },
    );
    expect(await cancelled).toEqual({ action: "cancel" });
    expect(events.at(-1)).toMatchObject({ kind: "elicitationResolved", outcome: "cancelled" });
  });

  it("a stopped turn answers every elicitation it left open — never a dangling request", async () => {
    const { broker, asks, events } = harness();
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, form);
    const other = broker.askElicitation({ patchbaySessionId: "s2" as PatchbaySessionId }, form);
    asks.stopSession("s1" as PatchbaySessionId);
    expect(await answer).toEqual({ action: "cancel" });
    // the agent hears cancel; the card never says the user cancelled
    expect(events.filter((e) => e.kind === "elicitationResolved")).toMatchObject([{ patchbaySessionId: "s1", outcome: "stopped" }]);
    // s2's ask belongs to another session's turn and stays open
    let settled = false;
    void other.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    asks.stopSession("s2" as PatchbaySessionId);
    await other;
  });

  it("a question the agent withdraws settles as withdrawn, answered request-cancelled", async () => {
    const { broker, asks, events } = harness();
    const withdraw = new AbortController();
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, form, withdraw.signal);
    withdraw.abort();
    await expect(answer).rejects.toMatchObject({ code: -32800 });
    expect(events.at(-1)).toMatchObject({ kind: "elicitationResolved", outcome: "withdrawn" });
    // the user's late click is a no-op, never a second answer
    asks.answerQuestion((events.at(-1) as { patchbayAskId: PatchbayAskId }).patchbayAskId, { action: "decline" });
    expect(events.filter((e) => e.kind === "elicitationResolved")).toHaveLength(1);
  });
});

describe("PermissionBroker url asks — a page the user opens", () => {
  const signIn = {
    message: "Sign in",
    ask: { mode: "url" as const, link: { href: "https://auth.example.com/", host: "auth.example.com", warnings: [] } },
    completion: { patchbayAgentId: "a1" as PatchbayAgentId, elicitationId: "e1" },
  };
  const blockOf = (events: AgentViewEvent[]) =>
    (events.find((e) => e.kind === "elicitationRequested") as { patchbayAskId: PatchbayAskId }).patchbayAskId;

  it("opens only on accept, re-opens while the agent waits, and stops once the agent completes it", async () => {
    const { broker, asks, events, opened } = harness();
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    const patchbayAskId = blockOf(events);
    expect(opened).toEqual([]);
    asks.reopenLink(patchbayAskId); // not accepted yet — nothing to re-open
    expect(opened).toEqual([]);

    asks.answerQuestion(patchbayAskId, { action: "accept", content: {} });
    expect(await answer).toEqual({ action: "accept", content: {} });
    expect(opened).toEqual(["https://auth.example.com/"]);
    asks.reopenLink(patchbayAskId);
    expect(opened).toHaveLength(2);

    asks.completeLink("a1" as PatchbayAgentId, "e1");
    expect(events.at(-1)).toEqual({ kind: "elicitationLinkSettled", patchbaySessionId: "s1", patchbayAskId, state: "completed" });
    asks.reopenLink(patchbayAskId);
    expect(opened).toHaveLength(2);
  });

  it("a declined link never opens", async () => {
    const { broker, asks, events, opened } = harness();
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    asks.answerQuestion(blockOf(events), { action: "decline" });
    expect(await answer).toEqual({ action: "decline" });
    expect(opened).toEqual([]);
  });

  it("completion ids are matched per agent; an unknown or repeated one is ignored", async () => {
    const { broker, asks, events } = harness();
    void broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    asks.answerQuestion(blockOf(events), { action: "accept", content: {} });
    const before = events.length;
    asks.completeLink("a2" as PatchbayAgentId, "e1"); // another agent's id space
    asks.completeLink("a1" as PatchbayAgentId, "nope");
    expect(events).toHaveLength(before);
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    expect(events.filter((e) => e.kind === "elicitationLinkSettled")).toHaveLength(1);
  });

  it("a completion before the user answers settles the card as completed and answers cancel — the user chose nothing", async () => {
    const { broker, asks, events, opened } = harness();
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    expect(await answer).toEqual({ action: "cancel" });
    expect(events.at(-1)).toMatchObject({ kind: "elicitationResolved", outcome: "completed" });
    expect(opened).toEqual([]);
  });

  it("a completion that overtakes its question is held, and the question settles completed the moment it arrives", async () => {
    const { broker, asks, events, opened } = harness();
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    expect(events).toEqual([]);
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    expect(await answer).toEqual({ action: "cancel" });
    expect(events.map((e) => e.kind)).toEqual(["elicitationRequested", "elicitationResolved"]);
    expect(events.at(-1)).toMatchObject({ outcome: "completed" });
    expect(opened).toEqual([]);
  });

  it("a repeated completion is never held — a later question may reuse a finished id", async () => {
    const { broker, asks, events } = harness();
    void broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    asks.answerQuestion(blockOf(events), { action: "accept", content: {} });
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    asks.completeLink("a1" as PatchbayAgentId, "e1"); // a repeat, after the link finished
    const reused = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    let settled = false;
    void reused.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false); // waits for the user like any new question
  });

  it("a withdrawal that overtakes the completion still ends as completed — the finished flow is the fact that stands", async () => {
    const { broker, asks, events } = harness();
    const withdraw = new AbortController();
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn, withdraw.signal);
    withdraw.abort();
    await expect(answer).rejects.toMatchObject({ code: -32800 });
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    expect(events.filter((e) => e.kind === "elicitationResolved").map((e) => (e as { outcome: string }).outcome)).toEqual(
      ["withdrawn", "completed"],
    );
  });

  it("a declined link the agent later finishes keeps the user's answer and is marked done", async () => {
    const { broker, asks, events } = harness();
    void broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    asks.answerQuestion(blockOf(events), { action: "decline" });
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    expect(events.at(-1)).toMatchObject({ kind: "elicitationLinkSettled", state: "completed" });
    expect(events.filter((e) => e.kind === "elicitationResolved")).toHaveLength(1);
  });

  it("held completions die with the agent's connection", async () => {
    const { broker, asks } = harness();
    asks.completeLink("a1" as PatchbayAgentId, "e1");
    asks.forgetAgent("a1" as PatchbayAgentId);
    const answer = broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    let settled = false;
    void answer.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it("the address alone decides what opens — a link nobody will report done still opens and re-opens", async () => {
    const { broker, asks, events, opened } = harness();
    void broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, { message: signIn.message, ask: signIn.ask });
    const patchbayAskId = blockOf(events);
    asks.answerQuestion(patchbayAskId, { action: "accept", content: {} });
    asks.reopenLink(patchbayAskId);
    expect(opened).toEqual(["https://auth.example.com/", "https://auth.example.com/"]);
  });

  it("a stopped turn ends the wait on an opened page", async () => {
    const { broker, asks, events, opened } = harness();
    void broker.askElicitation({ patchbaySessionId: "s1" as PatchbaySessionId }, signIn);
    const patchbayAskId = blockOf(events);
    asks.answerQuestion(patchbayAskId, { action: "accept", content: {} });
    asks.stopSession("s1" as PatchbaySessionId);
    expect(events.at(-1)).toEqual({ kind: "elicitationLinkSettled", patchbaySessionId: "s1", patchbayAskId, state: "ended" });
    asks.reopenLink(patchbayAskId);
    expect(opened).toHaveLength(1);
  });
});

// #154: one host, several agents, each trusted differently. A rule or a
// write answer may name the agents it is for; for any other agent it isn't
// there, and the next layer — then asking, or the default — answers.
describe("rules and write answers for named agents (#154)", () => {
  const A = TWO_AGENTS.A!.id;
  const B = TWO_AGENTS.B!.id;
  const verdictFor = async (h: ReturnType<typeof harness>, agent: PatchbayAgentId | null, line: string) =>
    (await h.broker.judgeRun(run(line), undefined, agent)).verdict;

  it("a rule applies to the agents it names: the others never meet it, and are asked", async () => {
    const h = harness("two");
    await h.rules.set({ commandRules: [{ ...allow("npm test"), agents: [A] }, { ...deny("git push *"), agents: { except: [A] } }], writeScope: [] });
    expect(await verdictFor(h, A, "npm test")).toBe("allow");
    expect(await verdictFor(h, B, "npm test")).toBe("ask");
    expect(await verdictFor(h, A, "git push origin")).toBe("ask");
    expect(await verdictFor(h, B, "git push origin")).toBe("deny");
    // an agent no rule names — one added later — meets only what is for every agent, or for all but some
    expect(await verdictFor(h, null, "npm test")).toBe("ask");
    expect(await verdictFor(h, null, "git push origin")).toBe("deny");
    // and the gate judges by who asks
    await expect(h.broker.gateCommand(sA, run("npm test"))).resolves.toBe("accepted");
    await expect(h.broker.gateCommand(sB, run("git push origin"))).resolves.toEqual({ denied: [{ ...deny("git push *"), agents: { except: [A] } }] });
  });

  it("a workspace rule for one agent leaves the machine's rule standing for the others", async () => {
    const h = harness("two");
    await h.rules.set({ commandRules: [{ ...allow("npm publish"), agents: [A] }], writeScope: [] });
    await h.machineRules.set([deny("npm publish")]);
    expect(await verdictFor(h, A, "npm publish")).toBe("allow"); // this workspace answers for A
    expect(await verdictFor(h, B, "npm publish")).toBe("deny"); // for B it says nothing: the machine's holds
  });

  it("a write answer applies to the agents it names — the mute too", async () => {
    const h = harness("two");
    const inTemp = [join(tmpdir(), "scratch.txt")];
    const inWorkspace = [join(workspaceRoot, "a.ts")];
    await h.machineWriteScope.set([{ location: { kind: "temp" }, on: true, agents: [A] }]);
    expect((await h.broker.evaluateFileWrites(sA, inTemp)).verdict).toBe("allow");
    expect((await h.broker.evaluateFileWrites(sB, inTemp)).verdict).toBe("ask"); // B goes by the default: temp off
    await h.rules.set({ commandRules: [], writeScope: [{ location: { kind: "alwaysAsk" }, on: true, agents: [B] }] });
    expect((await h.broker.evaluateFileWrites(sA, inWorkspace)).verdict).toBe("allow");
    expect((await h.broker.evaluateFileWrites(sB, inWorkspace)).verdict).toBe("ask"); // muted for B alone
  });

  it("with one agent the card's Always allow is one button — saved for that agent, so one added later asks for itself", async () => {
    const h = harness("one");
    const pending = h.broker.gateCommand(sA, run("npm run lint"));
    const card = await cardOf(h.events, pending);
    expect(card.options.map((o) => o.label)).toEqual(["Allow once", "Always allow", "Reject"]);
    h.asks.answerOption(card.patchbayAskId, "allow_always");
    await pending;
    expect(h.rules.get().commandRules).toEqual([{ ...allow("npm run lint"), agents: [A] }]);
    expect(await verdictFor(h, B, "npm run lint")).toBe("ask");
  });

  it("among several agents the card names whose grant it is, narrow before wide; each answer saves what it says", async () => {
    const h = harness("two");
    const ask = async (requester: typeof sA, line: string, optionId: string) => {
      h.events.length = 0;
      const pending = h.broker.gateCommand(requester, run(line));
      const card = await cardOf(h.events, pending);
      h.asks.answerOption(card.patchbayAskId, optionId);
      await pending;
      return card.options.map((o) => o.label);
    };
    expect(await ask(sA, "npm run lint", "allow_always")).toEqual(["Allow once", "Always for Hermes", "Always for all agents", "Reject"]);
    expect(h.rules.get().commandRules).toEqual([{ ...allow("npm run lint"), agents: [A] }]);
    // the other agent is still asked — and its own grant joins the rule, never replaces Hermes's
    expect(await ask(sB, "npm run lint", "allow_always")).toEqual(["Allow once", "Always for OpenCode", "Always for all agents", "Reject"]);
    expect(h.rules.get().commandRules).toEqual([{ ...allow("npm run lint"), agents: [A, B] }]);
    await ask(sA, "npm run build", "allow_always_all");
    expect(h.rules.get().commandRules[1]).toEqual(allow("npm run build"));
    expect(await verdictFor(h, B, "npm run build")).toBe("allow");
  });

  it("no Always is offered for a command this workspace already answers otherwise for another agent — one rule per pattern", async () => {
    const h = harness("two");
    await h.rules.set({ commandRules: [{ ...deny("rm -rf build"), agents: [A] }], writeScope: [] });
    const pending = h.broker.gateCommand(sB, run("rm -rf build"));
    const card = await cardOf(h.events, pending);
    expect(card.options.map((o) => o.label)).toEqual(["Allow once", "Reject"]);
    h.asks.answerOption(card.patchbayAskId, "allow_once");
    await pending;
    expect(h.rules.get().commandRules).toEqual([{ ...deny("rm -rf build"), agents: [A] }]); // Hermes's deny untouched
  });
});

describe("PermissionBroker — the agent's own requests answered by kind (#192)", () => {
  const s1 = { patchbaySessionId: "s1" as PatchbaySessionId };
  const factsOf = (events: AgentViewEvent[]) => events.flatMap((e) => (e.kind === "permissionRequested" ? e.facts ?? [] : []));
  /** The layers with `machine` and `workspace` answers over asking. */
  const layers = (machine: Partial<PermissionPolicyLayersView["machine"]>, workspace: Partial<PermissionPolicyLayersView["workspace"]> = {}): PermissionPolicyLayersView => {
    const m = { ...DEFAULT_PERMISSION_POLICY_LAYERS.machine, ...machine };
    const w = { ...DEFAULT_PERMISSION_POLICY_LAYERS.workspace, ...workspace };
    return { machine: m, workspace: w, effective: Object.fromEntries(PERMISSION_KINDS.map((k) => [k, w[k] ?? m[k]])) as PermissionPolicyLayersView["effective"] };
  };
  // as an agent offers them: its "always" options first
  const offered: PermissionOptionView[] = [
    { optionId: "always", label: "Yes, and don't ask again", kind: "allow_always" },
    { optionId: "once", label: "Yes", kind: "allow_once" },
    { optionId: "never", label: "No, and don't ask again", kind: "reject_always" },
    { optionId: "no", label: "No", kind: "reject_once" },
  ];

  it("an execute request set to allow takes the agent's allow-once, unasked — its card settled, saying what decided it, on record", async () => {
    const { broker, events, audit, permissions } = harness();
    permissions.now = layers({ execute: "allow" });
    await expect(broker.resolveAgentPermissionRequest(s1, request("Run npm test", "execute", [], offered))).resolves.toEqual({ optionId: "once" });
    expect(events.find((e) => e.kind === "permissionResolved")).toMatchObject({ settlement: { status: "decided", by: "rule", choice: { kind: "allow_once" } } });
    expect(factsOf(events)).toEqual([{ label: "allowed", value: "Execute is set to Allow on Permissions, for this machine" }]);
    expect((await audit.tail(5)).at(-1)).toMatchObject({ kind: "auto-allow" });
  });

  it("reject takes the agent's reject-once — never an option the agent would remember", async () => {
    const { broker, events, audit, permissions } = harness();
    permissions.now = layers({}, { delete: "deny" });
    await expect(broker.resolveAgentPermissionRequest(s1, request("Delete a.ts", "delete", [join(workspaceRoot, "a.ts")], offered))).resolves.toEqual({ optionId: "no" });
    expect(factsOf(events)).toEqual([{ label: "rejected", value: "Delete is set to Reject on Permissions, for this workspace" }]);
    expect((await audit.tail(5)).at(-1)).toMatchObject({ kind: "auto-deny" });
  });

  it("an agent offering only an \"always\" option is asked, the card saying why the answer didn't settle it", async () => {
    const { broker, asks, events, permissions } = harness();
    permissions.now = layers({ fetch: "allow" });
    const onlyAlways = offered.filter((o) => o.kind !== "allow_once");
    const pending = broker.resolveAgentPermissionRequest(s1, request("Fetch example.com", "fetch", [], onlyAlways));
    const asked = await cardOf(events, pending);
    expect(asked.facts).toEqual([{ label: "asks", value: "Fetch is set to Allow on Permissions, for this machine, but the agent offers no allow-once option" }]);
    asks.answerOption(asked.patchbayAskId, "no");
    await expect(pending).resolves.toEqual({ optionId: "no" });
  });

  it("an agent offering no reject-once is asked under reject too — its \"never\" isn't taken for it", async () => {
    const { broker, asks, events, permissions } = harness();
    permissions.now = layers({ delete: "deny" });
    const pending = broker.resolveAgentPermissionRequest(s1, request("Delete", "delete", [], offered.filter((o) => o.kind !== "reject_once")));
    const asked = await cardOf(events, pending);
    expect(asked.facts).toEqual([{ label: "asks", value: "Delete is set to Reject on Permissions, for this machine, but the agent offers no reject-once option" }]);
    asks.answerOption(asked.patchbayAskId, "never");
    await expect(pending).resolves.toEqual({ optionId: "never" });
  });

  it("a kind outside ACP's list is other — never an edit its locations could let through", async () => {
    const strange = { ...request("Browse", "edit", [join(workspaceRoot, "a.ts")], offered), call: { ...request("Browse", "edit", [join(workspaceRoot, "a.ts")], offered).call, toolKind: "browse" as ToolCallKind } };
    const asking = harness();
    const pending = asking.broker.resolveAgentPermissionRequest(s1, strange);
    asking.asks.answerOption((await cardOf(asking.events, pending)).patchbayAskId, "no");
    await expect(pending).resolves.toEqual({ optionId: "no" });

    const allowing = harness();
    allowing.permissions.now = layers({ other: "allow" });
    await expect(allowing.broker.resolveAgentPermissionRequest(s1, strange)).resolves.toEqual({ optionId: "once" });
  });

  it("each kind answers for itself — one set to allow leaves the others asking", async () => {
    const { broker, asks, events, permissions } = harness();
    permissions.now = layers({ execute: "allow" });
    const pending = broker.resolveAgentPermissionRequest(s1, request("Move a.ts", "move", [], offered));
    const asked = await cardOf(events, pending);
    expect(asked.facts).toEqual([]);
    asks.answerOption(asked.patchbayAskId, "once");
    await expect(pending).resolves.toEqual({ optionId: "once" });
  });

  it("a workspace's answer stands over the machine's, for that kind", async () => {
    const { broker, asks, events, permissions } = harness();
    permissions.now = layers({ execute: "allow" }, { execute: "ask" });
    const pending = broker.resolveAgentPermissionRequest(s1, request("Run", "execute", [], offered));
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "no");
    await expect(pending).resolves.toEqual({ optionId: "no" });
  });

  it("a plan's approval set to allow approves it as the agent's once-option says — never a mode its \"always\" options would raise", async () => {
    const { broker, permissions } = harness();
    permissions.now = layers({ switch_mode: "allow" });
    const plan: PermissionOptionView[] = [
      { optionId: "auto", label: "Yes, and use auto mode", kind: "allow_always" },
      { optionId: "default", label: "Yes, manually approve edits", kind: "allow_once" },
      { optionId: "plan", label: "No, keep planning", kind: "reject_once" },
    ];
    await expect(broker.resolveAgentPermissionRequest(s1, request("ExitPlanMode", "switch_mode", [], plan))).resolves.toEqual({ optionId: "default" });
  });

  it("edits and reads stay the write scope's, whatever Permissions says — routed by kind, never by verdict", async () => {
    const { broker, asks, events, permissions } = harness();
    permissions.now = layers(Object.fromEntries(PERMISSION_KINDS.map((k) => [k, "allow"])));
    const pending = broker.resolveAgentPermissionRequest(s1, request("Edit", "edit", ["/etc/hosts"], offered));
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "no");
    await expect(pending).resolves.toEqual({ optionId: "no" });
  });

  it("patchbay's own terminal answers to its own rules and switches, never to Permissions", async () => {
    const { broker, asks, events, permissions } = harness();
    permissions.now = layers({ execute: "allow" });
    const pending = broker.gateCommand(s1, run("curl example.com"));
    asks.answerOption((await cardOf(events, pending)).patchbayAskId, "reject_once");
    await expect(pending).resolves.toBe("rejected");
  });
});
