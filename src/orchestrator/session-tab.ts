// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What an agent-view editor tab is, written in its resource: the whole
// view, or one session named by its agent and the agent's own id for it —
// patchbay's session ids live with a window, the pair outlives it. The
// editor keeps a tab's resource across a restart and can say it before the
// tab's page has loaded (an editor restores background tabs unloaded), so
// a tab already open is found by its resource and brought forward, never
// opened twice.
//
// The last path segment is the title, and only a label: the editor names a
// restored tab by it until its page loads and the host gives the live one.
// Identity is the segments before it, so a renamed session is still the
// same tab.
import type { PatchbayAgentId } from "../shared/ids";

export const SESSION_TAB_SCHEME = "patchbay";

/** A session as a later window can name it: its agent, and the agent's own
 * id for it. */
export interface SessionName {
  patchbayAgentId: PatchbayAgentId;
  sessionId: string;
}

export type SessionTab = { kind: "view" } | { kind: "session"; name: SessionName };

/** A title as a path segment: a slash would split it, so it is drawn as a
 * division slash; an empty title still names the tab. */
function label(title: string): string {
  const drawn = title.replace(/[/\\]/g, "∕").trim();
  return drawn === "" ? "Session" : drawn;
}

/** The resource path of a tab, titled as it is when opened. */
export function sessionTabPath(tab: SessionTab, title: string): string {
  if (tab.kind === "view") return `/view/${label(title)}`;
  const { patchbayAgentId, sessionId } = tab.name;
  return `/session/${encodeURIComponent(patchbayAgentId)}/${encodeURIComponent(sessionId)}/${label(title)}`;
}

/** What a tab's resource path says it is — null for a path this module
 * never wrote (the editor hands back whatever it kept). */
export function readSessionTabPath(path: string): SessionTab | null {
  const parts = path.split("/");
  if (parts[0] !== "") return null;
  if (parts.length === 3 && parts[1] === "view") return { kind: "view" };
  if (parts.length !== 5 || parts[1] !== "session") return null;
  try {
    const patchbayAgentId = decodeURIComponent(parts[2]!);
    const sessionId = decodeURIComponent(parts[3]!);
    if (patchbayAgentId === "" || sessionId === "") return null;
    return { kind: "session", name: { patchbayAgentId: patchbayAgentId as PatchbayAgentId, sessionId } };
  } catch {
    return null; // a malformed escape: not a path written here
  }
}

/** Whether two tabs are the same tab — the view, or the same session. */
export function sameSessionTab(a: SessionTab, b: SessionTab): boolean {
  if (a.kind === "view" || b.kind === "view") return a.kind === b.kind;
  return a.name.patchbayAgentId === b.name.patchbayAgentId && a.name.sessionId === b.name.sessionId;
}

/** An editor tab as the editor lists it: in its group's column, an editor
 * of some type over some resource — or neither, for a tab of another kind. */
export interface ListedTab {
  viewColumn: number;
  viewType?: string;
  resource?: { scheme: string; path: string };
}

/** What a listed tab is, by its resource — null for a tab not this
 * editor's, or a resource that says nothing readable. */
export function sessionTabOf(listed: Omit<ListedTab, "viewColumn">, viewType: string): SessionTab | null {
  if (listed.viewType !== viewType || listed.resource?.scheme !== SESSION_TAB_SCHEME) return null;
  return readSessionTabPath(listed.resource.path);
}

/** The listed tab that is this tab, loaded or not — none if it isn't open. */
export function findSessionTab(listed: readonly ListedTab[], viewType: string, tab: SessionTab): ListedTab | undefined {
  return listed.find((kept) => {
    const said = sessionTabOf(kept, viewType);
    return said !== null && sameSessionTab(said, tab);
  });
}
