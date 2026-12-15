// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

import { describe, expect, it } from "vitest";
import type { PermissionOptionView, Settlement, WriteChoice } from "../src/shared/protocol";
import { optionAllows } from "../src/shared/protocol";
import { optionWords, settledTone, settledWords, writeAllows, writeWords } from "../src/webview/agent-view/chat/settlement";

const allowOnce: PermissionOptionView = { optionId: "allow_once", label: "Allow once", kind: "allow_once" };
const reject: PermissionOptionView = { optionId: "reject_once", label: "Reject", kind: "reject_once" };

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

  it("mark what went through, what was refused, and what no one decided", () => {
    expect(settledTone<PermissionOptionView>({ status: "decided", by: "rule", choice: allowOnce, why: [] }, optionAllows)).toBe("allowed");
    expect(settledTone<PermissionOptionView>({ status: "decided", by: "user", choice: reject }, optionAllows)).toBe("refused");
    expect(settledTone<WriteChoice>({ status: "decided", by: "user", choice: { accepted: false } }, writeAllows)).toBe("refused");
    expect(settledTone<WriteChoice>({ status: "stopped" }, writeAllows)).toBe("undecided");
  });
});
