// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The sessions' gates: the one way any door reaches an operation on a
// session's connection — the orchestrator's tool, over two lines per session
// the queue keeps. The attachment line orders what binds the session to its
// connection or rides it between turns: an open's attach (the ladder, the
// zero-turn re-mint with it), a reload, a roots re-apply, a knob set, a
// rename, an idle release, a fork, a delete, a close. The turn line holds
// the session's turn — one at a time, ACP's own rule; held words wait on the
// session's row and enter the line one by one. A turn starts only once the
// attachment line is idle, so nothing re-binds the session under a turn and
// no prompt fires into a replay; a knob set and a rename wait for the
// attachment line only — ACP lets a mode, an option or a title change land
// mid-turn. Every line's work but a delete or a close also enters behind
// what the session's agent's row holds right then — a restart, an upgrade, a
// login — so nothing binds a session to a connection being replaced; a delete
// ends the session's own work first and waits for the agent after, since it
// needs the agent; a close, the escape hatch, waits on nothing. What a
// session's own facts allow stays the store's to enforce: one turn at a time,
// never after a sign-out. What the two lines hold is the session's
// busy state for the views.
import { randomUUID } from "node:crypto";
import type { AgentViewState, QueuedPrompt, SessionWork } from "../shared/protocol";
import { endCursor, promptEdit, type ForkPlace } from "../shared/prompt-edit";
import { loadedHere } from "../shared/session-list";
import { forkRefusal } from "../shared/session-offers";
import { unlessAborted } from "./abort";
import { forkRefused } from "./session-refusals";
import { Cancelled, type Queue } from "./queue";
import type { SessionsStore } from "./sessions-store";
import type { PatchbayAgentId, PatchbaySessionId } from "../shared/ids";

/** The attachment line's work — everything a session's lines hold but its
 * turn. */
export type AttachWork = Exclude<SessionWork, "prompt" | "stopping">;

/** What the gates ask the orchestrator for. */
export interface SessionGateAsks {
  /** Connect on demand: opening a session whose agent may be off asks for
   * it — the orchestrator's agent lifecycle, with its in-pane connect
   * states; a running agent makes it a no-op. When the agent comes up, its
   * sessions on view attach (`reattachViewed`). */
  connect(patchbaySessionId: PatchbaySessionId): void;
  /** A failure no door hears — a background attach, a held prompt's turn,
   * an idle release — for the log. */
  failed(context: string, err: unknown): void;
  /** Settles once the work the agent's row holds now has left it. */
  agentSettled(patchbayAgentId: PatchbayAgentId): Promise<void>;
  /** Settles once the work it holds now that ends its connection has left
   * it — a terminal login that can take minutes isn't waited for. */
  connectionSettled(patchbayAgentId: PatchbayAgentId): Promise<void>;
  /** The conversations this window holds — what a fork reads whether a
   * session is loaded here, and where it ends. */
  held(): Pick<AgentViewState, "transcripts">;
}

export class SessionGates {
  /** Sessions whose root list moved under their running turn: the agent's
   * copy is re-applied once the turn ends, ahead of the next held words. */
  private readonly rootsWaiting = new Set<string>();
  private readonly idleTimer: ReturnType<typeof setInterval>;

  constructor(
    private readonly sessions: SessionsStore,
    private readonly attachLine: Queue<AttachWork, PatchbaySessionId>,
    private readonly turnLine: Queue<"prompt", PatchbaySessionId>,
    private readonly asks: SessionGateAsks,
    /** Attached sessions idle past this are released (session/close) by the
     * reaper and stay listed, re-attaching on the next open or prompt —
     * null: never. Read fresh on every sweep (store-truth: the orchestrator
     * hands in the Preferences read, so an edit applies to the very next
     * sweep, no reconstruction). */
    private readonly idleCloseMs: () => number | null,
  ) {
    // a sweep a minute — the setting is minute-grained
    this.idleTimer = setInterval(() => this.reap(), 60_000);
    this.idleTimer.unref?.();
  }

