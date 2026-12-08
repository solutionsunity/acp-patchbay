// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Whether a searched entry matches what was typed: every word typed must
// appear, as typed and in any case, inside one of the entry's texts (its
// label, its description, its value, its group's name). Not a fuzzy match —
// letters scattered across a long description would match nearly anything,
// and a list searched for one model needs the words the user meant.

export function searchMatches(query: string, texts: readonly string[]): boolean {
  const lowered = texts.map((t) => t.toLowerCase());
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== "")
    .every((term) => lowered.some((text) => text.includes(term)));
}
