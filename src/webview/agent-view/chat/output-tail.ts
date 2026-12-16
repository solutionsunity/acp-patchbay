// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

/** How much of a command's output shows before all of it is asked for. Both hold: one
 * endless line is no shorter for being one. */
const TAIL_LINES = 8;
const TAIL_CHARS = 800;

/** The end of a command's output, or null when all of it is short enough to
 * show. Reads no further back than it returns: output can run to megabytes,
 * and this runs on every chunk. */
export function outputTail(output: string): string | null {
  // the newline that ends the last line opens no line of its own
  const end = output.endsWith("\n") ? output.length - 1 : output.length;
  const from = Math.max(0, end - TAIL_CHARS);
  const lines = output.slice(from, end).split("\n");
  return from === 0 && lines.length <= TAIL_LINES ? null : lines.slice(-TAIL_LINES).join("\n");
}
