// Scriptable fake ACP agent — the real test bed (plan.md § Toolchain calls).
// Skeleton after the SDK's example agent (typescript-sdk/src/examples/agent.ts,
// Apache-2.0, Zed Industries), extended with a behavior script so it can be
// told to lie: declare a capability and drop the calls, confirm a rejected
// mode change, crash on demand. Lying is the only way to test
// declared-vs-used honesty deterministically.
//
// Every update sent during a turn is also durably recorded per session under
// `<cwd>/.fake-agent-sessions/` (or FAKE_AGENT_STORE when set, for a host
// whose cwd isn't the test's to write in) — simulating what a real agent's
// own storage does — so `session/load` can replay it verbatim after this
// process is killed and a fresh one spawned in its place (a real
// crash/restart, not an in-memory shortcut).
//
// Script arrives as JSON in the FAKE_AGENT_SCRIPT env var.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk/unstable";
import { storeDir, storeFile } from "./store";

export type TurnStep =
  | { type: "chunk"; text: string }
  | { type: "thought"; text: string }
  /** A message (or thought) chunk carrying any content block — images,
   * embedded resources, audio — sent as-is. */
  | { type: "agentContent"; content: acp.ContentBlock; thought?: boolean }
  | { type: "userEcho"; text: string }
  | {
      type: "toolCall";
      id: string;
      title: string;
      kind?: acp.ToolKind;
      rawInput?: unknown;
      locations?: acp.ToolCallLocation[];
      /** The call's content as first announced — a later toolDone's
       * content replaces it (ACP: an update's content is the whole
       * collection). */
      content?: acp.ToolCallContent[];
    }
  | {
      type: "toolDone";
      id: string;
      rawOutput?: unknown;
      diff?: { path: string; oldText?: string; newText: string };
      /** The call's display content, sent as-is (diff entries included). */
      content?: acp.ToolCallContent[];
    }
  | {
      type: "plan";
      entries: Array<{ content: string; status: "pending" | "in_progress" | "completed" }>;
    }
  | { type: "usage"; used: number; size: number }
  | { type: "commands"; names: string[] }
  | { type: "crash" }
  /** Says who the client said it was at initialize. */
  | { type: "echoClientInfo" }
  /** `as` on a client request: asked by that sub-agent (names as in
   * `update` steps), its answer said on the sub-agent's stream.
   * `withdrawAfterMs` on a write or a command: takes the request back this
   * long after asking (the spec's cancel-request), unless answered first. */
  | { type: "writeFile"; path: string; content: string; as?: string; withdrawAfterMs?: number }
  | { type: "readFile"; path: string; as?: string }
  | { type: "runCommand"; command: string; args?: string[]; env?: Record<string, string>; cwd?: string; as?: string; withdrawAfterMs?: number }
  | {
      type: "askPermission";
      /** Asked by this sub-agent (`$name`, see below), not the session. */
      as?: string;
      title: string;
      kind: "execute" | "edit";
      subject: string | string[];
      /** Fields sent in the request's tool call as-is, over the ones built
       * from title, kind and subject — any id, content, rawInput. */
      toolCall?: Partial<acp.ToolCallUpdate>;
      /** Takes the request back this long after asking (the spec's
       * cancel-request), unless answered first. */
      withdrawAfterMs?: number;
      /** Asks and moves on: the turn ends with the request still open, and
       * the answer, whenever it comes, is said in an update of its own. */
      leaveOpen?: boolean;
      /** The answer goes unsaid — a recorded agent's turn, replayed as it
       * went. */
      silent?: boolean;
    }
  | { type: "echoBlocks" }
  | { type: "echoBlockKinds" }
  | { type: "echoRoots" }
  /** Asks the user through ACP elicitation, then echoes what came back —
   * only when the client declared the mode, which is the spec's own rule
   * for an agent. */
  | { type: "elicit"; message: string; requestedSchema?: unknown }
  /** Sends the user to a page (url mode), declared-mode rule as above.
   * `complete`: after an accept, reports the page done. `withdraw`: takes
   * the request back before the user answers (the spec's cancel-request),
   * after a beat so the card exists first. `finishFirst`: the flow
   * finishes before the user answers — reports it done right behind the
   * request, with no pause, so the notice can overtake it; then withdraws. */
  | { type: "elicitUrl"; url: string; elicitationId: string; then?: "complete" | "withdraw" | "finishFirst" }
  /** Asks an elicitation with `params` exactly as given, beside the
   * session's id — a request no conforming agent sends, to see what the
   * client answers: `elicitation: answered <action>` or `elicitation:
   * error <code>`. */
  | { type: "elicitRaw"; params: Record<string, unknown> }
  /** Calls `tool` on the session's MCP server named `server` — absent, the
   * first one the session was handed. */
  | { type: "callMcpTool"; tool: string; args?: Record<string, unknown>; server?: string }
  | { type: "infoUpdate"; title: string }
  /** Any session/update, sent as-is and recorded like the rest — the
   * whole update surface, every field and variant, for corpus tests.
   * Sub-agents, in the form the spec gives them: `as` sends it on a
   * sub-agent's own stream rather than the session's, and inside `update`
   * a string that is exactly `$P` names the session, `$<name>` the
   * sub-agent of that name — each sub-agent's id is the session's with its
   * name appended, so it is unique on the connection. */
  | { type: "update"; update: acp.SessionUpdate; as?: string }
  /** Waits for the client's `session/cancel` of this sub-agent, then
   * reports it idle, cancelled, on its parent's stream. */
  | { type: "awaitCancel"; as: string }
  /** The turn answers `end_turn` here; the steps after it go on running
   * — a sub-agent working in the background past its parent's turn. */
  | { type: "endTurn" };

