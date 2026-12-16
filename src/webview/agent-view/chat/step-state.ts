// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// How each step of a turn stands — the one judgement its dot on the turn's
// line and the words on its card both read, so the two never disagree. Pure,
// so a state no step was ever in before is a failing test, not a live
// surprise.
import {
  linkCardPhase,
  optionAllows,
  type ChatBlock,
  type CompactionBlock,
  type ElicitationBlock,
  type Settlement,
  type SubagentView,
  type TerminalBlock,
  type ToolCallBlock,
} from "../../../shared/protocol";
import { subagentLook } from "../subagent-controls";
import { writeAllows } from "./settlement";
import type { SubagentCardItem, TranscriptItem } from "./view-model";

/** A step's look: at work, or waiting on the user; done; failed; held back
 * — blocked, turned down, cancelled, or a warning; ended with no verdict —
 * interrupted, withdrawn, stopped, or not known; or with no state to show,
 * the agent's own words. */
export type StepLook = "running" | "waiting" | "ok" | "err" | "warn" | "void" | "quiet";

/** A step's look, and what its card says of it — null where the dot alone
 * tells. */
export interface StepState {
  look: StepLook;
  words: string | null;
}

/** A tool call: blocked by permission is its own state, whatever status the
 * agent left it in — not a failure of the call. */
export function callState(call: Pick<ToolCallBlock, "status" | "denied" | "interrupted">): StepState {
  if (call.denied) return { look: "warn", words: "blocked by permission" };
  if (call.status === "failed") return { look: "err", words: "failed" };
  if (call.status === "completed") return { look: "ok", words: null };
  // Marked once, as its turn ended — never re-read from whether some turn is
  // live now: a later turn doesn't bring an old one's stalled call back.
  if (call.interrupted) return { look: "void", words: "interrupted" };
  return { look: "running", words: call.status === "pending" ? "pending" : "running" };
}

/** What went other than through, worst first, as a run counts it. */
const WENT_WRONG = [
  ["err", "failed"],
  ["warn", "blocked"],
  ["void", "interrupted"],
] as const;

/** A folded run of tool calls, read from its calls' own states: all that went
 * wrong in it, each counted — said while others still run, too — and one look
 * for its dot: at work while any call is, else the worst of them. */
export function runState(calls: readonly Pick<ToolCallBlock, "status" | "denied" | "interrupted">[]): { look: StepLook; wrong: readonly StepState[] } {
  const looks = calls.map((call) => callState(call).look);
  const wrong = WENT_WRONG.flatMap(([look, word]) => {
    const n = looks.filter((l) => l === look).length;
    return n > 0 ? [{ look, words: `${n} ${word}` }] : [];
  });
  return { look: looks.includes("running") ? "running" : (wrong[0]?.look ?? "ok"), wrong };
}

/** A command, by how it exited: one ended by a signal was stopped, not
 * failed; an exit nothing was reported of has no verdict, and no words. */
export function terminalState(block: Pick<TerminalBlock, "running" | "exitCode" | "signal">): StepState {
  if (block.running) return { look: "running", words: null };
  if (block.exitCode === 0) return { look: "ok", words: null };
  if (block.exitCode !== null) return { look: "err", words: `Exit code ${block.exitCode}` };
  return block.signal !== undefined ? { look: "warn", words: `Killed by ${block.signal}` } : { look: "void", words: null };
}

/** A tool call with the commands it ran: how one of them ended says more than
 * that the call failed, and is said even of a call that went through. Only the
 * words are the command's: the call's own state is the look, as on its dot. A
 * call held back, cut off or still open keeps its own words too. */
export function callEnd(call: Parameters<typeof callState>[0], commands: readonly Parameters<typeof terminalState>[0][]): StepState {
  const state = callState(call);
  if (state.look !== "ok" && state.look !== "err") return state;
  return { look: state.look, words: commands.map((command) => terminalState(command).words).find((words) => words !== null) ?? state.words };
}

/** A context compaction, from what the agent said of it: a status the spec
 * leaves open is shown as sent; none said yet names only the event. */
export function compactionState(block: Pick<CompactionBlock, "status" | "interrupted">): StepState {
  switch (block.status) {
    case "in_progress":
      return block.interrupted ? { look: "void", words: "Context compaction interrupted" } : { look: "running", words: "Compacting context" };
    case "completed":
      return { look: "ok", words: "Context compacted" };
    case "failed":
      return { look: "err", words: "Context compaction failed" };
    case "cancelled":
      return { look: "warn", words: "Context compaction cancelled" };
    case null:
      return { look: "void", words: "Context compaction" };
    default:
      return { look: "void", words: `Context compaction · ${block.status}` };
  }
}

