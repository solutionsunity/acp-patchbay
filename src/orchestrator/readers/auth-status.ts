// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// An agent's own word on its sign-in — the answer to `auth/status` and the
// `auth/status_update` it sends when that changes, one shape, read here
// once. `authenticated` says credentials are there, not that they work; the
// auth authority weighs it with what the agent's requests show. The
// accounts are for display alone: nothing decides anything by them, and
// they are never written to a log.
import type { AuthAccountView } from "../../shared/protocol";
import type { Note } from "./notes";
import { isString, record } from "./wire-shape";

/** The agent's state, as ACP names it — a word it doesn't know reads as
 * `unknown`, as the spec has a client read it. */
export type AuthState = "authenticated" | "unauthenticated" | "not_required" | "unknown";

export interface AuthStatusFact {
  state: AuthState;
  /** The accounts the agent has configured, as it describes them. */
  accounts: readonly AuthAccountView[];
}

const STATES: ReadonlySet<string> = new Set(["authenticated", "unauthenticated", "not_required", "unknown"]);

export function readAuthStatus(raw: unknown, note: Note): AuthStatusFact {
  const r = record(raw);
  const said = r?.state;
  let state: AuthState = "unknown";
  if (isString(said) && STATES.has(said)) state = said as AuthState;
  else note(`auth status: a state patchbay doesn't know (${JSON.stringify(said ?? null)}) — read as unknown`);
  const listed = Array.isArray(r?.accounts) ? r.accounts : [];
  const accounts = listed.flatMap((entry): AuthAccountView[] => {
    const a = record(entry);
    if (a === null || !isString(a.label) || a.label.trim() === "") {
      note("auth status: an account without a label — not shown");
      return [];
    }
    const text = (field: string) => (isString(a[field]) && (a[field] as string).trim() !== "" ? { [field]: a[field] as string } : {});
    return [{ label: a.label, active: a.active === true, ...text("description"), ...text("name"), ...text("email"), ...text("organization") }];
  });
  return { state, accounts };
}
