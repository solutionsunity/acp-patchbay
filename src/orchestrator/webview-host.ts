// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// vscode glue between webviews and channel hosts. Webviews are render-only:
// each rehydrates via ready → snapshot whenever its page loads. Settings dies
// when hidden; every agent surface is kept alive while hidden
// (retainContextWhenHidden) — the one that plays a turn's chime may be
// behind another tab, and a page that died would also have lost the user's
// touch Chromium requires before it plays audio. The cost is each hidden
// agent surface's memory, accepted for the chime.
// CSP + nonce pattern after vscode-acp's ChatWebviewProvider (MIT, formulahendry).
//
// CSP is authored here and never widened silently. The record:
// - React/Radix apply their "inline styles" through the CSSOM
//   (element.style), which `style-src` does not govern — no widening needed.
// - Shiki runs its JS regex engine — `wasm-unsafe-eval` never added.
// - Mermaid follow-up: style-src gains 'unsafe-inline'. Mermaid's
//   rendered SVG carries <style> elements and style="" attributes as
//   parsed markup, which strict style-src blocks and which cannot be
//   nonce'd (attributes take no nonce). Scope: styles only — script-src
//   stays nonce-strict, and agent-authored HTML cannot reach a <style>
//   element anyway (Streamdown sanitizes it). The mermaid bundle itself
//   loads lazily via a <script> carrying this same nonce.
// - script-src also carries 'strict-dynamic': the nonce'd entry bundle may
//   load further scripts (the lazy mermaid bundle) and nonce propagation
//   via document.currentScript proved unreliable inside the webview iframe
//   — strict-dynamic is CSP3's designed answer: trust what the trusted
//   script loads, transitively. Host/scheme sources are ignored under it,
//   which is fine — nonce was already the only script source.
import * as vscode from "vscode";
import { count } from "../shared/count";
import type { DiagramState, ViewToHost } from "../shared/protocol";
import { ATTACHMENTS_DIR } from "./attachments";
import { ChannelHost, type ChannelEndpoint } from "./channel";
import type { SurfaceReport } from "./orchestrator";
import { findSessionTab, readSessionTabPath, sameSessionTab, SESSION_TAB_SCHEME, sessionTabOf, sessionTabPath, type SessionName, type SessionTab } from "./session-tab";
import { webviewCsp } from "./webview-csp";
import type { PatchbaySessionId } from "../shared/ids";
import { InFlight } from "./in-flight";

type Bundle = "agent-view" | "settings" | "diagram";

/** How an agent-view surface, by the id its host gave it, tells the
 * orchestrator it opened, became visible or hidden, or closed (null). */
export type SurfaceReporter = (surface: string, report: SurfaceReport | null) => void;

function nonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function webviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  bundle: Bundle,
  /** An agent surface's id and the session of its own, if any (a
   * session's panel) — each rides in as a meta tag, the session URI-encoded
   * (session ids are agent-authored). */
  surface?: AgentSurface,
): string {
  const script = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "out", `${bundle}.js`),
  );
  const style = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "out", `${bundle}.css`),
  );
  const codiconStyle = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "out", "codicons", "codicon.css"),
  );
  // Declared, not derived: lazy-loaded sibling bundles (mermaid.js) need the
  // out/ base URL, and document.currentScript is null by the time a lazily
  // initialized module reads it (lazy-script.ts).
  const outBase = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "out"));
  // The prompt-attachment stash (attachments.ts), mounted as a resource
  // root in `bind` — its webview-mapped base rides the same meta channel
  // as out-base so the transcript can preview sent/replayed images. Not a
  // CSP change: img-src already trusts ${webview.cspSource}.
  const attachmentsBase = webview.asWebviewUri(vscode.Uri.file(ATTACHMENTS_DIR));
  const n = nonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="${webviewCsp(webview.cspSource, n)}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="patchbay-out-base" content="${outBase}/">
  <meta name="patchbay-attachments-base" content="${attachmentsBase}/">${
    surface !== undefined ? `\n  <meta name="patchbay-surface" content="${surface.id}">` : ""
  }${
    surface?.own !== undefined
      ? `\n  <meta name="patchbay-own-session" content="${encodeURIComponent(surface.own)}">`
      : ""
  }
  <link rel="stylesheet" href="${codiconStyle}">
  <link rel="stylesheet" href="${style}">
