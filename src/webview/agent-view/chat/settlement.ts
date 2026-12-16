// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// How a settled decision card says it ended — one phrase, the same on its
// folded line and on the whole card.
import type { PermissionOptionView, Settlement, WriteChoice } from "../../../shared/protocol";

/** What was picked and who picked it — the user, or each rule that decided,
 * by name — or how it ended with no one deciding. */
export function settledWords<C>(settlement: Settlement<C>, said: (choice: C) => string): string {
  switch (settlement.status) {
    case "stopped":
      return "Cancelled — stopped before anyone answered";
    case "withdrawn":
      return "Withdrawn by the agent";
    case "decided":
      if (settlement.by === "user") return `${said(settlement.choice)} — by you`;
      return settlement.why.length === 0 ? `${said(settlement.choice)} — by rule` : `${said(settlement.choice)} — by rule: ${settlement.why.join("; ")}`;
  }
}

/** A permission card's option, as its line names it: the label it was
 * offered under. */
export const optionWords = (option: PermissionOptionView): string => option.label;

export const writeWords = (choice: WriteChoice): string => (choice.accepted ? "Accepted" : "Rejected");
export const writeAllows = (choice: WriteChoice): boolean => choice.accepted;