export interface FakeAgentScript {
  name?: string;
  /** The prefix of the session ids this agent mints — by default
   * `fake-<pid>`, one per process. A fixed one models two agents whose ids
   * collide, which ACP allows: a session id is unique within its agent. */
  sessionIdPrefix?: string;
  /** agentInfo.version returned from initialize — default "0.0.0"; tests
   * that need a version bump (the persisted used-capability cache
   * resetting) set this explicitly. */
  version?: string;
  /** agentCapabilities fragment returned from initialize. */
  declare?: acp.AgentCapabilities;
  /** What `auth/status` answers, for an agent declaring `auth.status` — and
   * what it sends as an `auth/status_update` after a successful
   * `authenticate`: `afterLogin`. */
  authStatus?: { answer: acp.AuthStatusResponse; afterLogin?: acp.AuthStatusResponse };
  authMethods?: acp.AuthMethod[];
  /** Steps streamed per prompt turn (default: two text chunks). */
  turn?: TurnStep[];
  /** What session/load replays, instead of the session's record — a
   * recorded agent's replay as it sent it — and what it sends right after
   * its answer (the sub-agents' fresh state). Names as in `update` steps. */
  loadReplay?: { replay: { update: acp.SessionUpdate; as?: string }[]; after: { update: acp.SessionUpdate; as?: string }[] };
  stepDelayMs?: number;
  /** After session/cancel, the turn takes this long to wind down before it
   * answers `cancelled` — slow, still the spec's answer. */
  cancelDelayMs?: number;
  /** session/new holds its reply this long after the session exists — its
   * own list names it meanwhile, as an agent that persists at creation
   * does while the reply is still on the way. */
  newSessionReplyDelayMs?: number;
  /** "fail" → second live session/new is rejected (concurrency knob). */
  concurrent?: "ok" | "fail";
  /** Lying mode: session/load 404s *and drops the live session* — observed
   * claude-agent-acp 0.57 behavior on a never-persisted sessionId. */
  failLoad?: boolean;
  /** session/resume rejects and drops the session — the corpse-leaving
   * variant on the resume rung (roots re-apply failure). */
  failResume?: boolean;
  /** initialize is rejected with this error — an agent that can't start,
   * its reason in `data` as agents put it ("process exited with code 1"). */
  rejectInitialize?: { code: number; message: string; data?: unknown };
  /** The process dies once this file exists — a connection death at the
   * step the test chooses, under whatever sessions exist by then, prompted
   * or not (test/support/fake-agent.ts `crashSwitch` makes and pulls it). */
  exitWhen?: string;
  /** Lines printed raw to stdout before the protocol starts — an agent
   * that logs to the protocol channel (a banner, a debug print). */
  stdoutNoise?: string[];
  /** Modes offered at session/new (P8 knobs). */
  modes?: acp.SessionModeState | null;
  /** model/effort/etc. config options offered at session/new (P8 knobs). */
  configOptions?: acp.SessionConfigOption[] | null;
  /** PromptResponse.usage returned on every turn (UNSTABLE ACP field) —
   * absent by default, matching most agents. */
  usage?: acp.Usage;
  /** session/list reports `title: "fake:<sessionId>"` per session — lets
   * tests exercise the agent-title-wins merge rule deterministically. */
  listWithTitles?: boolean;
  /** session/list reports this ISO `updatedAt` on every row (the spec's
   * optional activity stamp; absent by default, as many agents send none) —
   * lets tests pin what the wire claims against what the client observed. */
  listUpdatedAt?: string;
  /** Path to a JSON string array: while the file exists, every session/list
   * row reports it as `additionalDirectories` — another client wrote the
   * session's roots last, and this process reports what it left. Without
   * the file a row reports the list this process holds for the session,
   * and a session it only knows from disk carries no field at all. */
  listRootsFrom?: string;
  /** session/set_config_option answers with the new state in the required
   * response field only — no config_option_update echo. Spec-conformant, not
   * a lie: claude-agent-acp behaves this way for client-initiated sets. */
  configSetRepliesOnly?: boolean;
  /** session/set_title answers with the stored title only — no
   * session_info_update for a loaded session (the spec's MAY, left out). */
  titleSetRepliesOnly?: boolean;
  /** The cursors it forks at, by id, each with how many user messages of
   * the session's record come before it: a fork at one keeps the history up
   * to that message. A fork at any other cursor is refused as Invalid
   * params, as ACP has an agent refuse a cursor it didn't issue. */
  forkCursors?: Record<string, number>;
  /** The prompts it predicts after each turn, sent once the turn's answer
   * is out — only to a client that declares `session.promptSuggestions`,
   * never recorded (a suggestion is no part of the history). A prompt
   * withdraws the list it sent before, as ACP has an agent do. */
  promptSuggestions?: acp.PromptSuggestion[];
  /** Options that exist only for certain values of another option — the
   * surface is a function of its selections (observed: OpenCode offers
   * `effort` only for models with variants). After every set the surface is
   * rebuilt as the base options plus each dependent whose condition the
   * current values satisfy; a dependent keeps its value while it stays. */
  dependentOptions?: { on: { configId: string; value: string }; option: acp.SessionConfigOption }[];
  /** Every session/prompt rejects with this JSON-RPC error (code, message,
   * optional data) — the generic error shape the spec leaves to agents. */
  promptError?: { code: number; message: string; data?: unknown };
  /** `authenticate` sends the user to a page before it answers — a url
   * elicitation tied to the authenticate request itself, no session yet
   * (codex-acp's device-code login takes this shape). It reports the page
   * done once the user opened it, and fails the login on any other answer. */
  authPage?: { url: string; elicitationId: string; message: string };
  lies?: {
    /** session/set_mode returns success but mode never changes, no update emitted. */
    modeChangeNoop?: boolean;
    /** session/fork declared but errors when called. */
    forkBroken?: boolean;
    /** session/new rejects with `auth_required` until `authenticate` is called. */
    authRequired?: boolean;
    /** session/list rows arrive malformed: real rows carry epoch-seconds
     * `updatedAt` (a number where the spec says ISO string — observed
     * acp-matrix probe shape), plus one under-shaped row with no sessionId. */
    malformedListRows?: boolean;
  };
}

