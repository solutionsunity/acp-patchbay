// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A change to a file, one rendering wherever one shows — a card that asks for
// it, the call that made it: the file and its counts, then its lines in
// their language's colors.
import type { CSSProperties, ReactNode } from "react";
import type { DiffRow, DiffStat } from "../../../shared/protocol";
import { Icon } from "../../shared/icon";
import { languageOf, useTokens } from "../highlighter";
import { DiffStatText } from "./diff-stat";

type Line = Exclude<DiffRow, { kind: "gap" }>;

/** The file a change is to, and how many lines it moves. */
export function ChangeHead({ file, stat, status }: { file: string; stat: DiffStat; /** What the line ends on. */ status?: ReactNode }) {
  return (
    <div className="diff-file">
      <Icon name="diff" /> <code>{file}</code>
      <span className="diff-stat">
        <DiffStatText stat={stat} />
      </span>
      {status && <span className="st ml-auto">{status}</span>}
    </div>
  );
}

export function ChangeRows({ file, rows }: { file: string; rows: readonly DiffRow[] }) {
  const hunks: Line[][] = [[]];
  for (const row of rows) {
    if (row.kind === "gap") hunks.push([]);
    else hunks.at(-1)!.push(row);
  }
  return (
    <div className="diff-body">
      {hunks.map((lines, i) => (
        <div key={i}>
          {i > 0 && <div className="gap">⋯</div>}
          <Hunk language={languageOf(file)} lines={lines} />
        </div>
      ))}
    </div>
  );
}

/** Read as one piece of code, so a line takes its colors from those around
 * it. */
function Hunk({ language, lines }: { language: string | null; lines: readonly Line[] }) {
  const tokens = useTokens(lines.map((l) => l.text).join("\n"), language);
  return lines.map((line, i) => (
    <div key={i} className={`diff-line ${line.kind}`}>
      {tokens?.[i]?.map((token, j) => (
        <span key={j} className="tok" style={{ "--tok": token.htmlStyle?.["color"], "--tok-dark": token.htmlStyle?.["--shiki-dark"] } as CSSProperties}>
          {token.content}
        </span>
      )) ?? line.text}
    </div>
  ));
}
