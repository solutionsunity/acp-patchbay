// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What a key means on a focused ask — its card, or the strip that stands in
// for it: a digit picks the answer in that place, Escape leaves with nothing
// answered. Pure, so a key that would answer by accident is a failing test.

/** A key press, as far as an ask cares. */
export interface AskKeyPress {
  key: string;
  /** Ctrl, Alt or Meta is down: a shortcut, never an answer. */
  modified: boolean;
  /** Held down: one press answers once. */
  repeat: boolean;
  /** An input method is composing: the key is its own. */
  composing: boolean;
  /** Pressed in a field, where digits are typed. */
  inField: boolean;
}

/** The place of the answer picked, from 1; "leave"; or null, no meaning. */
export function askKey(press: AskKeyPress): number | "leave" | null {
  if (press.modified || press.repeat || press.composing) return null;
  if (press.key === "Escape") return "leave";
  return !press.inField && /^[1-9]$/.test(press.key) ? Number(press.key) : null;
}
