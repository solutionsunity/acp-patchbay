// The Agent View's list layout: the sessions list in place, each chat an
// editor tab. Whatever puts a session in front opens its tab, and the tab
// the user goes to is the session in front — in the chat layout neither
// holds, and a session's tab stays apart from the view.
import * as assert from "node:assert";
import * as vscode from "vscode";
import type { Orchestrator } from "../../src/orchestrator/orchestrator";
import { LegacyAgentPanels } from "../../src/orchestrator/legacy-agent-panels";
import { SESSION_TAB_SCHEME, sessionTabPath, type SessionTab } from "../../src/orchestrator/session-tab";
import { AgentPanelHost } from "../../src/orchestrator/webview-host";
import { fakeAgentConfig } from "./fake-agent-config";
import { fakeAgentPath, internals, Patchbay } from "./patchbay";
import { WINDOW_SETTLE, waitFor } from "../support/wait-for";

/** The session tabs open in the window, by their titles, in tab order. */
const sessionTabs = (): vscode.Tab[] =>
  vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputCustom && t.input.viewType === AgentPanelHost.VIEW_TYPE);
const titles = (): string[] => sessionTabs().map((t) => t.label);
const activeTitle = (): string | undefined => vscode.window.tabGroups.activeTabGroup.activeTab?.label;

