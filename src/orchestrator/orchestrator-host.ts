// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The orchestrator's host: everything VS Code itself does for the window —
// the views' webviews and their actions, the editor's state and documents,
// dialogs, notifications, the status bar, the browser. It builds the
// orchestrator (orchestrator.ts) from this editor's storage and fills the
// ports it asks through.
import { agentSubtitle } from "../shared/capability-format";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, release as osRelease, tmpdir, type as osType } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import * as vscode from "vscode";
import {
  type Action,
  type ConnectAgentSource,
  type PreferencesView,
  type SaveScope,
  type SessionsLayout,
} from "../shared/protocol";
import type { WorkspaceId } from "../shared/workspace";
import { askNotice } from "../shared/ask-notice";
import { MARK_TITLE, sessionMark, type OpenAsk, type SessionMark } from "../shared/attention";
import { listSessions, withFirst } from "../shared/session-list";
import { timeAgo } from "../shared/time";
import { actionDoor, type FailureSurfaces, warnCatch } from "./action-door";
import { buildFailureReport, githubIssueLink } from "./failure-report";
import { bestEffortLogger, type Logger } from "./logger";
import { scrubPaths, type KnownFolders } from "./scrub-paths";
import { REPORT_FAILURE, type ShownFailure } from "../shared/failure-report";
import { ISSUES_URL, PRODUCT } from "../shared/product";
import { chipId, fileChipLabel, stashedFile } from "./attachments";
import { diffDir } from "./diff-files";
import { applyFileWrite } from "./client-host";
import { configurationText, writeConfigurationFile } from "./config-export";
import { EditorStateHost } from "./editor-state-host";
import { runLoginTask } from "./login-task";
import { SelfVersionHost } from "./self-version-host";
import { agentErrorText } from "./readers/agent-error";
import type { ExportPart, PlanView } from "../shared/protocol";
import type { SessionName } from "./session-tab";
import { normalizeRootPath } from "./sessions-store";
import { openDiagramPanel } from "./webview-host";
import {
  resolveDistribution,
} from "./stores/acp-registry";
import { FileKV } from "./stores/file-kv";
import { sameRule, withRule, withRulesScope } from "./stores/permission-rules";
import { recoverLegacyGlobalState } from "./stores/vscdb-recovery";
import { statusBarContent } from "./status-bar";
import { editorLineOf, folderShownIn } from "./tool-locations";
import { localLinkTarget } from "./local-link";
import type { PatchbayAskId, PatchbayMcpServerId, PatchbaySessionId } from "../shared/ids";
import { isFolder, Orchestrator } from "./orchestrator";

/** A web page in the system browser — outside the editor, so neither
 * patchbay nor an agent's model sees the page or what the user types. The
 * one way patchbay opens a page: an MCP server's sign-in and an agent's link
 * alike. Handed over as the string, not a `Uri`: VS Code opens a `Uri`
 * re-encoded — its query decoded and encoded again, so an encoded `? # & =
 * +` inside a query value (an OAuth redirect_uri) arrives changed — while a
 * string opens exactly as built. The API types the target as a `Uri`; its
 * opener takes the string as well. */
function openInBrowser(href: string): Thenable<boolean> {
  return vscode.env.openExternal(href as unknown as vscode.Uri);
}

/** A sign-in callback no sign-in in this window waits on. VS Code chose
 * the window, and its choice can miss; the link, copied into the window
 * where the sign-in waits, finishes it there. Copied on the user's word
 * only — the code inside is worthless without that window's PKCE verifier,
 * so it is safe with its owner. */
function signInNotWaiting(link: string): void {
  const copy = "Copy link";
  void vscode.window
    .showWarningMessage(
      "This sign-in was started in another window, or is no longer waiting — copy the link and paste it where it's waiting.",
      copy,
    )
    .then((picked) => (picked === copy ? vscode.env.clipboard.writeText(link) : undefined))
    .then(undefined, () => {});
}

/** A modal question with one affirmative choice — true when it was chosen. */
async function askModal(message: string, choice: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(message, { modal: true }, choice)) === choice;
}

/** The address of a plan the agent wrote as a document, opened whole. */
const PLAN_SCHEME = "patchbay-plan";
/** A session's mark as a native pick draws it. */
const MARK_ICON: Record<SessionMark, string> = { waiting: "bell-dot", unseen: "circle-filled", running: "sync" };
const OPEN_IN_TAB: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("window"), tooltip: "Open in tab" };
const OPEN_IN_WINDOW: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("multiple-windows"), tooltip: "Open in new window" };

export class OrchestratorHost {
  /** The window's orchestrator: everything that runs without VS Code. */
  readonly orchestrator: Orchestrator;
  readonly editorStateHost: EditorStateHost;
  private readonly editorSubscriptions: vscode.Disposable[] = [];
  /** The session in front and the one the user was in before it — what
   * Switch Session offers first, so one answer flips back. Held for the
   * window's life only: a pick's convenience, nothing to restore. */
  private inFront: { now: PatchbaySessionId | null; before: PatchbaySessionId | null } = { now: null, before: null };
  /** The session being put in front because the user went to its tab. */
  private wentToTab: PatchbaySessionId | null = null;
  /** Settles once every agent this window starts with has connected, or
   * failed to. */
  private startupConnected!: () => void;
  private readonly startupConnects = new Promise<void>((resolve) => (this.startupConnected = resolve));
  private readonly selfVersion: SelfVersionHost;
  private readonly failureSurfaces: FailureSurfaces = {
    logCatch: (context) => this.orchestrator.logCatch(context),
    warn: (message) => this.sayFailure(message, "warning"),
  };

