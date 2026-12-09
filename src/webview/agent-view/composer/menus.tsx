// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The composer's typed-trigger suggestion lists (`/` commands, `@` context),
// and the list of prompts the agent predicts.
// Deliberately NOT Radix menus: these are editor-anchored autocomplete —
// focus must stay in the prompt editor while they're open, and a
// focus-trapping menu primitive would break typing (recorded exclusion).
// Dumb lists by design: entry building and keyboard state
// live in prompt-editor.tsx (the editor owns the caret, so it owns the
// selection); these only render rows and forward clicks.
import { useEffect, useRef, type CSSProperties, type ReactNode, type Ref, type RefObject } from "react";
import type { AvailableCommand, OpenEditorView } from "../../../shared/protocol";
import { Icon } from "../../shared/icon";
import { basename } from "../../shared/path";

/** Keeps the keyboard-selected row visible as arrows walk past the scroll
 * edge — the one navigation nicety a real combobox primitive would give for
 * free (these menus are the recorded hand-rolled exception, so it's wired by
 * hand). It scrolls the `.rows` list alone, minimally, and only when the row
 * is out of view. Not `scrollIntoView`: that scrolls every ancestor too, and
 * on the menu's first frame — before it is placed — it slid the sidebar
 * sideways, though the sidebar never scrolls. */
function useScrollSelectedIntoView(selected: number): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = ref.current;
    const list = row?.parentElement ?? null;
    if (row === null || list === null) return;
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (r.top < l.top) list.scrollTop -= l.top - r.top;
    // never past the row's top: a selected row taller than the list (its
    // description in full) keeps its name in view
    else if (r.bottom > l.bottom) list.scrollTop += Math.min(r.bottom - l.bottom, r.top - l.top);
  }, [selected]);
  return ref;
}

export function filterCommands(
  commands: readonly AvailableCommand[],
  filter: string,
): readonly AvailableCommand[] {
  return commands.filter((c) => c.name.toLowerCase().startsWith(filter.toLowerCase()));
}

/** One row of the `@` mention picker — file and dir rows insert an inline
 * mention token; the fixed rows stage a chip like the adder's entries,
 * whose token lands where the `@` was typed. */
export type MentionEntry =
  | { kind: "file"; path: string; dirty: boolean; open: boolean }
  | { kind: "dir"; path: string }
  | { kind: "selection" }
  | { kind: "problems" }
  | { kind: "attach" }
  | { kind: "attachFolder" };

/** Tiers, one list: open editors first (instant, already in state), then
 * the orchestrator's workspace answer — directories, then files, both
 * deduplicated — plus the adder's own fixed rows, so `@` reaches everything
 * the + adder can. */
export function buildMentionEntries(
  filter: string,
  openEditors: readonly OpenEditorView[],
  workspaceFiles: { files: readonly string[]; dirs: readonly string[] },
  hasSelection: boolean,
): readonly MentionEntry[] {
  const q = filter.toLowerCase();
  const entries: MentionEntry[] = [];
  const seen = new Set<string>();
  // Client-side re-check on workspace answers: the orchestrator's answer
  // may trail the typed filter by a keystroke — rows that no longer match
  // drop out instead of flashing wrong results while the fresh one is in
  // flight.
  const matches = (path: string) => !seen.has(path) && path.toLowerCase().includes(q);
  for (const e of openEditors) {
    if (!basename(e.file).toLowerCase().includes(q)) continue;
    seen.add(e.file);
    entries.push({ kind: "file", path: e.file, dirty: e.dirty, open: true });
  }
  for (const path of workspaceFiles.dirs.filter(matches).slice(0, 4)) {
    entries.push({ kind: "dir", path });
  }
  for (const path of workspaceFiles.files) {
    if (entries.length >= 12) break;
    if (!matches(path)) continue;
    entries.push({ kind: "file", path, dirty: false, open: false });
  }
  if (hasSelection) entries.push({ kind: "selection" });
  entries.push({ kind: "problems" }, { kind: "attach" }, { kind: "attachFolder" });
  return entries;
}

/** The prompts the agent predicts, most likely first — Tab opens it when
 * there is more than one. A pick puts the prompt in the box; nothing here
 * sends. Each row reads as the prompt will: its words, a linked file by its
 * `@` name. */
