// What the two choices around the command rules say of themselves: the
// warning a change must show before commands run unasked, the line that
// says how the layers come out, and the header's mark with what its click
// does (#165).
import { describe, expect, it } from "vitest";
import { unaskedChip } from "../src/webview/agent-view/unasked";
import { LAYER_REACH, policySummary, policyWarning } from "../src/webview/settings/command-policy-view";
import { DEFAULT_COMMAND_POLICY, DEFAULT_COMMAND_POLICY_LAYERS, DEFAULT_PERMISSION_POLICY, type CommandPolicyLayersView, type PermissionPolicyView } from "../src/shared/protocol";

describe("policyWarning — said before commands run unasked, and only then", () => {
  it("turning always-allow on warns, naming where it reaches and that deny rules are set aside", () => {
    for (const layer of ["workspace", "machine"] as const) {
      const warning = policyWarning({ kind: "alwaysAllow", on: true }, layer, DEFAULT_COMMAND_POLICY_LAYERS);
      expect(warning?.body).toContain(`in ${LAYER_REACH[layer]}`);
      expect(warning?.body).toContain("deny rules included");
      expect(warning?.confirm).toBe("Turn on");
    }
  });

  it("allow for what no rule decides warns that a deny rule stops only what is read", () => {
    const warning = policyWarning({ kind: "unruled", verdict: "allow" }, "machine", DEFAULT_COMMAND_POLICY_LAYERS);
    expect(warning?.body).toContain("a deny rule stops only what Patchbay can read");
    expect(warning?.body).toContain("in every workspace on this machine");
  });

  it("a change that tightens, or hands the choice back, warns of nothing", () => {
    const asking = DEFAULT_COMMAND_POLICY_LAYERS;
    expect(policyWarning({ kind: "alwaysAllow", on: false }, "machine", asking)).toBeNull();
    expect(policyWarning({ kind: "unruled", verdict: "ask" }, "workspace", asking)).toBeNull();
    expect(policyWarning({ kind: "unruled", verdict: "deny" }, "workspace", asking)).toBeNull();
    expect(policyWarning({ kind: "unruled", verdict: null }, "workspace", asking)).toBeNull();
  });

  it("a workspace handing its choice back to a machine that allows is warned as picking allow is: it is what the change does", () => {
    const machineAllows: CommandPolicyLayersView = {
      machine: { alwaysAllow: false, unruled: "allow" },
      workspace: { alwaysAllow: false, unruled: "ask" },
      effective: { alwaysAllow: false, unruled: "ask" },
    };
    const warning = policyWarning({ kind: "unruled", verdict: null }, "workspace", machineAllows);
    expect(warning?.body).toContain("runs without asking");
    expect(warning?.body).toContain("in this workspace");
    // …and to a machine that asks or denies, it lets nothing run: no warning
    expect(policyWarning({ kind: "unruled", verdict: null }, "workspace", { ...machineAllows, machine: { alwaysAllow: false, unruled: "deny" } })).toBeNull();
  });

  it("a change that leaves commands running as they already were has nothing new to say", () => {
    const allowedHere: CommandPolicyLayersView = {
      machine: { alwaysAllow: false, unruled: "allow" },
      workspace: { alwaysAllow: false, unruled: null },
      effective: { alwaysAllow: false, unruled: "allow" },
    };
    expect(policyWarning({ kind: "unruled", verdict: "allow" }, "workspace", allowedHere)).toBeNull();
    expect(policyWarning({ kind: "unruled", verdict: "allow" }, "machine", allowedHere)).toBeNull();
  });

  it("a machine set to allow is warned of even where this workspace answers for itself — it reaches the others", () => {
    const deniedHere: CommandPolicyLayersView = {
      machine: { alwaysAllow: false, unruled: "ask" },
      workspace: { alwaysAllow: false, unruled: "deny" },
      effective: { alwaysAllow: false, unruled: "deny" },
    };
    expect(policyWarning({ kind: "unruled", verdict: "allow" }, "machine", deniedHere)?.body).toContain("in every workspace on this machine");
  });
});

describe("policySummary — how the layers come out here", () => {
  const layers = (over: Partial<CommandPolicyLayersView>): CommandPolicyLayersView => ({ ...DEFAULT_COMMAND_POLICY_LAYERS, ...over });

  it("names whose choice stands, and what it does", () => {
    expect(policySummary(DEFAULT_COMMAND_POLICY_LAYERS)).toBe("Here: a command no rule decides asks, as a card (this machine's choice).");
    expect(policySummary(layers({ workspace: { alwaysAllow: false, unruled: "deny" }, effective: { alwaysAllow: false, unruled: "deny" } }))).toBe(
      "Here: a command no rule decides is refused without asking (this workspace's choice).",
    );
  });

  it("always-allow is the whole answer while it is on", () => {
    expect(policySummary(layers({ effective: { alwaysAllow: true, unruled: "deny" } }))).toBe('Here: every command runs without asking — "Always allow terminal commands" is on.');
  });
});

describe("unaskedChip — the header's mark", () => {
  const permissions = (over: Partial<PermissionPolicyView>): PermissionPolicyView => ({ ...DEFAULT_PERMISSION_POLICY, ...over });

  it("is there only while something is allowed without asking", () => {
    expect(unaskedChip(DEFAULT_COMMAND_POLICY, DEFAULT_PERMISSION_POLICY)).toBeNull();
    expect(unaskedChip({ alwaysAllow: false, unruled: "deny" }, DEFAULT_PERMISSION_POLICY)).toBeNull();
    // a rejection lets nothing through
    expect(unaskedChip(DEFAULT_COMMAND_POLICY, permissions({ execute: "deny" }))).toBeNull();
  });

  it("turns always-allow off in one click; a choice with no one switch opens its page", () => {
    expect(unaskedChip({ alwaysAllow: true, unruled: "ask" }, DEFAULT_PERMISSION_POLICY)?.click).toBe("stopAlwaysAllow");
    expect(unaskedChip({ alwaysAllow: true, unruled: "allow" }, DEFAULT_PERMISSION_POLICY)?.click).toBe("stopAlwaysAllow");
    expect(unaskedChip({ alwaysAllow: false, unruled: "allow" }, DEFAULT_PERMISSION_POLICY)?.click).toBe("openCommands");
  });

  it("an agent's own requests allowed by kind show it too, naming the kinds, and open Permissions (#192)", () => {
    const chip = unaskedChip(DEFAULT_COMMAND_POLICY, permissions({ execute: "allow", fetch: "allow" }));
    expect(chip?.click).toBe("openPermissions");
    expect(chip?.title).toContain("Permissions allow Execute, Fetch requests without asking");
  });

  it("says every reason, and its click takes the one switch first", () => {
    const chip = unaskedChip({ alwaysAllow: true, unruled: "ask" }, permissions({ execute: "allow" }));
    expect(chip?.click).toBe("stopAlwaysAllow");
    expect(chip?.title).toContain('"Always allow terminal commands" is on');
    expect(chip?.title).toContain("Permissions allow Execute requests");
  });
});
