// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What the user is reading stays where it is when something in the chat folds.
// A chat that follows its end would otherwise slide down by what the fold gave
// up, and one read near its end be pushed there by the browser. The room given
// up stays blank below the content until what comes next fills it.

/** A row that was in view: its top edge from the viewport's, and its height,
 * then and now. `drawn` false: its height then was the browser's guess for a
 * row not drawn yet. */
export interface RowMove {
  top: number;
  height: number;
  drawn: boolean;
  topNow: number;
  heightNow: number;
}

/** Where the chat stands in what it shows. */
export interface ChatPlace {
  scrollTop: number;
  /** The blank kept below the content. */
  blank: number;
}

/** Where the chat stands after its content or its own box changed.
 * `rows`: those that were in view and still are in the chat, top to bottom —
 * none where the width changed, which lays every row out anew. `grown`: by how
 * much the viewport got taller. `end`: where the content's own end is. */
export function placeAfter({ rows, grown, following, at, end }: { rows: readonly RowMove[]; grown: number; following: boolean; at: ChatPlace; end: number }): ChatPlace {
  // The row to keep still: the first whose top was in view. One that began
  // above it counts unless it got shorter — what of it was in view is gone.
  const first = rows.findIndex((row) => row.top >= 0 || row.heightNow >= row.height);
  // Only a fold makes room: a taller viewport, or a row drawn smaller than it
  // was guessed, shows more of what is above — unless room is kept already.
  const guessed = rows.slice(Math.max(first, 0)).reduce((sum, row) => sum + (row.drawn ? 0 : Math.max(0, row.height - row.heightNow)), 0);
  const slid = first < 0 ? 0 : rows[first]!.topNow - rows[first]!.top - (at.blank > 0 ? 0 : Math.max(0, grown) + guessed);
  let scrollTop = at.scrollTop;
  if (following) scrollTop = first < 0 ? end : Math.max(end, at.scrollTop + slid);
  // read back, the browser keeps the place itself, but for what it can't
  // scroll to: past the end
  else if (slid > 0 && at.scrollTop >= end + at.blank - 1) scrollTop += slid;
  const blank = scrollTop - end;
  return blank >= 1 ? { scrollTop, blank } : { scrollTop: following ? end : scrollTop, blank: 0 };
}

/** The chat as last laid out: its box, its content's height, and the rows in
 * view. */
export interface ChatSeen {
  width: number;
  height: number;
  content: number;
  rows: readonly { el: Element; top: number; height: number; drawn: boolean }[];
}

/** Reads the chat as it is laid out now. From the last row up, as far as the
 * view reaches: a chat is mostly read near its end. */
export function seeChat(chat: HTMLElement, body: HTMLElement): ChatSeen {
  const view = chat.getBoundingClientRect();
  const rows: { el: Element; top: number; height: number; drawn: boolean }[] = [];
  for (let el = body.lastElementChild; el !== null; el = el.previousElementSibling) {
    if (!(el instanceof HTMLElement) || el.dataset.item === undefined) continue;
    const box = el.getBoundingClientRect();
    if (box.height === 0 || box.top >= view.bottom) continue;
    if (box.bottom <= view.top) break;
    rows.unshift({ el, top: box.top - view.top, height: box.height, drawn: el.firstElementChild?.checkVisibility({ contentVisibilityAuto: true }) !== false });
  }
  return { width: view.width, height: chat.clientHeight, content: body.getBoundingClientRect().height, rows };
}

/** How the rows last seen stand now. */
export function rowMoves(seen: ChatSeen, chat: HTMLElement): RowMove[] {
  const view = chat.getBoundingClientRect();
  if (view.width !== seen.width) return [];
  return seen.rows.flatMap(({ el, ...then }) => {
    if (!el.isConnected) return [];
    const box = el.getBoundingClientRect();
    return [{ ...then, topNow: box.top - view.top, heightNow: box.height }];
  });
}
