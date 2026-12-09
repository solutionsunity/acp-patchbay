// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A `session/update`, read into what patchbay takes from it. Every kind the
// protocol defines has one fate here, decided at compile time (the switch is
// exhaustive over the SDK's union): read into a fact a surface renders, or
// carried — shown as the agent sent it, its payload in the raw view, and
// noted — until a surface of its own is decided. Nothing an agent sends is
// dropped without a word.
import { readConfigOptions } from "./config-options";
import { isAbsolute } from "node:path";
import type { ContentBlock, PlanUpdateContent, SessionUpdate } from "../acp";
import type { AvailableCommand, PlanEntry, PlanUsageInfo, PlanView, SessionKnobView } from "../../shared/protocol";
import { answerEndOf } from "../extensions";
import { planUsageOf } from "../meta";
import { present, readContent, type ContentFact } from "./content";
import type { Note } from "./notes";
import {
  readSessionMessage,
  readSessionMessageChunk,
  readSubagentUpdate,
  type SessionMessageChunkFact,
  type SessionMessageFact,
  type SubagentFact,
} from "./subagent";
import { readToolCall, readToolCallAnnounced, type ToolCallFact } from "./tool-call";

/** The prose channels: a user's message, an agent's message, its thought. */
export type ChunkChannel = "user" | "agent" | "thought";

export type SessionUpdateFact =
  | { kind: "chunk"; channel: ChunkChannel; messageId: string | null; content: ContentFact }
  /** `announced`: a `tool_call` — the call whole, defaults filled. */
  | { kind: "toolCall"; announced: boolean; call: ToolCallFact }
  /** A plan, whole: ACP's whole-replace `plan` (the one checklist with no
   * id), or a `plan_update` replacing the plan with its id. */
  | { kind: "plan"; plan: PlanView }
  /** The agent dismissed the plan with this id. */
  | { kind: "planRemoved"; planId: string }
  | { kind: "commands"; commands: readonly AvailableCommand[] }
  /** A context reading. `cost` absent = the agent didn't say this time. */
  | { kind: "usage"; used: number; size: number; cost?: { amount: number; currency: string }; answerEnd?: "prompted" | "unprompted"; plan?: Readonly<Record<string, PlanUsageInfo>> }
  | { kind: "info"; title?: string; updatedAt?: string }
  | { kind: "mode"; currentModeId: string }
  /** The whole config surface, in the knob normalizer's hands (knobs.ts
   * owns that shape's reading). */
  | { kind: "configOptions"; options: readonly SessionKnobView[] }
  /** A context compaction, by the agent's id for it. The spec's patch
   * rules: an absent field is unchanged; `summary` and `error` at `null`
   * clear (an empty summary clears too, read as `null`). */
  | { kind: "compaction"; compactionId: string; status: string; summary?: readonly ContentFact[] | null; error?: string | null }
  /** One content block appended to a compaction's summary. */
  | { kind: "compactionChunk"; compactionId: string; content: ContentFact }
  /** A notice: the agent telling the user something outside its answer.
   * Plain text; a missing or null description is none. */
  | { kind: "notice"; severity: string; title: string; description?: string }
  /** The prompts the agent predicts the user will send next, most likely
   * first — the session's whole list; empty withdraws it. */
  | { kind: "suggestions"; suggestions: readonly SuggestionFact[] }
  /** A position in the session's history the agent can act at, by its id:
   * an upsert. `fork` absent = unchanged; `anchor` absent on a later update
   * (it is fixed by the first), `"unknown"` for one patchbay can't read —
   * never placed by a guess. */
  | { kind: "cursor"; cursorId: string; fork?: boolean; anchor?: CursorAnchorFact | "unknown" }
  /** A sub-agent's association, patched — the outer session is its parent. */
  | SubagentFact
  /** A message one session sent another, as one transcript sees it. */
  | SessionMessageFact
  | SessionMessageChunkFact
  /** A kind no surface renders yet: its name and payload, shown raw. */
  | { kind: "carried"; updateKind: string; payload: unknown };

/** A predicted prompt, in the two kinds of block patchbay declares it
 * offers. */
