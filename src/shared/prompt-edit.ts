// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Where a fork cuts a session, at a cursor the agent announced (ACP's
// session cursors) — one reading for the view, which offers Edit, and for
// the gates, which send the fork. Edit is a fork before a sent prompt, with
// the prompt's words put in the fork's composer. Two cursors name that
// position: one before the prompt (the agent reported the prompt, as a
// replay does), and one after the last thing before it (a prompt sent live,
// which ACP v1 doesn't report back). A session's first prompt has nothing
// before it to fork at: editing it starts a new session. The session menu's
// Fork cuts at the end: the cursor after the last thing the transcript
// holds. Only those are fork places — a cursor anywhere else is held, never
// offered.
import type { ChatBlock, CursorView } from "./protocol";

export type PromptEdit = { kind: "fork"; cursorId: string } | { kind: "new" };

/** Where a fork cuts: before a sent prompt (Edit), or at the end. */
export type ForkPlace = { prompt: string } | "end";

/** The blocks that are a conversation's own entities — what a cursor can be
 * anchored to, and what lies between a cursor and the prompt it edits.
 * Everything else (a turn's end, a notice, a permission card) is
 * patchbay's or the moment's, not the conversation's. */
const ENTITIES: ReadonlySet<ChatBlock["kind"]> = new Set(["user", "text", "thought", "agentPart", "toolCall", "compaction", "sessionMessage"]);

const entities = (blocks: readonly ChatBlock[]): readonly ChatBlock[] => blocks.filter((b) => ENTITIES.has(b.kind));

/** A cursor the agent forks at now, after the block `after` — or before the
 * block `before`, where one is named. */
function forkCursor(cursors: readonly CursorView[], after: string, before?: string): CursorView | undefined {
  return cursors.find((c) => c.fork && ((c.position === "after" && c.blockId === after) || (c.position === "before" && c.blockId === before)));
}

/** How the prompt `blockId` is edited, or null where it can't be: a block
 * that is no prompt, or no cursor at the prompt that the agent forks at
 * now. Whether the session can be forked at all is asked first
 * (`forkRefusal`). */
export function promptEdit(blocks: readonly ChatBlock[], cursors: readonly CursorView[], blockId: string): PromptEdit | null {
  const at = blocks.findIndex((b) => b.id === blockId);
  const prompt = blocks[at];
  // what the agent's harness put in the user's place is no prompt of theirs
  if (prompt === undefined || prompt.kind !== "user" || prompt.injected === true) return null;
  const before = entities(blocks.slice(0, at));
  if (before.length === 0) return { kind: "new" };
  const cursor = forkCursor(cursors, before[before.length - 1]!.id, blockId);
  return cursor === undefined ? null : { kind: "fork", cursorId: cursor.cursorId };
}

/** The cursor at the end of the session — after the last entity the
 * transcript holds — where the agent forks there now; undefined where it
 * announced none, and the fork leaves the cut to the agent. */
export function endCursor(blocks: readonly ChatBlock[], cursors: readonly CursorView[]): string | undefined {
  const last = entities(blocks).at(-1);
  return last === undefined ? undefined : forkCursor(cursors, last.id)?.cursorId;
}
