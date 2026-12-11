// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The authority table for agent auth state — the auth sibling of
// capabilities.ts's CAPABILITY_PROOFS: one place that knows which fact may
// move the locked/unlocked state, so no call site anywhere decides what a
// wire fact means for auth. Callers report evidence; this module returns
// the transition (or "unchanged"), and the orchestrator's single writer
// applies it.
//
// The core rule is evidence bearing. An RPC settling `auth_required` is
// always bearing (the wire said locked). An RPC *succeeding* bears only on
// the lock it contradicts: `session/prompt` exercises credentials on every
// agent, so it clears any lock; any other method's success clears only a
// lock that same method raised (a strict agent's session/new failure is
// honestly contradicted by a later session/new success). A method that
// never raised the lock proves nothing by succeeding — lazy-auth agents
// pass session/new without credentials, so its success must never clear a
// witnessed logout or a prompt-raised lock. `logout` succeeding is itself
// a lock: the user's explicit action, the strongest evidence there is.
// Patchbay's own login flows (authenticate round-trip, terminal login
// exiting 0) are affirmative auth actions and clear any lock.
//
// The second rule is evidence ordering. A wire success is earned when the
// call leaves, not when it settles: a prompt that left on valid
// credentials and finished after a lock was raised — a sibling session's
// -32000, a witnessed logout — says nothing about that lock. So a success
// bears on a lock only if its RPC started after the lock's `at`; older
// evidence never overwrites newer state. A wire `auth_required` needs no
// ordering: whenever it settles, the wire said locked.
//
// The third rule is the agent's own word (`auth/status`). It is evidence,
// weighed like any other: `unauthenticated` raises a lock where none
// stands; `authenticated` (or `not_required`) says credentials are there,
// not that they work, so it clears a lock only where it reports a sign-in —
// the agent's previous word on this connection was `unauthenticated`, the
// lock was its own word, or the lock is a witnessed logout (credentials
// present again since). A lock a real request's `auth_required` raised
// stays until a request or a login proves otherwise. `unknown` bears
// nothing.
//
// What a lock does to prompts is decided here too (`holdsPrompts`), so
// the turn-start door, the store's turn and the composer all read one
// answer.
import { methods } from "./acp";
import type { AuthState } from "./readers/auth-status";

/** A standing reason the agent is unusable without login. `loggedOut` is
 * patchbay-witnessed (the logout round-trip succeeded); `authRequired`
 * carries the method whose failure raised it — the key the same-method
 * clearing rule matches against. Persisted per agent (machine store) so a
 * reload or reconnect cannot launder it: the wire has no query that would
 * let this state be re-read, so the witnessed event is the only truth. */
export type AuthLock =
  | { kind: "loggedOut"; reason: string; at: string }
  | { kind: "authRequired"; method: string; reason: string | null; at: string };

export type AuthEvidence =
  /** An outgoing agent RPC settled successfully. `startedAt` is when the
   * call left — the moment the credentials it proves were exercised. */
  | { kind: "rpcOk"; method: string; startedAt: string }
  /** An outgoing agent RPC settled `auth_required` (-32000). */
  | { kind: "authRequired"; method: string; reason: string | null }
  /** A terminal login flow (recipe or typed method) exited 0. */
  | { kind: "loginOk" }
  /** A terminal login flow exited non-zero. */
  | { kind: "loginFailed"; reason: string }
  /** The agent said where it stands (`auth/status`, `auth/status_update`).
   * `previous`: what it last said on this connection — null for its first
   * word; `at`: when the word was earned (an answer's call leaving, an
   * update's arrival). */
  | { kind: "statusReport"; state: AuthState; previous: AuthState | null; at: string };

export const LOGGED_OUT_REASON =
  "logged out — the process was disconnected to clear its session; Connect to use this agent again";

/** Methods whose *success* exercises credentials on every agent and so
 * clears any lock. `authenticate` is the spec's own login call; a
 * completed prompt is the one wire fact even a lazy-auth agent cannot
 * produce while logged out (it is where such agents raise -32000). */
const CLEARS_ANY_LOCK = new Set<string>([
  methods.agent.authenticate,
  methods.agent.session.prompt,
]);

