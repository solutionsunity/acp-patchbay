// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Permissions (Trust): what an agent's own permission requests get, by
// kind — every kind but edits and reads, which Edits answers — in two
// cards: this machine's answers, then this workspace's over them. A change
// that lets requests through unasked says what it means first, and is made
// only on a second, explicit click.
import { useState } from "react";
import { PERMISSION_KINDS, type PermissionKind, type RuleVerdictView, type SettingsState } from "../../shared/protocol";
import { PERMISSION_ANSWER, PERMISSION_ANSWERS } from "../../shared/permissions";
import { TOOL_KINDS } from "../../shared/tool-kinds";
import { AS_MACHINE, type PolicyLayer } from "./command-policy-view";
import { ANSWER_MEANS, answerWarning } from "./permissions-view";
import { Info } from "./info";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const CARD_NOTE: Readonly<Record<PolicyLayer, string>> = {
  machine: "What each kind gets in every workspace on this machine — unless a workspace answers for itself.",
  workspace: "What each kind gets in this workspace, over this machine's answer.",
};

type Change = { layer: PolicyLayer; kind: PermissionKind; verdict: RuleVerdictView | null };

export function PermissionsSection(props: { state: SettingsState; onSet(layer: PolicyLayer, kind: PermissionKind, verdict: RuleVerdictView | null): void }) {
  const policy = props.state.permissionPolicy;
  // The change waiting on its second click, and what it said.
  const [asking, setAsking] = useState<{ change: Change; warning: NonNullable<ReturnType<typeof answerWarning>> } | null>(null);
  const make = ({ layer, kind, verdict }: Change) => props.onSet(layer, kind, verdict);
  const ask = (change: Change) => {
    const warning = answerWarning(change.kind, change.verdict, change.layer, policy);
    if (warning === null) make(change);
    else setAsking({ change, warning });
  };

  const card = (layer: PolicyLayer) => (
    <div className="card" data-permission-card={layer}>
      <h2 className="mt-0">Permissions — this {layer}</h2>
      <div className="note mx-0 mt-0 mb-2">{CARD_NOTE[layer]}</div>
      {PERMISSION_KINDS.map((kind) => {
        const { label, hint } = TOOL_KINDS[kind];
        const held = layer === "machine" ? policy.machine[kind] : policy.workspace[kind];
        return (
          <div className="row mb-1" key={kind} data-permission-kind={kind}>
            <span className="inline-flex w-32 items-center gap-1.5">
              {label}
              <Info about={label}>{hint}</Info>
            </span>
            <Select value={held ?? AS_MACHINE} onValueChange={(v) => ask({ layer, kind, verdict: v === AS_MACHINE ? null : (v as RuleVerdictView) })}>
              <SelectTrigger aria-label={`${label} — this ${layer}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {layer === "workspace" && <SelectItem value={AS_MACHINE}>as this machine ({PERMISSION_ANSWER[policy.machine[kind]]})</SelectItem>}
                {PERMISSION_ANSWERS.map((v) => (
                  <SelectItem key={v} value={v}>
                    {PERMISSION_ANSWER[v]} — {ANSWER_MEANS[v]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        );
      })}
    </div>
  );

  return (
    <section className="section">
      <h1>Permissions</h1>
      <div className="sub">
        The requests an agent makes itself, by the kind it marks them — every kind but edits and reads, which Edits
        answers. Each kind asks unless you set it here. Allow answers with the agent&apos;s own allow-once option and
        Reject with its reject-once — never an &quot;always&quot; option, which the agent would remember for itself, out
        of Patchbay&apos;s reach; an agent that offers no such option is asked. The card shows either way, settled. This
        answers only what an agent asks: what it does without asking — by its own mode or allowlist — never comes here.
      </div>
      {card("machine")}
      {card("workspace")}

      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking?.warning.title}</AlertDialogTitle>
            <AlertDialogDescription>{asking?.warning.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => asking !== null && make(asking.change)}>{asking?.warning.confirm}</AlertDialogAction>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
