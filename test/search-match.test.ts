// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A searched list matches by the words typed, each inside one of an entry's
// texts — never by letters scattered across them.
import { describe, expect, it } from "vitest";
import { searchMatches } from "../src/webview/shared/search-match";

const haiku = ["claude-haiku-5-5", "Haiku 5.5", "Fastest for quick answers"];
const opus = ["claude-opus-4-5", "Opus 4.5", "Most capable", "Anthropic"];

describe("searchMatches", () => {
  it("letters scattered across an entry's texts match nothing", () => {
    expect(searchMatches("5.5asssss", haiku)).toBe(false);
  });

  it("each word must appear inside one text, in any case", () => {
    expect(searchMatches("opus 4", opus)).toBe(true);
    expect(searchMatches("HAIKU", haiku)).toBe(true);
    expect(searchMatches("opus haiku", opus)).toBe(false);
  });

  it("a word may match a description, an id or a group's name", () => {
    expect(searchMatches("quick", haiku)).toBe(true);
    expect(searchMatches("opus-4-5", opus)).toBe(true);
    expect(searchMatches("anthropic", opus)).toBe(true);
  });

  it("a word does not run across two texts", () => {
    expect(searchMatches("5.5fastest", haiku)).toBe(false);
  });

  it("nothing typed matches everything", () => {
    expect(searchMatches("  ", haiku)).toBe(true);
  });
});