export function SuggestionMenu(props: {
  suggestions: readonly string[];
  selected: number;
  onPick(index: number): void;
  /** See SlashMenu — placed by the editor. */
  containerRef?: Ref<HTMLDivElement>;
  style?: CSSProperties;
}) {
  const selRef = useScrollSelectedIntoView(props.selected);
  if (props.suggestions.length === 0) return null;
  return (
    <div ref={props.containerRef} className="pop suggestions" style={props.style}>
      <div className="rows">
        {props.suggestions.map((text, i) => (
          <div
            ref={i === props.selected ? selRef : undefined}
            className={`it${i === props.selected ? " sel" : ""}`}
            key={i}
            onMouseDown={(e) => e.preventDefault() /* keep editor focus */}
            onClick={() => props.onPick(i)}
          >
            <span className="suggestion-text" title={text}>
              {text}
            </span>
          </div>
        ))}
      </div>
      <div className="src">predicted by the agent · prompt_suggestions_update</div>
    </div>
  );
}

export function SlashMenu(props: {
  matches: readonly AvailableCommand[];
  selected: number;
  onPick(name: string): void;
  /** Placement is the editor's (prompt-editor.tsx): the ref and the
   * style are what Floating UI measures and sets. */
  containerRef?: Ref<HTMLDivElement>;
  style?: CSSProperties;
}) {
  const selRef = useScrollSelectedIntoView(props.selected);
  if (props.matches.length === 0) return null;
  return (
    <div ref={props.containerRef} className="pop slash" style={props.style}>
      <div className="rows">
        {props.matches.map((c, i) => (
          <div
            ref={i === props.selected ? selRef : undefined}
            className={`it${i === props.selected ? " sel" : ""}`}
            key={c.name}
            onMouseDown={(e) => e.preventDefault() /* keep editor focus */}
            onClick={() => props.onPick(c.name)}
          >
            {/* whole in the tooltip, where the menu's width cuts it short */}
            <b title={`/${c.name}`}>/{c.name}</b>
            {c.inputHint !== undefined && <span className="d" title={`<${c.inputHint}>`}>&lt;{c.inputHint}&gt;</span>}
            {c.description !== undefined && <span className="d desc">{c.description}</span>}
          </div>
        ))}
      </div>
      <div className="src">advertised by the agent · available_commands_update</div>
    </div>
  );
}

/** The `@` context mention picker: file rows become
 * inline mention tokens sent as `resource_link` blocks — the baseline every
 * agent MUST accept; fixed rows stage a chip, placed in the words like any other. */
export function MentionMenu(props: {
  entries: readonly MentionEntry[];
  selected: number;
  onPick(entry: MentionEntry): void;
  /** See SlashMenu — placed by the editor. */
  containerRef?: Ref<HTMLDivElement>;
  style?: CSSProperties;
}) {
  const selRef = useScrollSelectedIntoView(props.selected);
  if (props.entries.length === 0) return null;
  return (
    <div ref={props.containerRef} className="pop" style={props.style}>
      <div className="rows">
        {props.entries.map((entry, i) => {
          const isSel = i === props.selected;
          const sel = isSel ? " sel" : "";
          const row = (label: ReactNode, hint: ReactNode, key: string) => (
            <div
              ref={isSel ? selRef : undefined}
              className={`it${sel}`}
              key={key}
              onMouseDown={(e) => e.preventDefault() /* keep editor focus */}
              onClick={() => props.onPick(entry)}
            >
              <b>{label}</b>
              <span className="d">{hint}</span>
            </div>
          );
          switch (entry.kind) {
            case "file":
              return row(
                <>
                  <Icon name="file" /> {basename(entry.path)}
                </>,
                <>
                  {entry.dirty ? (
                    <>
                      <Icon name="circle-filled" /> unsaved ·{" "}
                    </>
                  ) : (
                    ""
                  )}
                  {entry.path}
                </>,
                entry.path,
              );
            case "dir":
              return row(
                <>
                  <Icon name="folder" /> {basename(entry.path)}/
                </>,
                entry.path,
                `dir:${entry.path}`,
              );
            case "selection":
              return row(
                <>
                  <Icon name="target" /> Selection
                </>,
                "current editor selection",
                "selection",
              );
            case "problems":
              return row(
                <>
                  <Icon name="warning" /> Problems
                </>,
                "workspace diagnostics",
                "problems",
              );
            case "attach":
              return row(
                <>
                  <Icon name="attach" /> Attach files…
                </>,
                "link any files, where they are",
                "attach",
              );
            case "attachFolder":
              return row(
                <>
                  <Icon name="folder" /> Attach folder…
                </>,
                "link any folder, where it is",
                "attachFolder",
              );
          }
        })}
      </div>
      <div className="src">files ride inline as resource links — works for every agent</div>
    </div>
  );
}