/** A notice, by the agent's severity hint: a warning and an error read as
 * their verdicts; info, and a hint the spec leaves open, stay quiet. */
export function noticeLook(severity: string): "quiet" | "warn" | "err" {
  return severity === "warning" ? "warn" : severity === "error" ? "err" : "quiet";
}

/** A card the user decides on: whether what was asked went through. */
export function settlementLook<C>(settlement: Settlement<C> | null, allows: (choice: C) => boolean): StepLook {
  if (settlement === null) return "waiting";
  if (settlement.status !== "decided") return "void";
  return allows(settlement.choice) ? "ok" : "warn";
}

/** A question, a link's or a form's — a form has no page to wait on. Once
 * its page is open the agent waits on the page, not on an answer here. */
export function questionLook(block: Pick<ElicitationBlock, "resolution" | "linkState">): StepLook {
  switch (linkCardPhase(block)) {
    case "ask":
      return "waiting";
    case "waiting":
      return "running";
    case "opened":
    case "completed":
      return "ok";
    case "settled":
      return block.resolution?.outcome === "declined" || block.resolution?.outcome === "cancelled" ? "warn" : "void";
  }
}

/** A delegation, by its sub-agent's work now. An earlier one says nothing of
 * how the sub-agent stands; one gone idle with no reason given did no more
 * than stop. */
export function delegationLook({ subagent, current }: Pick<SubagentCardItem, "subagent" | "current">): StepLook {
  if (!current) return "quiet";
  const { mark } = subagentLook(subagent);
  if (mark === "waiting" || mark === "running") return mark;
  if (mark === "unknown" || subagent.state?.state !== "idle") return "void";
  switch (subagent.state.stopReason) {
    case undefined:
      return "quiet";
    case "end_turn":
      return "ok";
    case "error":
      return "err";
    default:
      return "warn";
  }
}

/** What a sub-agent confirmed running is on now: the latest call still open in
 * its transcript, by its title — null when none is, or none is known. */
export function subagentDoing(subagent: SubagentView, transcript: readonly ChatBlock[]): string | null {
  if (subagent.state?.state !== "running") return null;
  for (let i = transcript.length - 1; i >= 0; i--) {
    const block = transcript[i]!;
    if (block.kind === "toolCall" && callState(block).look === "running") return block.title;
  }
  return null;
}

function blockLook(block: ChatBlock): StepLook | null {
  switch (block.kind) {
    case "toolCall":
      return callState(block).look;
    case "terminal":
      return terminalState(block).look;
    case "permission":
      return settlementLook(block.resolution, optionAllows);
    case "diff":
      return settlementLook(block.resolution, writeAllows);
    case "elicitation":
      return questionLook(block);
    case "compaction":
      return compactionState(block).look;
    case "notice":
      return noticeLook(block.severity);
    case "text":
    case "thought":
    case "agentPart":
    case "carried":
    case "sessionMessage":
      return "quiet";
    case "user":
    case "turnEnd":
    case "patchbayNotice":
      return null;
  }
}

/** A transcript item's look — null for what is no step of the agent's: a
 * prompt, a turn's end, and patchbay's own notice. */
export function itemLook(item: TranscriptItem): StepLook | null {
  switch (item.kind) {
    case "single":
      return blockLook(item.block);
    case "toolRun":
      return runState(item.calls).look;
    case "subagentCard":
      return delegationLook(item);
  }
}

/** What a step is to its turn: the agent's own words; another main entry —
 * what it asks and hands over; or the small way to one — a tool call, a
 * command, a thought. */
export type StepRank = "said" | "main" | "small";

export function itemRank(item: TranscriptItem): StepRank {
  if (item.kind !== "single") return item.kind === "toolRun" ? "small" : "main";
  const { block } = item;
  switch (block.kind) {
    case "text":
      return "said";
    case "agentPart":
      return block.thought ? "small" : "said";
    case "toolCall":
    case "terminal":
    case "thought":
    case "carried":
      return "small";
    case "sessionMessage":
    case "permission":
    case "diff":
    case "elicitation":
    case "compaction":
    case "notice":
    case "user":
    case "turnEnd":
    case "patchbayNotice":
      return "main";
  }
}
