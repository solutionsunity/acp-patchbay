// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// One run at a time per key: an ask while a run is under way joins it —
// the same promise, never a second run beside the first. Its next ask after
// it settles starts afresh.
export class InFlight<K, V> {
  private readonly runs = new Map<K, Promise<V>>();

  /** The run under way for `key`, or a new one `start` begins. */
  join(key: K, start: () => Promise<V>): Promise<V> {
    const running = this.runs.get(key);
    if (running !== undefined) return running;
    const run = start().finally(() => this.runs.delete(key));
    this.runs.set(key, run);
    return run;
  }
}
