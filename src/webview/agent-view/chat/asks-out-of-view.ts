// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Which of a session's open asks the chat doesn't show: scrolled away, above
// the mounted window, or in the session's chat while a sub-agent's is on
// view. Reported only once known, so a card arriving in view never counts.
import { useEffect, useRef, type RefObject } from "react";
import type { PatchbayAskId } from "../../../shared/ids";

/** A card showing less than this, about a line, isn't in view. */
const SLIVER_PX = 24;

export const NONE_OUT: ReadonlySet<PatchbayAskId> = new Set();

export function useAsksOutOfView({
  chat,
  body,
  asks,
  rows,
  report,
}: {
  chat: RefObject<HTMLElement | null>;
  /** The transcript's body, null on a page that shows none. */
  body: HTMLElement | null;
  asks: readonly PatchbayAskId[];
  /** Changes whenever the mounted rows may be others. */
  rows: string;
  report(out: ReadonlySet<PatchbayAskId>): void;
}) {
  // Null until the first report: whoever listens may hold an earlier chat's.
  const last = useRef<ReadonlySet<PatchbayAskId> | null>(null);
  const key = asks.join("\n");
  useEffect(() => {
    const tell = (out: ReadonlySet<PatchbayAskId>) => {
      const told = last.current;
      if (told !== null && out.size === told.size && [...out].every((id) => told.has(id))) return;
      last.current = out;
      report(out);
    };
    if (chat.current === null || body === null || asks.length === 0) {
      tell(NONE_OUT);
      return;
    }
    const cards = new Map([...body.querySelectorAll<HTMLElement>("[data-ask]")].map((el) => [el.dataset.ask, el]));
    const out = new Set(asks.filter((id) => !cards.has(id) || last.current?.has(id) === true));
    tell(new Set(out));
    const io = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const id = (target as HTMLElement).dataset.ask as PatchbayAskId;
          if (isIntersecting) out.delete(id);
          else out.add(id);
        }
        tell(new Set(out));
      },
      { root: chat.current, rootMargin: `-${SLIVER_PX}px 0px` },
    );
    for (const id of asks) {
      const card = cards.get(id);
      if (card !== undefined) io.observe(card);
    }
    return () => io.disconnect();
  }, [chat, body, key, rows, report]);
}
