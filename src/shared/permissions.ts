// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The answers the Permissions page sets for an agent's own requests, as
// every surface names them: what a card says decided it, what the page
// offers.
import type { RuleVerdictView } from "./protocol";

export const PERMISSION_ANSWER: Readonly<Record<RuleVerdictView, string>> = { ask: "Ask", allow: "Allow", deny: "Reject" };

/** The answers in the order a choice offers them: as now first. */
export const PERMISSION_ANSWERS = ["ask", "allow", "deny"] as const satisfies readonly RuleVerdictView[];