  dispose(): void {
    clearInterval(this.idleTimer);
  }

  /** What the session's lines hold — its busy state for the views. */
  busy(patchbaySessionId: PatchbaySessionId): SessionWork[] {
    const turn = this.turnLine.held(patchbaySessionId);
    const stopping = this.turnLine.windingDown(patchbaySessionId);
    return [
      ...this.attachLine.held(patchbaySessionId),
      ...(stopping ? turn.map((w): SessionWork => (w === "prompt" ? "stopping" : w)) : turn),
    ];
  }

  /** The user opened a session — drawer click, palette pick, "Open in new
   * window", a notification's Open. One ceremony, whatever the entrance:
   * the pointer moves (unless the session opens apart, in a panel
   * of its own, which renders it without the pointer), the session attaches, and an
   * off agent is asked for. */
  open(patchbaySessionId: PatchbaySessionId, opts: { apart?: boolean } = {}): void {
    if (opts.apart !== true) this.sessions.point(patchbaySessionId);
    void this.attachToView(patchbaySessionId).catch(() => {});
    this.asks.connect(patchbaySessionId);
  }

  /** Points the view at a session and attaches it — no connect: the two
   * entrances that must never spawn a process (the startup restore, "+"
   * focusing a live never-prompted session) come here. */
  activate(patchbaySessionId: PatchbaySessionId): void {
    this.sessions.point(patchbaySessionId);
    void this.attachToView(patchbaySessionId).catch(() => {});
  }

  /** A session a panel of its own shows again after a restart: attached,
   * the view's pointer left where it is — and no connect, as for every
   * entrance a restart makes by itself. */
  show(patchbaySessionId: PatchbaySessionId): void {
    void this.attachToView(patchbaySessionId).catch(() => {});
  }

  /** An agent came up: each of its sessions on view sat blank, with nothing
   * to attach to — each attaches now (one already attached costs nothing).
   * Settles once they all have. */
  async reattachViewed(patchbayAgentId: PatchbayAgentId): Promise<void> {
    await Promise.all(this.sessions.viewed(patchbayAgentId).map((patchbaySessionId) => this.attachToView(patchbaySessionId)));
  }

  /** A new session on the agent — once what its row holds that ends its
   * connection has left, so it never opens on a process an Upgrade, a
   * Restart or a Stop is about to take down. */
  async create(patchbayAgentId: PatchbayAgentId, agentName: string, cwd: string): Promise<PatchbaySessionId> {
    await this.asks.connectionSettled(patchbayAgentId);
    return this.sessions.createSession(patchbayAgentId, agentName, cwd);
  }

  /** "New session" for an agent whose never-prompted session lost its
   * connection: the row is still the new session — attached again (the
   * zero-turn rung mints it again, carrying what the user staged) and
   * pointed at. Throws, so the caller's connect pane can say why. */
  async revive(patchbaySessionId: PatchbaySessionId): Promise<void> {
    if (!(await this.attach(patchbaySessionId))) throw new Error(`session ${patchbaySessionId} could not be attached`);
    this.sessions.point(patchbaySessionId);
  }

