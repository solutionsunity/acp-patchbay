// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What a refused session operation says — the host's words for the reasons
// the shared readings give, which the views read without words. A refusal
// names the request the agent doesn't offer by the SDK's own method table.
import { methods } from "./acp";
import type { ForkRefusal, SessionOffers } from "../shared/session-offers";

/** The request each session offer sends — what a refusal names. */
const OFFER_METHODS: Readonly<Record<keyof SessionOffers, string>> = {
  fork: methods.agent.session.fork,
  setTitle: methods.agent.session.setTitle,
  delete: methods.agent.session.delete,
  close: methods.agent.session.close,
};

/** An offer the session's agent doesn't make, refused. */
export function offerRefusal(offer: keyof SessionOffers): string {
  return `the agent doesn't offer ${OFFER_METHODS[offer]}`;
}

const FORK_REFUSALS: Readonly<Record<ForkRefusal, string>> = {
  unoffered: offerRefusal("fork"),
  unloaded: "the session isn't loaded in this window — open it first",
  turn: "a turn is underway on it — fork once it ends",
};

/** A fork that can't start now, refused. */
export function forkRefused(refusal: ForkRefusal): Error {
  return new Error(FORK_REFUSALS[refusal]);
}
