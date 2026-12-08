// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// One rule for how a list's highlight moves under the keyboard.
import { describe, expect, it } from "vitest";
import { isListKey, listStep } from "../src/webview/shared/list-keys";

describe("listStep", () => {
  it("the arrows go round, past either end to the other", () => {
    expect(listStep("ArrowDown", 4, 5, 3)).toBe(0);
    expect(listStep("ArrowUp", 0, 5, 3)).toBe(4);
    expect(listStep("ArrowDown", 1, 5, 3)).toBe(2);
  });

  it("a page moves as many entries as show, and stops at the ends", () => {
    expect(listStep("PageDown", 0, 10, 4)).toBe(4);
    expect(listStep("PageDown", 8, 10, 4)).toBe(9);
    expect(listStep("PageUp", 6, 10, 4)).toBe(2);
    expect(listStep("PageUp", 2, 10, 4)).toBe(0);
  });

  it("Home and End go to the first and the last", () => {
    expect(listStep("Home", 6, 10, 4)).toBe(0);
    expect(listStep("End", 2, 10, 4)).toBe(9);
  });

  it("nothing highlighted yet, or an empty list, stays in range", () => {
    expect(listStep("ArrowDown", -1, 5, 3)).toBe(1);
    expect(listStep("End", 0, 0, 3)).toBe(0);
    expect(listStep("PageDown", 0, 5, 0)).toBe(1);
  });

  it("knows its keys", () => {
    expect(["ArrowDown", "PageUp", "Home", "End", "Enter", "a"].map(isListKey)).toEqual([true, true, true, true, false, false]);
  });
});