  /** A prompt: a turn now, or its words held. The turn-start door — the
   * one adjudication every prompt passes, ahead of any transcript write or
   * wire call. Three reasons a turn can't start now, one outcome: the words
   * queue as visible held rows, never silently dropped. A turn on the line
   * (ACP is one prompt per turn) releases them when it ends; a sign-out
   * witnessed here releases them when a sign-in ends it (firing after it
   * would fabricate a user message into a wire the user signed out of —
   * any other lock holds nothing, the prompt is what reads it); words
   * already held ahead keep their order — this prompt joins the back. */
  prompt(patchbaySessionId: PatchbaySessionId, words: Omit<QueuedPrompt, "id">): Promise<void> {
    this.sessions.spendSuggestions(patchbaySessionId);
    const running = this.turnLine.held(patchbaySessionId).length > 0;
    const signedOut = this.sessions.signedOut(patchbaySessionId);
    // Sent while a Stop's pause holds the queue: these words go first, and
    // the held ones after them, as they would have.
    if (this.sessions.pausedByStop(patchbaySessionId)) {
      this.sessions.sendAheadOfPaused(patchbaySessionId, words);
      if (!running && !signedOut) this.drain(patchbaySessionId);
      return Promise.resolve();
    }
    if (running || signedOut || this.sessions.hasHeld(patchbaySessionId)) {
      this.sessions.hold(patchbaySessionId, words);
      // Held only by order — words whose release died with an earlier
      // window: the front goes now; this prompt fires after them, one per
      // turn end.
      if (!running && !signedOut) this.drain(patchbaySessionId);
      return Promise.resolve();
    }
    return this.turn(patchbaySessionId, words);
  }

  /** The user sends held words that wait on them — a cut turn's, or the
   * front of what a Stop paused: they take their place in the held ones,
   * and go when the session can take a turn. */
  sendHeld(patchbaySessionId: PatchbaySessionId, promptId: string): void {
    if (this.sessions.releaseHeld(patchbaySessionId, promptId)) this.drain(patchbaySessionId);
  }

  /** The user removes a held prompt. A cut turn's words were what the
   * ones behind them waited on: those go now, as they would have. */
  removeHeld(patchbaySessionId: PatchbaySessionId, promptId: string): void {
    if (this.sessions.removeQueuedPrompt(patchbaySessionId, promptId)?.cut === true) this.drain(patchbaySessionId);
  }

  /** Stop: the session's turn ends, and its held words pause — Stop means
   * stop, so nothing held goes on its own after it (that would restart what
   * the user just ended), and nothing the user wrote is lost: the words
   * wait for the user's Send, or go after a prompt the user sends. A turn
   * already told to stop, still owed its agent's answer, ends here at this
   * Stop. */
  stop(patchbaySessionId: PatchbaySessionId): Promise<void> {
    this.sessions.pauseHeld(patchbaySessionId);
    this.sessions.endStoppedTurn(patchbaySessionId);
    return this.turnLine.end(patchbaySessionId, "stop");
  }

  /** Reload: the running turn ends — its words kept, if they never reached
   * the wire — and the session is read again from its agent; held words go
   * once it is back. A repeat joins. */
  async reload(patchbaySessionId: PatchbaySessionId): Promise<void> {
    await this.attachLine.run(
      patchbaySessionId,
      "reload",
      async (signal) => {
        await this.turnLine.end(patchbaySessionId, "reload");
        // The re-attach sends the whole root list: a change the turn held
        // back goes with it.
        this.rootsWaiting.delete(patchbaySessionId);
        await this.sessions.reload(patchbaySessionId, signal);
      },
      "reload",
      this.agentWork(patchbaySessionId),
    );
    this.drain(patchbaySessionId);
  }

  /** Fork: a new session the agent seeds with this one's context — this
   * one stays as it is — cut at `place`. Refused before anything moves
   * where the session can't be forked now (session-offers.ts): its agent
   * doesn't offer it, its conversation isn't loaded here, or a turn is
   * underway on it. Otherwise on this session's attachment line, behind
   * what its agent's row holds — no turn starts while the fork is there —
   * and this session attaches first, so its agent holds the context it
   * forks. The cut is read then, from the cursors the agent announced on
   * that attachment: before a prompt, the one there, or the fork is
   * refused; at the end, the one after the last thing the transcript
   * holds, or none, and the agent cuts. The fork then opens like any
   * session. */
  async fork(patchbaySessionId: PatchbaySessionId, title: string, place: ForkPlace): Promise<PatchbaySessionId> {
    const refused = forkRefusal(this.sessions.offers(patchbaySessionId), {
      busy: this.busy(patchbaySessionId),
      loaded: loadedHere(this.asks.held(), patchbaySessionId),
    });
    if (refused !== null) throw forkRefused(refused);
    const forkId = await this.attachLine.run(
      patchbaySessionId,
      "fork",
      async (signal) => {
        const opened = await this.sessions.hydration(patchbaySessionId, signal);
        if (!opened.attached) throw new Error(`the session couldn't be opened to fork it: ${opened.why}`);
        return this.sessions.fork(patchbaySessionId, title, signal, this.cutAt(patchbaySessionId, place));
      },
      "fork",
      this.agentWork(patchbaySessionId),
    );
    this.open(forkId);
    return forkId;
  }

