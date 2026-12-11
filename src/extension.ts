// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

import * as vscode from "vscode";
import { LegacyAgentPanels } from "./orchestrator/legacy-agent-panels";
import { runLoginTask } from "./orchestrator/login-task";
import type { Orchestrator } from "./orchestrator/orchestrator";
import { OrchestratorHost } from "./orchestrator/orchestrator-host";
import {
  AgentPanelHost,
  AgentViewProvider,
  SettingsPanelHost,
  type SurfaceReporter,
} from "./orchestrator/webview-host";
import { waitingCount } from "./shared/attention";
import type { PatchbaySessionId } from "./shared/ids";

export interface ExtensionInternal {
  orchestrator: Orchestrator;
  host: OrchestratorHost;
  settingsPanelHost: SettingsPanelHost;
  agentPanelHost: AgentPanelHost;
  /** The login executor, reachable for the electron suite to drive against
   * the real task engine — it needs no agent, only a recipe. */
  runLoginTask: typeof runLoginTask;
  /** Where this extension's log is written — what the electron suite reads
   * the views' reported errors back from. */
  logUri: vscode.Uri;
}

/** For deactivate — the only hook VS Code gives us at shutdown, and it must
 * reach the live orchestrator. */
let activeOrchestrator: Orchestrator | null = null;

export function activate(context: vscode.ExtensionContext): {
  /** Test surface, not API — no stability promise. */
  internal: ExtensionInternal;
} {
  // Shows up in the Output panel's channel dropdown as "Patchbay" (matches
  // the command-palette category) — the one place agent lifecycle, the free
  // checks, and swallowed action failures are visible without opening devtools.
  const log = vscode.window.createOutputChannel("Patchbay", { log: true });
  context.subscriptions.push(log);
  const host = new OrchestratorHost(context, log);
  const orchestrator = host.orchestrator;
  activeOrchestrator = orchestrator;
  const settingsPanelHost = new SettingsPanelHost(
    context.extensionUri,
    orchestrator.settings,
  );
  // Detached agent-view surfaces (editor panels floated to aux windows) —
  // same channel as the sidebar; pinned panels follow the sessions list
  // (dispose on close, retitle on rename) and are idle-reaper exempt.
  const reportSurface: SurfaceReporter = (surface, report) => orchestrator.noteSurface(surface, report);
  const agentPanelHost = new AgentPanelHost(context.extensionUri, orchestrator.agentView, reportSurface, {
    focused: (patchbaySessionId) => host.sessionTabFocused(patchbaySessionId),
    nameOf: (patchbaySessionId) => orchestrator.sessions.pairOf(patchbaySessionId),
    show: (name) => host.showNamed(name),
  });
  host.pinnedSessions = () => agentPanelHost.pinnedPatchbaySessionIds();
  const agentViewProvider = new AgentViewProvider(context.extensionUri, orchestrator.agentView, reportSurface);
  const unsubscribeViewSync = orchestrator.agentView.onChange(() => {
    agentPanelHost.syncSessions(orchestrator.agentView.current.sessions);
    agentViewProvider.setWaiting(waitingCount(orchestrator.agentView.current));
  });

  context.subscriptions.push(
    host,
    // An agent tab is an editor over a resource that says what it is; the
    // editor keeps it across a restart and loads it here when shown. Kept
    // alive while hidden, as every agent surface is (webview-host.ts).
    vscode.window.registerCustomEditorProvider(AgentPanelHost.VIEW_TYPE, agentPanelHost, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.window.registerWebviewPanelSerializer(
      LegacyAgentPanels.VIEW_TYPE,
      new LegacyAgentPanels(agentPanelHost, orchestrator.logCatch("tab kept from 1.4")),
    ),
    // Kept alive while hidden, as every agent surface is (webview-host.ts).
    vscode.window.registerWebviewViewProvider("acpPatchbay.agentView", agentViewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("acpPatchbay.openSettings", () =>
      settingsPanelHost.openOrReveal(),
    ),
    { dispose: unsubscribeViewSync },
    // Both re-check the preference: when-clauses hide the entry points, but
    // keybindings and programmatic invocation bypass menus.
    vscode.commands.registerCommand("acpPatchbay.detachAgentView", () => {
      if (!orchestrator.preferences.get().detachWindows) return;
      void agentPanelHost.openMain().catch(host.warnCatch("detach agent view", "The agent view didn't open in its own window"));
    }),
    vscode.commands.registerCommand("acpPatchbay.detachSession", (patchbaySessionId: PatchbaySessionId, into: "tab" | "window") => {
      // A window is what the preference switches; a tab is an editor like any other.
      if (into === "window" && !orchestrator.preferences.get().detachWindows) return;
      const session = orchestrator.agentView.current.sessions.find((s) => s.id === patchbaySessionId);
      if (session === undefined) return;
      void agentPanelHost
        .openPinned(session.id, session.title, into)
        .catch(host.warnCatch(`detach session ${session.id}`, `The session didn't open in its own ${into}`));
    }),
    vscode.commands.registerCommand("acpPatchbay.newSession", () => host.newSessionCommand()),
    vscode.commands.registerCommand("acpPatchbay.switchSession", () => host.switchSessionCommand()),
    vscode.commands.registerCommand("acpPatchbay.toggleSessionsLayout", () => host.toggleSessionsLayoutCommand()),
    vscode.commands.registerCommand("acpPatchbay.connectAgent", () => host.connectAgentCommand()),
    vscode.commands.registerCommand("acpPatchbay.addToContext", (clicked?: vscode.Uri, selected?: readonly vscode.Uri[]) =>
      host.addToContextCommand(clicked, selected).catch(host.warnCatch("add to context", "Nothing was added")),
    ),
    // The same act under the name it needs inside an editor, where it sits
    // beside "Add Selection": there the thing added has to be named.
    vscode.commands.registerCommand("acpPatchbay.addFileToContext", (file?: vscode.Uri) =>
      host.addToContextCommand(file).catch(host.warnCatch("add file to context", "Nothing was added")),
    ),
    vscode.commands.registerCommand("acpPatchbay.addSelectionToContext", () =>
      host.addSelectionToContextCommand(),
    ),
    vscode.commands.registerCommand("acpPatchbay.wireLog", () => host.wireLogCommand()),
    // The status bar item's door: the chat, ready to type into.
    vscode.commands.registerCommand("acpPatchbay.focusComposer", () => host.focusComposer()),
    // OAuth redirect target: MCP servers'
    // browser flows come back as vscode://solutionsunity.acp-patchbay/...
    // URIs — resolved correctly in every environment by asExternalUri,
    // unlike a loopback HTTP server. The link goes unencoded: pasted back,
    // it reads as the query the handler read.
    vscode.window.registerUriHandler({
      handleUri: (uri) => orchestrator.signInCallback(uri.query, uri.toString(true)),
    }),
  );

  return { internal: { orchestrator, host, settingsPanelHost, agentPanelHost, runLoginTask, logUri: context.logUri } };
}

// Fires on window close, reload, disable, and uninstall alike — best-effort
// only (never on a crash or OS kill; the next activate's orphan reap covers
// those). Returning the promise makes VS Code wait for the bounded sweep:
// agents down the graceful ladder, terminal trees killed.
export function deactivate(): Thenable<void> | undefined {
  const pending = activeOrchestrator?.shutdown();
  activeOrchestrator = null;
  return pending;
}