export type SuggestionFact = readonly Extract<ContentFact, { type: "text" | "resource_link" }>[];

/** Where a cursor is: before or after one entity of the session, named by
 * its type and the agent's id for it. */
export interface CursorAnchorFact {
  entity: "user_message" | "agent_message" | "agent_thought" | "session_message" | "tool_call" | "compaction";
  id: string;
  position: "before" | "after";
}

export function readSessionUpdate(update: SessionUpdate, note: Note): SessionUpdateFact {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
    case "agent_message_chunk":
    case "agent_thought_chunk":
      return {
        kind: "chunk",
        channel: CHANNELS[update.sessionUpdate],
        messageId: update.messageId ?? null,
        content: readContent(update.content),
      };
    case "tool_call":
      return { kind: "toolCall", announced: true, call: readToolCallAnnounced(update) };
    case "tool_call_update":
      return { kind: "toolCall", announced: false, call: readToolCall(update) };
    case "plan":
      return { kind: "plan", plan: { planId: null, type: "items", entries: planEntriesOf(update.entries) } };
    case "plan_update":
      return { kind: "plan", plan: readPlan(update.plan, note) };
    case "plan_removed":
      return { kind: "planRemoved", planId: update.planId };
    case "available_commands_update":
      return {
        kind: "commands",
        commands: update.availableCommands.map((c) => ({
          name: c.name,
          description: c.description,
          ...(c.input?.hint !== undefined ? { inputHint: c.input.hint } : {}),
        })),
      };
    case "usage_update": {
      const plan = planUsageOf(update._meta);
      const answerEnd = answerEndOf(update._meta);
      return {
        kind: "usage",
        used: update.used,
        size: update.size,
        ...(update.cost != null ? { cost: { amount: update.cost.amount, currency: update.cost.currency } } : {}),
        ...(plan !== null ? { plan } : {}),
        ...(answerEnd !== null ? { answerEnd } : {}),
      };
    }
    case "session_info_update":
      return { kind: "info", ...sessionMetaOf(update, note) };
    case "current_mode_update":
      return { kind: "mode", currentModeId: update.currentModeId };
    case "config_option_update":
      return { kind: "configOptions", options: readConfigOptions(update.configOptions, note) };
    case "compaction_update":
      return {
        kind: "compaction",
        compactionId: update.compactionId,
        status: update.status,
        ...(update.summary !== undefined ? { summary: update.summary === null || update.summary.length === 0 ? null : update.summary.map(readContent) } : {}),
        ...(update.error !== undefined ? { error: update.error } : {}),
      };
    case "compaction_summary_chunk":
      return { kind: "compactionChunk", compactionId: update.compactionId, content: readContent(update.content) };
    case "notice":
      return { kind: "notice", severity: update.severity, title: update.title, ...present("description", update.description) };
    case "subagent_update":
      return readSubagentUpdate(update, note);
    case "session_message":
      return readSessionMessage(update);
    case "session_message_chunk":
      return readSessionMessageChunk(update);
    case "prompt_suggestions_update":
      return { kind: "suggestions", suggestions: readSuggestions(update.suggestions, note) };
    case "cursor_update":
      return readCursor(update, note);
  }
}

/** A `cursor_update`, under the RFD's patch rules: `capabilities` omitted
 * leaves them, `null` clears them, an object replaces them — of which
 * patchbay acts on `fork` alone; `anchor` omitted and `null` alike say
 * nothing (only the first update's places the cursor). */
function readCursor(update: Extract<SessionUpdate, { sessionUpdate: "cursor_update" }>, note: Note): SessionUpdateFact {
  const fork = update.capabilities === undefined ? undefined : update.capabilities?.fork != null;
  const anchor = update.anchor == null ? undefined : readAnchor(update.anchor);
  if (anchor === "unknown") note(`cursor ${update.cursorId}: an anchor patchbay can't place (${JSON.stringify(update.anchor)}) — not offered`);
  return { kind: "cursor", cursorId: update.cursorId, ...(fork !== undefined ? { fork } : {}), ...(anchor !== undefined ? { anchor } : {}) };
}