  /** The cursor a fork at `place` sends — undefined: none, the agent cuts. */
  private cutAt(patchbaySessionId: PatchbaySessionId, place: ForkPlace): string | undefined {
    const blocks = this.asks.held().transcripts[patchbaySessionId] ?? [];
    const cursors = this.sessions.placedCursors(patchbaySessionId);
    if (place === "end") return endCursor(blocks, cursors);
    const edit = promptEdit(blocks, cursors, place.prompt);
    if (edit?.kind !== "fork") throw new Error("the agent offers no place to fork before this prompt");
    return edit.cursorId;
  }

  /** Delete: everything the session's lines hold ends — its turn told to
   * stop, its attach work dropped — then, once what its agent's row holds
   * has settled, the agent removes it from its history. An agent that
   * doesn't offer it refuses before anything ends; one that refuses the
   * delete itself leaves the session where it was. */
  async delete(patchbaySessionId: PatchbaySessionId): Promise<void> {
    this.sessions.requireOffer(patchbaySessionId, "delete");
    await this.attachLine.cut(patchbaySessionId, "delete", async () => {
      await this.endTurnHere(patchbaySessionId, "delete");
      await this.agentWork(patchbaySessionId);
      await this.sessions.delete(patchbaySessionId);
      this.rootsWaiting.delete(patchbaySessionId);
    });
  }

  /** Close, where the agent offers it — refused before anything ends
   * anywhere else: everything the session's lines hold ends, then the
   * session closes. It waits on nothing its agent does: a hung restart
   * never keeps a session open. */
  async close(patchbaySessionId: PatchbaySessionId): Promise<void> {
    this.sessions.requireOffer(patchbaySessionId, "close");
    this.rootsWaiting.delete(patchbaySessionId);
    await this.attachLine.cut(patchbaySessionId, "close", async () => {
      await this.endTurnHere(patchbaySessionId, "close");
      await this.sessions.close(patchbaySessionId);
    });
  }

  /** A rename rides the attachment, never the turn — ACP lets it land
   * mid-turn — so an attach's replay, which may carry the agent's earlier
   * title, never lands after it. A repeat of the same title joins. */
  async setTitle(patchbaySessionId: PatchbaySessionId, title: string): Promise<void> {
    this.sessions.requireOffer(patchbaySessionId, "setTitle");
    await this.attachLine.run(
      patchbaySessionId,
      "title",
      () => this.sessions.setTitle(patchbaySessionId, title),
      `title:${title}`,
      this.agentWork(patchbaySessionId),
    );
  }

  /** A knob set rides the attachment, not the turn: it waits for an
   * attach in flight — never for a turn. A repeat of the same set joins. */
  setKnob(patchbaySessionId: PatchbaySessionId, knobId: string, value: string | boolean): Promise<void> {
    return this.attachLine.run(
      patchbaySessionId,
      "knob",
      () => this.sessions.setKnob(patchbaySessionId, knobId, value),
      `knob:${knobId}:${String(value)}`,
      this.agentWork(patchbaySessionId),
    );
  }

  async addRoot(patchbaySessionId: PatchbaySessionId, path: string): Promise<void> {
    if (this.sessions.addRoot(patchbaySessionId, path)) await this.reapplyRoots(patchbaySessionId);
  }

