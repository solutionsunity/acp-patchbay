// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A key on a focused ask answers only when it can't be meant for anything
// else: typing, a shortcut, a key held down.
import { describe, expect, it } from "vitest";
import { askKey, type AskKeyPress } from "../src/webview/shared/ask-key";

const press = (key: string, over: Partial<AskKeyPress> = {}) => askKey({ key, modified: false, repeat: false, composing: false, inField: false, ...over });

describe("askKey", () => {
  it("a digit picks the answer in that place, Escape leaves", () => {
    expect(press("1")).toBe(1);
    expect(press("3")).toBe(3);
    expect(press("Escape")).toBe("leave");
  });

  it("any other key means nothing, 0 included", () => {
    for (const key of ["0", "a", "Enter", " ", "F1", "10"]) expect(press(key)).toBeNull();
  });

  it("a digit typed in a field is text; Escape still leaves", () => {
    expect(press("1", { inField: true })).toBeNull();
    expect(press("Escape", { inField: true })).toBe("leave");
  });

  it("a shortcut, a key held down or an input method's key never answers", () => {
    for (const over of [{ modified: true }, { repeat: true }, { composing: true }]) {
      expect(press("1", over)).toBeNull();
      expect(press("Escape", over)).toBeNull();
    }
  });
});
