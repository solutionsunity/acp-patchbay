// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

import { describe, expect, it } from "vitest";
import { InFlight } from "../src/orchestrator/in-flight";

/** A run the test settles by hand, counting how often it was begun. */
function runs(): { start: () => Promise<string>; begun: () => number; settle: (value: string) => void; fail: (error: Error) => void } {
  let begun = 0;
  let settle: (value: string) => void = () => {};
  let fail: (error: Error) => void = () => {};
  return {
    start: () => {
      begun++;
      return new Promise<string>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      });
    },
    begun: () => begun,
    settle: (value) => settle(value),
    fail: (error) => fail(error),
  };
}

describe("InFlight", () => {
  it("an ask while a run is under way joins it — one run, one outcome for both", async () => {
    const inFlight = new InFlight<string, string>();
    const run = runs();
    const first = inFlight.join("a", run.start);
    const second = inFlight.join("a", run.start);
    expect(second).toBe(first);
    run.settle("done");
    await expect(first).resolves.toBe("done");
    expect(run.begun()).toBe(1);
  });

  it("a failed run fails every ask that joined it", async () => {
    const inFlight = new InFlight<string, string>();
    const run = runs();
    const first = inFlight.join("a", run.start);
    const second = inFlight.join("a", run.start);
    run.fail(new Error("refused"));
    await expect(first).rejects.toThrow("refused");
    await expect(second).rejects.toThrow("refused");
    expect(run.begun()).toBe(1);
  });

  it("the ask after a run settles begins a new one, whether it succeeded or failed", async () => {
    const inFlight = new InFlight<string, string>();
    const run = runs();
    const first = inFlight.join("a", run.start);
    run.settle("one");
    await first;
    const second = inFlight.join("a", run.start);
    expect(run.begun()).toBe(2);
    run.fail(new Error("refused"));
    await expect(second).rejects.toThrow("refused");
    void inFlight.join("a", run.start);
    expect(run.begun()).toBe(3);
  });

  it("each key has a run of its own", () => {
    const inFlight = new InFlight<string, string>();
    const run = runs();
    void inFlight.join("a", run.start);
    void inFlight.join("b", run.start);
    expect(run.begun()).toBe(2);
  });
});