  async removeRoot(patchbaySessionId: PatchbaySessionId, path: string): Promise<void> {
    if (this.sessions.removeRoot(patchbaySessionId, path)) await this.reapplyRoots(patchbaySessionId);
  }

  /** A workspace folder came or went: every attached session's list moved
   * — its servers told, the agent's copy re-applied, the same rung a
   * user-added root takes. */
  async reapplyWorkspaceRoots(): Promise<void> {
    for (const patchbaySessionId of this.sessions.attached()) {
      this.sessions.tellRoots(patchbaySessionId);
      await this.reapplyRoots(patchbaySessionId);
    }
  }

  /** What held the agent's prompts gave way — its lock cleared, or its
   * sign-out was replaced by a lock that holds nothing: each of its
   * sessions' held words go. An idle session has no coming turn end to
   * release them — without this, they would wait forever behind a sign-in
   * that already happened. */
  promptsReleased(patchbayAgentId: PatchbayAgentId): void {
    for (const patchbaySessionId of this.sessions.ofAgent(patchbayAgentId)) this.drain(patchbaySessionId);
  }

  /** Ends the session's turn without waiting for its agent's answer: the
   * session itself is going away (deleted, closed, erased, the window's
   * end), so nothing is left to show that answer. Its cancel still goes
   * out first. */
  private endTurnHere(patchbaySessionId: PatchbaySessionId, by: string): Promise<void> {
    const ended = this.turnLine.end(patchbaySessionId, by);
    this.sessions.endStoppedTurn(patchbaySessionId);
    return ended;
  }

  /** Ends every session's work — erase, the window's end. */
  endAll(): Promise<void> {
    this.rootsWaiting.clear();
    return Promise.all([
      this.attachLine.cutAll("close"),
      ...this.turnLine.holding().map((patchbaySessionId) => this.endTurnHere(patchbaySessionId, "close")),
    ]).then(() => {});
  }

  /** An open's attach: held words go once the session is attached — opening
   * is their release. A failure is logged: a blank pane and a working
   * Reload are the honest degraded state, never an error at a click. */
  private attachToView(patchbaySessionId: PatchbaySessionId): Promise<void> {
    return this.attach(patchbaySessionId)
      .then((attached) => {
        if (attached) this.drain(patchbaySessionId);
      })
      .catch((err: unknown) => this.asks.failed(`attach ${patchbaySessionId}`, err));
  }

  /** The session attached, if it can be — in the attachment line, an open
   * already there joined; at once when it already is and nothing waits. */
  private attach(patchbaySessionId: PatchbaySessionId): Promise<boolean> {
    if (this.sessions.isLive(patchbaySessionId) && this.attachLine.held(patchbaySessionId).length === 0) return Promise.resolve(true);
    return this.attachLine.run(
      patchbaySessionId,
      "open",
      (signal) => this.sessions.hydrate(patchbaySessionId, signal),
      "open",
      this.agentWork(patchbaySessionId),
    );
  }

  /** One turn on the turn line: the session attached first, then the
   * store's turn. Words that never became a user message are still the
   * user's and go back to the held ones — unless the user's own Stop,
   * Delete or Close ended them, which ends them too. However the turn ends,
   * what waited on it goes once it has left the line — but a failed turn
   * holds the words (firing them into whatever just failed would retry a
   * deterministic rejection forever), a stopped one releases only what was
   * asked after the Stop, and a reload, a delete or a close takes care of
   * its own. */
  private async turn(patchbaySessionId: PatchbaySessionId, words: Omit<QueuedPrompt, "id"> & { id?: string }): Promise<void> {
    let spent = false;
    try {
      await this.turnLine.run(
        patchbaySessionId,
        "prompt",
        async (signal) => {
          await unlessAborted(this.attach(patchbaySessionId), signal);
          await this.sessions.runTurn(patchbaySessionId, words, signal, () => (spent = true));
        },
        // never joined: each prompt is its own turn
        `prompt:${words.id ?? randomUUID()}`,
        Promise.all([this.attachLine.settled(patchbaySessionId), this.agentWork(patchbaySessionId)]),
      );
    } catch (err) {
      const by = err instanceof Cancelled ? err.by : null;
      if (!spent && (by === null || by === "reload")) this.sessions.reHold(patchbaySessionId, words);
      // A cut outcome settles at once, ahead of the turn winding down.
      if (by === null) await this.afterTurn(patchbaySessionId, false);
      else if (by === "stop") void this.afterTurn(patchbaySessionId, true).catch((failure: unknown) => this.asks.failed(`after turn ${patchbaySessionId}`, failure));
      throw err;
    }
    await this.afterTurn(patchbaySessionId, true);
  }

