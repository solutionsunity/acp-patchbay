// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The option categories ACP defines are one table, read by the composer and
// Settings alike. It is held to the SDK's schema: a category the protocol
// adds fails here until it is given its icon.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KNOB_CATEGORIES, knobIcon, knobNameIcon, knobSearchNoun } from "../src/webview/shared/knob-categories";

type Schema = { $defs: { SessionConfigOptionCategory: { anyOf: { const?: string }[] } } };

const schema = JSON.parse(
  readFileSync(join(__dirname, "..", "node_modules/@agentclientprotocol/sdk/schema/v1/schema.json"), "utf8"),
) as Schema;
const defined = schema.$defs.SessionConfigOptionCategory.anyOf.flatMap((v) => v.const ?? []);

describe("option categories", () => {
  it("a model choice is a list to search, and no other is", () => {
    expect(knobSearchNoun("model")).toBe("model");
    expect([...Object.keys(KNOB_CATEGORIES).filter((c) => c !== "model"), undefined, "_vendor"].map(knobSearchNoun)).toEqual(
      Array(Object.keys(KNOB_CATEGORIES).length + 1).fill(null),
    );
  });

  it("are every category ACP defines, and no other", () => {
    expect(Object.keys(KNOB_CATEGORIES).sort()).toEqual([...defined].sort());
  });

  it("a missing, unknown or custom category shows the fallback", () => {
    expect([undefined, "loudness", "_vendor", "toString"].map(knobIcon)).toEqual(["gear", "gear", "gear", "gear"]);
  });

  it("speed shows its icon in place of its name, and no other category does", () => {
    expect(knobIcon("speed")).toBe("zap");
    expect(knobNameIcon("speed")).toBe("zap");
    expect([...Object.keys(KNOB_CATEGORIES).filter((c) => c !== "speed"), undefined, "_vendor"].map(knobNameIcon)).toEqual(
      Array(Object.keys(KNOB_CATEGORIES).length + 1).fill(null),
    );
  });
});
