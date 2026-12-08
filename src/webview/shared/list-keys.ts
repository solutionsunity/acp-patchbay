// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// How a list's highlight moves under the keyboard — the composer's / and @
// lists, searchable lists and selects all take it: the arrows go round,
// past either end to the other; Page Up and Page Down move a page — as many
// entries as the list shows at once — and stop at the ends; Home and End go
// to the first and the last. Menus go round too; their Page Up and Page
// Down stay Radix's, which go to the ends (a menu is rarely a page long).

export type ListKey = "ArrowDown" | "ArrowUp" | "PageDown" | "PageUp" | "Home" | "End";

const KEYS: ReadonlySet<string> = new Set<ListKey>(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"]);

export function isListKey(key: string): key is ListKey {
  return KEYS.has(key);
}

/** Where the highlight goes from `at` in a list of `count` entries, a page
 * being `page` entries. */
export function listStep(key: ListKey, at: number, count: number, page: number): number {
  if (count <= 0) return 0;
  const from = Math.min(Math.max(0, at), count - 1);
  const step = Math.max(1, page);
  switch (key) {
    case "ArrowDown":
      return (from + 1) % count;
    case "ArrowUp":
      return (from - 1 + count) % count;
    case "PageDown":
      return Math.min(from + step, count - 1);
    case "PageUp":
      return Math.max(from - step, 0);
    case "Home":
      return 0;
    case "End":
      return count - 1;
  }
}

/** How many entries a list shows at once: its height over an entry's, at
 * least one. */
export function pageOf(list: Element | null, entry: Element | null | undefined): number {
  const height = entry?.getBoundingClientRect().height ?? 0;
  return list === null || height === 0 ? 1 : Math.max(1, Math.floor(list.clientHeight / height));
}