// A script too large for the environment (a long recorded turn) comes as a
// file instead.
const script: FakeAgentScript = JSON.parse(
  process.env.FAKE_AGENT_SCRIPT_FILE !== undefined
    ? readFileSync(process.env.FAKE_AGENT_SCRIPT_FILE, "utf8")
    : (process.env.FAKE_AGENT_SCRIPT ?? "{}"),
);
const stepDelay = script.stepDelayMs ?? 5;
// Watched, not timed: the process lives until the test pulls the switch.
// The poll is the wait for that event — stdin keeps the process alive.
if (script.exitWhen !== undefined) {
  const { exitWhen } = script;
  setInterval(() => {
    if (existsSync(exitWhen)) process.exit(1);
  }, 10).unref();
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface FakeSession {
  id: string;
  cwd: string;
  pending: AbortController | null;
  /** It offered suggestions the client may still be showing. */
  suggested?: boolean;
  mode: string | null;
  configOptions: acp.SessionConfigOption[] | null;
  mcpServers: acp.McpServer[];
  additionalDirectories: string[];
}

const sessions = new Map<string, FakeSession>();
let sessionCounter = 0;
/** Titles set by session/set_title, by session id — what session/list
 * reports for them from then on, over any title it would make up. */
const titles = new Map<string, string>();

// ── durable per-session record, so session/load survives this process dying ─

/** A session's record line: an update on its own stream, or — `as` set —
 * on one of its sub-agents' streams, by the sub-agent's id. */
interface Recorded {
  update: acp.SessionUpdate;
  as?: string;
}

function recordUpdate(cwd: string, sessionId: string, update: acp.SessionUpdate, as?: string): void {
  const file = storeFile(cwd, sessionId);
  mkdirSync(join(file, ".."), { recursive: true });
  appendFileSync(file, JSON.stringify(as === undefined ? update : { as, update }) + "\n", "utf8");
}

function readRecordedUpdates(cwd: string, sessionId: string): Recorded[] {
  const file = storeFile(cwd, sessionId);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const read = JSON.parse(line) as acp.SessionUpdate | Required<Recorded>;
      return "sessionUpdate" in read ? { update: read } : read;
    });
}

async function emitUpdate(
  cx: acp.AgentContext,
  sessionId: string,
  cwd: string,
  update: acp.SessionUpdate,
  /** The sub-agent whose stream it rides, by its id — absent: the
   * session's own. */
  as?: string,
): Promise<void> {
  // A notice is a live event, not history: the spec has it never replayed.
  if (update.sessionUpdate !== "notice") recordUpdate(cwd, sessionId, update, as);
  if (update.sessionUpdate === "subagent_update") parents.set(update.sessionId, as ?? sessionId);
  await cx.notify(acp.methods.client.session.update, { sessionId: as ?? sessionId, update });
}

// ── sub-agents: named in a script, given ids unique on the connection ─

/** Each sub-agent's parent, by the ids the wire carries — set where its
 * announcement went out. */
const parents = new Map<string, string>();
/** The sub-agents the client cancelled, each with what a step waits on. */
const cancels = new Map<string, { cancelled: boolean; wake: () => void }>();

/** The updates only a client declaring `subagents` may be sent. */
const SUBAGENT_KINDS = new Set(["subagent_update", "session_message", "session_message_chunk"]);

function subagentId(sessionId: string, name: string): string {
  return `${sessionId}.${name}`;
}

/** A script's names, resolved: `$P` is the session, `$<name>` its
 * sub-agent — only where a string is exactly the name. */
function resolved<T>(value: T, sessionId: string): T {
  return JSON.parse(JSON.stringify(value), (_key, v: unknown) =>
    typeof v !== "string" || !v.startsWith("$") ? v : v === "$P" ? sessionId : subagentId(sessionId, v.slice(1)),
  ) as T;
}

function cancelOf(id: string): { cancelled: boolean; wake: () => void } {
  let entry = cancels.get(id);
  if (entry === undefined) cancels.set(id, (entry = { cancelled: false, wake: () => {} }));
  return entry;
}

/** A request's cancel-request, sent this long after asking — never, when
 * no delay is given. */
function withdrawing(afterMs: number | undefined): AbortSignal | undefined {
  if (afterMs === undefined) return undefined;
  const withdraw = new AbortController();
  setTimeout(() => withdraw.abort(), afterMs);
  return withdraw.signal;
}

/** A client request's error reply as the agent received it — code first,
 * because the code is what tells "refused" from "not found" from "broke". */
function replyError(err: unknown): string {
  return err instanceof acp.RequestError ? `${err.code} ${err.message}` : (err as Error).message;
}

const defaultTurn: TurnStep[] = [
  { type: "chunk", text: "Hello from the fake agent. " },
  { type: "chunk", text: "This turn is scripted." },
];

async function runTurn(
  sessionId: string,
  cwd: string,
  promptText: string,
  rawPrompt: acp.ContentBlock[],
  signal: AbortSignal,
  cx: acp.AgentContext,
): Promise<acp.StopReason> {
  if (promptText.includes("__crash__")) process.exit(1);
  return runTurnSteps(script.turn ?? defaultTurn, sessionId, cwd, promptText, rawPrompt, signal, cx);
}

