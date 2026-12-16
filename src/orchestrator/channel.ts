// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Host side of one webview channel: canonical state + revision counter + patch
// bus. vscode-free (structural WebviewLike) so the whole state machine is
// unit-testable; the vscode glue lives in webview-host.ts.
import type {
  Action,
  CoalesceHook,
  HostToView,
  ViewToHost,
} from "../shared/protocol";
import { CoalescingBus } from "./bus";

export interface WebviewLike {
  postMessage(message: unknown): Thenable<boolean>;
}

/** The state-agnostic face a webview binding needs (see webview-host.ts). */
export interface ChannelEndpoint {
  attach(view: WebviewLike): void;
  detach(view: WebviewLike): void;
  handleViewMessage(msg: ViewToHost): void;
}

export class ChannelHost<S, E> {
  private state: S;
  private rev = 0;
  /** Every attached webview mirrors the same canonical state — the sidebar
   * view, a detached editor panel, the sessions' own panels. Patches broadcast;
   * a snapshot also broadcasts (it discards the shared patch buffer, so a
   * one-view snapshot would silently starve the others). */
  private views = new Set<WebviewLike>();
  /** Highest rev acked by any view — a test-surface signal (waitForApplied,
   * electron roundtrip tests run one view), deliberately not per-view. */
  private lastAckedRev = -1;
  private readonly bus: CoalescingBus<E>;
  private ackWaiters: Array<{ rev: number; resolve: (rev: number) => void }> = [];
  private changeListeners = new Set<() => void>();
  private attachmentListeners = new Set<(attached: boolean) => void>();

  constructor(
    initial: S,
    private readonly reduce: (state: S, event: E) => S,
    coalesce: CoalesceHook<E>,
    private readonly onAction: (action: Action) => void,
    intervalMs?: number,
  ) {
    this.state = initial;
    this.bus = new CoalescingBus<E>(
      (events) => this.sendPatch(events),
      coalesce,
      intervalMs,
    );
  }

  /** Canonical state — always current, independent of webview lifecycle. */
  get current(): S {
    return this.state;
  }

  get revision(): number {
    return this.rev;
  }

  /** Advance canonical state and schedule the patch. */
  emit(...events: E[]): void {
    for (const event of events) {
      this.state = this.reduce(this.state, event);
      this.bus.emit(event);
    }
    for (const listener of this.changeListeners) listener();
  }

  /** Advance canonical state *without* scheduling a patch — a silent window
   * (session/load replay): the view is brought back in sync wholesale by
   * `resync()`, never patch-by-patch. Canonical state stays truthful
   * throughout, so a webview mounting mid-window snapshots honestly. */
  emitSilent(...events: E[]): void {
    for (const event of events) {
      this.state = this.reduce(this.state, event);
    }
    for (const listener of this.changeListeners) listener();
  }

  /** Closes a silent window: the attached webview gets canonical state
   * wholesale. Snapshot semantics already guarantee the pending patch
   * buffer is folded in (it reduced into canonical at emit time). */
  resync(): void {
    this.sendSnapshot();
  }

  /** Native surfaces (status bar) need to react to canonical state
   * without being a webview — independent of the single `view` attachment
   * above, and of the coalesced patch stream. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  flushNow(): void {
    this.bus.flushNow();
  }

  /** True while a webview is attached — the disposal-settled signal the
   * electron tests poll instead of guessing with fixed sleeps. */
  get attached(): boolean {
    return this.views.size > 0;
  }

  attach(view: WebviewLike): void {
    const wasAttached = this.attached;
    this.views.add(view);
    this.lastAckedRev = -1;
    if (!wasAttached) for (const l of this.attachmentListeners) l(true);
  }

  detach(view: WebviewLike): void {
    this.views.delete(view);
    if (this.views.size === 0) {
      this.lastAckedRev = -1;
      for (const l of this.attachmentListeners) l(false);
    }
  }

  /** Fires on the 0↔1 transitions of attached webviews — the signal for
   * host-side work that exists only to serve a visible surface (the
   * settings defaults editor's throwaway sessions end with the panel). */
  onAttachment(listener: (attached: boolean) => void): () => void {
    this.attachmentListeners.add(listener);
    return () => this.attachmentListeners.delete(listener);
  }

  handleViewMessage(msg: ViewToHost): void {
    switch (msg.kind) {
      case "ready":
      case "resnapshot":
        this.sendSnapshot();
        break;
      case "applied":
        this.lastAckedRev = msg.rev;
        this.ackWaiters = this.ackWaiters.filter((w) => {
          if (msg.rev >= w.rev) {
            w.resolve(msg.rev);
            return false;
          }
          return true;
        });
        break;
      case "action":
        this.onAction(msg.action);
        break;
    }
  }

  /** Resolves when the attached webview has acked the given revision (default: current). */
  waitForApplied(rev: number = this.rev): Promise<number> {
    if (this.lastAckedRev >= rev) return Promise.resolve(this.lastAckedRev);
    return new Promise((resolve) => this.ackWaiters.push({ rev, resolve }));
  }

  private sendSnapshot(): void {
    if (this.views.size === 0) return;
    // Buffered events are already folded into canonical state — a patch after
    // this snapshot would double-apply them. Recovery is always "resnapshot".
    this.bus.discard();
    const msg: HostToView<S, E> = {
      kind: "snapshot",
      rev: this.rev,
      state: this.state,
    };
    this.broadcast(msg);
  }

  private sendPatch(events: E[]): void {
    this.rev += 1;
    if (this.views.size === 0) return; // canonical rev still advances; remount resnapshots
    this.broadcast({ kind: "patch", rev: this.rev, events });
  }

  private broadcast(msg: HostToView<S, E>): void {
    for (const view of this.views) {
      // A disposed-but-not-yet-detached webview throws on postMessage
      // (dispose events race attach on remount) — its detach follows.
      try {
        view.postMessage(msg).then(undefined, () => {});
      } catch {
        /* disposed race */
      }
    }
  }
}
