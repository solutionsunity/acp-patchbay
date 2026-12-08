// The Permissions page's answers for an agent's own requests (#192): how a
// layer reads back what was stored, how the layers come out, and the
// warning a change must show before requests are let through unasked.
import { describe, expect, it } from "vitest";
import { MemoryKV } from "../src/orchestrator/stores/kv";
import { MachinePermissionPolicyStore, WorkspacePermissionPolicyStore } from "../src/orchestrator/stores/permission-policy";
import { STORAGE_KEYS } from "../src/orchestrator/stores/storage-keys";
import { DEFAULT_PERMISSION_POLICY_LAYERS, effectivePermissionPolicy, type PermissionPolicyLayersView } from "../src/shared/protocol";
import { LAYER_REACH } from "../src/webview/settings/command-policy-view";
import { answerWarning } from "../src/webview/settings/permissions-view";

describe("permission policy stores — each kind read on its own", () => {
  it("a kind stored with a value this version doesn't take, or not stored, reads as the default — the rest as stored", async () => {
    const kv = new MemoryKV();
    await kv.update(STORAGE_KEYS.machinePermissionPolicy, { execute: "allow", delete: "sometimes", fetch: "deny" });
    expect(new MachinePermissionPolicyStore(kv).get()).toEqual({ ...DEFAULT_PERMISSION_POLICY_LAYERS.machine, execute: "allow", fetch: "deny" });
    await kv.update(STORAGE_KEYS.permissionPolicy, { move: "deny", other: 3 });
    expect(new WorkspacePermissionPolicyStore(kv).get()).toEqual({ ...DEFAULT_PERMISSION_POLICY_LAYERS.workspace, move: "deny" });
  });

  it("nothing stored, or not a record, is every kind asking — a workspace following the machine", async () => {
    const kv = new MemoryKV();
    expect(new MachinePermissionPolicyStore(kv).get()).toEqual(DEFAULT_PERMISSION_POLICY_LAYERS.machine);
    await kv.update(STORAGE_KEYS.permissionPolicy, "allow");
    expect(new WorkspacePermissionPolicyStore(kv).get()).toEqual(DEFAULT_PERMISSION_POLICY_LAYERS.workspace);
  });

  it("a workspace's answer stands over the machine's, kind by kind", () => {
    const machine = { ...DEFAULT_PERMISSION_POLICY_LAYERS.machine, execute: "allow" as const, fetch: "allow" as const };
    const workspace = { ...DEFAULT_PERMISSION_POLICY_LAYERS.workspace, execute: "ask" as const };
    expect(effectivePermissionPolicy(machine, workspace)).toMatchObject({ execute: "ask", fetch: "allow", delete: "ask" });
  });
});

describe("answerWarning — said before requests are let through unasked, and only then", () => {
  const asking = DEFAULT_PERMISSION_POLICY_LAYERS;

  it("allowing a kind warns, naming where it reaches", () => {
    for (const layer of ["workspace", "machine"] as const) {
      const warning = answerWarning("execute", "allow", layer, asking);
      expect(warning?.title).toBe("Allow Execute requests without asking?");
      expect(warning?.body).toContain(`in ${LAYER_REACH[layer]}`);
    }
  });

  it("other says it can be anything", () => {
    expect(answerWarning("other", "allow", "machine", asking)?.body).toContain("it can be anything");
    expect(answerWarning("execute", "allow", "machine", asking)?.body).not.toContain("it can be anything");
  });

  it("asking, rejecting, or handing back to a machine that asks warns of nothing", () => {
    expect(answerWarning("execute", "ask", "machine", asking)).toBeNull();
    expect(answerWarning("execute", "deny", "workspace", asking)).toBeNull();
    expect(answerWarning("execute", null, "workspace", asking)).toBeNull();
  });

  it("a workspace handing its answer back to a machine that allows is warned as picking allow is", () => {
    const machineAllows: PermissionPolicyLayersView = {
      machine: { ...asking.machine, execute: "allow" },
      workspace: { ...asking.workspace, execute: "ask" },
      effective: { ...asking.effective, execute: "ask" },
    };
    expect(answerWarning("execute", null, "workspace", machineAllows)?.body).toContain("in this workspace");
  });

  it("a change that leaves a kind allowed as it already was has nothing new to say", () => {
    const allowed: PermissionPolicyLayersView = {
      machine: { ...asking.machine, execute: "allow" },
      workspace: asking.workspace,
      effective: { ...asking.effective, execute: "allow" },
    };
    expect(answerWarning("execute", "allow", "workspace", allowed)).toBeNull();
    expect(answerWarning("execute", "allow", "machine", allowed)).toBeNull();
  });
});
