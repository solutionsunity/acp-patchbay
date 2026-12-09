// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Where a sent prompt can be edited — one reading for the view, which offers
// Edit, and for the orchestrator, which acts on it. Editing is a fork before
// the prompt, at a cursor the agent announced there (ACP's session cursors),
// with the prompt's words put in the fork's composer. Two cursors name that
// position: one before the prompt (the agent reported the prompt, as a
// replay does), and one after the last thing before it (a prompt sent live,
// which ACP v1 doesn't report back). A session's first prompt has nothing
// before it to fork at: editing it starts a new session. Only prompts are
// fork places — a cursor anywhere else is held, never offered.
import type { ChatBlock, CursorView } from "./protocol";

export type PromptEdit = { kind: "fork"; cursorId: string } | { kind: "new" };

/** The blocks that are a conversation's own entities — what a cursor can be
 * anchored to, and what lies between a cursor and the prompt it edits.
 * Everything else (a turn's end, a notice, a permission card) is
 * patchbay's or the moment's, not the conversation's. */
const ENTITIES: ReadonlySet<ChatBlock["kind"]> = new Set(["user", "text", "thought", "agentPart", "toolCall", "compaction", "sessionMessage"]);

/** How the prompt `blockId` is edited, or null where it can't be: an agent
 * that doesn't fork (`forks`), a block that is no prompt, or no cursor at
 * the prompt that the agent forks at now. */
export function promptEdit(blocks: readonly ChatBlock[], cursors: readonly CursorView[], blockId: string, forks: boolean): PromptEdit | null {
  if (!forks) return null;
  const at = blocks.findIndex((b) => b.id === blockId);
  const prompt = blocks[at];
  // what the agent's harness put in the user's place is no prompt of theirs
  if (prompt === undefined || prompt.kind !== "user" || prompt.injected === true) return null;
  const before = blocks.slice(0, at).filter((b) => ENTITIES.has(b.kind));
  if (before.length === 0) return { kind: "new" };
  const last = before[before.length - 1]!.id;
  const cursor = cursors.find((c) => c.fork && ((c.position === "before" && c.blockId === blockId) || (c.position === "after" && c.blockId === last)));
  return cursor === undefined ? null : { kind: "fork", cursorId: cursor.cursorId };
}