suite("sessions layout: the list, each chat in a tab", () => {
  test("in the list layout a session in front has its tab, and the tab in focus is the session in front", async function () {
    this.timeout(60000);
    const pb = await Patchbay.open();
    try {
      const agent = await pb.addAgent(fakeAgentConfig("layout", "Layout Fake", fakeAgentPath(), { turn: [{ type: "chunk", text: "ok" }] }));
      await pb.connect(agent);
      const alpha = await pb.newSession(agent);
      await pb.prompt(alpha, "alpha"); // titled by its first prompt, and no longer the agent's blank session
      const beta = await pb.newSession(agent);
      await pb.prompt(beta, "beta");
      assert.deepStrictEqual(titles(), [], "the chat layout opens no tab on its own");

      // to the list: the session in front opens as a tab, its chat still on screen
      pb.act({ kind: "setPreferences", patch: { sessionsLayout: "list" } });
      await waitFor(() => titles().includes("beta"), WINDOW_SETTLE, "the session in front opened as a tab");
      assert.deepStrictEqual(titles(), ["beta"]);

      // a pick in the list puts a session in front: its tab opens, and takes the focus
      pb.switchTo(alpha);
      await waitFor(() => activeTitle() === "alpha", WINDOW_SETTLE, "the picked session's tab in front");
      assert.deepStrictEqual(titles().sort(), ["alpha", "beta"]);

      // going to another session's tab makes it the session in front
      await vscode.commands.executeCommand("workbench.action.previousEditor");
      await waitFor(() => activeTitle() === "beta" && pb.view.activePatchbaySessionId === beta, WINDOW_SETTLE, "the focused tab's session in front");

      // "take me there" for the session already in front brings its tab
      // forward: the user was in a file, the tab behind it
      const file = await vscode.workspace.openTextDocument({ content: "a file the user is in", language: "plaintext" });
      await vscode.window.showTextDocument(file);
      await waitFor(() => activeTitle() !== "beta", WINDOW_SETTLE, "the file in front of the session's tab");
      assert.strictEqual(pb.view.activePatchbaySessionId, beta, "a file taking the focus moves no session");
      await vscode.commands.executeCommand("acpPatchbay.focusComposer");
      await waitFor(() => activeTitle() === "beta", WINDOW_SETTLE, "the status bar's click brought the session's tab forward");
      assert.deepStrictEqual(titles().sort(), ["alpha", "beta"], "and opened no second tab for it");

      // and so does a pick in the list, the same "take me there"
      await vscode.window.showTextDocument(file);
      await waitFor(() => activeTitle() !== "beta", WINDOW_SETTLE, "the file in front of the session's tab again");
      pb.switchTo(beta);
      await waitFor(() => activeTitle() === "beta", WINDOW_SETTLE, "the list's pick brought the session's tab forward");
      assert.deepStrictEqual(titles().sort(), ["alpha", "beta"], "and opened no second tab for it");

      // back to the chat: the tabs stay, and the view goes its own way again
      pb.act({ kind: "setPreferences", patch: { sessionsLayout: "chat" } });
      await waitFor(() => pb.view.preferences.sessionsLayout === "chat", WINDOW_SETTLE);
      pb.switchTo(alpha);
      await waitFor(() => pb.view.activePatchbaySessionId === alpha, WINDOW_SETTLE);
      assert.strictEqual(activeTitle(), "beta", "the chat layout leaves the tabs alone");
      assert.deepStrictEqual(titles().sort(), ["alpha", "beta"]);
    } finally {
      pb.act({ kind: "setPreferences", patch: { sessionsLayout: "chat" } });
      await vscode.window.tabGroups.close(sessionTabs());
      await pb.removeAdded();
    }
  });

  test("a session's tab the editor kept across a restart returns to its session by its resource, and one whose session is gone closes", async function () {
    this.timeout(60000);
    const pb = await Patchbay.open();
    const { orchestrator, agentPanelHost } = await internals<{ orchestrator: Orchestrator; agentPanelHost: AgentPanelHost }>();
    // a tab as the editor loads one it kept: its resource, under the title it had
    const kept = (tab: SessionTab, title: string) =>
      vscode.commands.executeCommand("vscode.openWith", vscode.Uri.from({ scheme: SESSION_TAB_SCHEME, path: sessionTabPath(tab, title) }), AgentPanelHost.VIEW_TYPE);
    try {
      const agent = await pb.addAgent(fakeAgentConfig("kept", "Kept Fake", fakeAgentPath(), { turn: [{ type: "chunk", text: "ok" }] }));
      await pb.connect(agent);
      const gamma = await pb.newSession(agent);
      await pb.prompt(gamma, "gamma");
      const name = orchestrator.sessions.pairOf(gamma);
      assert.ok(name !== undefined);

      await kept({ kind: "session", name }, "an older title");
      await waitFor(() => agentPanelHost.pinnedPatchbaySessionIds().includes(gamma), WINDOW_SETTLE, "the returned tab is its session's panel");
      await waitFor(() => titles().join() === "gamma", WINDOW_SETTLE, "titled as the session is now");
      // the one tab of the session: asking for its tab brings this one forward
      await vscode.commands.executeCommand("acpPatchbay.detachSession", gamma, "tab");
      assert.deepStrictEqual(titles(), ["gamma"], "no second tab");

      for (const path of ["/session/kept/no-such-session/stray", "/nonsense"]) {
        await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.from({ scheme: SESSION_TAB_SCHEME, path }), AgentPanelHost.VIEW_TYPE);
      }
      await waitFor(() => titles().join() === "gamma", WINDOW_SETTLE, "a tab with no session here, or nothing readable, closed");
    } finally {
      await vscode.window.tabGroups.close(sessionTabs());
      await pb.removeAdded();
    }
  });

  test("a tab kept as an old webview panel opens as the tab it was, in its place, and the old one closes", async function () {
    this.timeout(60000);
    const pb = await Patchbay.open();
    const { orchestrator, agentPanelHost } = await internals<{ orchestrator: Orchestrator; agentPanelHost: AgentPanelHost }>();
    const failures: unknown[] = [];
    const legacy = new LegacyAgentPanels(agentPanelHost, (err) => failures.push(err));
    // a panel as the editor hands one back: of the old type, with nothing in it yet
    const old = () => vscode.window.createWebviewPanel(LegacyAgentPanels.VIEW_TYPE, "an old tab", vscode.ViewColumn.Active, { enableScripts: true });
    try {
      const agent = await pb.addAgent(fakeAgentConfig("legacy", "Legacy Fake", fakeAgentPath(), { turn: [{ type: "chunk", text: "ok" }] }));
      await pb.connect(agent);
      const delta = await pb.newSession(agent);
      await pb.prompt(delta, "delta");
      const name = orchestrator.sessions.pairOf(delta);
      assert.ok(name !== undefined);

      let closed = 0;
      for (const state of [{ session: name }, { session: { patchbayAgentId: agent, sessionId: "no-such-session" } }, undefined, { session: 7 }]) {
        const panel = old();
        panel.onDidDispose(() => closed++);
        await legacy.deserializeWebviewPanel(panel, state);
      }
      await waitFor(() => closed === 4, WINDOW_SETTLE, "every old tab closed");
      await waitFor(() => titles().join() === "delta", WINDOW_SETTLE, "the session's old tab opened as its tab");
      assert.deepStrictEqual(agentPanelHost.pinnedPatchbaySessionIds(), [delta]);
      assert.deepStrictEqual(failures, []);
    } finally {
      await vscode.window.tabGroups.close(sessionTabs());
      await pb.removeAdded();
    }
  });
});
