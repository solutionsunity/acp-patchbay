// An agent tab's resource (session-tab.ts): what it says survives the
// editor's keeping, a title is only its label, and a tab already open —
// loaded or not, the editor lists it by its resource either way — is found
// by what it is (#203: a click on a session whose tab came back unloaded
// opened a second tab).
import { describe, expect, it } from "vitest";
import {
  findSessionTab,
  readSessionTabPath,
  sameSessionTab,
  SESSION_TAB_SCHEME,
  sessionTabOf,
  sessionTabPath,
  type ListedTab,
  type SessionTab,
} from "../src/orchestrator/session-tab";
import type { PatchbayAgentId } from "../src/shared/ids";

const VIEW_TYPE = "acpPatchbay.agentTab";
const session = (sessionId: string, patchbayAgentId = "claude"): SessionTab => ({
  kind: "session",
  name: { patchbayAgentId: patchbayAgentId as PatchbayAgentId, sessionId },
});
const listed = (tab: SessionTab, title: string, viewColumn = 1): ListedTab => ({
  viewColumn,
  viewType: VIEW_TYPE,
  resource: { scheme: SESSION_TAB_SCHEME, path: sessionTabPath(tab, title) },
});

describe("an agent tab's resource", () => {
  it("says what the tab is, whatever its ids and title hold", () => {
    const odd = session("ses/1 %zz?#", "agent/x");
    expect(readSessionTabPath(sessionTabPath(odd, "fix a/b\\c"))).toEqual(odd);
    expect(readSessionTabPath(sessionTabPath({ kind: "view" }, "Patchbay — Agents"))).toEqual({ kind: "view" });
  });

  it("ends in the title, drawn so it stays one segment, and never empty", () => {
    expect(sessionTabPath(session("s1"), "fix a/b").split("/").pop()).toBe("fix a∕b");
    expect(sessionTabPath(session("s1"), "  ").split("/").pop()).toBe("Session");
  });

  it("is the same tab under another title — a renamed session is still its tab", () => {
    const a = readSessionTabPath(sessionTabPath(session("s1"), "before"))!;
    const b = readSessionTabPath(sessionTabPath(session("s1"), "after"))!;
    expect(sameSessionTab(a, b)).toBe(true);
    expect(sameSessionTab(a, session("s2"))).toBe(false);
    expect(sameSessionTab(a, session("s1", "codex"))).toBe(false);
    expect(sameSessionTab({ kind: "view" }, a)).toBe(false);
  });

  it("reads nothing from a path it never wrote", () => {
    for (const path of ["", "/", "/session/a", "/session/a/b", "/session//b/t", "/session/a/b/t/extra", "/view", "/other/a/b/t", "/session/%E0%A4%A/b/t"]) {
      expect(readSessionTabPath(path)).toBeNull();
    }
  });
});

describe("finding a tab already open", () => {
  it("finds the session's tab in the column it is in, whatever title it was kept under", () => {
    const tabs: ListedTab[] = [
      { viewColumn: 1 }, // a text file
      listed(session("s2"), "other", 1),
      listed(session("s1"), "the title it had at the restart", 2),
    ];
    expect(findSessionTab(tabs, VIEW_TYPE, session("s1"))?.viewColumn).toBe(2);
    expect(findSessionTab(tabs, VIEW_TYPE, session("s3"))).toBeUndefined();
  });

  it("finds only its own editor's tabs over its own resources", () => {
    const path = sessionTabPath(session("s1"), "t");
    expect(findSessionTab([{ viewColumn: 1, viewType: "other.editor", resource: { scheme: SESSION_TAB_SCHEME, path } }], VIEW_TYPE, session("s1"))).toBeUndefined();
    expect(findSessionTab([{ viewColumn: 1, viewType: VIEW_TYPE, resource: { scheme: "file", path } }], VIEW_TYPE, session("s1"))).toBeUndefined();
    expect(findSessionTab([listed({ kind: "view" }, "Patchbay — Agents")], VIEW_TYPE, { kind: "view" })).toBeDefined();
  });
});

describe("what a listed tab is", () => {
  it("is the session or the view its resource names, read before its page loads", () => {
    expect(sessionTabOf(listed(session("s1"), "a title"), VIEW_TYPE)).toEqual(session("s1"));
    expect(sessionTabOf(listed({ kind: "view" }, "Patchbay — Agents"), VIEW_TYPE)).toEqual({ kind: "view" });
  });

  it("is nothing for another editor's tab, a tab over another kind of resource, or a tab with neither", () => {
    const path = sessionTabPath(session("s1"), "t");
    expect(sessionTabOf({ viewType: "other.editor", resource: { scheme: SESSION_TAB_SCHEME, path } }, VIEW_TYPE)).toBeNull();
    expect(sessionTabOf({ viewType: VIEW_TYPE, resource: { scheme: "file", path } }, VIEW_TYPE)).toBeNull();
    expect(sessionTabOf({}, VIEW_TYPE)).toBeNull();
    expect(sessionTabOf({ viewType: VIEW_TYPE, resource: { scheme: SESSION_TAB_SCHEME, path: "/nonsense" } }, VIEW_TYPE)).toBeNull();
  });
});