  /** What waited on a turn, once it has left the line: a root change made
   * under it first (the next prompt runs on the new list), then — `drain`
   * — the next held words. */
  private async afterTurn(patchbaySessionId: PatchbaySessionId, drain: boolean): Promise<void> {
    await this.turnLine.settled(patchbaySessionId);
    if (this.rootsWaiting.delete(patchbaySessionId)) {
      await this.reapplyRoots(patchbaySessionId).catch((err: unknown) => this.asks.failed(`roots ${patchbaySessionId}`, err));
    }
    if (drain) this.drain(patchbaySessionId);
  }

  /** The next held words start their turn, if the session can start one —
   * one per call; that turn's own end releases its successor. A turn on
   * the line, a sign-out or an agent not running holds them where they
   * are: words never spend into a connection that cannot take them, and a
   * turn that ended in an error holds them too (nothing calls this after
   * one) — auto-firing into whatever just failed would retry a
   * deterministic rejection forever. */
  private drain(patchbaySessionId: PatchbaySessionId): void {
    if (this.turnLine.held(patchbaySessionId).length > 0) return;
    if (!this.sessions.turnAllowed(patchbaySessionId)) return;
    const next = this.sessions.takeHeld(patchbaySessionId);
    if (next === undefined) return;
    this.turn(patchbaySessionId, next).catch((err: unknown) => this.asks.failed(`held prompt ${patchbaySessionId}`, err));
  }

  /** The agent's copy of a session's root list, re-applied in the
   * attachment line — or, under a turn, once that turn has ended. Each
   * change its own: one still waiting reads the list as it stands when it
   * runs, but one already running read it before the change. */
  private reapplyRoots(patchbaySessionId: PatchbaySessionId): Promise<void> {
    if (this.turnLine.held(patchbaySessionId).length > 0) {
      this.rootsWaiting.add(patchbaySessionId);
      return Promise.resolve();
    }
    return this.attachLine.run(
      patchbaySessionId,
      "roots",
      (signal) => this.sessions.reapplyRoots(patchbaySessionId, signal),
      `roots:${randomUUID()}`,
      this.agentWork(patchbaySessionId),
    );
  }

  /** Settles once the work its agent's row holds right now has left it —
   * what a session's work enters behind. */
  private agentWork(patchbaySessionId: PatchbaySessionId): Promise<void> | undefined {
    const patchbayAgentId = this.sessions.agentFor(patchbaySessionId);
    return patchbayAgentId === undefined ? undefined : this.asks.agentSettled(patchbayAgentId);
  }

  /** The resource timer's sweep: a session the store calls idle is
   * released in its attachment line — only when nothing at all is on its
   * lines. */
  private reap(): void {
    const idleCloseMs = this.idleCloseMs();
    if (idleCloseMs === null) return;
    for (const patchbaySessionId of this.sessions.idle(idleCloseMs)) {
      if (this.busy(patchbaySessionId).length > 0) continue;
      this.attachLine
        .run(patchbaySessionId, "release", () => this.sessions.release(patchbaySessionId, "idle"), "release", this.agentWork(patchbaySessionId))
        .catch((err: unknown) => this.asks.failed(`release ${patchbaySessionId}`, err));
    }
  }
}
