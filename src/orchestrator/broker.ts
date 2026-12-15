// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// One broker path for every gated action: the agent's own
// session/request_permission calls, and patchbay's
// own mandatory gates on fs/write_text_file and terminal/create. Same audit
// trail, same three-button vocabulary — a second, differently-scrutinized
// approval surface is exactly what a malicious prompt would target. The
// broker judges: the write scope for the agent's edits and reads and
// patchbay's own writes, the command rules for patchbay's own terminal, and
// the answer set per kind for every other request the agent makes. Every
// ask it opens is held by the asks store until the ask ends (asks-store.ts),
// which writes its card and its record.
//
// fs/write_text_file and terminal/create are gated here unconditionally,
// regardless of whether the agent also calls session/request_permission
// first — an agent can route around fs/write_text_file via a shell command,
// so fs/* is not a security boundary on its own. An agent
// that asks nicely via session/request_permission and then calls
// fs/write_text_file will see two evaluations of the same rule; both any
// given ruleset would answer the same way, so this is a UX rough edge
// (a possible second "ask" for one logical edit under an "ask" rule), not a
// correctness or security gap — accepted for v1.
import { lstat, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { appliesTo, scopeOf, withScope, type AgentScope } from "../shared/agent-scope";
import { withOne } from "../shared/reach";
import { formatCommandLine } from "../shared/command-line";
import { matchLabel, unruledVerdict, unruledWhy } from "../shared/command-rules";
import {
  DEFAULT_COMMAND_POLICY,
  DEFAULT_PERMISSION_POLICY_LAYERS,
  isPermissionKind,
  type CommandJudgementView,
  type CommandPolicyView,
  type CommandVerdictView,
  type PermissionKind,
  type PermissionPolicyLayersView,
  type ElicitationAnswer,
  type ElicitationAsk,
  type PermissionCallView,
  type PermissionFact,
  type PermissionOptionView,
  type RuleMatchView,
  type WriteLocation,
  writeLocationLabel,
} from "../shared/protocol";
import { allows, type AskPlace, type AsksStore, type LinkCompletion, type Proposal, type Requester } from "./asks-store";
import { withdrawnRefusal } from "./client-replies";
import { judgeCommands, type RuleLayers } from "./command-judge";
import { computeLineDiff, previewOf } from "./diff";
import type { ShellReader } from "./shell-reading";
import { type CommandRule, type MachineRulesStore, type PermissionRulesStore, type RuleVerdict, sameRule, withRule } from "./stores/permission-rules";
import { type MachineWriteScopeStore, writeScopeRows } from "./stores/write-scope";
import type { CreateTerminalParams } from "./terminal-runner";
import type { PatchbayAgentId, PatchbayAskId } from "../shared/ids";
import { PERMISSION_ANSWER } from "../shared/permissions";
import { TOOL_KINDS } from "../shared/tool-kinds";

/** How one of patchbay's own gates settled. `cancelled` is the turn
 * stopping under an open card — the user never decided, which is not the
 * same as rejecting; `withdrawn`, the agent taking the request back before
 * anyone decided. `denied` is a standing rule saying no before anyone
 * was asked, carrying the rules that decided it — not the same as the user
 * rejecting on the card. */
export type GateOutcome = "accepted" | "rejected" | "cancelled" | "withdrawn" | { denied: readonly CommandRule[] };

const ALLOW_ONCE: PermissionOptionView = { optionId: "allow_once", label: "Allow once", kind: "allow_once" };
const ALLOW_ALWAYS: PermissionOptionView = { optionId: "allow_always", label: "Always allow", kind: "allow_always" };
const ALLOW_ALWAYS_ALL: PermissionOptionView = { optionId: "allow_always_all", label: "Always for all agents", kind: "allow_always" };
const REJECT: PermissionOptionView = { optionId: "reject_once", label: "Reject", kind: "reject_once" };

/** A standing answer to an ask, and — where it isn't to ask — each setting
 * that gave it, as a card names it. */
interface Judged {
  verdict: RuleVerdict;
  why: readonly string[];
}

const ASK: Judged = { verdict: "ask", why: [] };

/** The agent behind an ask: who its rules are read for, how a card names
 * it, and whether it is one of several — a grant then says whose it is. */
export interface AskingAgent {
  id: PatchbayAgentId;
  name: string;
  amongOthers: boolean;
}

/** A card's "always" answers. The first saves for the asking agent — the
 * grant is made in its session, on its command — and says so by name
 * where there are others; the second, offered only then, for every agent.
 * Narrow before wide. */
function alwaysOptions(agent: AskingAgent | null): PermissionOptionView[] {
  if (agent === null || !agent.amongOthers) return [ALLOW_ALWAYS];
  return [{ ...ALLOW_ALWAYS, label: `Always for ${agent.name}` }, ALLOW_ALWAYS_ALL];
}

/** What an "always" answer would save for a line that asks: an allow rule for
 * each command no rule answered, exactly as it reads. Null when that can't
 * say it — a part it can't see, a command an ask rule holds (the user's
 * own rule says to ask), or a `*` a pattern would read as a wildcard. */
function alwaysRules(judgement: CommandJudgementView): CommandRule[] | null {
  if (judgement.unreadable.length > 0) return null;
  const asking = judgement.commands.filter((c) => c.verdict === "ask");
  if (asking.some((c) => c.by !== null || c.text.includes("*"))) return null;
  return asking.map((c) => ({ kind: "command", pattern: c.text, verdict: "allow" }));
}

const VERDICT_WORD: Readonly<Record<RuleVerdict, string>> = { allow: "allowed", ask: "asks", deny: "rejected" };

/** The agent's own option a standing answer picks: its allow-once for an
 * allow, its reject-once for a deny — never an "always" one, which the
 * agent would remember for itself, out of patchbay's sight and reach. Null
 * where the answer is to ask, or the agent offers no such option. */
function onceOption(verdict: RuleVerdict, options: readonly PermissionOptionView[]): { rule: "allow" | "deny"; option: PermissionOptionView } | null {
  if (verdict === "ask") return null;
  const option = options.find((o) => o.kind === (verdict === "allow" ? "allow_once" : "reject_once"));
  return option === undefined ? null : { rule: verdict, option };
}

/** What decided one command of a line: a rule, or, where none did, the
 * policy's answer for it. */
function reasonOf(command: CommandVerdictView, policy: CommandPolicyView): string {
  return command.by === null ? unruledWhy(policy) : matchLabel(command.by);
}

/** The commands of a line that set its verdict. */
function deciding(judgement: CommandJudgementView): readonly CommandVerdictView[] {
  return judgement.commands.filter((c) => c.verdict === judgement.verdict);
}

/** What a card says of the judgement: each command that set the line's
 * verdict, and what decided it, and each part that can't be seen, which
 * got the policy's answer too. */
function judgementFacts(judgement: CommandJudgementView): PermissionFact[] {
  const unruled = unruledVerdict(judgement.policy);
  const decided = deciding(judgement).map((c) => ({ label: VERDICT_WORD[c.verdict], value: `${c.text} — ${reasonOf(c, judgement.policy)}` }));
  const unseen =
    judgement.verdict === unruled
      ? judgement.unreadable.map((u) => ({ label: VERDICT_WORD[unruled], value: `${u.text} — ${u.reason}${unruled === "ask" ? "" : `; ${unruledWhy(judgement.policy)}`}` }))
      : [];
  return [...decided, ...unseen];
}

/** Each setting that gave a line its verdict, once — what a settled card
 * names as deciding it. A part that can't be seen got the policy's answer. */
function judgementReasons(judgement: CommandJudgementView): string[] {
  const unseen = judgement.verdict === unruledVerdict(judgement.policy) && judgement.unreadable.length > 0 ? [unruledWhy(judgement.policy)] : [];
  return [...new Set([...deciding(judgement).map((c) => reasonOf(c, judgement.policy)), ...unseen])];
}

export function isUnder(path: string, root: string): boolean {
  const normalizedRoot = root.endsWith(sep) ? root : root + sep;
  return path === root || path.startsWith(normalizedRoot);
}

/** Where a write to `path` lands: its deepest existing ancestor resolved
 * the way the kernel walks it — every symlink and `..` — with the rest the
 * write would create appended (nothing there yet to redirect it). Null when
 * no location can be named: a relative path (ACP paths are absolute), a
 * link to nowhere (the write would follow it wherever it points), or an
 * ancestor that can't be walked. */
async function landingOf(path: string): Promise<string | null> {
  if (!isAbsolute(path)) return null;
  const rest: string[] = [];
  for (let head = path; ; head = dirname(head)) {
    try {
      return join(await realpath(head), ...rest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return null;
      if (await lstat(head).then(() => true, () => false)) return null;
    }
    if (dirname(head) === head) return null;
    rest.unshift(basename(head));
  }
}

export class PermissionBroker {
  constructor(
    private readonly rules: PermissionRulesStore,
    private readonly asks: AsksStore,
    /** The roots a session was given, the workspace's folders apart from
     * the ones added to the session — where its writes may land without
     * asking while each is in the write scope. A sub-agent's are its own
     * root set's, read the same way. */
    private readonly grantedRoots: (requester: Requester) => { workspace: readonly string[]; added: readonly string[] },
    /** `text` with every value patchbay handed an agent masked — for agent
     * text a card shows, which such a value can ride back in. */
    private readonly redact: (text: string) => string,
    /** Reads what a command line runs. */
    private readonly reader: ShellReader,
    /** Machine-layer command rules — absent in tests that don't exercise
     * layering; the workspace layer alone then behaves as before. */
    private readonly machineRules: MachineRulesStore | null = null,
    /** Machine-layer file-write places — absent in tests that don't
     * exercise layering; every place then answers by its default unless
     * the workspace layer sets it. */
    private readonly machineWriteScope: MachineWriteScopeStore | null = null,
    /** A file's text as a write would replace it — the open editor's
     * buffer, unsaved edits included, where one holds the file; the disk
     * otherwise. */
    private readonly currentText: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
    /** The agent an ask comes from — null where none is known (tests that
     * don't exercise agents): the rules for every agent then judge it. */
    private readonly agentOf: (requester: Requester) => AskingAgent | null = () => null,
    /** What stands around the rules now: the always-allow switch, and
     * what a command no rule decides gets. */
    private readonly commandPolicy: () => CommandPolicyView = () => DEFAULT_COMMAND_POLICY,
    /** What the agent's own requests of each kind get now, at each layer. */
    private readonly permissionPolicy: () => PermissionPolicyLayersView = () => DEFAULT_PERMISSION_POLICY_LAYERS,
  ) {}

  /** A run judged by the rules, as the gate judges one for `agent` (null:
   * an agent no rule names) — with `draft` among them, at its layer, when
   * one is given: what a rule would catch before it is added. */
  async judgeRun(
    run: { command: string; args: readonly string[] },
    draft?: RuleMatchView,
    agent: PatchbayAgentId | null = null,
  ): Promise<CommandJudgementView> {
    const stored = this.stored();
    if (draft !== undefined) stored[draft.layer] = withRule(stored[draft.layer], draft.rule);
    return judgeCommands(await this.reader.readRun(run.command, run.args), this.layersFor(stored, agent), this.commandPolicy());
  }

  private stored(): { -readonly [L in keyof RuleLayers]: readonly CommandRule[] } {
    return { workspace: this.rules.get().commandRules, machine: this.machineRules?.get().commandRules ?? [] };
  }

  /** Each layer as one agent meets it: the rules that apply to it. A rule
   * for other agents isn't in its layer at all, so the next layer — then
   * asking — answers. */
  private layersFor(stored: RuleLayers, agent: PatchbayAgentId | null): RuleLayers {
    return { workspace: stored.workspace.filter((r) => appliesTo(r, agent)), machine: stored.machine.filter((r) => appliesTo(r, agent)) };
  }

  /** Allows only when every path lands inside a place the write scope
   * has on — the workspace, the session's added roots, the temp dir, a
   * folder the user added —
   * judged where the write lands, never by the text the agent sent. The
   * mute, or no path named, asks. An allow names each place a path landed
   * in. */
  async evaluateFileWrites(requester: Requester, paths: readonly string[]): Promise<Judged> {
    const on = writeScopeRows(this.machineWriteScope?.get() ?? [], this.rules.get().writeScope, this.agentOf(requester)?.id ?? null)
      .filter((row) => row.on)
      .map((row) => row.location);
    if (on.some((l) => l.kind === "alwaysAsk") || paths.length === 0) return ASK;
    const granted = this.grantedRoots(requester);
    const scope = on.flatMap((location): { location: WriteLocation; root: string }[] => {
      switch (location.kind) {
        case "workspace":
          return granted.workspace.map((root) => ({ location, root }));
        case "sessionRoots":
          return granted.added.map((root) => ({ location, root }));
        case "temp":
          return [{ location, root: tmpdir() }];
        case "path":
          return [{ location, root: location.path }];
        case "alwaysAsk":
          return [];
      }
    });
    const places = (await Promise.all(scope.map(async ({ location, root }) => ({ location, root: await landingOf(root) })))).filter(
      (place): place is { location: WriteLocation; root: string } => place.root !== null,
    );
    const why = new Set<string>();
    for (const landing of await Promise.all(paths.map(landingOf))) {
      const place = landing === null ? undefined : places.find((p) => isUnder(landing, p.root));
      if (place === undefined) return ASK;
      why.add(`"${writeLocationLabel(place.location)}" is approved on Edits`);
    }
    return { verdict: "allow", why: [...why] };
  }

  /** The agent wants structured input from the user: the card goes out and
   * this resolves when the user answers it. Every producer rides this —
   * the agent's own `elicitation/create` and the local MCP server's
   * question tool — so there is one card language and one place that owes
   * an answer. Declining and cancelling are distinct answers, carried
   * back as the wire names them. A page to open may name who will report
   * it done; an aborted `withdrawal` (the agent withdrew the request)
   * settles the card as withdrawn and is answered request-cancelled. No
   * rule speaks for a question. A question no session owns is asked on its
   * agent. */
  async askElicitation(
    at: AskPlace,
    question: { message: string; ask: ElicitationAsk; completion?: LinkCompletion },
    withdrawal?: AbortSignal,
  ): Promise<ElicitationAnswer> {
    const link = question.ask.mode === "url" ? { href: question.ask.link.href, completion: question.completion ?? null } : null;
    const { id, ending } = this.asks.open(at, "question", null, link);
    this.asks.show(id, { kind: "question", message: question.message, ask: question.ask });
    this.withdrawOn(id, withdrawal);
    const ended = await ending;
    if (ended.end === "withdraw") throw withdrawnRefusal("question");
    return ended.end === "user" && ended.choice.kind === "answer" ? ended.choice.answer : { action: "cancel" };
  }

  /** A probe session's permission request: the tracker's throwaway
   * session/new tripped an agent-side gate (Auggie's workspace-indexing
   * question rides that call). Never surfaced — no card surface exists for
   * a session the UI doesn't know — but always answered: it's a JSON-RPC
   * request, and the probe's temp dir is about to be deleted anyway. Least
   * privilege wins: reject_once, then reject_always, else the cancelled
   * outcome. Recorded like every other automatic decision. */
  async resolveProbePermissionRequest(
    patchbayAgentId: PatchbayAgentId,
    sessionId: string,
    toolTitle: string,
    options: readonly PermissionOptionView[],
  ): Promise<{ optionId: string } | { cancelled: true }> {
    const reject =
      options.find((o) => o.kind === "reject_once") ??
      options.find((o) => o.kind === "reject_always");
    await this.asks.record("probe-auto-deny", { patchbayAgentId, sessionId, tool: toolTitle, subject: null });
    return reject !== undefined ? { optionId: reject.optionId } : { cancelled: true };
  }

  /** The agent's own session/request_permission call — shown with exactly
   * the options the agent offered, and the call it asks about as the user
   * must see it to decide: the files it names, what it produced, the input
   * it will run with (agent text masked for values patchbay handed out) —
   * and, held while the card is open, the full texts of each change it
   * carries (`proposals`), which the diff editor opens. An edit or a read
   * is judged by the write scope over every file it names — the locations
   * it reports and the path of each diff it carries, the write's own
   * target: a place the agent may write without asking it may read
   * without asking. Every other kind gets the answer set for that kind,
   * whatever it names — nothing in the request says what a delete, a move
   * or a command will do beyond it. An answer picks the agent's own
   * once-option, and the card shows the call settled, saying what decided
   * it; an agent that offers no such option is asked. An aborted
   * `withdrawal` (the agent withdrew the request) settles the card as
   * withdrawn and is answered request-cancelled. */
  async resolveAgentPermissionRequest(
    requester: Requester,
    request: { title: string; call: PermissionCallView; options: readonly PermissionOptionView[]; proposals: readonly Proposal[] },
    withdrawal?: AbortSignal,
  ): Promise<{ optionId: string } | { cancelled: true }> {
    const { title, call, options, proposals } = request;
    // Edit and read are the write scope's, named; anything else is
    // Permissions' — a kind outside ACP's list counts as other, never as
    // an edit its locations could let through.
    const kind: PermissionKind | null = call.toolKind === "edit" || call.toolKind === "read" ? null : isPermissionKind(call.toolKind) ? call.toolKind : "other";
    const files = kind === null ? [...new Set([...call.locations.map((l) => l.path), ...Object.keys(call.diffs)])] : [];
    // The place is held before the judge reads the disk: a turn stopped
    // meanwhile answers this request too, before any card was shown.
    const { id, ending } = this.asks.open(requester, "permission", { tool: title, files });
    this.withdrawOn(id, withdrawal);
    const answer = kind === null ? await this.evaluateFileWrites(requester, files) : this.permissionAnswer(kind);
    const picked = onceOption(answer.verdict, options);
    const facts: PermissionFact[] =
      picked !== null
        ? answer.why.map((why) => ({ label: VERDICT_WORD[picked.rule], value: why }))
        : answer.why.map((why) => ({ label: VERDICT_WORD.ask, value: `${why}, but the agent offers no ${answer.verdict === "allow" ? "allow-once" : "reject-once"} option` }));
    // The card shows either way — an answer changes who answers, never
    // what can be read — and a standing answer settles it at once.
    const rule = picked === null ? undefined : { choice: { kind: "option" as const, option: picked.option }, why: answer.why };
    this.asks.show(id, { kind: "options", title: this.redact(title), detail: "", facts, options, call: this.masked(call), proposals }, rule);
    const ended = await ending;
    if (ended.end === "withdraw") throw withdrawnRefusal("permission request");
    if ((ended.end === "rule" || ended.end === "user") && ended.choice.kind === "option") return { optionId: ended.choice.option.optionId };
    return { cancelled: true };
  }

  /** What a request of `kind` gets, and — where it isn't to ask — the
   * setting that says so, as a card names it. */
  private permissionAnswer(kind: PermissionKind): Judged {
    const { workspace, effective } = this.permissionPolicy();
    const verdict = effective[kind];
    if (verdict === "ask") return ASK;
    const where = workspace[kind] === null ? "this machine" : "this workspace";
    return { verdict, why: [`${TOOL_KINDS[kind].label} is set to ${PERMISSION_ANSWER[verdict]} on Permissions, for ${where}`] };
  }

  /** The agent took its request back: the ask settles as withdrawn —
   * while it is still open; one already decided stays decided. */
  private withdrawOn(id: PatchbayAskId, withdrawal: AbortSignal | undefined): void {
    if (withdrawal === undefined) return;
    if (withdrawal.aborted) this.asks.withdraw(id);
    else withdrawal.addEventListener("abort", () => this.asks.withdraw(id), { once: true });
  }

  /** A call as a card shows it, with every value patchbay handed an agent
   * masked wherever the agent's own text carries it. */
  private masked(call: PermissionCallView): PermissionCallView {
    return {
      ...call,
      content: call.content.map((p) =>
        p.kind === "text" || p.kind === "context" ? { ...p, text: this.redact(p.text) } : p,
      ),
      input: call.input === null ? null : this.redact(call.input),
    };
  }

  /** "Always" saved, in this workspace's layer, for `scope`'s agents: a
   * rule that already allows the same command for other agents takes
   * these in too — one rule per pattern, its agents widened, never a
   * grant another agent held replaced. */
  private async persistAllowRules(added: readonly CommandRule[], scope: AgentScope): Promise<void> {
    const rules = this.rules.get();
    const widened = (rule: CommandRule): CommandRule => {
      const held = rules.commandRules.find((r) => sameRule(r, rule));
      if (held === undefined || scope === "auto") return withScope(rule, scope);
      return withScope(rule, (scope as readonly PatchbayAgentId[]).reduce<AgentScope>((s, id) => withOne(s, id, true), scopeOf(held)));
    };
    await this.rules.set({ ...rules, commandRules: added.map(widened).reduce(withRule, rules.commandRules) });
  }

  /** Whether "always" can be saved for these commands: this workspace's
   * layer holds one rule per pattern, so a pattern it already answers
   * otherwise for some other agent can't also allow here. */
  private savable(added: readonly CommandRule[]): boolean {
    const held = this.rules.get().commandRules;
    return added.every((rule) => held.every((r) => !sameRule(r, rule) || r.verdict === "allow"));
  }

  /** Patchbay's own mandatory gate on fs/write_text_file. Always produces a
   * diff card — auto-accept changes who clicks, never what can be read. An
   * aborted `withdrawal` (the agent withdrew the write) settles it as
   * withdrawn, and nothing is written. */
  async gateFileWrite(
    requester: Requester,
    path: string,
    newContent: string,
    withdrawal?: AbortSignal,
  ): Promise<GateOutcome> {
    // The place is held before the gate reads the disk: a turn stopped
    // meanwhile answers this write too, before any card was shown.
    const { id, ending } = this.asks.open(requester, "write", { file: path });
    this.withdrawOn(id, withdrawal);
    // What the write replaces — the buffer the user may have edited, not
    // only the disk; a new file diffs against empty, all additions.
    const oldContent = await this.currentText(path).catch(() => "");
    const judged = await this.evaluateFileWrites(requester, [path]);
    const allowed = judged.verdict === "allow";
    const { additions, deletions, lines } = computeLineDiff(oldContent, newContent);
    const proposals = allowed ? [] : [{ path, oldText: oldContent, newText: newContent }];
    const rule = allowed ? { choice: { kind: "write" as const, accepted: true }, why: judged.why } : undefined;
    this.asks.show(id, { kind: "write", file: path, additions, deletions, preview: previewOf(lines), proposals }, rule);
    const ended = await ending;
    if ((ended.end === "rule" || ended.end === "user") && ended.choice.kind === "write") return ended.choice.accepted ? "accepted" : "rejected";
    return ended.end === "withdraw" ? "withdrawn" : "cancelled";
  }

  /** Patchbay's own mandatory gate on terminal/create — asks before the
   * process ever spawns; approval is required, not advisory. Handed
   * exactly what will run: the card shows the command line with its
   * argument boundaries, the directory, and every variable the agent sets
   * (values patchbay handed out masked). Every command the run holds is
   * judged — a shell's script read through to the commands it runs. A rule
   * speaks for the command alone — trusting a command trusts it under
   * whatever directory and environment the agent runs it with. The record
   * names the variables, never their values. An aborted `withdrawal` (the
   * agent withdrew the command) settles it as withdrawn, and nothing runs. */
  async gateCommand(requester: Requester, run: CreateTerminalParams, withdrawal?: AbortSignal): Promise<GateOutcome> {
    const command = formatCommandLine(run.command, run.args);
    // The place is held before the line is read: a turn stopped meanwhile
    // answers this command too, before any card was shown.
    const { id, ending } = this.asks.open(requester, "command", { command, cwd: run.cwd, env: Object.keys(run.env) });
    this.withdrawOn(id, withdrawal);
    const agent = this.agentOf(requester);
    const judgement = await this.judgeRun(run, undefined, agent?.id ?? null);
    const asked = judgement.verdict === "ask" ? alwaysRules(judgement) : null;
    const always = asked !== null && this.savable(asked) ? asked : null;
    // The card shows either way — a rule changes who answers, never what
    // can be read — and a rule's answer settles it at once, naming the rule.
    const card = {
      kind: "options" as const,
      title: "Terminal",
      detail: command,
      facts: [
        { label: "cwd", value: run.cwd },
        ...Object.entries(run.env).map(([name, value]) => ({ label: "env", value: `${name}=${this.redact(value)}` })),
        ...judgementFacts(judgement),
      ],
      options: always === null ? [ALLOW_ONCE, REJECT] : [ALLOW_ONCE, ...alwaysOptions(agent), REJECT],
    };
    const rule =
      judgement.verdict === "ask"
        ? undefined
        : { choice: { kind: "option" as const, option: judgement.verdict === "allow" ? ALLOW_ONCE : REJECT }, why: judgementReasons(judgement) };
    this.asks.show(id, card, rule);
    const ended = await ending;
    if (ended.end === "rule") {
      if (allows(ended.choice)) return "accepted";
      // the rules that said no — none where the line was refused only
      // because no rule decided it, and the user chose that such are
      return { denied: judgement.commands.flatMap((c) => (c.verdict === "deny" && c.by !== null ? [c.by.rule] : [])) };
    }
    if (ended.end === "withdraw") return "withdrawn";
    if (ended.end !== "user" || ended.choice.kind !== "option") return "cancelled";
    const picked = ended.choice.option.kind;
    if (picked === "allow_always" && always !== null) {
      const forAll = agent === null || ended.choice.option.optionId === ALLOW_ALWAYS_ALL.optionId;
      await this.persistAllowRules(always, forAll ? "auto" : [agent.id]);
    }
    return allows(ended.choice) ? "accepted" : "rejected";
  }
}
