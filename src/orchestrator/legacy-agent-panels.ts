// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Tabs a window kept from before an agent tab had a resource of its own:
// webview panels of the old type, each with what it was in
// the state its page handed the editor — the whole view, or a session by
// its agent and the agent's own id for it. When the editor returns one,
// the tab it was opens in its place and the old one closes.
//
// Adopted 2026-12-11. RETIRE in the release after the first one that
// carries this file — a window has had a release to bring its tabs across:
// delete this file, its registration in extension.ts and its activation
// event in package.json. An old tab still kept after that opens blank, and
// closes like any.
import * as vscode from "vscode";
import type { PatchbayAgentId } from "../shared/ids";
import type { SessionTab } from "./session-tab";
import type { AgentPanelHost } from "./webview-host";

/** The state an old page handed the editor, read as data from the disk. */
function readKept(state: unknown): SessionTab | null {
  if (state === null || typeof state !== "object") return null;
  const { session } = state as Record<string, unknown>;
  if (session === null) return { kind: "view" };
  if (typeof session !== "object" || session === undefined) return null;
  const { patchbayAgentId, sessionId } = session as Record<string, unknown>;
  if (typeof patchbayAgentId !== "string" || typeof sessionId !== "string") return null;
  return { kind: "session", name: { patchbayAgentId: patchbayAgentId as PatchbayAgentId, sessionId } };
}

export class LegacyAgentPanels implements vscode.WebviewPanelSerializer {
  static readonly VIEW_TYPE = "acpPatchbay.agentPanel";

  constructor(
    private readonly tabs: AgentPanelHost,
    private readonly failed: (err: unknown) => void,
  ) {}

  async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    const tab = readKept(state);
    // Opened before the old one closes: the last tab of a window of its
    // own would take the window with it.
    if (tab !== null) await this.tabs.openKept(tab, panel.viewColumn ?? vscode.ViewColumn.Active).catch(this.failed);
    panel.dispose();
  }
}