  /** A failure said in a notification — and reportable from it, as from
   * any surface that shows one. */
  private sayFailure(message: string, as: "warning" | "error"): void {
    const show = as === "error" ? vscode.window.showErrorMessage : vscode.window.showWarningMessage;
    show(message, REPORT_FAILURE.label).then(
      (picked) => {
        if (picked === REPORT_FAILURE.label) this.reportFailure({ where: "notification", said: message }).catch(this.orchestrator.logCatch("report a failure"));
      },
      () => {},
    );
  }
  /** The one door a view's action comes in by. */
  private readonly handleAction = actionDoor((action) => this.perform(action), this.failureSurfaces);
  /** Sessions shown in their own detached panels (AgentPanelHost, assigned
   * in extension.ts) — reaper-exempt like the active-in-view session: a
   * session in its own window is being looked at. */
  sessionsInPanels: () => readonly string[] = () => [];
  private statusBarItem!: vscode.StatusBarItem;
  private wireChannel: vscode.OutputChannel | null = null;
  private wireStatusItem: vscode.StatusBarItem | null = null;
  private wireStatusTimer: ReturnType<typeof setInterval> | null = null;
  /** Where this extension's built pages live — what a panel opened later
   * loads its bundle from. */
  private readonly extensionUri: vscode.Uri;
  private readonly log: Logger;
  constructor(context: vscode.ExtensionContext, channel: vscode.LogOutputChannel) {
    this.extensionUri = context.extensionUri;
    const log = (this.log = bestEffortLogger(channel));

    // Machine scope lives in a file this extension owns (file-kv.ts), not
    // in globalState: state.vscdb is editor-owned, shared by every
    // extension, and has been observed truncated to zero bytes by an
    // unclean shutdown — taking every agent config with it. First load
    // drains any old globalState keys into the file.
    const machineKV = new FileKV(
      join(context.globalStorageUri.fsPath, "state.json"),
      context.globalState,
      (message) => log.info(`state file: ${message}`),
    );
    // One-shot fill of anything the publisher-casing flip orphaned
    // in the old-cased globalState row. FileKV updates take effect as they
    // are issued (microtask-paced at worst), and this constructor only
    // wires stores — their first real read comes later on the event loop,
    // after the fill has fully landed.
    const recovered = recoverLegacyGlobalState({
      kv: machineKV,
      vscdbPath: join(dirname(context.globalStorageUri.fsPath), "state.vscdb"),
      log: (message) => log.info(`legacy recovery: ${message}`),
    }).catch((error: unknown) => log.info(`legacy recovery failed: ${agentErrorText(error)}`));
    // OAuth browser/redirect step:
    // the redirect target is this extension's own vscode:// URI, passed
    // through asExternalUri so VS Code resolves it correctly under SSH
    // remote / WSL / Codespaces — never a hand-rolled 127.0.0.1 server.
    // extension.ts's registerUriHandler hands callbacks to the orchestrator.
    const extensionId = context.extension.id; // "solutionsunity.acp-patchbay"
    const workspaceRootsView = () =>
      (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    // The editor's own state, read where only VS Code can; the
    // orchestrator's IPC host answers spawned subprocesses with it.
    this.editorStateHost = new EditorStateHost();
    this.editorStateHost.start();
    this.orchestrator = new Orchestrator(
      {
        ipcName: `acp-patchbay-${process.pid}`,
        machineKV,
        workspaceKV: context.workspaceState,
        secrets: context.secrets,
        globalStoragePath: context.globalStorageUri.fsPath,
        storagePath: context.storageUri?.fsPath ?? null,
        workspaceCwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(),
        // The workspace file of a multi-root workspace, else its folder —
        // its URI whole, the remote host with it.
        workspace: ((vscode.workspace.workspaceFile ?? vscode.workspace.workspaceFolders?.[0]?.uri)?.toString() ?? null) as WorkspaceId | null,
        scripts: {
          editorServer: vscode.Uri.joinPath(context.extensionUri, "out", "mcp-server.js").fsPath,
          bridge: vscode.Uri.joinPath(context.extensionUri, "out", "mcp-bridge.js").fsPath,
        },
        shellGrammar: {
          runtime: vscode.Uri.joinPath(context.extensionUri, "out", "tree-sitter", "tree-sitter.wasm").fsPath,
          grammars: {
            bash: vscode.Uri.joinPath(context.extensionUri, "out", "tree-sitter", "tree-sitter-bash.wasm").fsPath,
            zsh: vscode.Uri.joinPath(context.extensionUri, "out", "tree-sitter", "tree-sitter-zsh.wasm").fsPath,
          },
        },
      },
      {
        handleAction: (action) => this.handleAction(action),
        workspaceRoots: workspaceRootsView,
        editor: this.editorStateHost,
        redirectUri: async () => {
          const callback = await vscode.env.asExternalUri(
            vscode.Uri.parse(`${vscode.env.uriScheme}://${extensionId}/oauth-callback`),
          );
          return callback.toString(true);
        },
        openLink: (href) => openInBrowser(href),
        confirm: askModal,
        warn: this.failureSurfaces.warn,
        signInNotWaiting: (link) => signInNotWaiting(link),
        runLoginTask: (name, recipe) => runLoginTask(name, recipe),
        announceUpdates: () => this.announceUpdates(),
        wireSink: () => {
          this.wireChannel ??= vscode.window.createOutputChannel("ACP Patchbay — Wire");
          return this.wireChannel;
        },
        onWireLogStateChanged: (active, until) => this.onWireLogStateChanged(active, until),
        sessionsInPanels: () => this.sessionsInPanels(),
        readTextFileLive: (path) => this.readTextFileLive(path),
        writeTextFileLive: (path, content) => this.writeTextFileLive(path, content),
        closeAskDiffs: (patchbayAskId) => this.closeAskDiffs(patchbayAskId),
        connectStartupAgents: () => this.connectStartupAgents(),
        focusComposer: () => this.focusComposer(),
        notifyAsk: (patchbaySessionId, title, ask) => this.notifyAsk(patchbaySessionId, title, ask),
        syncDetachContext: () => this.syncDetachContext(),
        warnCatch: (context, what) => this.warnCatch(context, what),
      },
      log,
    );

    // Its own version is weighed once the machine store holds all it will:
    // whether any agent exists may come from the recovery's fill.
    this.selfVersion = new SelfVersionHost(context.extension, context.extensionMode === vscode.ExtensionMode.Production, {
      seenVersion: this.orchestrator.seenVersion,
      hasAgents: () => this.orchestrator.agents.rows().length > 0,
      openAgentsSettings: () => this.handleAction({ kind: "openSettings", section: "agents" }),
      log,
    });
    void recovered.then(() => this.selfVersion.start()).catch(this.orchestrator.logCatch("self version"));

    // Live editor context for the composer (the selection
    // ghost chip appears only while the IDE has a selection; the @ mention
    // picker lists open editors). Position/paths only — the selection text
    // is read host-side at the moment the user solidifies it. High-frequency
    // sources; the channel's coalescing keeps only the latest.
    const pushEditorContext = () => {
      const s = this.editorStateHost.getSelection();
      this.orchestrator.agentView.emit({
        kind: "editorContextChanged",
        selection: s === null ? null : { file: s.file, ranges: s.selections.map(({ startLine, endLine }) => ({ startLine, endLine })) },
        openEditors: this.editorStateHost.getOpenEditors(),
      });
    };
    // The session in front, and the one before it — moved only by a change
    // of the one in front. In the list layout the session in front is shown
    // in its tab: whatever put it in front — a row, a new chat, Switch
    // Session, a notice's Open, the window's return to the session it left
    // — its tab opens, or comes to the front. Except the tab itself: a
    // session in front because the user went to its tab is where they are
    // already. The two rules never feed each other — a tab's focus moves the
    // session in front, and never a tab; so a focus told late, after another
    // session was picked, costs a moment's wrong row, not a tab pulled back.
    this.editorSubscriptions.push({
      dispose: this.orchestrator.agentView.onChange(() => {
        const now = this.orchestrator.agentView.current.activePatchbaySessionId;
        if (now === this.inFront.now) return;
        this.inFront = { now, before: this.inFront.now };
        const byItsTab = now === this.wentToTab;
        this.wentToTab = null;
        if (now !== null && !byItsTab && this.listLayout()) void this.openApart(now, "tab").catch(this.orchestrator.logCatch(`open tab ${now}`));
      }),
    });
    // A plan the agent wrote as a document, opened whole: a read-only
    // document read from what its session holds when the editor asks — the
    // tab follows the plan as the agent replaces it, and says so once the
    // plan is gone.
    const planDocuments = new vscode.EventEmitter<vscode.Uri>();
    let plansSeen = this.orchestrator.agentView.current.plans;
    this.editorSubscriptions.push(
      planDocuments,
      vscode.workspace.registerTextDocumentContentProvider(PLAN_SCHEME, {
        onDidChange: planDocuments.event,
        provideTextDocumentContent: (uri) => this.planDocument(uri)?.content ?? "This plan is no longer in the session.",
      }),
      {
        dispose: this.orchestrator.agentView.onChange(() => {
          const plans = this.orchestrator.agentView.current.plans;
          if (plans === plansSeen) return;
          plansSeen = plans;
          for (const doc of vscode.workspace.textDocuments) if (doc.uri.scheme === PLAN_SCHEME) planDocuments.fire(doc.uri);
        }),
      },
    );
    this.editorSubscriptions.push(
      vscode.window.onDidChangeTextEditorSelection(pushEditorContext),
      vscode.window.onDidChangeActiveTextEditor(pushEditorContext),
      vscode.workspace.onDidOpenTextDocument(pushEditorContext),
      vscode.workspace.onDidCloseTextDocument(pushEditorContext),
      vscode.workspace.onDidChangeTextDocument(pushEditorContext), // dirty-flag flips
      vscode.workspace.onDidSaveTextDocument(pushEditorContext),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        // The chip and the wire read the same folders: the view re-renders
        // from reality, and every live session's additional directories are
        // re-applied so the agent's list moves with it.
        this.orchestrator.agentView.emit({ kind: "workspaceRootsChanged", roots: workspaceRootsView() });
        void this.orchestrator.sessionGates.reapplyWorkspaceRoots().catch(this.orchestrator.logCatch("reapply workspace roots"));
      }),
    );

