// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What a session's sub-agents read as: each one's mark, in the session
// marks' own vocabulary — waiting on you, running — plus the one look a
// sub-agent needs and a session doesn't: work no longer confirmed, shown
// as what it was last seen doing; the words for its state; the roster's
// order; and what its two chips say. Pure, so a state the agent never sent
// before is a failing test, not a live surprise.
import type { PatchbaySessionId } from "../../shared/ids";
import { subagentWork, type ChatBlock, type SessionKnobView, type SubagentStateView, type SubagentView } from "../../shared/protocol";
import { openAsks, type OpenAsk } from "../../shared/attention";
import { count } from "../../shared/count";
import { optionText } from "../shared/option-label";

/** The session marks a sub-agent's work maps to. */
export type WorkMark = NonNullable<ReturnType<typeof subagentWork>>;

/** A sub-agent's look: at work — waiting on the user, or running; its work
 * not confirmed now (the agent lost sight of it, or nothing current is
 * known) yet last seen at work, drawn as that mark hollowed — or as a bare
 * ring when it never was; or no mark at all. */
export type SubagentLook = { mark: WorkMark } | { mark: "unknown"; last: WorkMark | null } | { mark: null };

export function subagentLook(subagent: SubagentView): SubagentLook {
  const now = subagentWork(subagent.state);
  if (now !== null) return { mark: now };
  const last = subagentWork(subagent.lastKnown);
  if (subagent.state?.state === "unknown") return { mark: "unknown", last };
  if (subagent.state === null && last !== null) return { mark: "unknown", last };
  return { mark: null };
}

const WORDS: Readonly<Record<string, string>> = { running: "running", requires_action: "waiting on you", unknown: "unknown" };

/** A reported state in a few words: what it is doing, or why it stopped. */
function stateWords(state: SubagentStateView): string {
  if (state.state !== "idle") return WORDS[state.state] ?? state.state;
  if (state.stopReason === "cancelled") return "cancelled";
  if (state.stopReason === "error") return state.error !== undefined ? `failed: ${state.error}` : "failed";
  // Its run ended as a turn ends: no claim that the work succeeded, and it can
  // run again. With no reason given, all that is known is the agent's word.
  if (state.stopReason === "end_turn") return "finished";
  return state.stopReason === undefined ? "idle" : `idle · ${state.stopReason}`;
}

/** What a sub-agent's head says of its work. */
export function subagentStateText(subagent: SubagentView): string {
  const { state, lastKnown } = subagent;
  if (state === null) return lastKnown === null ? "nothing reported" : `not confirmed — last ${stateWords(lastKnown)}`;
  if (state.state === "unknown") return lastKnown === null ? "unknown" : `unknown — last ${stateWords(lastKnown)}`;
  return stateWords(state);
}

/** What a sub-agent waits on the user for: the first ask of its own still
 * open — in the chat of the session it hangs under, where every ask is. */
export function subagentAsk(subagent: SubagentView, session: readonly ChatBlock[]): OpenAsk | null {
  return openAsks(session).find((ask) => ask.subagent?.id === subagent.id) ?? null;
}

/** The name a sub-agent goes by — the parent's for it, else what it calls
 * its own conversation, else what it is. */
export function subagentName(subagent: SubagentView): string {
  return subagent.title ?? subagent.conversationTitle ?? subagent.description ?? "Sub-agent";
}

/** At work, or not known to have stopped. */
function atWork(subagent: SubagentView): boolean {
  return subagentLook(subagent).mark !== null;
}

/** Whether a sub-agent's head offers Cancel: its agent granted it, and it
 * has work to cancel. */
export function cancelOffered(subagent: SubagentView): boolean {
  return subagent.cancel && atWork(subagent);
}

/** The roster in tree order: each sub-agent of the session in the order
 * it was announced, its own sub-agents under it. */
export function rosterRows(roster: readonly SubagentView[], root: PatchbaySessionId): { subagent: SubagentView; depth: number }[] {
  const rows: { subagent: SubagentView; depth: number }[] = [];
  const walk = (parent: PatchbaySessionId, depth: number) => {
    for (const subagent of roster) {
      if (subagent.parentId !== parent) continue;
      rows.push({ subagent, depth });
      walk(subagent.id, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

/** The roster's rows at work, in the same order and flat: what is at work is
 * read for itself, whoever started it. */
export function atWorkRows(roster: readonly SubagentView[], root: PatchbaySessionId): { subagent: SubagentView; depth: number }[] {
  return rosterRows(roster, root).flatMap(({ subagent }) => (atWork(subagent) ? [{ subagent, depth: 0 }] : []));
}

/** The sub-agents a sub-agent hangs under, the outermost first — the session
 * itself isn't one of them. */
export function subagentAncestors(roster: readonly SubagentView[], subagent: SubagentView): SubagentView[] {
  const parent = roster.find((s) => s.id === subagent.parentId);
  return parent === undefined ? [] : [...subagentAncestors(roster, parent), parent];
}

/** How a transcript finds its own sub-agents: those its session started, not
 * its parent, nor one nested further down. */
export function ownSubagent(roster: readonly SubagentView[], self: PatchbaySessionId | undefined): (id: PatchbaySessionId) => SubagentView | undefined {
  return (id) => roster.find((s) => s.id === id && s.parentId === self);
}

/** The full roster's chip: how many sub-agents. */
export function rosterLabel(roster: readonly SubagentView[]): string {
  return count(roster.length, "sub-agent");
}

/** The at-work chip: how many of each, and the most urgent look among them —
 * waiting first, then running, then work no longer confirmed. */
export function atWorkSummary(subagents: readonly SubagentView[]): { label: string; look: SubagentLook } {
  const looks = subagents.map(subagentLook);
  const words = [
    { mark: "running", word: "running" },
    { mark: "waiting", word: "waiting on you" },
    { mark: "unknown", word: "not confirmed" },
  ] as const;
  const label = words.flatMap(({ mark, word }) => {
    const n = looks.filter((l) => l.mark === mark).length;
    return n > 0 ? [`${n} ${word}`] : [];
  });
  const look = looks.find((l) => l.mark === "waiting") ?? looks.find((l) => l.mark === "running") ?? looks.find((l) => l.mark === "unknown") ?? { mark: null };
  return { label: label.join(" · "), look };
}

/** A sub-agent's setting as its line shows it — read, never set: the
 * option's name, and the choice's. */
export function knobText(knob: SessionKnobView): string {
  if (knob.type === "boolean") return `${knob.name}: ${knob.currentValue ? "on" : "off"}`;
  const choices = knob.options.flatMap((o) => ("options" in o ? o.options : [o]));
  const chosen = choices.find((o) => o.value === knob.currentValue);
  return `${knob.name}: ${chosen === undefined ? knob.currentValue : optionText(chosen, choices).label}`;
}
