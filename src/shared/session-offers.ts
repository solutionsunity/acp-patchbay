// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What the session menu offers on a session — what its agent declares in
// its handshake, and nothing patchbay stands in for. One reading for the
// menu, which offers these, and for the sessions store, which refuses
// anything else. The capability matrix shows what was collected about an
// agent; it decides nothing, so only the declared column is read here.
// A fork asks one thing more of the session itself: that it can be taken
// whole, as shown, right now.
import { turnUnderway, type CapabilityMatrix, type SessionWork } from "./protocol";

export interface SessionOffers {
  /** ACP's `session/fork`: a new session the agent seeds with this one's
   * context; this one stays as it is. */
  fork: boolean;
  /** ACP's `session/set_title`: the agent stores the title the user typed
   * and stops replacing it with ones it generates. */
  setTitle: boolean;
  /** ACP's `session/delete`: the agent removes the session from its
   * history, and patchbay forgets what it kept for it. */
  delete: boolean;
  /** ACP's `session/close`: the agent stops the session's work and frees
   * what it holds for it. The session leaves the list — an agent that lists
   * its sessions lists it again at the next read — and patchbay keeps what
   * it saved for it. */
  close: boolean;
}

/** An agent not yet heard from offers nothing. */
export function sessionOffers(matrix: CapabilityMatrix | undefined): SessionOffers {
  if (matrix === undefined) return { fork: false, setTitle: false, delete: false, close: false };
  return {
    fork: matrix["session.fork"].declared,
    setTitle: matrix["session.title"].declared,
    delete: matrix["session.delete"].declared,
    close: matrix["session.close"].declared,
  };
}

/** Why a fork of the session can't start now. */
export type ForkRefusal =
  /** its agent doesn't offer forking */
  | "unoffered"
  /** its conversation isn't loaded in this window */
  | "unloaded"
  /** a turn is underway on it */
  | "turn";

/** Why a fork of the session can't start now — Fork in its menu, Edit on
 * one of its prompts — or null when it can: its agent offers forking, its
 * conversation is loaded in this window (`loaded`), and no turn is underway
 * on it, so what the fork takes is what the window shows, complete. One
 * reading for the views, which offer a fork only when it is null, and for
 * the host, which refuses saying why. */
export function forkRefusal(offers: SessionOffers, session: { busy: readonly SessionWork[]; loaded: boolean }): ForkRefusal | null {
  if (!offers.fork) return "unoffered";
  if (!session.loaded) return "unloaded";
  if (turnUnderway(session)) return "turn";
  return null;
}
