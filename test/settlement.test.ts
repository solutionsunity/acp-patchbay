// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

import { describe, expect, it } from "vitest";
import type { PermissionOptionView, Settlement, WriteChoice } from "../src/shared/protocol";
import { optionWords, settledWords, writeWords } from "../src/webview/agent-view/chat/settlement";

const allowOnce: PermissionOptionView = { optionId: "allow_once", label: "Allow once", kind: "allow_once" };

describe("a settled card's words", () => {
  it("say what was picked and who picked it — the user, or each rule by name", () => {
    expect(settledWords<PermissionOptionView>({ status: "decided", by: "user", choice: allowOnce }, optionWords)).toBe("Allow once — by you");
    expect(
      settledWords<PermissionOptionView>(
        { status: "decided", by: "rule", choice: allowOnce, why: ['"Always allow terminal commands" is on'] },
        optionWords,
      ),
    ).toBe('Allow once — by rule: "Always allow terminal commands" is on');
    expect(
      settledWords<WriteChoice>({ status: "decided", by: "rule", choice: { accepted: true }, why: ['"Workspace" is approved on Edits', '"Temp" is approved on Edits'] }, writeWords),
    ).toBe('Accepted — by rule: "Workspace" is approved on Edits; "Temp" is approved on Edits');
  });

  // The defect these words replace: a card no one decided read "(rule)".
  it("never name a rule for a card no one decided", () => {
    const stopped: Settlement<PermissionOptionView> = { status: "stopped" };
    const withdrawn: Settlement<PermissionOptionView> = { status: "withdrawn" };
    expect(settledWords(stopped, optionWords)).toBe("Cancelled — stopped before anyone answered");
    expect(settledWords(withdrawn, optionWords)).toBe("Withdrawn by the agent");
    expect(settledWords<WriteChoice>({ status: "withdrawn" }, writeWords)).not.toMatch(/rule|Rejected/);
  });
});
