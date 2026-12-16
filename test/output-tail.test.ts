import { describe, expect, it } from "vitest";
import { outputTail } from "../src/webview/agent-view/chat/output-tail";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`).join("\n");

describe("outputTail — how much of a command's output shows before all of it is asked for", () => {
  it("short output is whole: there is no more to ask for", () => {
    expect(outputTail("")).toBeNull();
    expect(outputTail("one\ntwo\n")).toBeNull();
    expect(outputTail(lines(8))).toBeNull();
    expect(outputTail(`${lines(8)}\n`)).toBeNull(); // the last line's end is not a ninth
  });

  it("longer output shows its last eight lines", () => {
    expect(outputTail(`${lines(20)}\n`)).toBe("l13\nl14\nl15\nl16\nl17\nl18\nl19\nl20");
  });

  it("one endless line shows its end", () => {
    expect(outputTail("x".repeat(800))).toBeNull();
    expect(outputTail(`${"a".repeat(5_000)}END`)).toHaveLength(800);
    expect(outputTail(`${"a".repeat(5_000)}END`)).toMatch(/END$/);
  });
});