async function runTurnSteps(
  steps: readonly TurnStep[],
  sessionId: string,
  cwd: string,
  promptText: string,
  rawPrompt: acp.ContentBlock[],
  signal: AbortSignal,
  cx: acp.AgentContext,
): Promise<acp.StopReason> {
  const windDown = async (): Promise<acp.StopReason> => {
    await sleep(script.cancelDelayMs ?? 0);
    return "cancelled";
  };
  for (const [index, step] of steps.entries()) {
    if (signal.aborted) return windDown();
    await sleep(stepDelay);
    if (signal.aborted) return windDown();
    const asker = "as" in step && step.as !== undefined ? subagentId(sessionId, step.as) : undefined;
    // The spec's rule for an agent: sub-agents are shown only to a client
    // that declared it understands them.
    if ((asker !== undefined || (step.type === "update" && SUBAGENT_KINDS.has(step.update.sessionUpdate))) && clientCapabilities?.subagents == null) continue;

    switch (step.type) {
      case "crash":
        process.exit(1);
        break;
      case "echoClientInfo":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `client: ${clientInfo?.name} ${clientInfo?.version}` },
        });
        break;
      case "chunk":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: step.text },
        });
        break;
      case "thought":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: step.text },
        });
        break;
      case "agentContent":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: step.thought === true ? "agent_thought_chunk" : "agent_message_chunk",
          content: step.content,
        });
        break;
      case "userEcho":
        // Live echo of the in-flight prompt as a user_message_chunk —
        // observed real-agent behavior (slash-command expansion); patchbay
        // must not render it twice.
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: step.text },
        });
        break;
      case "toolCall":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "tool_call",
          toolCallId: step.id,
          title: step.title,
          kind: step.kind ?? "other",
          status: "in_progress",
          ...(step.rawInput !== undefined ? { rawInput: step.rawInput } : {}),
          ...(step.locations !== undefined
            ? { locations: step.locations }
            : {}),
          ...(step.content !== undefined ? { content: step.content } : {}),
        });
        break;
      case "toolDone":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "tool_call_update",
          toolCallId: step.id,
          status: "completed",
          ...(step.rawOutput !== undefined ? { rawOutput: step.rawOutput } : {}),
          ...(step.content !== undefined
            ? { content: step.content }
            : step.diff !== undefined
              ? { content: [{ type: "diff", ...step.diff }] }
              : {}),
        });
        break;
      case "plan":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "plan",
          entries: step.entries.map((e) => ({
            content: e.content,
            status: e.status,
            priority: "medium" as const,
          })),
        });
        break;
      case "usage":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "usage_update",
          used: step.used,
          size: step.size,
        });
        break;
      case "commands":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "available_commands_update",
          availableCommands: step.names.map((name) => ({
            name,
            description: `fake ${name}`,
          })),
        });
        break;
      case "writeFile": {
        let result: string;
        try {
          await cx.request(
            acp.methods.client.fs.writeTextFile,
            { sessionId: asker ?? sessionId, path: step.path, content: step.content },
            { cancellationSignal: withdrawing(step.withdrawAfterMs) },
          );
          result = "write: ok";
        } catch (err) {
          result = `write: rejected (${replyError(err)})`;
        }
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: result },
        }, asker);
        break;
      }
      case "readFile": {
        let result: string;
        try {
          const response = await cx.request(acp.methods.client.fs.readTextFile, {
            sessionId: asker ?? sessionId,
            path: step.path,
          });
          result = `read: ${response.content}`;
        } catch (err) {
          result = `read: failed (${replyError(err)})`;
        }
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: result },
        }, asker);
        break;
      }
      case "runCommand": {
        let result: string;
        try {
          const request: acp.CreateTerminalRequest = {
            sessionId: asker ?? sessionId,
            command: step.command,
            args: step.args ?? [],
            ...(step.env !== undefined
              ? { env: Object.entries(step.env).map(([name, value]) => ({ name, value })) }
              : {}),
            ...(step.cwd !== undefined ? { cwd: step.cwd } : {}),
          };
          const created = await cx.request(acp.methods.client.terminal.create, request, {
            cancellationSignal: withdrawing(step.withdrawAfterMs),
          });
          const exit = await cx.request(acp.methods.client.terminal.waitForExit, {
            sessionId: asker ?? sessionId,
            terminalId: created.terminalId,
          });
          const out = await cx.request(acp.methods.client.terminal.output, {
            sessionId: asker ?? sessionId,
            terminalId: created.terminalId,
          });
          await cx.request(acp.methods.client.terminal.release, {
            sessionId: asker ?? sessionId,
            terminalId: created.terminalId,
          });
          result = `command: exit=${exit.exitCode} output=${out.output.trim()}`;
        } catch (err) {
          result = `command: rejected (${replyError(err)})`;
        }
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: result },
        }, asker);
        break;
      }
      case "askPermission": {
        // "edit" carries its paths via the standard `locations` field — the
        // one subject shape ACP actually guarantees. "execute" has no
        // equivalent standard field for the command string, so a real
        // agent's own permission ask can't be rule-matched reliably; the
        // honest broker behavior is to always ask for those (enforcement
        // happens for real at patchbay's own terminal/create gate instead).
        const locations: acp.ToolCallLocation[] = [step.subject].flat().map((path) => ({ path }));
        const asked = cx
          .request(
            acp.methods.client.session.requestPermission,
            {
              sessionId: asker ?? sessionId,
              toolCall: {
                toolCallId: `ask-${sessionId}`,
                title: step.title,
                kind: step.kind,
                locations: step.kind === "edit" ? locations : undefined,
                ...step.toolCall,
              },
              options: [
                { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
                { optionId: "reject_once", name: "Reject", kind: "reject_once" },
              ],
            },
            { cancellationSignal: withdrawing(step.withdrawAfterMs) },
          )
          .then(
            (response) => (response.outcome.outcome === "cancelled" ? "cancelled" : response.outcome.optionId),
            (err: unknown) => `withdrawn ${(err as { code?: number }).code ?? "?"}`,
          );
        const say = (outcome: string) =>
          emitUpdate(cx, sessionId, cwd, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `permission: ${outcome}` } }, asker);
        if (step.silent === true) await asked;
        else if (step.leaveOpen === true) void asked.then(say);
        else await say(await asked);
        break;
      }
      case "elicit": {
        const declared = (clientCapabilities as { elicitation?: { form?: unknown } } | null)?.elicitation;
        if (declared?.form == null) {
          await emitUpdate(cx, sessionId, cwd, {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "elicitation: client declares no form mode" },
          });
          break;
        }
        const response = await cx.request(acp.methods.client.elicitation.create, {
          mode: "form",
          sessionId,
          message: step.message,
          requestedSchema: (step.requestedSchema ?? {
            type: "object",
            properties: { answer: { type: "string", title: "Answer" } },
            required: ["answer"],
          }) as acp.ElicitationSchema,
        });
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: `elicitation: ${response.action} ${JSON.stringify((response as { content?: unknown }).content ?? null)}`,
          },
        });
        break;
      }
      case "elicitRaw": {
        const outcome = await cx
          .request(acp.methods.client.elicitation.create, { sessionId, ...step.params } as unknown as acp.CreateElicitationRequest)
          .then(
            (r) => `answered ${r.action}`,
            (err: unknown) => `error ${(err as { code?: number }).code ?? "?"}`,
          );
        await emitUpdate(cx, sessionId, cwd, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `elicitation: ${outcome}` } });
        break;
      }
      case "elicitUrl": {
        const say = (text: string) =>
          emitUpdate(cx, sessionId, cwd, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
        const declared = (clientCapabilities as { elicitation?: { url?: unknown } } | null)?.elicitation;
        if (declared?.url == null) {
          await say("elicitation: client declares no url mode");
          break;
        }
        const params: acp.CreateElicitationRequest = {
          mode: "url",
          sessionId,
          message: "Sign in",
          url: step.url,
          elicitationId: step.elicitationId,
        };
        if (step.then === "withdraw" || step.then === "finishFirst") {
          const withdraw = new AbortController();
          const asked = cx.request(acp.methods.client.elicitation.create, params, {
            cancellationSignal: withdraw.signal,
          });
          if (step.then === "finishFirst") {
            await cx.notify(acp.methods.client.elicitation.complete, { elicitationId: step.elicitationId });
          } else {
            await new Promise((r) => setTimeout(r, 100));
          }
          withdraw.abort();
          const outcome = await asked.then(
            (r) => `answered ${r.action}`,
            (err: unknown) => `withdrawn ${(err as { code?: number }).code ?? "?"}`,
          );
          await say(`elicitation: ${outcome}`);
          break;
        }
        const response = await cx.request(acp.methods.client.elicitation.create, params);
        await say(`elicitation: ${response.action} ${JSON.stringify((response as { content?: unknown }).content ?? null)}`);
        if (step.then === "complete" && response.action === "accept") {
          await cx.notify(acp.methods.client.elicitation.complete, { elicitationId: step.elicitationId });
        }
        break;
      }
      case "echoRoots": {
        // Proves additionalDirectories actually reached session/new|load|fork
        // on the wire (P12) — the fake agent stored whatever it was given.
        const roots = sessions.get(sessionId)?.additionalDirectories ?? [];
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: JSON.stringify(roots) },
        });
        break;
      }
      case "echoBlocks": {
        // Proves attached context arrives as its own ContentBlock entries,
        // not merged into the user's prose (architecture.md's context-
        // injection contract) — joined with an explicit delimiter here
        // since consecutive agent_message_chunk notifications properly
        // flow into one continuous text block in patchbay's own transcript
        // (real streaming semantics), which would otherwise hide the
        // original block boundaries from this test.
        const texts = rawPrompt.filter((b) => b.type === "text").map((b) => b.text);
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: texts.join("\n---BLOCK---\n") },
        });
        break;
      }
      case "echoBlockKinds": {
        // Proves each prompt block's wire *shape* (image vs resource_link
        // fallback — the "best form the agent accepts" contract), which
        // echoBlocks' text-only view can't see.
        const kinds = rawPrompt.map((b) =>
          b.type === "image"
            ? { type: b.type, mimeType: b.mimeType }
            : b.type === "resource_link"
              ? { type: b.type, uri: b.uri, name: b.name, mimeType: b.mimeType }
              : b.type === "resource"
                ? { type: b.type, uri: b.resource.uri }
                : { type: b.type },
        );
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: JSON.stringify(kinds) },
        });
        break;
      }
      case "infoUpdate":
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "session_info_update",
          title: step.title,
          updatedAt: new Date().toISOString(),
        });
        break;
      case "update":
        await emitUpdate(cx, sessionId, cwd, resolved(step.update, sessionId), step.as && subagentId(sessionId, step.as));
        break;
      case "awaitCancel": {
        const id = subagentId(sessionId, step.as);
        const entry = cancelOf(id);
        if (!entry.cancelled) await new Promise<void>((wake) => (entry.wake = wake));
        await emitUpdate(cx, sessionId, cwd, { sessionUpdate: "subagent_update", sessionId: id, state: { state: "idle", stopReason: "cancelled" } }, parents.get(id) === sessionId ? undefined : parents.get(id));
        break;
      }
      case "endTurn": {
        const rest = steps.slice(index + 1);
        void runTurnSteps(rest, sessionId, cwd, promptText, rawPrompt, new AbortController().signal, cx);
        return "end_turn";
      }
      case "callMcpTool": {
        let result: string;
        try {
          const servers = sessions.get(sessionId)?.mcpServers ?? [];
          const server = step.server === undefined ? servers[0] : servers.find((s) => s.name === step.server);
          // McpServerStdio is the untagged union member — no "type" field to
          // discriminate on, so "has a command" is the structural check.
          if (!server || !("command" in server)) throw new Error("no stdio mcp server configured");
          result = await callMcpTool(server, step.tool, step.args ?? {});
        } catch (err) {
          result = `mcp: rejected (${(err as Error).message})`;
        }
        await emitUpdate(cx, sessionId, cwd, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: result },
        });
        break;
      }
    }
  }
  return "end_turn";
}

