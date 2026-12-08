// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// How a session option is shown by its category, for every surface that
// shows one (the composer, an agent's defaults in Settings). A category is
// UX-only in ACP: it MUST NOT be needed for correctness, and a missing or
// unknown one must still render. So it picks an icon and nothing else, and
// any category not here — a newer one, or a custom `_` one — takes the
// fallback.

/** The categories ACP defines, each with its icon. `searchAs`: a choice of
 * this category is a list with a search field, the noun its field names —
 * a model list runs from a handful to dozens. `forName`: a yes/no
 * option of this category shows its icon in place of its name, beside its
 * switch — the category says what it is (fast mode's mark). A yes/no option
 * of any other category keeps its name: an icon would tell nothing of an
 * option whose meaning is unknown. */
export const KNOB_CATEGORIES = {
  mode: { icon: "gear" },
  model: { icon: "sparkle", searchAs: "model" },
  model_config: { icon: "gear" },
  speed: { icon: "zap", forName: true },
  thought_level: { icon: "dashboard" },
} as const satisfies Record<string, Shown>;

type Shown = { icon: string; forName?: true; searchAs?: string };

const FALLBACK = { icon: "gear" } as const;

function categoryOf(category: string | undefined): Shown {
  return category !== undefined && Object.hasOwn(KNOB_CATEGORIES, category) ? KNOB_CATEGORIES[category as keyof typeof KNOB_CATEGORIES] : FALLBACK;
}

/** The icon an option of this category shows. */
export function knobIcon(category: string | undefined): string {
  return categoryOf(category).icon;
}

/** The icon a yes/no option of this category shows in place of its name;
 * null keeps the name. */
export function knobNameIcon(category: string | undefined): string | null {
  const shown = categoryOf(category);
  return shown.forName === true ? shown.icon : null;
}

/** The noun a choice of this category's search field names, when its
 * category makes it a searchable list; null keeps a plain select. */
export function knobSearchNoun(category: string | undefined): string | null {
  return categoryOf(category).searchAs ?? null;
}