function readAnchor(anchor: NonNullable<Extract<SessionUpdate, { sessionUpdate: "cursor_update" }>["anchor"]>): CursorAnchorFact | "unknown" {
  const position = anchor.position;
  if (position !== "before" && position !== "after") return "unknown";
  const raw = anchor as Record<string, unknown>;
  const id = (field: string) => (typeof raw[field] === "string" && raw[field] !== "" ? (raw[field] as string) : null);
  switch (anchor.type) {
    case "user_message":
    case "agent_message":
    case "agent_thought":
    case "session_message": {
      const messageId = id("messageId");
      return messageId === null ? "unknown" : { entity: anchor.type, id: messageId, position };
    }
    case "tool_call": {
      const toolCallId = id("toolCallId");
      return toolCallId === null ? "unknown" : { entity: "tool_call", id: toolCallId, position };
    }
    case "compaction": {
      const compactionId = id("compactionId");
      return compactionId === null ? "unknown" : { entity: "compaction", id: compactionId, position };
    }
    default:
      return "unknown";
  }
}

function planEntriesOf(entries: readonly { content: string; status: string; priority?: string | null }[]): PlanEntry[] {
  return entries.map((e) => ({ content: e.content, status: e.status, ...present("priority", e.priority) }));
}

/** A `plan_update`'s plan. A markdown plan's file is named by an absolute
 * path, as ACP requires; one that isn't is noted and left out — the
 * content, which is the plan, still shows. */
function readPlan(plan: PlanUpdateContent, note: Note): PlanView {
  if (plan.type === "items") return { planId: plan.planId, type: "items", entries: planEntriesOf(plan.entries) };
  const path = plan.path ?? undefined;
  if (path !== undefined && !isAbsolute(path)) note(`plan ${plan.planId}: its file's path isn't absolute — the plan shows without it`);
  return { planId: plan.planId, type: "markdown", content: plan.content, ...(path !== undefined && isAbsolute(path) ? { path } : {}) };
}

/** The suggestions patchbay can offer, in the agent's order. One carrying a
 * kind of block patchbay never declared it offers, or nothing but blank
 * words — both of which ACP forbids — is skipped whole: offering the rest of
 * it would change what the prompt asks. The list still replaces the one
 * before it. */
function readSuggestions(suggestions: readonly { prompt: readonly ContentBlock[] }[], note: Note): SuggestionFact[] {
  const kept: SuggestionFact[] = [];
  for (const suggestion of suggestions) {
    const blocks = suggestion.prompt.map(readContent);
    const foreign = blocks.find((b) => b.type !== "text" && b.type !== "resource_link");
    if (foreign !== undefined) {
      note(`a prompt suggestion carries a block patchbay doesn't offer (${foreign.type}) — that suggestion is skipped`);
      continue;
    }
    const offered = blocks as Extract<ContentFact, { type: "text" | "resource_link" }>[];
    if (offered.every((b) => b.type === "text" && b.text.trim() === "")) {
      note("a prompt suggestion says nothing — it is skipped");
      continue;
    }
    kept.push(offered);
  }
  return kept;
}

const CHANNELS = {
  user_message_chunk: "user",
  agent_message_chunk: "agent",
  agent_thought_chunk: "thought",
} as const satisfies Record<string, ChunkChannel>;

/** A session's title and activity stamp, read one way for every message
 * that carries them (a `session/list` row, `session_info_update`): a title
 * when one came — null is a clear, taken as silence, since a blank row helps
 * no one — and a stamp when one came and parses. Absent rides as absent,
 * never as a reset. */
export function sessionMetaOf(
  info: { title?: string | null; updatedAt?: string | null },
  note: Note,
): { title?: string; updatedAt?: string } {
  let updatedAt = info.updatedAt;
  if (updatedAt != null && Number.isNaN(Date.parse(updatedAt))) {
    note("a session's updatedAt isn't a date — the stamp is ignored");
    updatedAt = null;
  }
  return { ...present("title", info.title), ...present("updatedAt", updatedAt) };
}
