// What the user reads stays put when something in the chat folds (#222):
// where the chat stands after its content or its box changed.
import { describe, expect, it } from "vitest";
import { placeAfter, type RowMove } from "../src/webview/agent-view/chat/fold-hold";

/** A row that was at `top`, and moved and resized by so much since. */
const row = (top: number, height: number, moved = 0, resized = 0, drawn = true): RowMove => ({ top, height, drawn, topNow: top + moved, heightNow: height + resized });

// a view of 400 at the end of 1000: scrolled by 600
const at = { scrollTop: 600, blank: 0 };

describe("where the chat stands after a change", () => {
  it("following its end: what a fold gives up stays blank below", () => {
    // a 200 fold: the browser clamped the scroll, and the words came down by it
    const rows = [row(50, 100, 200), row(150, 250, 200, -200)];
    expect(placeAfter({ rows, grown: 0, following: true, at: { scrollTop: 400, blank: 0 }, end: 400 })).toEqual({ scrollTop: 600, blank: 200 });
    // and where it didn't clamp yet
    const still = [row(50, 100), row(150, 250, 0, -200)];
    expect(placeAfter({ rows: still, grown: 0, following: true, at, end: 400 })).toEqual({ scrollTop: 600, blank: 200 });
  });

  it("what comes next fills the blank, then the chat follows again", () => {
    const rows = [row(50, 100)];
    const held = { scrollTop: 600, blank: 200 };
    expect(placeAfter({ rows, grown: 0, following: true, at: held, end: 550 })).toEqual({ scrollTop: 600, blank: 50 });
    expect(placeAfter({ rows, grown: 0, following: true, at: held, end: 650 })).toEqual({ scrollTop: 650, blank: 0 });
  });

  it("what shrinks above the view leaves no blank: the words go with the end", () => {
    expect(placeAfter({ rows: [row(50, 350, -80)], grown: 0, following: true, at, end: 520 })).toEqual({ scrollTop: 520, blank: 0 });
  });

  it("a row that began above the view is kept still only while it didn't get shorter", () => {
    // a message reaching up out of view, a fold below it
    expect(placeAfter({ rows: [row(-300, 400), row(100, 300, 0, -200)], grown: 0, following: true, at, end: 400 })).toEqual({ scrollTop: 600, blank: 200 });
    // the fold itself began above: the row after it stays, what is above it slides in
    expect(placeAfter({ rows: [row(-100, 400, 0, -350), row(300, 100, -350)], grown: 0, following: true, at, end: 250 })).toEqual({ scrollTop: 250, blank: 0 });
    // nothing else was in view
    expect(placeAfter({ rows: [row(-100, 500, 0, -450)], grown: 0, following: true, at, end: 150 })).toEqual({ scrollTop: 150, blank: 0 });
  });

  it("nothing that was in view is left, or every row was laid out anew: the end", () => {
    expect(placeAfter({ rows: [], grown: 0, following: true, at: { scrollTop: 600, blank: 100 }, end: 420 })).toEqual({ scrollTop: 420, blank: 0 });
  });

  it("a taller viewport shows more of what is above, and makes no blank of its own", () => {
    expect(placeAfter({ rows: [row(50, 100)], grown: 40, following: true, at, end: 560 })).toEqual({ scrollTop: 560, blank: 0 });
    // a fold in the same change keeps its own room, no more
    expect(placeAfter({ rows: [row(50, 100)], grown: 40, following: true, at, end: 360 })).toEqual({ scrollTop: 560, blank: 200 });
    // while a blank is kept, the words stay: a shorter viewport and back moves nothing
    expect(placeAfter({ rows: [row(50, 100)], grown: 40, following: true, at: { scrollTop: 600, blank: 60 }, end: 500 })).toEqual({ scrollTop: 600, blank: 100 });
  });

  it("a row drawn smaller than it was guessed is no fold", () => {
    const rows = [row(50, 100), row(150, 32, 0, -16, false), row(182, 32, -16, -16, false)];
    expect(placeAfter({ rows, grown: 0, following: true, at, end: 568 })).toEqual({ scrollTop: 568, blank: 0 });
  });

  it("read back, the place is the browser's to keep, but for a fold that would end short of it", () => {
    const rows = [row(50, 100, 80), row(150, 100, 80, -100)];
    expect(placeAfter({ rows, grown: 0, following: false, at: { scrollTop: 500, blank: 0 }, end: 500 })).toEqual({ scrollTop: 580, blank: 80 });
    // farther up, nothing to do, whatever arrives or folds below
    expect(placeAfter({ rows: [row(50, 100)], grown: 0, following: false, at: { scrollTop: 300, blank: 0 }, end: 500 })).toEqual({ scrollTop: 300, blank: 0 });
    expect(placeAfter({ rows: [row(50, 100, 80)], grown: 0, following: false, at: { scrollTop: 300, blank: 0 }, end: 500 })).toEqual({ scrollTop: 300, blank: 0 });
    // content arriving takes the blank it was left with
    expect(placeAfter({ rows: [row(50, 100)], grown: 0, following: false, at: { scrollTop: 580, blank: 80 }, end: 700 })).toEqual({ scrollTop: 580, blank: 0 });
  });

  it("less than a pixel is rounding, no blank", () => {
    expect(placeAfter({ rows: [row(50, 100)], grown: 0, following: true, at, end: 599.4 })).toEqual({ scrollTop: 599.4, blank: 0 });
  });
});