    // The status bar projects canonical Agent View state via
    // ChannelHost.onChange — a native surface, no webview in the path: the
    // state read where it lives, never a second counter.
    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBarItem.command = "acpPatchbay.focusComposer";
    this.statusBarItem.show();
    this.orchestrator.agentView.onChange(() => {
      this.refreshStatusBar();
    });
    this.refreshStatusBar();
    this.syncDetachContext();
  }

  /** Export: the picked parts read fresh from the stores, written where
   * the user says. */
  private async exportToFile(parts: readonly ExportPart[]): Promise<void> {
    const file = await this.orchestrator.exportConfiguration(parts);
    const target = await vscode.window.showSaveDialog({
      title: "Export patchbay configuration",
      defaultUri: vscode.Uri.file(join(homedir(), `patchbay-config-${file.exportedAt.slice(0, 10)}.json`)),
      filters: { JSON: ["json"] },
    });
    if (target === undefined) return;
    try {
      // A remote window's dialog also offers the machine the editor runs on
      // (Windows, from WSL): that file is not on this host's disk, so it is
      // written through the editor's file system, where no mode can be set.
      if (target.scheme === "file") await writeConfigurationFile(target.fsPath, file);
      else await vscode.workspace.fs.writeFile(target, Buffer.from(configurationText(file), "utf8"));
    } catch (err) {
      this.log.error(`export to ${target.toString()}: ${agentErrorText(err)}`);
      this.sayFailure(`Export failed — ${agentErrorText(err)}`, "error");
      return;
    }
    vscode.window.showInformationMessage(
      `Exported to ${target.fsPath}. It holds your env values and keys in plain text — keep it as you would a password.`,
    );
  }

  /** Startup: what the agents store says this window opens with is
   * connected — the last open session's agent among them — and that
   * session is restored once its own agent's connect has settled — a
   * connect waits for its agent's answer however long it takes, and
   * another agent's slow download or silent start is no reason to keep the
   * chat away. A bare id still to fold needs every startup list, so it (and
   * a pointer at an agent no longer saved) waits for them all. The raw
   * `acpPatchbay.defaultAgent` value stays readable after the
   * contribution's removal — unregistered keys still surface — and the
   * store folds it into the per-agent flag. */
  private async connectStartupAgents(): Promise<void> {
    let all: Promise<unknown> = Promise.resolve();
    try {
      const legacy = vscode.workspace.getConfiguration("acpPatchbay").get<string>("defaultAgent", "");
      const pointed = this.orchestrator.lastActiveAgent();
      const sources = await this.orchestrator.agents.startupSources(legacy, pointed);
      let pointedSettled!: () => void;
      const pointedConnect = new Promise<void>((resolve) => (pointedSettled = resolve));
      all = Promise.allSettled(
        sources.map((source) =>
          this.orchestrator.connectFrom(source).then((patchbayAgentId) => {
            if (patchbayAgentId !== undefined && patchbayAgentId === pointed) pointedSettled();
          }),
        ),
      );
      await Promise.race([pointedConnect, all]);
      await this.orchestrator.restoreLastActiveSession();
    } finally {
      all.then(this.startupConnected, this.startupConnected);
    }
  }

  /** A session's tab the editor kept across a restart asks for its session
   * by the name it kept. Found at once where its agent's list is already
   * in; otherwise once every startup agent has answered — a session none
   * of them lists has no tab to return to. Shown as a restart shows a
   * session: attached, never by starting an agent the startup rules
   * didn't. */
  async showNamed(name: SessionName): Promise<{ id: PatchbaySessionId; title: string } | undefined> {
    const find = () => this.orchestrator.sessions.rowFor(name.patchbayAgentId, name.sessionId);
    let id = find();
    if (id === undefined) {
      await this.startupConnects;
      await this.orchestrator.listsSynced();
      id = find();
    }
    const session = this.orchestrator.agentView.current.sessions.find((s) => s.id === id);
    if (session === undefined) return undefined;
    this.orchestrator.sessionGates.show(session.id);
    return { id: session.id, title: session.title };
  }

  /** Mirrors the detachWindows preference into a when-clause context key —
   * package.json gates the view-title button and the palette command on it
   * (native surfaces can't read the store; this is their one bridge). */
  private syncDetachContext(): void {
    vscode.commands
      .executeCommand("setContext", "acpPatchbay.detachEnabled", this.orchestrator.preferences.get().detachWindows)
      .then(undefined, this.orchestrator.logCatch("detach context"));
  }

  /** Active session · agent health · usage when reported —
   * click jumps to the Agent View, which already shows that same session. */
  private refreshStatusBar(): void {
    const { text, tooltip } = statusBarContent(this.orchestrator.agentView.current);
    this.statusBarItem.text = text;
    this.statusBarItem.tooltip = tooltip;
  }

  /** Command palette: "new session" — every configured
   * agent with its readiness inline, single agent skips the pick, and a
   * not-running choice connects on demand (the same startChat path as
   * the view's "+"). */
  async newSessionCommand(): Promise<void> {
    const agents = this.orchestrator.agents.rows();
    if (agents.length === 0) {
      vscode.window.showInformationMessage("Add an agent first — Patchbay Settings › Agents.");
      this.handleAction({ kind: "openSettings", section: "agents" });
      return;
    }
    let patchbayAgentId = agents[0]!.id;
    if (agents.length > 1) {
      const picked = await vscode.window.showQuickPick(
        agents.map((a) => ({
          label: a.name,
          description: agentSubtitle(a, false),
          patchbayAgentId: a.id,
        })),
        { placeHolder: "New session with…" },
      );
      if (picked === undefined) return;
      patchbayAgentId = picked.patchbayAgentId;
    }
    await this.orchestrator.startChat(patchbayAgentId);
    await this.focusComposer();
  }

  /** "Switch session." The pick is a read of the list — the same re-read
   * as the drawer opening — and, like the drawer, it opens on what is known
   * now and re-fills when the re-read lands: a running agent that never
   * answers must not hold the palette hostage (pool requests carry no
   * deadline). */
  async switchSessionCommand(): Promise<void> {
    type Item = vscode.QuickPickItem & { patchbaySessionId: PatchbaySessionId };
    const pick = vscode.window.createQuickPick<Item>();
    pick.placeholder = "Switch to session…";
    pick.matchOnDescription = true;
    const fill = () => (pick.items = this.sessionPickItems());
    fill();
    pick.busy = true;
    const picked = await new Promise<{ item: Item; into: "front" | "tab" | "window" } | undefined>((resolve) => {
      let open = true;
      pick.onDidAccept(() => {
        const item = pick.selectedItems[0];
        resolve(item === undefined ? undefined : { item, into: "front" });
      });
      pick.onDidTriggerItemButton(({ item, button }) => resolve({ item, into: button === OPEN_IN_TAB ? "tab" : "window" }));
      pick.onDidHide(() => {
        open = false;
        resolve(undefined);
      });
      void this.orchestrator.sessions.syncRunningAgents().catch(this.orchestrator.logCatch("sync sessions")).finally(() => {
        if (!open) return;
        fill();
        pick.busy = false;
        if (pick.items.length === 0) {
          vscode.window.showInformationMessage("No sessions yet.");
          pick.hide();
        }
      });
      pick.show();
    });
    pick.dispose();
    if (picked === undefined) return;
    if (picked.into === "front") await this.orchestrator.revealSession(picked.item.patchbaySessionId);
    else await this.openApart(picked.item.patchbaySessionId, picked.into);
  }

  /** The sessions as Switch Session lists them — what the drawer's rows
   * say, in a native pick's own terms: the mark as an icon and in words (a
   * pick can't draw the dot), the title, the agent and the last activity,
   * and the two ways to open one apart. The session the user was in before
   * this one comes first, so the first answer flips back; the rest follow
   * as the drawer orders them. */
  private sessionPickItems(): (vscode.QuickPickItem & { patchbaySessionId: PatchbaySessionId })[] {
    const state = this.orchestrator.agentView.current;
    const windows = this.orchestrator.preferences.get().detachWindows;
    return withFirst(listSessions(state), this.inFront.before).map(({ session }) => {
      const mark = sessionMark(state, session);
      const said = [
        this.orchestrator.agents.name(session.patchbayAgentId) ?? session.patchbayAgentId,
        timeAgo(session.updatedAt),
        ...(mark === null ? [] : [MARK_TITLE[mark].toLowerCase()]),
        ...(session.id === state.activePatchbaySessionId ? ["in front"] : []),
        ...(session.pinned === true ? ["pinned"] : []),
      ];
      return {
        label: session.title,
        description: said.filter((s) => s !== "").join(" · "),
        iconPath: new vscode.ThemeIcon(mark === null ? "comment-discussion" : MARK_ICON[mark]),
        buttons: windows ? [OPEN_IN_TAB, OPEN_IN_WINDOW] : [OPEN_IN_TAB],
        patchbaySessionId: session.id,
      };
    });
  }

  /** A session opened apart from the sidebar: a tab, or a window. A window
   * is preference-gated at the source of truth, not only in the menu that
   * hid itself (render-only webviews don't get to be the gate). The panel
   * host lives in extension.ts (like Settings) — reached by command. Then
   * the one open ceremony, apart: the panel renders this session by id, so
   * the active pointer stays where it is. */
  private async openApart(patchbaySessionId: PatchbaySessionId, into: "tab" | "window"): Promise<void> {
    if (into === "window" && !this.orchestrator.preferences.get().detachWindows) return;
    const panel = vscode.commands.executeCommand("acpPatchbay.detachSession", patchbaySessionId, into);
    this.orchestrator.sessionGates.open(patchbaySessionId, { apart: true });
    await panel;
  }

  /** "Connect agent" — the palette shortcut, through the same `connectFrom`
   * Settings uses: a saved agent connects as it stands; a registry entry or
   * a command line adds an agent first — so an entry added before adds a
   * second one, as in Settings. */
  async connectAgentCommand(): Promise<void> {
    const items: (vscode.QuickPickItem & { source?: ConnectAgentSource })[] = [
      ...this.orchestrator.agents.rows().map((row) => ({ label: row.name, description: row.status, source: { patchbayAgentId: row.id } })),
      ...this.orchestrator.acpRegistry.current().agents
        .filter((a) => !("error" in resolveDistribution(a)))
        .map((a) => ({ label: a.name, description: "add from the ACP registry", source: { registryId: a.id } })),
      { label: "Custom command…", description: "add" },
    ];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: "Connect agent…" });
    if (picked === undefined) return;
    if (picked.source === undefined) {
      const command = await vscode.window.showInputBox({ placeHolder: "command that speaks ACP…" });
      if (command === undefined || command.trim() === "") return;
      await this.orchestrator.connectFrom({ command });
    } else {
      await this.orchestrator.connectFrom(picked.source);
    }
    await this.focusComposer();
  }

  /** Editor right-click ("add to context / ask the agent
   * about it") — reuses the composer's own add-selection action so there's
   * one path for "a selection became context," native gesture or button
   * alike; focusing the Agent View afterward is what lets the user ask
   * about it, the same composer flow either way. */
  async addSelectionToContextCommand(): Promise<void> {
    const patchbaySessionId = this.orchestrator.agentView.current.activePatchbaySessionId;
    if (patchbaySessionId === null) {
      vscode.window.showInformationMessage("Start a Patchbay session first, then add a selection.");
      return;
    }
    this.handleAction({ kind: "addSelectionContext", patchbaySessionId });
    await this.focusComposer();
  }

  /** Opens a file in the editor its type calls for (text, image preview,
   * …). A location line puts the cursor on that line's first non-blank
   * character, scrolled into view; a file with no text to land in (binary)
   * opens without one. A directory — some agents report a shell command's
   * working directory as its location — is shown where it can be
   * (`folderShownIn`), never opened as a folder. */
  private async openFileAt(path: string, line: number | undefined): Promise<void> {
    const uri = vscode.Uri.file(path);
    if ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) {
      switch (folderShownIn(vscode.workspace.getWorkspaceFolder(uri) !== undefined, vscode.env.remoteName !== undefined)) {
        case "explorer":
          await vscode.commands.executeCommand("revealInExplorer", uri);
          break;
        case "file-manager":
          await vscode.commands.executeCommand("revealFileInOS", uri);
          break;
        case "message": {
          const copy = "Copy path";
          const chosen = await vscode.window.showInformationMessage(
            `${path} is outside this window's workspace, on the remote host — the Explorer shows only workspace folders, and no file manager here can open it.`,
            copy,
          );
          if (chosen === copy) await vscode.env.clipboard.writeText(path);
          break;
        }
      }
      return;
    }
    let selection: vscode.Range | undefined;
    if (line !== undefined) {
      const doc = await vscode.workspace.openTextDocument(uri).then(
        (d) => d,
        () => null,
      );
      if (doc !== null) {
        const at = doc.lineAt(editorLineOf(line, doc.lineCount));
        const pos = new vscode.Position(at.lineNumber, at.firstNonWhitespaceCharacterIndex);
        selection = new vscode.Range(pos, pos);
      }
    }
    await vscode.commands.executeCommand("vscode.open", uri, selection === undefined ? undefined : { selection });
  }

  /** Live-buffer read: an open, possibly-unsaved editor wins over disk
   * ("the agent sees what the user sees"). Falls back to disk for files
   * with no open editor. */
  private async readTextFileLive(path: string): Promise<string> {
    const uri = vscode.Uri.file(path);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === path);
    if (open !== undefined) return open.getText();
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString("utf8");
  }

  /** Live-buffer write — the mirror of readTextFileLive: when the file is
   * open in an editor the write lands in that
   * buffer via WorkspaceEdit, then saves — the user sees the change, it joins
   * the undo stack, and disk matches the buffer at once. This closes the
   * divergence window both ways: no more agent write silently lost to a stale
   * dirty buffer's next save, no more terminal reading a disk the buffer
   * contradicts. Falls back to a plain disk write when no editor holds the
   * file. A failed apply throws — the agent must know the write didn't land;
   * a silent disk fallback would recreate the divergence. */
  private async writeTextFileLive(path: string, content: string): Promise<void> {
    const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === path);
    if (open === undefined) return applyFileWrite(path, content);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(open.uri, new vscode.Range(open.positionAt(0), open.positionAt(open.getText().length)), content);
    if (!(await vscode.workspace.applyEdit(edit))) {
      throw new Error(`failed to apply write to the open editor for ${path}`);
    }
    // save() resolves false for a non-dirty doc (identical content → no-op
    // edit), which is success here, not failure — only save a dirty buffer.
    if (open.isDirty && !(await open.save())) {
      throw new Error(`failed to save ${path} after write`);
    }
  }

  /** The markdown plan a plan document's address names, as its session holds
   * it now — undefined once it's gone. */
  private planDocument(uri: vscode.Uri): Extract<PlanView, { type: "markdown" }> | undefined {
    const at = new URLSearchParams(uri.query);
    const plans = this.orchestrator.agentView.current.plans[at.get("session") ?? ""] ?? [];
    return plans.find((p): p is Extract<PlanView, { type: "markdown" }> => p.type === "markdown" && p.planId === at.get("plan"));
  }

  /** A plan the agent wrote as a document, whole in an editor tab — its
   * Markdown preview where one exists, the text itself where not. */
  private async openPlanDocument(patchbaySessionId: PatchbaySessionId, planId: string): Promise<void> {
    const uri = vscode.Uri.from({
      scheme: PLAN_SCHEME,
      // the tab's name; the plan is found by the query
      path: `/${planId.replace(/[\\/]/g, "-")}.md`,
      query: new URLSearchParams({ session: patchbaySessionId, plan: planId }).toString(),
    });
    if (this.planDocument(uri) === undefined) throw new Error(`the session holds no plan document ${planId}`);
    await vscode.commands.executeCommand("markdown.showPreview", uri).then(undefined, () => vscode.window.showTextDocument(uri));
  }

  /** A rendered mermaid SVG, opened as an editor-area panel — the agent
   * view's column is narrow (even the in-chat fullscreen stops at it); the
   * files area is where a diagram can breathe. */
  private openDiagram(svg: string): void {
    openDiagramPanel(this.extensionUri, svg);
  }

  /** One stash text → one temp file with a real URI, for vscode.diff — both
   * native-diff openers share this (diffs always open in VS Code's own diff
   * editor, never an inline webview diff). */
  private async diffTempFile(scope: string, fileName: string, content: string): Promise<vscode.Uri> {
    const dir = diffDir(scope);
    await mkdir(dir, { recursive: true });
    const file = join(dir, fileName);
    await writeFile(file, content, "utf8");
    return vscode.Uri.file(file);
  }

  /** What a pending ask would change, in full, one tab per file — the card
   * shows at most a preview, and the decision deserves the whole change.
   * Left: the file as it was when asked (a new file diffs against empty);
   * right: what the agent would write. Both are snapshots the asks store
   * holds only while the ask is open, so a stale click after it ended is a
   * no-op, like the other openers. */
  private async openProposedDiff(patchbayAskId: PatchbayAskId): Promise<void> {
    for (const [i, proposal] of this.orchestrator.asks.proposals(patchbayAskId).entries()) {
      // numbered: two files of one name in different folders keep their own texts
      const name = basename(proposal.path);
      await vscode.commands.executeCommand(
        "vscode.diff",
        await this.diffTempFile(patchbayAskId, `${i}-current-${name}`, proposal.oldText),
        await this.diffTempFile(patchbayAskId, `${i}-proposed-${name}`, proposal.newText),
        `${name} — proposed change (decide on the card)`,
      );
    }
  }

  /** An ask ended: the tabs its card opened show a change that is no
   * longer proposed, so they close, and their texts go. The open tabs are
   * read, not remembered — a tab the user already closed is simply not
   * there. */
  private async closeAskDiffs(patchbayAskId: PatchbayAskId): Promise<void> {
    const dir = diffDir(patchbayAskId);
    const inDir = (uri: vscode.Uri) => uri.scheme === "file" && dirname(uri.fsPath) === dir;
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputTextDiff && (inDir(tab.input.original) || inDir(tab.input.modified)));
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs, true);
    await rm(dir, { recursive: true, force: true });
  }

  /** Agent-reported tool-call diffs — the texts come back from the
   * sessions store's stash; both sides are snapshots, so both ride temp files. */
  private async openToolCallDiff(patchbaySessionId: PatchbaySessionId, toolCallId: string, path: string): Promise<void> {
    const diff = this.orchestrator.sessions.toolCallDiff(patchbaySessionId, toolCallId, path);
    if (diff === null) return; // stale id after a close — nothing to show
    const name = basename(path);
    await vscode.commands.executeCommand(
      "vscode.diff",
      await this.diffTempFile(toolCallId, `before-${name}`, diff.oldText),
      await this.diffTempFile(toolCallId, `after-${name}`, diff.newText),
      `${name} — agent-proposed change`,
    );
  }

  /** Mirrors the inline card: its own answers where the line shows all the
   * card does (the same actions the card sends, so whichever surface the
   * user acts on first wins — a second answer is a no-op), and Open, which
   * brings the session up (askNotice decides which). */
  private notifyAsk(patchbaySessionId: PatchbaySessionId, title: string, ask: OpenAsk): void {
    const { line, answers } = askNotice(ask);
    const labels = [...answers.map((a) => a.label), "Open"];
    vscode.window
      .showWarningMessage(`${title} — ${line}`, ...labels)
      .then(async (picked) => {
        if (picked === "Open") {
          await this.orchestrator.revealSession(patchbaySessionId);
          return;
        }
        const answer = answers.find((a) => a.label === picked);
        if (answer !== undefined) this.handleAction(answer.action);
      })
      .then(undefined, this.orchestrator.logCatch(`ask notice ${patchbaySessionId}`));
  }

  /** A chat opened for typing: where its composer is takes focus, then the
   * composer takes the keyboard. The place goes first — a view only
   * focuses its composer while it has focus itself, so it never pulls
   * focus from where the user is. In the chat layout that place is the
   * Agent View; in the list layout it is the tab of the session in front,
   * brought forward whether or not the session just changed — the user
   * may be in a file, with that tab behind it. With no session in front
   * the list is all there is to show. */
  async focusComposer(): Promise<void> {
    const inFront = this.orchestrator.agentView.current.activePatchbaySessionId;
    if (this.listLayout() && inFront !== null) await vscode.commands.executeCommand("acpPatchbay.detachSession", inFront, "tab");
    else await vscode.commands.executeCommand("acpPatchbay.agentView.focus");
    this.orchestrator.agentView.emit({ kind: "composerFocusRequested" });
  }

  private listLayout(): boolean {
    return this.orchestrator.preferences.get().sessionsLayout === "list";
  }

  /** A session's tab took the focus. In the list layout that is the user
   * going to that session: it is the one in front — what the list
   * highlights, the status bar names, and "add selection" adds to. In the
   * chat layout a tab is apart from the view, which stays on its own. */
  sessionTabFocused(patchbaySessionId: PatchbaySessionId): void {
    if (this.listLayout() && this.orchestrator.agentView.current.activePatchbaySessionId !== patchbaySessionId) {
      this.wentToTab = patchbaySessionId;
      this.orchestrator.sessionGates.open(patchbaySessionId);
    }
  }

  /** A change of preferences, from wherever it is made — the Preferences
   * page, the Agent View's header, a command. One truth, both channels:
   * the page and the agent view render the same stored object. The view's
   * layout going to the list opens the session in front as a tab, so its
   * chat doesn't leave the screen with the switch; going back leaves the
   * tabs as they are. */
  private async setPreferences(patch: Partial<PreferencesView>): Promise<void> {
    const wasList = this.listLayout();
    const preferences = await this.orchestrator.preferences.set(patch);
    this.orchestrator.settings.emit({ kind: "preferencesChanged", preferences });
    this.orchestrator.agentView.emit({ kind: "preferencesChanged", preferences });
    this.syncDetachContext();
    const inFront = this.orchestrator.agentView.current.activePatchbaySessionId;
    if (!wasList && this.listLayout() && inFront !== null) await this.openApart(inFront, "tab");
  }

  async toggleSessionsLayoutCommand(): Promise<void> {
    const sessionsLayout: SessionsLayout = this.listLayout() ? "chat" : "list";
    await this.setPreferences({ sessionsLayout });
  }

  /** Enable goes through the disclosure prompt — every entry point (Audit
   * page toggle, status pill, palette command) shares this one consent
   * gate; the confirming state event fires only after the user says yes. */
  private async setWireLog(active: boolean): Promise<void> {
    if (!active) {
      this.orchestrator.wireLog.disable();
      return;
    }
    if (this.orchestrator.wireLog.active) return;
    const ENABLE = "Enable for 30 minutes";
    const pick = await vscode.window.showWarningMessage(
      "Enable the ACP wire log?",
      {
        modal: true,
        detail:
          "Every JSON-RPC frame on the agent wire goes to the Output panel — prompts, file contents, " +
          "and tool traffic will be readable there. Credentials patchbay injected are masked at the seam; " +
          "anything an agent echoes back on its own is not. Turns itself off in 30 minutes.",
      },
      ENABLE,
    );
    if (pick !== ENABLE) return;
    this.orchestrator.wireLog.enable();
    this.wireChannel?.show(true);
  }

  /** Status-pill click and the palette command land here: consent+enable
   * when off; a stop-first quick pick when on (at minute 25 the state
   * you're usually in is "not done yet" — extending must not require
   * re-toggling, but stop stays the fast path). */
  async wireLogCommand(): Promise<void> {
    if (!this.orchestrator.wireLog.active) {
      await this.setWireLog(true);
      return;
    }
    const pick = await vscode.window.showQuickPick(
      [
        { label: "$(debug-stop) Stop now", action: "stop" as const },
        { label: "$(watch) Extend 30 minutes", action: "extend" as const },
      ],
      {
        placeHolder: `Wire log is on — auto-off at ${new Date(this.orchestrator.wireLog.until ?? Date.now()).toLocaleTimeString()}`,
      },
    );
    if (pick?.action === "stop") this.orchestrator.wireLog.disable();
    else if (pick?.action === "extend") this.orchestrator.wireLog.extend();
  }

  private onWireLogStateChanged(active: boolean, until: string | null): void {
    this.orchestrator.settings.emit({ kind: "wireLogChanged", active, until });
    if (!active) {
      this.wireStatusItem?.dispose();
      this.wireStatusItem = null;
      if (this.wireStatusTimer !== null) clearInterval(this.wireStatusTimer);
      this.wireStatusTimer = null;
      return;
    }
    if (this.wireStatusItem === null) {
      // Transient pill, right side next to the main item — its existence IS
      // the state; warning background is the platform's own "temporarily
      // elevated" grammar.
      this.wireStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
      this.wireStatusItem.command = "acpPatchbay.wireLog";
      this.wireStatusItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    }
    this.updateWireStatusText();
    this.wireStatusItem.show();
    if (this.wireStatusTimer === null) {
      this.wireStatusTimer = setInterval(() => this.updateWireStatusText(), 30_000);
      this.wireStatusTimer.unref?.();
    }
  }

  private updateWireStatusText(): void {
    if (this.wireStatusItem === null) return;
    const until = this.orchestrator.wireLog.until;
    const mins =
      until === null ? 0 : Math.max(0, Math.ceil((new Date(until).getTime() - Date.now()) / 60_000));
    this.wireStatusItem.text = `$(pulse) Wire log · ${mins}m`;
    this.wireStatusItem.tooltip =
      "ACP wire log is on — every frame goes to Output. Click to stop or extend.";
  }

  /** Tells the user about each newer agent version once per window, with
   * the upgrade one click away: a single update upgrades from the
   * notification; several open a pick of which to upgrade, all checked.
   * Every upgrade takes the one Upgrade path, its confirmation included —
   * and only while the update is still the fact: a notification answered
   * after the agent was upgraded elsewhere restarts nothing. */
  private async announceUpdates(): Promise<void> {
    const fresh = this.orchestrator.updatesToAnnounce();
    if (fresh.length === 0) return;
    if (fresh.length === 1) {
      const [patchbayAgentId, u] = fresh[0]!;
      const picked = await vscode.window.showInformationMessage(
        `${this.orchestrator.agentName(patchbayAgentId)} ${u.to} is available — you run ${u.from}.`,
        "Upgrade",
      );
      if (picked === "Upgrade" && this.orchestrator.agents.updates().has(patchbayAgentId)) {
        await this.orchestrator.gates.upgrade(patchbayAgentId).catch(this.orchestrator.logCatch(`upgrade ${patchbayAgentId}`));
      }
      return;
    }
    const picked = await vscode.window.showInformationMessage(
      `Updates are available for ${fresh.length} agents.`,
      "Upgrade…",
    );
    if (picked !== "Upgrade…") return;
    const chosen = await vscode.window.showQuickPick(
      fresh.map(([patchbayAgentId, u]) => ({ label: this.orchestrator.agentName(patchbayAgentId), description: `${u.from} → ${u.to}`, picked: true, patchbayAgentId })),
      { canPickMany: true, placeHolder: "Upgrade which agents?" },
    );
    for (const item of chosen ?? []) {
      if (this.orchestrator.agents.updates().has(item.patchbayAgentId)) {
        await this.orchestrator.gates.upgrade(item.patchbayAgentId).catch(this.orchestrator.logCatch(`upgrade ${item.patchbayAgentId}`));
      }
    }
  }

  private async perform(action: Action): Promise<void> {
    switch (action.kind) {
      case "openSettings":
        // Navigate after the reveal settles: an already-open panel keeps its
        // section, so without this a deep-linking caller ("Add or manage
        // agents") reads as a dead click.
        await vscode.commands.executeCommand("acpPatchbay.openSettings");
        if (action.section !== undefined) this.orchestrator.showSettingsSection(action.section);
        break;
      case "setSettingsSection":
        this.orchestrator.showSettingsSection(action.section);
        break;
      case "connectAgent":
        await this.orchestrator.connectFrom(action.source);
        break;
      case "restartAgent":
        // failure surfaces as a crashed status patch — no reply channel by design
        await this.orchestrator.gates.restart(action.patchbayAgentId);
        break;
      case "setAgentProfile":
        await this.orchestrator.gates.switchProfile(action.patchbayAgentId, action.profileId);
        break;
      case "saveAgentProfiles":
        await this.orchestrator.agents.saveProfiles(action.patchbayAgentId, action.profiles);
        break;
      case "stopAgent":
        await this.orchestrator.gates.stop(action.patchbayAgentId);
        break;
      case "startChat":
        await this.orchestrator.startChat(action.patchbayAgentId);
        break;
      case "dismissChatConnect":
        this.orchestrator.agentView.emit({ kind: "chatConnectResolved" });
        break;
      case "eraseAllData":
        await this.orchestrator.eraseEverything();
        break;
      case "exportConfiguration":
        await this.exportToFile(action.parts);
        break;
      case "readConfigImport":
        await this.orchestrator.readConfigImport(action.fileName, action.text);
        break;
      case "applyConfigImport":
        await this.orchestrator.applyConfigImport(action.importId, action.take);
        break;
      case "dismissConfigImport":
        if (this.orchestrator.configImport?.id === action.importId) this.orchestrator.configImport = null;
        if (this.orchestrator.settings.current.configImport?.id === action.importId) {
          this.orchestrator.settings.emit({ kind: "configImportChanged", configImport: null });
        }
        break;
      case "setWireLog":
        await this.setWireLog(action.active);
        break;
      case "refreshDataInventory":
        await this.orchestrator.publishDataInventory();
        break;
      case "syncSessions":
        await this.orchestrator.sessions.syncRunningAgents();
        break;
      case "switchSession":
        // A pick is a "take me there" like any other: in the list layout
        // the session's tab comes forward even when it is already the one
        // in front. Switching NEVER closes the session being left — open
        // sessions stay attached until the idle reaper's full predicate
        // says otherwise (sessions-store `idle`).
        await this.orchestrator.revealSession(action.patchbaySessionId);
        break;
      case "forkSession":
        await this.orchestrator.forkSession(action.patchbaySessionId);
        break;
      case "editPrompt":
        await this.orchestrator.editPrompt(action.patchbaySessionId, action.blockId);
        break;
      case "takeComposerPrefill":
        this.orchestrator.agentView.emit({ kind: "composerPrefillTaken", seq: action.seq });
        break;
      case "renameSession":
        await this.orchestrator.renameSession(action.patchbaySessionId, action.title);
        break;
      case "pinSession":
        await this.orchestrator.sessions.setPinned(action.patchbaySessionId, action.pinned);
        break;
      case "deleteSession":
        await this.orchestrator.deleteSession(action.patchbaySessionId);
        break;
      case "closeSession":
        await this.orchestrator.sessionGates.close(action.patchbaySessionId);
        break;
      case "copySessionId": {
        const sessionId = this.orchestrator.sessions.sessionIdOf(action.patchbaySessionId);
        if (sessionId !== undefined) await vscode.env.clipboard.writeText(sessionId);
        break;
      }
      case "reloadSession":
        await this.orchestrator.sessionGates.reload(action.patchbaySessionId);
        break;
      // A rejected set leaves authoritative state unchanged — republish it
      // (fresh identity) so the pill's pending spinner settles back to truth.
      case "setSessionKnob":
        await this.orchestrator.sessionGates
          .setKnob(action.patchbaySessionId, action.knobId, action.value)
          .catch((err) => {
            this.warnCatch(`setKnob ${action.patchbaySessionId}`, "The agent didn't take the change")(err);
            const knobs = this.orchestrator.agentView.current.sessionKnobs[action.patchbaySessionId];
            if (knobs !== undefined) {
              this.orchestrator.agentView.emit({ kind: "sessionKnobsSet", patchbaySessionId: action.patchbaySessionId, knobs: [...knobs] });
            }
          });
        break;
      case "sendPrompt":
        // Pure dispatch: the turn-start door is the session gates', where
        // every prompt passes — a guard here would cover only this entrance.
        // A failure leaves the turn's end, or the words held, with no reply
        // channel by design.
        await this.orchestrator.sessionGates
          .prompt(action.patchbaySessionId, {
            text: action.text,
            ...(action.parts !== undefined ? { parts: action.parts } : {}),
            ...(action.draft !== undefined ? { draft: action.draft } : {}),
          });
        break;
      case "detachSession":
        await this.openApart(action.patchbaySessionId, action.into);
        break;
      case "sendHeldPrompt":
        this.orchestrator.sessionGates.sendHeld(action.patchbaySessionId, action.promptId);
        break;
      case "removeQueuedPrompt":
        this.orchestrator.sessionGates.removeHeld(action.patchbaySessionId, action.promptId);
        break;
      case "reclaimQueuedPrompt":
        this.orchestrator.sessions.takeBack(action.patchbaySessionId, action.promptId);
        break;
      case "restagePromptFiles":
        {
          const missed = await this.orchestrator.sessions.restagePromptFiles(action.patchbaySessionId, action.blockId, action.chipIds, action.from);
          if (missed.length > 0) vscode.window.showWarningMessage(`Reused without ${missed.join("; ")}.`);
        }
        break;
      case "setSessionDraft":
        // The composer's debounced durable save.
        this.orchestrator.sessions.saveDraft(action.patchbaySessionId, action.draft);
        break;
      case "stopTurn":
        await this.orchestrator.sessionGates.stop(action.patchbaySessionId);
        break;
      case "cancelSubagent":
        this.orchestrator.sessions.cancelSubagent(action.patchbaySessionId, action.subagentId);
        break;
      case "editAgentDefaults":
        await (action.open ? this.orchestrator.defaultsEditor.open(action.patchbayAgentId) : this.orchestrator.defaultsEditor.close(action.patchbayAgentId));
        break;
      case "resolvePermission":
        this.orchestrator.asks.answerOption(action.patchbayAskId, action.optionId);
        break;
      case "resolveDiff":
        this.orchestrator.asks.answerWrite(action.patchbayAskId, action.accept);
        break;
      case "authenticateAgent":
        // a failure leaves needsAuth set, and says why where the user is
        await this.orchestrator.gates
          .login(action.patchbayAgentId, action.methodId)
          .catch(this.warnCatch(`login ${action.patchbayAgentId}`, `Log in to ${this.orchestrator.agentName(action.patchbayAgentId)} failed`));
        break;
      case "logoutAgent":
        // the UI only offers this on a declared auth.logout; a successful
        // logout raises needsAuth directly (capability-tracker.logout)
        await this.orchestrator.gates
          .logout(action.patchbayAgentId)
          .catch(this.warnCatch(`logout ${action.patchbayAgentId}`, `Log out of ${this.orchestrator.agentName(action.patchbayAgentId)} failed`));
        break;
      case "upgradeAgent":
        await this.orchestrator.gates.upgrade(action.patchbayAgentId);
        break;
      case "resetAgent":
        await this.orchestrator.gates.reset(action.patchbayAgentId);
        break;
      case "goBackAgent":
        await this.orchestrator.gates.goBack(action.patchbayAgentId);
        break;
      case "refreshRegistry":
        await this.orchestrator.acpRegistry.read("manual");
        break;
      case "browseRegistry":
        await this.orchestrator.acpRegistry.read("browse");
        break;
      case "addCommandRule":
        await this.orchestrator.setCommandRules(action.layer, (rules) => withRule(rules, action.rule));
        break;
      case "removeCommandRule":
        await this.orchestrator.setCommandRules(action.layer, (rules) => rules.filter((r) => !sameRule(r, action.rule)));
        break;
      case "setCommandRulesScope":
        await this.orchestrator.setCommandRules(action.layer, (rules) => withRulesScope(rules, action.rules, action.agents));
        break;
      case "testCommand":
        await this.orchestrator.testCommand(action.line, action.shell, action.agent, action.draft);
        break;
      case "setWriteLocation":
        await this.orchestrator.setWriteLocation(action.location, action.layer, action.on);
        this.orchestrator.publishRules();
        break;
      case "setAlwaysAllowCommands":
        await this.orchestrator.setCommandPolicy(action.layer, { alwaysAllow: action.on });
        break;
      case "setUnruledCommands":
        await this.orchestrator.setCommandPolicy(action.layer, { unruled: action.verdict });
        break;
      case "stopAlwaysAllowCommands":
        await this.orchestrator.setCommandPolicy("workspace", { alwaysAllow: false });
        await this.orchestrator.setCommandPolicy("machine", { alwaysAllow: false });
        break;
      case "setPermissionAnswer":
        await this.orchestrator.setPermissionAnswer(action.layer, action.toolKind, action.verdict);
        break;
      case "setWriteLocationScope":
        await this.orchestrator.setWriteLocationScope(action.location, action.layer, action.agents);
        this.orchestrator.publishRules();
        break;
      case "pickWriteFolder":
        await this.pickWriteFolder(action.layer);
        break;
      case "setPreferences":
        await this.setPreferences(action.patch);
        break;
      case "surfaceActivation":
        this.orchestrator.noteSurfaceActivation(action.surface, action.activated);
        break;
      case "resolveElicitation":
        this.orchestrator.asks.answerQuestion(action.patchbayAskId, action.answer);
        break;
      case "reopenElicitationLink":
        this.orchestrator.asks.reopenLink(action.patchbayAskId);
        break;
      case "addSelectionContext": {
        const selected = this.editorStateHost.getSelection();
        if (selected === null) {
          vscode.window.showInformationMessage("No selection — select text in a visible editor first.");
          break;
        }
        // Each selection its own attachment, one after another: they land
        // in the draft in the order they have down the file.
        for (const selection of selected.selections) {
          await this.orchestrator.sessions.addContext(action.patchbaySessionId, {
            id: chipId(),
            kind: "selection",
            label: `Selection: ${selected.file}:${selection.startLine}-${selection.endLine}`,
            content: selection.text,
            sourceUri: `${vscode.Uri.file(selected.file)}#L${selection.startLine}-${selection.endLine}`,
          });
        }
        break;
      }
      case "addFileContext": {
        const file = this.editorStateHost.getCurrentFile();
        if (file === null) {
          vscode.window.showInformationMessage("No current file — open a file in an editor first.");
          break;
        }
        await this.orchestrator.sessions
          .addContext(action.patchbaySessionId, {
            id: chipId(),
            kind: "file",
            label: `File: ${file.file}`,
            content: file.content,
            sourceUri: vscode.Uri.file(file.file).toString(),
          });
        break;
      }
      case "markChipsPlaced":
        this.orchestrator.sessions.markPlaced(action.patchbaySessionId, action.chipIds);
        break;
      case "addDiagnosticsContext": {
        const diagnostics = this.editorStateHost.getDiagnostics();
        if (diagnostics.length === 0) break;
        await this.orchestrator.sessions
          .addContext(action.patchbaySessionId, {
            id: chipId(),
            kind: "diagnostics",
            label: `Problems (${diagnostics.length})`,
            content: diagnostics.map((d) => `${d.file}:${d.line} [${d.severity}] ${d.message}`).join("\n"),
          });
        break;
      }
      // A connect's failure is the store's to hold and show.
      case "connectCatalogKey":
        await this.orchestrator.mcpServerGates
          .connectWithKey(action.catalogId, action.name, action.token, action.url, action);
        break;
      case "connectCatalogOAuth":
        await this.orchestrator.mcpServerGates
          .connectOAuth(action.catalogId, action.name, action.url, action);
        break;
      case "addCustomMcpServer":
        await this.orchestrator.mcpServerGates
          .addCustom(action.card, action.name, action.draft, action, action.signIn);
        break;
      case "updateMcpServer":
        await this.orchestrator.mcpServerGates
          .updateCustom(action.patchbayMcpServerId, action.draft, action.signIn);
        break;
      case "cancelMcpServerConnect":
        await this.orchestrator.mcpServerGates.cancel(action.key);
        break;
      case "pasteSignInLink":
        this.orchestrator.pasteSignInLink(action.key, action.link);
        break;
      case "setMcpServerWorkspaces":
        // Switched on here, it is probed at once: the user just acted on it.
        await this.orchestrator.mcpServers
          .setWorkspaces(action.patchbayMcpServerId, action.workspaces)
          .then((switchedOn) => (switchedOn ? this.orchestrator.mcpServerGates.probe(action.patchbayMcpServerId) : undefined));
        break;
      case "removeMcpServer":
        await this.orchestrator.mcpServerGates.remove(action.patchbayMcpServerId);
        break;
      case "setMcpServerRouting":
        await this.orchestrator.mcpServers.setRouting(action.patchbayMcpServerId, action.routing);
        break;
      case "setMcpServerTransport":
        await this.orchestrator.mcpServers.setTransport(action.patchbayMcpServerId, action.transport);
        break;
      case "probeMcpServer":
        await this.orchestrator.mcpServerGates.probe(action.patchbayMcpServerId);
        break;
      case "copyMcpServerJson":
        await this.copyMcpServerJson(action.patchbayMcpServerId);
        break;
      case "openProposedDiff":
        await this.openProposedDiff(action.patchbayAskId);
        break;
      case "openToolCallDiff":
        await this.openToolCallDiff(action.patchbaySessionId, action.toolCallId, action.path);
        break;
      case "openDiagram":
        this.openDiagram(action.svg);
        break;
      case "openPlanDocument":
        await this.openPlanDocument(action.patchbaySessionId, action.planId);
        break;
      case "reportFailure":
        await this.reportFailure(action.failure);
        break;
      case "reportWebviewError":
        // the webviews' own runtime errors — surfaced here so the Output
        // channel is the durable record behind the in-view errors chip
        this.log.error(`webview ${action.view}: ${action.message}`);
        break;
      case "openFile":
        // files panel rows and tool-call locations — absolute paths
        await this.openFileAt(action.path, action.line);
        break;
      case "openAttachment": {
        const path = stashedFile(action.file);
        if (path === null) throw new Error(`${action.file} names no file in the attachments folder`);
        await this.openFileAt(path, undefined);
        break;
      }
      case "openLink": {
        const target = localLinkTarget(action.href, this.orchestrator.sessions.cwdOf(action.patchbaySessionId, action.subagentId));
        if (target === null) throw new Error(`${action.href} names no file on this machine`);
        await this.openFileAt(target.path, target.line);
        break;
      }
      case "addOrUpdateAgentConfig":
        await this.orchestrator.agents.save(action.config, action.commandLine);
        break;
      case "removeAgentConfig":
        await this.orchestrator.gates.remove(action.patchbayAgentId);
        break;
      case "reorderAgentConfigs":
        await this.orchestrator.agents.reorder(action.patchbayAgentIds);
        break;
      case "reorderMcpServers":
        await this.orchestrator.mcpServers.reorder(action.patchbayMcpServerIds);
        break;
      case "addSessionMcpServer":
        this.orchestrator.sessions.addMcpServer(action.patchbaySessionId, action.patchbayMcpServerId);
        break;
      case "removeSessionMcpServer":
        this.orchestrator.sessions.removeMcpServer(action.patchbaySessionId, action.patchbayMcpServerId);
        break;
      case "addContextRoot":
        await this.addContextRoot(action.patchbaySessionId);
        break;
      case "saveRoot":
        await this.saveRoot({ scope: action.scope }, action.path);
        break;
      case "pickSavedRoot":
        await this.pickSavedRoot({ scope: action.scope });
        break;
      case "replaceSavedRoot":
        await this.pickSavedRoot({ replacing: action.path });
        break;
      case "setSavedRootWorkspaces":
        await this.orchestrator.savedRoots.setWorkspaces(action.path, action.workspaces);
        this.orchestrator.publishSavedRoots();
        break;
      case "unsaveRoot":
        await this.orchestrator.savedRoots.remove(action.path);
        this.orchestrator.publishSavedRoots();
        break;
      case "removeContextRoot":
        await this.orchestrator.sessionGates
          .removeRoot(action.patchbaySessionId, action.path);
        break;
      case "addImageContext":
        await this.orchestrator.sessions
          .addContext(action.patchbaySessionId, {
            id: chipId(),
            kind: "image",
            label: action.label,
            content: action.base64,
            mimeType: action.mimeType,
          });
        break;
      case "addDroppedFileContext":
        await this.orchestrator.sessions
          .addDroppedFile(action.patchbaySessionId, { chipId: chipId(), name: action.name, mimeType: action.mimeType, base64: action.base64 });
        break;
      case "addFilePickerContext":
        await this.addFilePickerContext(action.patchbaySessionId, action.pick);
        break;
      case "queryWorkspaceFiles":
        await this.queryWorkspaceFiles(action.query);
        break;
      default:
        // Every action the views can send has its handler here: a new kind
        // doesn't build until it does.
        action satisfies never;
    }
  }

  /** The `@` mention picker's workspace tier (the
   * webview asks, never reads the filesystem). One findFiles sweep per
   * query, ranked host-side — basename prefix, then basename substring,
   * then path substring — and cut to a menu-sized answer. Directories come
   * from the same sweep (every matched file's ancestors up to its workspace
   * folder) — no second walk. `files.exclude` applies through findFiles
   * itself; node_modules is excluded explicitly since only `search.exclude`
   * covers it by default. */
  private async queryWorkspaceFiles(query: string): Promise<void> {
    const uris = await vscode.workspace.findFiles("**/*", "**/node_modules/**", 2000);
    const q = query.toLowerCase();
    const rankOf = (path: string): number => {
      const name = basename(path).toLowerCase();
      return name.startsWith(q) ? 0 : name.includes(q) ? 1 : path.toLowerCase().includes(q) ? 2 : 3;
    };
    const rank = (paths: Iterable<string>) =>
      [...paths]
        .map((path) => ({ path, rank: rankOf(path) }))
        .filter((e) => e.rank < 3)
        .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length);
    const dirSet = new Set<string>();
    for (const uri of uris) {
      const stop = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
      let dir = uri.fsPath;
      for (;;) {
        const cut = Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\"));
        const parent = cut > 0 ? dir.slice(0, cut) : "";
        if (parent === "" || parent === stop || parent === dir) break;
        dirSet.add(parent);
        dir = parent;
      }
    }
    this.orchestrator.agentView.emit({
      kind: "workspaceFilesListed",
      query,
      files: rank(uris.map((u) => u.fsPath)).slice(0, 20).map((e) => e.path),
      dirs: rank(dirSet).slice(0, 8).map((e) => e.path),
    });
  }

  /** "Add workspace folders as session context roots" —
   * a native folder picker, since only the extension host can browse the
   * real filesystem; the result is just another context-root path,
   * patchbay never indexes what's inside it. */
  private async addContextRoot(patchbaySessionId: PatchbaySessionId): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: "Add as context root",
    });
    const uri = picked?.[0];
    if (uri === undefined) return;
    await this.orchestrator.sessionGates.addRoot(patchbaySessionId, uri.fsPath);
  }


  /** The one writer of a saved root, from the chip or from Settings.
   * Saving shapes the sessions born from now on — never a live one. What
   * is stored is an absolute path to a folder that exists: a relative one
   * resolves against the workspace here, once, so every later session
   * reads the same folder; anything that isn't a folder is refused, said. */
  private async saveRoot(target: { scope: SaveScope } | { replacing: string }, path: string): Promise<void> {
    // "This workspace" in a window with none has nowhere to save to.
    const where = "replacing" in target ? null : target.scope === "everywhere" ? "auto" : this.orchestrator.workspace;
    if ("scope" in target && where === null) return;
    const absolute = normalizeRootPath(isAbsolute(path) ? path : resolve(this.orchestrator.workspaceCwd, path));
    if (!isFolder(absolute)) {
      vscode.window.showWarningMessage(`Not saved: ${absolute} is not a folder on this machine.`);
      return;
    }
    const store = this.orchestrator.savedRoots;
    if ("replacing" in target) await store.replace(target.replacing, absolute);
    else if (where !== null) await store.save(absolute, where);
    this.orchestrator.publishSavedRoots();
  }

  /** Settings' add, or its edit of one entry: the picker opens where that
   * entry points while the folder still exists — a gone one opens at the
   * picker's default, the user is finding its new home. */
  private async pickSavedRoot(target: { scope: SaveScope } | { replacing: string }): Promise<void> {
    const replacing = "replacing" in target ? target.replacing : undefined;
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: replacing === undefined ? "Save as root" : "Use this folder",
      ...(replacing !== undefined && isFolder(replacing) ? { defaultUri: vscode.Uri.file(replacing) } : {}),
    });
    const uri = picked?.[0];
    if (uri === undefined) return;
    await this.saveRoot(target, uri.fsPath);
  }

  /** The "Attach files…" and "Attach folder…" pickers: each pick is linked
   * where it is — its resource_link the agent reads itself — a folder as a
   * folder and an image as the file it is. A picked file is at rest on
   * disk, hence a link, not a snapshot (the `file` chip is for the editor
   * buffer, which may be dirty) and not bytes (paste or drop sends those).
   * Nothing picked is refused, and nothing is read here. */
  private async addFilePickerContext(patchbaySessionId: PatchbaySessionId, pick: "files" | "folder"): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: pick === "folder",
      canSelectFiles: pick === "files",
      canSelectMany: true,
      openLabel: "Attach",
    });
    await this.attachWhereTheyAre(patchbaySessionId, picked ?? []);
  }

  /** Files and folders linked into a session's draft, each where it is, in
   * the order given. */
  private async attachWhereTheyAre(patchbaySessionId: PatchbaySessionId, uris: readonly vscode.Uri[]): Promise<void> {
    for (const uri of uris) {
      const name = basename(uri.fsPath);
      await this.orchestrator.sessions.addContext(patchbaySessionId, {
        id: chipId(),
        kind: "attachment",
        label: fileChipLabel(name),
        name,
        path: uri.fsPath,
      });
    }
  }

  /** "Add to Patchbay Context" on what is already in hand — the Explorer's
   * selection (the row clicked, and every row selected with it), an editor
   * tab's file, or from the palette the file of the editor the user is in:
   * each linked into the draft of the session in front exactly as the
   * attach pickers link one, a folder as a folder, nothing read and
   * nothing sent. Only what sits on the disk the agents read is taken — an
   * untitled buffer, a diff's old side or a settings page has no place a
   * link could name. */
  async addToContextCommand(clicked?: vscode.Uri, selected?: readonly vscode.Uri[]): Promise<void> {
    const patchbaySessionId = this.orchestrator.agentView.current.activePatchbaySessionId;
    if (patchbaySessionId === null) {
      vscode.window.showInformationMessage("Start a Patchbay session first, then add files.");
      return;
    }
    const inHand = selected !== undefined && selected.length > 0 ? selected : [clicked ?? vscode.window.activeTextEditor?.document.uri];
    // the disk this window works on: its own, or the remote's it is opened on
    const onDisk = inHand.filter((uri): uri is vscode.Uri => uri instanceof vscode.Uri && (uri.scheme === "file" || uri.scheme === "vscode-remote"));
    if (onDisk.length === 0) {
      vscode.window.showInformationMessage("Nothing to add — only files and folders on disk can be added.");
      return;
    }
    await this.attachWhereTheyAre(patchbaySessionId, onDisk);
    await this.focusComposer();
  }

  /** A failure the user chose to report, from whichever surface showed
   * it: the report is built here — what was shown, cleaned of secrets and
   * of the user's places, beside the versions and the machine as they are
   * now — and opened as the repository's bug form, filled in. Nothing is
   * sent from here: the user reviews the issue in the browser and sends
   * it, or doesn't. The report is logged as built, so what a link had to
   * cut is still whole in the Output channel. */
  private async reportFailure(shown: ShownFailure): Promise<void> {
    const view = this.orchestrator.agentView.current;
    const agent = view.agents.find((a) => a.id === shown.patchbayAgentId);
    const serverName = shown.patchbayMcpServerId === undefined ? undefined : this.orchestrator.mcpServers.name(shown.patchbayMcpServerId as PatchbayMcpServerId);
    const known: KnownFolders = {
      workspace: [...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath), ...view.savedRoots.entries.map((entry) => entry.path)],
      temp: tmpdir(),
      home: homedir(),
    };
    const report = buildFailureReport(
      shown,
      {
        patchbayVersion: PRODUCT.version,
        editor: vscode.env.appName,
        editorVersion: vscode.version,
        os: `${osType()} ${osRelease()} ${process.arch}`,
        host: vscode.env.remoteName ?? "local",
        ...(agent !== undefined ? { agent: { name: agent.name, ...(agent.version.reported !== undefined ? { version: agent.version.reported } : {}) } } : {}),
        ...(serverName !== undefined ? { mcpServer: { name: serverName } } : {}),
      },
      (text) => scrubPaths(this.orchestrator.wireLog.redact(text), known),
    );
    this.log.info(`failure report opened — ${report.whatHappened}${report.output === "" ? "" : `\n${report.output}`}`);
    await openInBrowser(githubIssueLink(report, ISSUES_URL));
  }

  /** Copy config: the server as an `mcpServers` document (the shape Import
   * reads back) goes to the clipboard, carrying what its owner typed — env
   * values, a header key — and never an OAuth token. Copy and paste are
   * the owner's explicit acts; configs never ride a repo, so nothing can
   * follow a user between workspaces on its own. */
  private async copyMcpServerJson(patchbayMcpServerId: PatchbayMcpServerId): Promise<void> {
    const name = this.orchestrator.mcpServers.name(patchbayMcpServerId);
    const json = await this.orchestrator.mcpServers.exportJson(patchbayMcpServerId);
    if (name === undefined || json === undefined) return;
    await vscode.env.clipboard.writeText(json);
    vscode.window.showInformationMessage(`Copied "${name}" as an mcpServers entry.`);
  }

  /** File writes' add: a folder the user picks lands switched on, at the
   * layer it was added at. */
  private async pickWriteFolder(layer: "workspace" | "machine"): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: "Approve writes here",
    });
    const uri = picked?.[0];
    if (uri === undefined) return;
    await this.orchestrator.setWriteLocation({ kind: "path", path: uri.fsPath }, layer, true);
    this.orchestrator.publishRules();
  }

  warnCatch(context: string, what: string): (err: unknown) => void {
    return warnCatch(this.failureSurfaces, context, what);
  }
  dispose(): void {
    for (const d of this.editorSubscriptions) d.dispose();
    this.editorStateHost.stop();
    this.selfVersion.dispose();
    this.orchestrator.dispose();
    this.statusBarItem.dispose();
    this.wireChannel?.dispose();
    this.wireStatusItem?.dispose();
    if (this.wireStatusTimer !== null) clearInterval(this.wireStatusTimer);
  }
}