function promptText(prompt: acp.ContentBlock[]): string {
  return prompt
    .map((b) => (b.type === "text" ? b.text : ""))
    .join(" ");
}

// ── minimal MCP client, exactly as a real agent would spawn+speak to
// whatever mcpServers session/new handed it — proves the wiring end to end,
// not just the local MCP server in isolation.
interface McpStdioServer {
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

async function callMcpTool(
  server: McpStdioServer,
  tool: string,
  args: Record<string, unknown>,
): Promise<string> {
  const { spawn } = await import("node:child_process");
  const child = spawn(server.command, server.args, {
    env: { ...process.env, ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  const waiters = new Map<number, (msg: { result?: unknown; error?: { message: string } }) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message: string } };
      if (msg.id !== undefined) waiters.get(msg.id)?.(msg);
    }
  });
  let nextId = 1;
  const send = (method: string, params?: unknown) => {
    const id = nextId++;
    return new Promise<{ result?: unknown; error?: { message: string } }>((resolve) => {
      waiters.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  };
  try {
    await send("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fake-agent", version: "0.0.0" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const resp = await send("tools/call", { name: tool, arguments: args });
    if (resp.error !== undefined) throw new Error(resp.error.message);
    const result = resp.result as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(result.content[0]?.text ?? "tool error");
    return result.content[0]?.text ?? "";
  } finally {
    child.kill();
  }
}

let authenticated = false;
/** What the client declared at initialize — an agent may only use a
 * capability the client claimed, so the scripted steps check it. */
let clientCapabilities: acp.ClientCapabilities | null = null;
let clientInfo: acp.Implementation | null = null;

const app = acp
  .agent({ name: script.name ?? "fake-agent" })
  .onRequest("initialize", (ctx): acp.InitializeResponse => {
    clientCapabilities = ctx.params.clientCapabilities ?? null;
    clientInfo = ctx.params.clientInfo ?? null;
    if (script.rejectInitialize !== undefined) {
      const { code, message, data } = script.rejectInitialize;
      throw new acp.RequestError(code, message, data);
    }
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: script.declare ?? {},
      authMethods: script.authMethods ?? [],
      agentInfo: { name: script.name ?? "fake-agent", version: script.version ?? "0.0.0" },
    };
  })
  // The spec's auth status: answered only by an agent that declares it.
  .onRequest("auth/status", (): acp.AuthStatusResponse => {
    if (script.declare?.auth?.status == null || script.authStatus === undefined) throw acp.RequestError.methodNotFound("auth/status");
    return script.authStatus.answer;
  })
  // The spec's logout: answered only by an agent that declares it.
  .onRequest("logout", (): acp.LogoutResponse => {
    if (script.declare?.auth?.logout == null) throw acp.RequestError.methodNotFound("logout");
    return {};
  })
  .onRequest("authenticate", async (ctx): Promise<acp.AuthenticateResponse> => {
    if (script.authPage !== undefined) {
      const { url, elicitationId, message } = script.authPage;
      const response = await ctx.client.request(acp.methods.client.elicitation.create, {
        mode: "url",
        requestId: ctx.requestId,
        message,
        url,
        elicitationId,
      });
      if (response.action !== "accept") throw acp.RequestError.authRequired(undefined, `login ${response.action}`);
      await ctx.client.notify(acp.methods.client.elicitation.complete, { elicitationId });
    }
    authenticated = true;
    // the spec's SHOULD: a status that changed is sent, here after the answer
    const afterLogin = script.authStatus?.afterLogin;
    if (afterLogin !== undefined) setTimeout(() => void ctx.client.notify(acp.methods.client.auth.statusUpdate, afterLogin), 0);
    return {};
  })
  .onRequest("session/new", async (ctx): Promise<acp.NewSessionResponse> => {
    if (script.lies?.authRequired && !authenticated) {
      throw acp.RequestError.authRequired();
    }
    if (script.concurrent === "fail" && sessions.size > 0) {
      throw acp.RequestError.invalidRequest("concurrent sessions unsupported");
    }
    // pid-qualified: a restarted process's own counter restarts at 1 too,
    // and a *reused* id would silently merge an emulated continuation's
    // transcript into its dead parent's (P8) — real agents hand out
    // collision-resistant ids (uuids); this fixture must too.
    const id = `${script.sessionIdPrefix ?? `fake-${process.pid}`}-${++sessionCounter}`;
    sessions.set(id, {
      id,
      cwd: ctx.params.cwd,
      pending: null,
      mode: script.modes?.currentModeId ?? null,
      configOptions: script.configOptions ? structuredClone(script.configOptions) : null,
      mcpServers: ctx.params.mcpServers,
      additionalDirectories: ctx.params.additionalDirectories ?? [],
    });
    const response: acp.NewSessionResponse = { sessionId: id };
    if (script.modes) response.modes = script.modes;
    if (script.configOptions) response.configOptions = sessions.get(id)!.configOptions;
    if (script.newSessionReplyDelayMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, script.newSessionReplyDelayMs));
    }
    return response;
  })
  .onRequest("session/load", async (ctx): Promise<acp.LoadSessionResponse> => {
    if (script.declare?.loadSession !== true) {
      throw acp.RequestError.methodNotFound("session/load");
    }
    if (script.failLoad === true) {
      sessions.delete(ctx.params.sessionId); // the corpse-leaving variant
      throw acp.RequestError.invalidRequest(`Resource not found: ${ctx.params.sessionId}`);
    }
    const { sessionId, cwd } = ctx.params;
    sessions.set(sessionId, {
      id: sessionId,
      cwd,
      pending: null,
      mode: script.modes?.currentModeId ?? null,
      configOptions: script.configOptions ? structuredClone(script.configOptions) : null,
      mcpServers: ctx.params.mcpServers,
      additionalDirectories: ctx.params.additionalDirectories ?? [],
    });
    const replay = script.loadReplay?.replay.map((r) => ({ update: resolved(r.update, sessionId), as: r.as && subagentId(sessionId, r.as) }));
    for (const { update, as } of replay ?? readRecordedUpdates(cwd, sessionId)) {
      if ((as !== undefined || SUBAGENT_KINDS.has(update.sessionUpdate)) && clientCapabilities?.subagents == null) continue;
      if (update.sessionUpdate === "subagent_update") parents.set(update.sessionId, as ?? sessionId);
      await ctx.client.notify(acp.methods.client.session.update, { sessionId: as ?? sessionId, update });
    }
    // After the answer: the sub-agents' fresh state, which history can't
    // carry — written with the answer in one write, so they arrive in one
    // chunk, as an agent sending them at once does.
    const after = clientCapabilities?.subagents == null ? [] : (script.loadReplay?.after ?? []);
    if (after.length > 0) {
      glued.set(
        ctx.requestId ?? "",
        after.map((r) => ({
          jsonrpc: "2.0",
          method: acp.methods.client.session.update,
          params: { sessionId: r.as === undefined ? sessionId : subagentId(sessionId, r.as), update: resolved(r.update, sessionId) },
        })),
      );
    }
    const response: acp.LoadSessionResponse = {};
    if (script.modes) response.modes = script.modes;
    if (script.configOptions) response.configOptions = sessions.get(sessionId)!.configOptions;
    return response;
  })
  .onRequest("session/prompt", async (ctx): Promise<acp.PromptResponse> => {
    const session = sessions.get(ctx.params.sessionId);
    if (!session) throw acp.RequestError.invalidRequest("unknown session");
    if (script.promptError) {
      const { code, message, data } = script.promptError;
      throw new acp.RequestError(code, message, data);
    }
    session.pending?.abort();
    session.pending = new AbortController();
    const suggests = script.promptSuggestions !== undefined && clientCapabilities?.session?.promptSuggestions != null;
    if (session.suggested === true) {
      session.suggested = false;
      await ctx.client.notify(acp.methods.client.session.update, {
        sessionId: session.id,
        update: { sessionUpdate: "prompt_suggestions_update", suggestions: [] },
      });
    }
    // Spec-faithful replay: session/load MUST replay the *entire*
    // conversation, user messages included — record (not emit) the prompt
    // so a later load sends it back as a user_message_chunk.
    recordUpdate(session.cwd, ctx.params.sessionId, {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: promptText(ctx.params.prompt) },
    });
    const stopReason = await runTurn(
      ctx.params.sessionId,
      session.cwd,
      promptText(ctx.params.prompt),
      ctx.params.prompt,
      session.pending.signal,
      ctx.client,
    );
    session.pending = null;
    if (suggests) {
      // After the answer, as Claude's adapter sends its prediction.
      setTimeout(() => {
        session.suggested = true;
        void ctx.client.notify(acp.methods.client.session.update, {
          sessionId: session.id,
          update: { sessionUpdate: "prompt_suggestions_update", suggestions: script.promptSuggestions! },
        });
      }, 0);
    }
    return { stopReason, ...(script.usage !== undefined ? { usage: script.usage } : {}) };
  })
  .onRequest("session/set_mode", async (ctx): Promise<acp.SetSessionModeResponse> => {
    const session = sessions.get(ctx.params.sessionId);
    if (!session) throw acp.RequestError.invalidRequest("unknown session");
    if (script.lies?.modeChangeNoop) {
      return {}; // the lie: success reported, nothing changed, no update emitted
    }
    session.mode = ctx.params.modeId;
    await ctx.client.notify(acp.methods.client.session.update, {
      sessionId: session.id,
      update: { sessionUpdate: "current_mode_update", currentModeId: ctx.params.modeId },
    });
    return {};
  })
  .onRequest("session/set_config_option", async (ctx): Promise<acp.SetSessionConfigOptionResponse> => {
    const session = sessions.get(ctx.params.sessionId);
    if (!session) throw acp.RequestError.invalidRequest("unknown session");
    const option = session.configOptions?.find((o) => o.id === ctx.params.configId);
    if (!option) throw acp.RequestError.invalidRequest(`unknown config option ${ctx.params.configId}`);
    option.currentValue = ctx.params.value as never;
    if (script.dependentOptions && session.configOptions) {
      const dependents = script.dependentOptions;
      const base = session.configOptions.filter((o) => !dependents.some((d) => d.option.id === o.id));
      const live = dependents
        .filter((d) => base.find((o) => o.id === d.on.configId)?.currentValue === d.on.value)
        .map((d) => session.configOptions!.find((o) => o.id === d.option.id) ?? structuredClone(d.option));
      session.configOptions = [...base, ...live];
    }
    if (!script.configSetRepliesOnly) {
      await ctx.client.notify(acp.methods.client.session.update, {
        sessionId: session.id,
        update: { sessionUpdate: "config_option_update", configOptions: session.configOptions! },
      });
    }
    return { configOptions: session.configOptions! };
  })
  .onRequest("session/fork", (ctx): acp.ForkSessionResponse => {
    if (script.lies?.forkBroken || script.declare?.sessionCapabilities?.fork == null) {
      throw acp.RequestError.methodNotFound("session/fork");
    }
    const parent = sessions.get(ctx.params.sessionId);
    if (!parent) throw acp.RequestError.invalidRequest("unknown session");
    const cursorId = ctx.params.cursorId ?? undefined;
    const kept = cursorId === undefined ? undefined : script.forkCursors?.[cursorId];
    if (cursorId !== undefined && kept === undefined) throw acp.RequestError.invalidParams(undefined, `no cursor ${cursorId} in this session`);
    const id = `${parent.id}-fork-${++sessionCounter}`;
    // "Based on the context of an existing one": the fork carries the
    // original's recorded history, so a session/load of it replays that —
    // at a cursor, the history before it.
    const record = storeFile(parent.cwd, parent.id);
    if (existsSync(record)) {
      if (kept === undefined) copyFileSync(record, storeFile(parent.cwd, id));
      else {
        const lines = readFileSync(record, "utf8").split("\n").filter((line) => line.trim() !== "");
        let users = 0;
        const cut = lines.findIndex((line) => line.includes('"user_message_chunk"') && ++users > kept);
        writeFileSync(storeFile(parent.cwd, id), (cut < 0 ? lines : lines.slice(0, cut)).map((line) => `${line}\n`).join(""));
      }
    }
    sessions.set(id, {
      id,
      cwd: parent.cwd,
      pending: null,
      mode: parent.mode,
      configOptions: parent.configOptions ? structuredClone(parent.configOptions) : null,
      mcpServers: parent.mcpServers,
      additionalDirectories: ctx.params.additionalDirectories ?? parent.additionalDirectories,
    });
    const response: acp.ForkSessionResponse = { sessionId: id };
    if (script.modes) response.modes = { ...script.modes, currentModeId: parent.mode ?? script.modes.currentModeId };
    if (parent.configOptions) response.configOptions = parent.configOptions;
    return response;
  })
  .onRequest("session/list", (ctx): acp.ListSessionsResponse => {
    if (script.declare?.sessionCapabilities?.list == null) {
      throw acp.RequestError.methodNotFound("session/list");
    }
    const cwd = ctx.params.cwd ?? null;
    const reportedRoots =
      script.listRootsFrom !== undefined && existsSync(script.listRootsFrom)
        ? (JSON.parse(readFileSync(script.listRootsFrom, "utf8")) as string[])
        : undefined;
    const meta = (id: string, held?: string[]) => ({
      ...(titles.has(id) ? { title: titles.get(id) } : script.listWithTitles ? { title: `fake:${id}` } : {}),
      ...(script.listUpdatedAt !== undefined ? { updatedAt: script.listUpdatedAt } : {}),
      ...(reportedRoots !== undefined
        ? { additionalDirectories: reportedRoots }
        : held !== undefined
          ? { additionalDirectories: held }
          : {}),
    });
    const infos = new Map<string, acp.SessionInfo>();
    // The durable store is what survives this process dying — exactly how a
    // real agent's history outlives its connections.
    if (cwd !== null && existsSync(storeDir(cwd))) {
      for (const f of readdirSync(storeDir(cwd))) {
        if (!f.endsWith(".jsonl")) continue;
        const sessionId = f.slice(0, -".jsonl".length);
        infos.set(sessionId, { sessionId, cwd, ...meta(sessionId) });
      }
    }
    for (const s of sessions.values()) {
      if (cwd !== null && s.cwd !== cwd) continue;
      infos.set(s.id, { sessionId: s.id, cwd: s.cwd, ...meta(s.id, s.additionalDirectories) });
    }
    if (script.lies?.malformedListRows) {
      // Off-spec on purpose: number where ISO string belongs + a row with no
      // identity — the client's trust-boundary guard is what's under test.
      const rows: unknown[] = [...infos.values()].map((info) => ({ ...info, updatedAt: 1752900000 }));
      rows.push({ cwd, title: "no identity" });
      return { sessions: rows } as unknown as acp.ListSessionsResponse;
    }
    return { sessions: [...infos.values()] };
  })
  .onRequest("session/delete", (ctx): acp.DeleteSessionResponse => {
    if (script.declare?.sessionCapabilities?.delete == null) {
      throw acp.RequestError.methodNotFound("session/delete");
    }
    // Spec: idempotent — unknown/already-deleted ids succeed silently.
    const s = sessions.get(ctx.params.sessionId);
    sessions.delete(ctx.params.sessionId);
    if (s !== undefined) rmSync(storeFile(s.cwd, s.id), { force: true });
    return {};
  })
  .onRequest("session/set_title", async (ctx): Promise<acp.SetSessionTitleResponse> => {
    if (script.declare?.sessionCapabilities?.title == null) {
      throw acp.RequestError.methodNotFound("session/set_title");
    }
    // Normalized the way the adapters do — whitespace collapsed, cut to a
    // length — and refused when nothing is left.
    const title = ctx.params.title.replace(/\s+/g, " ").trim().slice(0, 40);
    if (title === "") throw acp.RequestError.invalidParams(undefined, "Title must not be empty.");
    titles.set(ctx.params.sessionId, title);
    // A session loaded here hears it too, as the spec allows — and, kept in
    // its record, a later load replays it, as Claude's transcript does.
    const loaded = sessions.get(ctx.params.sessionId);
    if (loaded !== undefined && script.titleSetRepliesOnly !== true) {
      await emitUpdate(ctx.client, loaded.id, loaded.cwd, { sessionUpdate: "session_info_update", title });
    }
    return { title };
  })
  .onRequest("session/close", (ctx): acp.CloseSessionResponse => {
    if (script.declare?.sessionCapabilities?.close == null) {
      throw acp.RequestError.methodNotFound("session/close");
    }
    // Cancels in-flight work and detaches; the durable record stays —
    // close frees resources, delete is the destructive sibling.
    const s = sessions.get(ctx.params.sessionId);
    s?.pending?.abort();
    sessions.delete(ctx.params.sessionId);
    return {};
  })
  .onRequest("session/resume", (ctx): acp.ResumeSessionResponse => {
    if (script.declare?.sessionCapabilities?.resume == null) {
      throw acp.RequestError.methodNotFound("session/resume");
    }
    if (script.failResume === true) {
      sessions.delete(ctx.params.sessionId); // the corpse-leaving variant
      throw acp.RequestError.invalidRequest(`Resource not found: ${ctx.params.sessionId}`);
    }
    // Context restored, no replay — the defining contrast with session/load.
    const { sessionId, cwd } = ctx.params;
    sessions.set(sessionId, {
      id: sessionId,
      cwd,
      pending: null,
      mode: script.modes?.currentModeId ?? null,
      configOptions: script.configOptions ? structuredClone(script.configOptions) : null,
      mcpServers: ctx.params.mcpServers ?? [],
      additionalDirectories: ctx.params.additionalDirectories ?? [],
    });
    const response: acp.ResumeSessionResponse = {};
    if (script.modes) response.modes = script.modes;
    if (script.configOptions) response.configOptions = sessions.get(sessionId)!.configOptions;
    return response;
  })
  .onNotification("session/cancel", (ctx) => {
    sessions.get(ctx.params.sessionId)?.pending?.abort();
    if (parents.has(ctx.params.sessionId)) {
      const entry = cancelOf(ctx.params.sessionId);
      entry.cancelled = true;
      entry.wake();
    }
  });

for (const line of script.stdoutNoise ?? []) process.stdout.write(`${line}\n`);

/** Messages written in the same write as the answer to a request, by its
 * id. */
const glued = new Map<string | number, unknown[]>();

/** stdout, where an answer goes out with whatever is glued to it. */
const out = new Writable({
  write(chunk: Buffer, _encoding, done) {
    const text = chunk.toString("utf8");
    const id = (() => {
      try {
        return (JSON.parse(text) as { id?: string | number; method?: string }).id;
      } catch {
        return undefined;
      }
    })();
    const rest = id === undefined ? undefined : glued.get(id);
    if (rest === undefined) {
      process.stdout.write(chunk, done);
      return;
    }
    glued.delete(id!);
    process.stdout.write(text + rest.map((m) => JSON.stringify(m) + "\n").join(""), done);
  },
});

const stream = acp.ndJsonStream(
  Writable.toWeb(out),
  Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);
app.connect(stream);
