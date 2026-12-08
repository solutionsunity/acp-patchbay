// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What the Permissions page says of each answer, and what it asks before a
// change that lets an agent's own requests through without asking.
import { effectivePermissionPolicy, type PermissionKind, type PermissionPolicyLayersView, type RuleVerdictView } from "../../shared/protocol";
import { TOOL_KINDS } from "../../shared/tool-kinds";
import { LAYER_REACH, type PolicyLayer } from "./command-policy-view";

/** What each answer does with a request, in a few words. */
export const ANSWER_MEANS: Readonly<Record<RuleVerdictView, string>> = {
  ask: "a card",
  allow: "the agent's allow-once option, unasked",
  deny: "the agent's reject-once option, unasked",
};

/** A change that lets requests of `kind` through without asking, and what
 * it must say before it is made — null for a change that doesn't. Read off
 * how the layers come out after it, not off the value picked: a workspace
 * handing its answer back to a machine that allows lets requests through as
 * surely as picking allow does. A machine's allow reaches every workspace
 * that follows it, whatever this one answers for itself. */
export function answerWarning(
  kind: PermissionKind,
  verdict: RuleVerdictView | null,
  layer: PolicyLayer,
  policy: PermissionPolicyLayersView,
): { title: string; body: string; confirm: string } | null {
  const lets =
    layer === "machine"
      ? verdict === "allow" && policy.machine[kind] !== "allow"
      : effectivePermissionPolicy(policy.machine, { ...policy.workspace, [kind]: verdict })[kind] === "allow" && policy.effective[kind] !== "allow";
  if (!lets) return null;
  const { label } = TOOL_KINDS[kind];
  const anything = kind === "other" ? " Other is every request the agent doesn't mark as one of its kinds — it can be anything." : "";
  return {
    title: `Allow ${label} requests without asking?`,
    body: `An agent's ${label} request then gets the agent's own allow-once option without asking, in ${LAYER_REACH[layer]}. The card still shows, settled. Patchbay sees only what the request shows: which kind it is, and what its options mean, is the agent's to say.${anything}`,
    confirm: "Allow",
  };
}
