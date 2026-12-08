// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A tool call's content as its card shows it: a reference to another session
// is the sub-agent patchbay knows by that id, or says it isn't one.
import { describe, expect, it } from "vitest";
import { toolContentOf, type ImageStash } from "../src/orchestrator/content-parts";
import type { PatchbaySessionId } from "../src/shared/ids";

const noImages: ImageStash = { id: () => "img", onError: () => {} };

describe("toolContentOf", () => {
  it("a session reference is the sub-agent patchbay holds by that id (#197)", () => {
    const subagentOf = (sessionId: string) => (sessionId === "child-1" ? ("s1/child-1" as PatchbaySessionId) : undefined);
    expect(toolContentOf([{ type: "session", sessionId: "child-1" }], noImages, subagentOf)).toEqual([{ kind: "session", id: "s1/child-1" }]);
  });

  it("…and a session this window doesn't hold is named as unknown, not dropped", () => {
    expect(toolContentOf([{ type: "session", sessionId: "elsewhere" }], noImages, () => undefined)).toEqual([{ kind: "session", id: null }]);
  });
});