/** The lock a terminal login failure raises — a local method name, chosen
 * so no wire method's success can same-method-clear it (only an
 * affirmative login or a real prompt can). */
const TERMINAL_LOGIN = "terminal-login";

/** The lock the agent's own `unauthenticated` raises — local, like the
 * terminal login's, so no wire method's success (`auth/status` itself
 * included) can same-method-clear it. */
const AGENT_REPORT = "agent-report";

/** What the agent's `unauthenticated` lock says on the card. */
export const AGENT_REPORT_REASON = "the agent reports that it needs a sign-in";

/** Whether a lock holds the agent's prompts instead of sending them. Only
 * a witnessed logout does: the user signed out here, and only a sign-in
 * undoes that. Every other lock is a request's or the agent's word about
 * credentials patchbay cannot read — they may live in the agent's own
 * config, or be fixed outside patchbay — and a prompt is the one thing
 * that reads them: it completes and clears the lock, or fails and raises
 * it again. Holding prompts under such a lock would leave an agent whose
 * credentials work no way to show it. */
export function holdsPrompts(lock: AuthLock | null): boolean {
  return lock?.kind === "loggedOut";
}

export type AuthTransition =
  | { changed: false }
  | { changed: true; lock: AuthLock | null };

/** Pure transition: current lock × evidence → next lock. Illegal or
 * non-bearing evidence yields `changed: false` — never a silent write. */
export function applyAuthEvidence(
  current: AuthLock | null,
  evidence: AuthEvidence,
  at: string,
): AuthTransition {
  switch (evidence.kind) {
    case "authRequired": {
      // The wire said locked — always bearing. A null wire reason keeps a
      // standing authRequired lock's reason (the agent's earlier
      // instruction beats no guidance) — but never the logout text: "the
      // process was disconnected; Connect to use it" on a running card
      // would be a lying instruction.
      const reason =
        evidence.reason ?? (current?.kind === "authRequired" ? current.reason : null);
      if (
        current?.kind === "authRequired" &&
        current.method === evidence.method &&
        current.reason === reason
      ) {
        return { changed: false };
      }
      return { changed: true, lock: { kind: "authRequired", method: evidence.method, reason, at } };
    }
    case "loginFailed":
      return {
        changed: true,
        lock: { kind: "authRequired", method: TERMINAL_LOGIN, reason: evidence.reason, at },
      };
    case "loginOk":
      return current === null ? { changed: false } : { changed: true, lock: null };
    case "statusReport": {
      if (evidence.state === "unauthenticated") {
        return current === null ? { changed: true, lock: { kind: "authRequired", method: AGENT_REPORT, reason: AGENT_REPORT_REASON, at } } : { changed: false };
      }
      if (evidence.state === "unknown" || current === null) return { changed: false };
      // earned before the lock: bears nothing on it
      if (evidence.at <= current.at) return { changed: false };
      const signedIn =
        evidence.previous === "unauthenticated" ||
        current.kind === "loggedOut" ||
        (current.kind === "authRequired" && current.method === AGENT_REPORT);
      return signedIn ? { changed: true, lock: null } : { changed: false };
    }
    case "rpcOk": {
      if (evidence.method === methods.agent.logout) {
        // Logout succeeding is not a clear — it is the strongest lock.
        if (current?.kind === "loggedOut") return { changed: false };
        return { changed: true, lock: { kind: "loggedOut", reason: LOGGED_OUT_REASON, at } };
      }
      if (current === null) return { changed: false };
      // Earned before the lock existed (or in the same instant): the
      // success predates what it would clear and bears nothing on it.
      if (evidence.startedAt <= current.at) return { changed: false };
      if (CLEARS_ANY_LOCK.has(evidence.method)) return { changed: true, lock: null };
      // Same-method contradiction: the method that raised the lock now
      // succeeded. Anything else — session/new on a lazy-auth agent being
      // the canonical case — bears nothing and is ignored.
      if (current.kind === "authRequired" && current.method === evidence.method) {
        return { changed: true, lock: null };
      }
      return { changed: false };
    }
  }
}