</head>
<body>
  <div id="root"></div>
  <script nonce="${n}" src="${script}"></script>
</body>
</html>`;
}

/** An agent surface as its page knows it: the id its host minted for it
 * (the orchestrator's name for it when picking who plays a chime), and the
 * session of its own it shows, if any. */
interface AgentSurface {
  id: string;
  own?: PatchbaySessionId;
}

/** Wire one webview to its channel host for the webview's lifetime. */
function bind(
  webview: vscode.Webview,
  channel: ChannelEndpoint,
  extensionUri: vscode.Uri,
  bundle: Bundle,
  disposables: vscode.Disposable[],
  surface?: AgentSurface,
): void {
  webview.options = {
    enableScripts: true,
    // The attachments stash is a resource root by decision: image bytes
    // stay files on disk, never base64 riding every state snapshot — the
    // same never-in-snapshots rule as tool diffs.
    localResourceRoots: [
      vscode.Uri.joinPath(extensionUri, "out"),
      vscode.Uri.file(ATTACHMENTS_DIR),
    ],
  };
  webview.html = webviewHtml(webview, extensionUri, bundle, surface);
  channel.attach(webview);
  disposables.push(
    webview.onDidReceiveMessage((msg: ViewToHost) =>
      channel.handleViewMessage(msg),
    ),
  );
}

export class AgentViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | null = null;
  private waiting = 0;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly channel: ChannelEndpoint,
    private readonly reportSurface: SurfaceReporter,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    const disposables: vscode.Disposable[] = [];
    const webview = view.webview; // .webview throws once disposed — capture now
    const surface = nonce();
    bind(webview, this.channel, this.extensionUri, "agent-view", disposables, { id: surface });
    this.view = view;
    this.applyBadge();
    this.reportSurface(surface, { visible: view.visible, own: null });
    disposables.push(view.onDidChangeVisibility(() => this.reportSurface(surface, { visible: view.visible, own: null })));
    view.onDidDispose(() => {
      if (this.view === view) this.view = null;
      this.reportSurface(surface, null);
      this.channel.detach(webview);
      for (const d of disposables) d.dispose();
    });
  }

  /** Sessions waiting on the user — shown on the view's activity-bar icon,
   * where it is seen while the view is closed. Held until the view
   * resolves: a view never opened this window has nothing to badge yet. */
  setWaiting(count: number): void {
    this.waiting = count;
    this.applyBadge();
  }

  private applyBadge(): void {
    if (this.view === null) return;
    this.view.badge =
      this.waiting === 0
        ? undefined
        : { value: this.waiting, tooltip: `${count(this.waiting, "session")} waiting on you` };
  }
}

/** An editor-area panel bound to its channel for the panel's lifetime
 * (attach on create, detach + disposable sweep on dispose) — the one
 * WebviewPanel constructor, shared by Settings and the diagram page. */
function boundPanel(
  viewType: string,
  title: string,
  channel: ChannelEndpoint,
  extensionUri: vscode.Uri,
  bundle: Bundle,
): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(viewType, title, vscode.ViewColumn.Active, { enableScripts: true });
  bindPanel(panel, channel, extensionUri, bundle);
  return panel;
}

/** A panel that exists — one just created, or one the editor hands an
 * agent tab's page — bound to its channel for its lifetime. */
function bindPanel(
  panel: vscode.WebviewPanel,
  channel: ChannelEndpoint,
  extensionUri: vscode.Uri,
  bundle: Bundle,
  surface?: AgentSurface,
): void {
  const disposables: vscode.Disposable[] = [];
  const webview = panel.webview; // .webview throws once disposed — capture now
  bind(webview, channel, extensionUri, bundle, disposables, surface);
  panel.onDidDispose(() => {
    channel.detach(webview);
    for (const d of disposables) d.dispose();
  });
}

/** A rendered diagram opened in the editor area — a render-only page like
 * every other, on a channel of its own that holds the one SVG and takes no
 * action back. Mermaid's output is sanitized (strict security level). */
export function openDiagramPanel(extensionUri: vscode.Uri, svg: string): void {
  const channel = new ChannelHost<DiagramState, never>(
    { svg },
    (state) => state,
    () => null,
    () => {},
  );
  boundPanel("acpPatchbay.diagram", "Diagram", channel, extensionUri, "diagram");
}

/** What the host needs of the sessions to keep their tabs across a restart. */
export interface SessionTabs {
  /** A session's tab became the one the user is in. */
  focused(patchbaySessionId: PatchbaySessionId): void;
  /** The session a name means in this window — undefined while this
   * window holds no such session. */
  idOf(name: SessionName): PatchbaySessionId | undefined;
  /** The session as a later window can name it. */
  nameOf(patchbaySessionId: PatchbaySessionId): SessionName | undefined;
  /** The session a name means in this window, shown — undefined when this
   * window holds no such session. */
  show(name: SessionName): Promise<{ id: PatchbaySessionId; title: string } | undefined>;
}

const MAIN_TITLE = "Patchbay — Agents";

/** Agent-view surfaces in the editor area (floatable into auxiliary windows
 * for multi-screen): one optional full agent view, plus any number of
 * per-session tabs, each a tab or a window. All of them are ordinary
 * render-only webviews on the same multi-view channel — the sidebar keeps
 * working alongside; a session's tab merely renders one session and
 * ignores the shared active-session pointer.
 *
 * Each is an editor over a resource that says what it is (session-tab.ts),
 * which the editor keeps with the tab and can read before the tab's page
 * has loaded: an editor restores a background tab unloaded, and only its
 * resource tells which session it is. A tab already open is brought
 * forward where it is — never opened a second time. */
export class AgentPanelHost implements vscode.CustomReadonlyEditorProvider {
  static readonly VIEW_TYPE = "acpPatchbay.agentTab";

  private main: vscode.WebviewPanel | null = null;
  private sessionPanels = new Map<PatchbaySessionId, vscode.WebviewPanel>();
  /** The session panels moved out to a window of their own. */
  private floated = new Set<vscode.WebviewPanel>();
  /** What each loaded panel's resource names. */
  private tabOf = new WeakMap<vscode.WebviewPanel, SessionTab>();
  /** Panels being opened again under their session's new name. */
  private moving = new WeakSet<vscode.WebviewPanel>();
  /** A session's tab being opened, until the editor has opened it. */
  private readonly opening = new InFlight<PatchbaySessionId, void>();
  /** The session whose tab was last told as the one the user is in, by
   * its name — null while the tab the user is in is no session's. */
  private toldTab: string | null = null;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly channel: ChannelEndpoint,
    private readonly reportSurface: SurfaceReporter,
    private readonly sessions: SessionTabs,
  ) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => {} };
  }

  /** A tab's page loading — a tab just opened, or one the editor kept across
   * a restart and shows now, in the place it had. Its resource says what
   * it is; a session this window doesn't hold, or a resource that says
   * nothing readable, closes. */
  async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
    const tab = document.uri.scheme === SESSION_TAB_SCHEME ? readSessionTabPath(document.uri.path) : null;
    if (tab === null) return panel.dispose();
    if (tab.kind === "view") {
      if (this.main !== null) return panel.dispose();
      this.main = panel;
      panel.title = MAIN_TITLE;
      this.adopt(panel, tab, undefined);
      return;
    }
    let gone = false;
    const closed = panel.onDidDispose(() => (gone = true));
    const session = await this.sessions.show(tab.name);
    closed.dispose();
    if (gone) return;
    if (session === undefined) return panel.dispose();
    // The tab loading now holds the place it has: one loaded earlier for
    // the same session gives way — a tab kept under the session's earlier
    // name, or the one it was opened again to replace.
    const opened = this.sessionPanels.get(session.id);
    this.sessionPanels.set(session.id, panel);
    // in the window the one giving way was moved out to, it is that window's tab now
    if (opened !== undefined && opened !== panel && this.floated.has(opened) && opened.viewColumn === panel.viewColumn) this.floated.add(panel);
    if (opened !== panel) opened?.dispose();
    panel.title = session.title;
    this.adopt(panel, tab, session.id);
    // the tab the user is in may be this one, whose session wasn't known
    // to this window until now
    this.noteActiveTab();
  }

  /** The tab the user is in, followed as the editor lists its tabs. A tab
   * names its session before its page has loaded, and the list moves the
   * moment the user does; a panel hears of its own focus only once its
   * page is wired up — late, or, for a tab gone to while it loads, never. */
  followActiveTab(): vscode.Disposable {
    const note = () => this.noteActiveTab();
    return vscode.Disposable.from(vscode.window.tabGroups.onDidChangeTabs(note), vscode.window.tabGroups.onDidChangeTabGroups(note));
  }

  /** A session's tab the user went to tells its session — once per going:
   * the editor's list changes for many reasons (a title, a tab opening
   * behind), none of which is the user going anywhere. */
  private noteActiveTab(): void {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const tab = input instanceof vscode.TabInputCustom ? sessionTabOf({ viewType: input.viewType, resource: input.uri }, AgentPanelHost.VIEW_TYPE) : null;
    if (tab?.kind !== "session") {
      this.toldTab = null;
      return;
    }
    const told = `${tab.name.patchbayAgentId}/${tab.name.sessionId}`;
    if (told === this.toldTab) return;
    const patchbaySessionId = this.sessions.idOf(tab.name);
    if (patchbaySessionId === undefined) return;
    this.toldTab = told;
    this.sessions.focused(patchbaySessionId);
  }

  /** The reaper-exemption surface: a session shown in its own window is
   * being looked at, active-pointer or not. */
  sessionsInPanels(): readonly string[] {
    return [...this.sessionPanels.keys()];
  }

  /** The whole agent view as an editor tab, floated into a new window — or
   * brought forward where it is. */
  async openMain(): Promise<void> {
    if (this.main !== null) {
      this.main.reveal();
      return;
    }
    if (await this.revealKept({ kind: "view" })) return;
    await this.open({ kind: "view" }, MAIN_TITLE, vscode.ViewColumn.Active, false);
    await this.floatActiveEditor();
  }

  /** One session in its own tab: among the editors, or moved out to a
   * window of its own. A session already open is brought to the front
   * where it is — and moved out if it was a tab and a window is asked for;
   * one already in its window is never moved again. */
  async openSession(patchbaySessionId: PatchbaySessionId, title: string, into: "tab" | "window"): Promise<void> {
    await this.bringForward(patchbaySessionId, title);
    const panel = this.sessionPanels.get(patchbaySessionId);
    if (into === "window" && panel !== undefined && !this.floated.has(panel)) {
      this.floated.add(panel);
      await this.floatActiveEditor();
    }
  }

  /** A session's tab to the front. One pick asks twice — the session put
   * in front opens its tab, and the composer's focus brings that tab
   * forward — and a tab still opening is joined, never asked for again:
   * a second open of it lands when it lands, and pulls the tab back over
   * wherever the user went meanwhile. */
  private bringForward(patchbaySessionId: PatchbaySessionId, title: string): Promise<void> {
    const loaded = this.sessionPanels.get(patchbaySessionId);
    if (loaded !== undefined) {
      loaded.reveal();
      return Promise.resolve();
    }
    return this.opening.join(patchbaySessionId, async () => {
      const name = this.sessions.nameOf(patchbaySessionId);
      if (name === undefined) throw new Error(`session ${patchbaySessionId} has no id on its agent yet`);
      const tab: SessionTab = { kind: "session", name };
      if (!(await this.revealKept(tab))) await this.open(tab, title, vscode.ViewColumn.Active, false);
    });
  }

  /** A tab a window from before kept, as it said it was: brought forward
   * if it is open, otherwise opened in the given place. */
  async openKept(tab: SessionTab, viewColumn: vscode.ViewColumn): Promise<void> {
    if (await this.revealKept(tab)) return;
    if (tab.kind === "view") return this.open(tab, MAIN_TITLE, viewColumn, false);
    const session = await this.sessions.show(tab.name);
    if (session !== undefined) await this.open(tab, session.title, viewColumn, false);
  }

  /** Mirror of the sessions list (wired to channel.onChange in extension.ts):
   * a session's panel whose session closed disposes — nothing to render,
   * and agent-truth says the session is gone; titles follow renames, and a
   * session the agent gave a new id opens again under it, in its place, so
   * a later window finds it by its name. */
  syncSessions(sessions: ReadonlyArray<{ id: PatchbaySessionId; title: string }>): void {
    for (const [patchbaySessionId, panel] of [...this.sessionPanels]) {
      const session = sessions.find((s) => s.id === patchbaySessionId);
      if (session === undefined) {
        panel.dispose();
        continue;
      }
      if (panel.title !== session.title) panel.title = session.title;
      const name = this.sessions.nameOf(patchbaySessionId);
      const was = this.tabOf.get(panel);
      if (name === undefined || was === undefined || sameSessionTab(was, { kind: "session", name }) || this.moving.has(panel)) continue;
      this.moving.add(panel);
      // Best-effort: one that doesn't open leaves the tab working under its
      // earlier name, which only a later window would miss.
      this.open({ kind: "session", name }, session.title, panel.viewColumn ?? vscode.ViewColumn.Active, !panel.active).then(
        () => this.moving.delete(panel),
        () => this.moving.delete(panel),
      );
    }
  }

  /** A tab of this kind already among the editors, loaded or not — brought
   * forward in its own group: opened anywhere else, the editor would move
   * it there. */
  private async revealKept(tab: SessionTab): Promise<boolean> {
    const listed = vscode.window.tabGroups.all.flatMap((group) =>
      group.tabs.map((kept) =>
        kept.input instanceof vscode.TabInputCustom
          ? { viewColumn: group.viewColumn, viewType: kept.input.viewType, resource: kept.input.uri }
          : { viewColumn: group.viewColumn },
      ),
    );
    const kept = findSessionTab(listed, AgentPanelHost.VIEW_TYPE, tab);
    if (kept?.resource === undefined) return false;
    await vscode.commands.executeCommand("vscode.openWith", kept.resource, AgentPanelHost.VIEW_TYPE, { viewColumn: kept.viewColumn, preview: false });
    return true;
  }

  private async open(tab: SessionTab, title: string, viewColumn: vscode.ViewColumn, preserveFocus: boolean): Promise<void> {
    const uri = vscode.Uri.from({ scheme: SESSION_TAB_SCHEME, path: sessionTabPath(tab, title) });
    await vscode.commands.executeCommand("vscode.openWith", uri, AgentPanelHost.VIEW_TYPE, { viewColumn, preserveFocus, preview: false });
  }

  /** A panel made an agent surface: bound to the channel, reported, and
   * forgotten when it goes. */
  private adopt(panel: vscode.WebviewPanel, tab: SessionTab, ownPatchbaySessionId: PatchbaySessionId | undefined): void {
    const surface = nonce();
    const own = ownPatchbaySessionId ?? null;
    this.tabOf.set(panel, tab);
    bindPanel(panel, this.channel, this.extensionUri, "agent-view", { id: surface, own: ownPatchbaySessionId });
    this.reportSurface(surface, { visible: panel.visible, own });
    panel.onDidChangeViewState(() => this.reportSurface(surface, { visible: panel.visible, own }));
    // Forgotten first, then reported gone: the report reaches every
    // listener of the view's state, this host among them (syncSessions),
    // which must not find a panel that no longer exists among its own.
    panel.onDidDispose(() => {
      this.floated.delete(panel);
      if (this.main === panel) this.main = null;
      if (own !== null && this.sessionPanels.get(own) === panel) this.sessionPanels.delete(own);
      this.reportSurface(surface, null);
    });
  }

  /** The active editor moved out to a new window — the detached,
   * multi-screen window in one gesture. Best-effort: on a VS Code without
   * auxiliary windows the tab simply stays an editor tab. */
  private async floatActiveEditor(): Promise<void> {
    try {
      await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
    } catch {
      /* editor tab is the honest fallback */
    }
  }
}

export class SettingsPanelHost {
  private panel: vscode.WebviewPanel | null = null;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly channel: ChannelEndpoint,
  ) {}

  get currentPanel(): vscode.WebviewPanel | null {
    return this.panel;
  }

  openOrReveal(): void {
    if (this.panel !== null) {
      this.panel.reveal();
      return;
    }
    const panel = boundPanel("acpPatchbay.settings", "Patchbay — Settings", this.channel, this.extensionUri, "settings");
    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = null;
    });
    this.panel = panel;
  }
}
