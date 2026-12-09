// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The ACP SDK, at the one entrypoint patchbay speaks it through. The SDK's
// default entrypoint is the stable protocol alone, and its client checks
// what an agent sends against that; patchbay uses surfaces still marked
// unstable (UNSTABLE_SURFACES below), so every protocol type and the client
// connection come from the unstable entrypoint — one choice, made here, so
// no two files see two different protocols.
export * from "@agentclientprotocol/sdk/unstable";

/** The surfaces patchbay uses that the protocol still marks unstable, each
 * by the name the protocol's schema gives it, with the RFD it comes from —
 * null for one no RFD carries (the schema marks it unstable, and nothing
 * proposes it), whose only watch is the SDK's schema.
 * When an RFD reaches Completed its surface joins the stable schema and
 * leaves this list; when one is withdrawn, what patchbay built on it goes
 * with it. One is read only to be carried: it sits behind a client
 * capability patchbay doesn't declare, so an agent that sends it anyway is
 * shown as it sent it. */
export const UNSTABLE_SURFACES = {
  "session/fork": { rfd: "session-fork", use: "Fork: a session copied, to continue apart" },
  "session/set_title": { rfd: "session-set-title", use: "Rename: the agent stores the title the user typed" },
  Usage: { rfd: null, use: "the token counts a turn's answer carries" },
  cursor_update: { rfd: "session-cursors", use: "carried" },
  prompt_suggestions_update: { rfd: "prompt-suggestions", use: "the prompts the composer offers while its box is empty" },
} as const satisfies Record<string, { rfd: string | null; use: string }>;
