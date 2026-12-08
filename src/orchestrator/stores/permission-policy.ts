// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What an agent's own permission request of each kind gets, at each layer:
// asked, allowed (the agent's allow-once option), or rejected (its
// reject-once). The machine's is in the machine store, for every
// workspace; a workspace's in its workspaceState — per user, per
// workspace, never a file of the repository: a cloned repo must not arrive
// with requests answered unasked. Neither travels in an export either — the
// choice is made on each machine. Each kind is read on its own: one this
// version doesn't take, or doesn't find, reads as the default — asking, or
// for a workspace, as the machine has it.
import { z } from "zod";
import {
  DEFAULT_PERMISSION_POLICY_LAYERS,
  PERMISSION_KINDS,
  RULE_VERDICTS,
  type PermissionKind,
  type PermissionPolicyLayersView,
  type PermissionPolicyView,
  type RuleVerdictView,
} from "../../shared/protocol";
import type { KV } from "./kv";
import { PolicyStore } from "./policy-store";
import { STORAGE_KEYS } from "./storage-keys";

const verdict = z.enum(RULE_VERDICTS);

/** A layer's answers, each kind read on its own — `unset` for a kind it
 * doesn't hold. */
function layerSchema<V extends RuleVerdictView | null>(unset: Readonly<Record<PermissionKind, V>>): z.ZodType<Readonly<Record<PermissionKind, V>>> {
  return z.record(z.string(), z.unknown()).transform(
    (raw) =>
      Object.fromEntries(
        PERMISSION_KINDS.map((k) => {
          const read = verdict.safeParse(raw[k]);
          return [k, read.success ? read.data : unset[k]];
        }),
      ) as Record<PermissionKind, V>,
  );
}

export class MachinePermissionPolicyStore extends PolicyStore<PermissionPolicyView> {
  constructor(kv: KV) {
    super(kv, STORAGE_KEYS.machinePermissionPolicy, layerSchema(DEFAULT_PERMISSION_POLICY_LAYERS.machine), DEFAULT_PERMISSION_POLICY_LAYERS.machine);
  }
}

export class WorkspacePermissionPolicyStore extends PolicyStore<PermissionPolicyLayersView["workspace"]> {
  constructor(kv: KV) {
    super(kv, STORAGE_KEYS.permissionPolicy, layerSchema(DEFAULT_PERMISSION_POLICY_LAYERS.workspace), DEFAULT_PERMISSION_POLICY_LAYERS.workspace);
  }
}
