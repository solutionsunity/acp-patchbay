// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The composer's gate as a pure function — the agent-view sibling of
// settings' card-controls.ts, extracted for the same reason: states of the
// facts it consumes get named in tests instead of living as an inline
// render expression nobody can sweep. Born of a caught miss: when
// running-but-logged-out became a designed, durable state, the inline gate
// still encoded running≈usable and let a prompt fire into a locked agent.
// A UX courtesy, not the invariant — the session gates' turn-start door
// holds the words (a signed-out agent's prompts queue instead of firing),
// and the sessions store refuses a turn after a sign-out whatever reaches
// it. Any other lock leaves the box open with the login pointer beside the
// words: a prompt is what tells whether the credentials work.
import { turnUnderway, type AgentSummary, type ChatConnectView, type SessionSummary } from "../../../shared/protocol";

export interface ComposerControls {
  /** Input + send accept text: a session is open, its agent runs, and its
   * prompts aren't held — a signed-out agent's prompts would queue at the
   * turn-start door instead of sending, so the box says why up front. */
  enabled: boolean;
  /** The Stop role of the send button: a turn is underway on a running
   * process — on the wire, or still waiting for its session to attach — so
   * there is something to stop. Deliberately blind to the
   * auth lock — the lock is per agent, the turn is per session, and a
   * sibling session's `auth_required` mid-turn must not strand this one's
   * only exit. Sending and stopping have opposite preconditions. */
  stop: boolean;
  /** The send button's role: Send, or — while a turn is underway on the
   * session — Stop, which reads "stopping" once told to stop while the
   * agent still owes the answer that ends the turn (Stop again ends it
   * here). Disabled by its role's own gate: `enabled` to send, `stop` to
   * stop. */
  button: { role: "send" | "stop" | "stopping"; disabled: boolean };
  placeholder: string;
}

/** A new chat is in flight: the connect pane is up for a *New chat*, not
 * for re-opening an existing session. While it holds, the view has no
 * active session — the pane says what the agent is busy with and the box
 * is locked, saying the chat is starting, so nothing typed can land in the
 * session that was open before the click. */
export function newChatInFlight(connect: ChatConnectView | null | undefined): boolean {
  return connect !== null && connect !== undefined && connect.forPatchbaySessionId === undefined;
}

export function composerControls(
  session: SessionSummary | null,
  agent: AgentSummary | null,
  incoming: boolean,
): ComposerControls {
  const needsAuth = agent?.needsAuth === true;
  const running = session !== null && agent?.status === "running";
  const enabled = running && !agent.promptsHeld;
  const stop = running && turnUnderway(session);
  const underway = session !== null && turnUnderway(session);
  const role = !underway ? "send" : session.busy.includes("stopping") ? "stopping" : "stop";
  const button = { role, disabled: role === "send" ? !enabled : !stop } as const;
  const placeholder = enabled
    ? needsAuth
      ? `${agent!.name} may need login — send to check, or Log in on its card in Settings › Agents`
      : `Message ${agent!.name} — / commands · @ context`
    : incoming
      ? `Starting ${agent?.name ?? "a chat"}…`
      : needsAuth && agent !== null
        ? `${agent.name} needs login — Log in on its card in Settings › Agents`
        : "Connect an agent to start";
  return { enabled, stop, button, placeholder };
}

/** Why a sent prompt can't come back into the composer — taking a held one
 * back, or reusing an earlier one: it lands only in an empty box, since
 * merging two messages into one is the user's call, made with Copy. */
export const COMPOSER_HAS_TEXT = "Composer has text — send or clear it first, or Copy";
