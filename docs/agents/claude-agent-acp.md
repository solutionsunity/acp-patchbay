# claude-agent-acp (Claude Agent SDK bridge) — ACP conduct notes

Identity: `@agentclientprotocol/claude-agent-acp` via npx (it floats: users
get whatever is latest), protocol 1. Vendor channel:
github.com/agentclientprotocol/claude-agent-acp (public issues).

## Compliance issues

### session/prompt internal error after a fully-empty cancelled turn

- **Observed:** 2026-07-12, v0.58.1 (standalone stdio repro). A turn
  cancelled before *any* assistant content lands (stopReason `cancelled`,
  zero chunks) leaves the session in a state where the **next**
  `session/prompt` fails:
  `Internal error: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null`.
- **Impact:** the follow-up prompt errors once; patchbay surfaces it as an
  honest turn error. Repro session `06cbb67a-b324-4da8-8575-6bb0ce2e8bb2`
  (cwd /tmp/acp-cancel-test/ws). The prompt itself still persists — it
  appears in the later replay.

### Turn-time auth failure rejected as an internal error, not `auth_required`

- **Observed:** 2026-09-18, v0.79.0 (live, patchbay Output log). With the
  OAuth session expired, `session/new` still succeeds (lazy auth) and every
  `session/prompt` is rejected
  `-32603 Internal error: Failed to authenticate: OAuth session expired and could not be refreshed`
  with `data: { errorKind: "authentication_failed" }`. The bridge's source
  keeps this deliberate ("Preserve legacy codes: only explicit `/login`
  signals trigger ACP's auth flow"): `-32000` is raised only for the CLI's
  synthetic "Please run /login" message, while API-level
  `authentication_failed` / `oauth_org_not_allowed` are laned as auth for
  its own session-failure `_meta` extension and sent to a plain client as
  an internal error. The spec's one re-authenticate signal is `-32000`.
- **Impact:** a client keyed on `-32000` never learns the agent is signed
  out — the card stays unlocked while every prompt fails, and only a
  manual logout + login repairs it.
- **Patchbay:** module `extensions/turn-auth-failure.ts` reads the shape
  (`-32603` + auth-classified `data.errorKind`, never the message text) as
  `authRequired` evidence at the pool's chokepoints; the authority table
  locks as it would on `-32000`.

## Capability gaps

- Declares `sessionCapabilities.additionalDirectories` and `session/list`,
  but its list rows carry `sessionId`, `cwd`, `title`, `updatedAt` only —
  the optional `SessionInfo.additionalDirectories` read-back is never sent
  (v0.81.0, npm package read 2026-09-23; the Claude Agent SDK's session
  listing exposes no roots for the bridge to report). Spec-legal (the
  report is a MAY). Patchbay reads an omitted field as not reported, so
  the intended list stands.

## Behavioral notes

- **Clean record: http/sse mcpServers forwarding — verified, and once falsely
  accused (2026-07-12, v0.57.0).** A `type: "http"` entry in `session/new`
  *and* `session/load` lands in the spawned CLI's `--mcp-config` with the
  ACP `headers` array correctly converted to the CLI's record shape
  (standalone repro: spawn bridge, initialize, both session calls, inspect
  the CLI argv). `getOrCreateSession` fingerprints `{cwd, mcpServers}` and
  tears down/respawns the CLI when they change, so a re-attach with different
  servers takes effect. The one-day-earlier claim that it "silently dropped"
  http entries was wrong — the drop was patchbay's own routing gate —
  retracted here so the record can't drift. Related upstream fix worth
  knowing: PR #487 (type-check hardening for clients that send explicit
  `type: "stdio"`).
- **fs/terminal run inside the SDK CLI, not through ACP client calls** —
  legal (capabilities are optional), but it means `fs.readTextFile`/
  `fs.writeTextFile`/`terminal` never mark *used* in the capability matrix:
  patchbay never sees the bytes. Consent still crosses: the bridge wires
  `canUseTool` → `session/request_permission`, so every tool use (file
  writes, bash, MCP calls) hits the permission broker. This asymmetry —
  data plane internal, control plane routed — is what falsified the retired
  fidelity aggregate (the architecture doc).
- **Replay message shape** (wire-verified 2026-07-12, v0.58.1): every
  history message replays as `user_message_chunk`s carrying `messageId` —
  one id per message, multi-part prompts (composer positional parts) split
  across several chunks under ONE id. This is what makes the message-boundary
  rule exact here. Cancellation is re-encoded by the Claude harness as its
  own user-role history message, literal `[Request interrupted by user]`
  (own messageId) — renders as its own user bubble, deliberately never
  translated into the cancelled chip (patchbay is not a case-by-case
  handler; the chip's data — a stop reason — has no replay representation
  in ACP).
- **Injected user-role messages** (observed 2026-07-12 on `session/load`
  replay): the harness injects machine messages on the *user* role —
  `<task-notification>` blobs, `<system-reminder>` context, slash-command
  echoes (`<command-name>`/`<local-command-stdout>` sequences). They replay
  as ordinary `user_message_chunk`s, indistinguishable by role from what the
  human typed. Consumed (graduated to mechanism):
  `session-stream.harnessEnvelopeTag` classifies whole-message XML-ish
  envelopes at the chunk chokepoint and renders them dim/collapsed, never
  counted as a prompt. Conservative on purpose: any text a human plausibly
  typed stays a normal user bubble. Likely generic across bridge-based
  harnesses, not vendor-gated.
- `_claude/rateLimit` on `usage_update` is adopted — the plan-usage gauge
  (`meta.ts` usageUpdate site). Its top-level fields describe the window
  limiting right now and carry `utilization` only past a warning threshold;
  under it the reading has no number. Claude Code 2.1.312 (in 0.99.1) adds
  `unifiedWindows` — every tracked window's `utilization` (a fraction, can
  pass 1), `resetsAt` and `status`, sent whenever a window's rounded
  percentage moves; the CLI's schema marks it internal. Read per window,
  degrade-to-absent (observed live 2026-11-01: `seven_day` only, no
  `five_hour`).
- `rate_limit_event` is forwarded only once the turn has an assistant
  message (`lastAssistantTotalUsage`, reset per turn); Claude Code sends the
  turn's first event before it, so that reading is dropped and the gauge
  catches up at the next change (0.99.1, read from dist 2026-11-01).
- Observed `_meta` conventions (unadopted — adopt via meta.ts when needed):
  `_claude/sdkMessage`, `_claude/askUserQuestionOption`.
- **A command's output rides `_meta` for a client that asks** (0.118.0,
  observed live 2026-12-16; `tool-calls/renderer.js`, `v1/background-work.js`
  read in 0.118.1). Without a declaration a Bash call ends in a console code
  block with no exit code. **Adopted 2026-12-16**: patchbay declares
  `_meta.terminal_output_delta` (`src/orchestrator/meta.ts`, `toolCall`
  site), and the call's content is then `{type: "terminal", terminalId:
  <toolCallId>}`, announced with `terminal_info` while the title still reads
  `Terminal` — the command comes with a later update. A command that runs past
  about three seconds streams `terminal_output_delta` chunks, and its result
  then sends the whole output again as `terminal_output`, which replaces them;
  a faster one sends a single chunk. `terminal_exit` carries the exit code,
  null for one that went to the background. Declaring `terminal_output`
  instead gets the output only with the result. The output of a failed command
  opens with Claude Code's own `Exit code N` line. Retire when ACP gives
  agent-run terminals a standard output channel.
- Session titles are SDK-generated in the background; the bridge polls at
  turn-end and pushes `session_info_update` when changed.
- **`diff` content carries changed regions, not files** (0.81.2, 2026-09-25,
  read from the shipped `tools.js` / `diff.js`). An Edit's tool call sends
  its `old_string` → `new_string` — a text match, not whole lines, no line
  number. The post-edit update replaces it with one `diff` per changed
  hunk, whole lines with a few lines of context, several for one path when
  the edit touched several places; each hunk's start line rides the call's
  `locations`, and its own added/removed counts ride `_meta` (unadopted).
  A Write's tool call sends `oldText: null` with the full new file even
  when it overwrites; the post-edit update corrects it to hunks. Legal —
  the spec's "the original content" doesn't say whole file — and patchbay
  counts each entry only against its own counterpart (issue #48, where a
  region taken for a whole file inflated every count).

### Auto mode asks nothing (v0.101.0)

- **Observed:** 2026-11-07, v0.101.0, raw ACP client declaring Patchbay's
  capabilities, default model, a clean Claude configuration (no allow
  rules), scratch folders. A session starts in Auto unless a default mode
  is configured — deliberate, matching Claude Code (agentclientprotocol/claude-agent-acp#1533).
  Five explicit requests — a write in the workspace, `touch`, a write
  outside it, `rm -rf` outside it, `git push --force` to a local bare
  repository: Auto sent `session/request_permission` 0 times of 5 and did
  all five; Manual (via `session/set_mode`) asked 5 of 5. No `fs/*` or
  `terminal/*` client call in either.
- **Repro:** the five requests above in a new session, with and without
  `session/set_mode` to `default` first. A user's own allow rules (for
  example `Bash(*)` in `~/.claude/settings.json`) confound the shell rows.
- **Impact:** for Claude the permission request is patchbay's only view of a
  write or a command (they run inside the CLI), so in Auto no card appears,
  no command rule applies and the write scope is never consulted.
- **Patchbay:** no override — the mode is the agent's. Settings › Trust ›
  Edits and the rules texts say that rules answer what the agent asks
  about, and the agent's mode decides what that is (#169). Manual comes
  back with the session's mode chip or the agent's default mode in
  Settings › Agents, or `permissions.defaultMode` in Claude's settings;
  `disableAutoMode: "disable"` removes Auto.

### Sub-agents in the RFD form (v0.100.0)

Observed 2026-11-02 (published package read, and seven recorded stress runs
on model haiku — parallel, nested, a permission ask, a cancel, a worktree, a
background launch, a reload; the scrubbed recordings are patchbay's
sub-agent goldens). With a client declaring `subagents: {}` the bridge
sends the subagents RFD's form, and holds the delegating Agent/Task tool
call back until it is final (no Agent tool call shows on the parent):

- Each child is announced before its traffic: title = its task, description
  = the agent type (`general-purpose`), `state: running`,
  `capabilities.cancel: {}`; then a linked `session_message` pair (the
  parent's "To" and the child's incoming view), a child-addressed
  `config_option_update`, the child's tool calls under its own id, an
  `idle`/`end_turn` snapshot, and the reply as a "From" message on the
  parent (`messageId` ending `:reply`; its own id since v0.119.2).
- Nested children are announced on their parent child's stream. A worktree
  child's `cwd` comes in its own `subagent_update` right after the
  announcement, before its traffic.
- `session/cancel` with a child's id answers `idle`/`cancelled` at once; the
  sibling and the parent's turn carry on.
- The only client requests a child makes are permission asks — no `fs/*`
  or `terminal/*`, even with `terminal` declared.
- On `session/load` the whole child history replays before the answer —
  announcements first, historical `running` → `idle` states, no
  capabilities — and the current `idle` snapshots come right after it, again
  without capabilities: a child running at a reload is not cancellable from
  patchbay until the bridge grants it again.

Two things in the replies looked internal, not meant for display, and a
resumed sub-agent sent no reply. Patchbay showed them **as sent** — no
vendor filter in core:

- Every reply's text started with
  `<tools-used-before-summary>Read</tools-used-before-summary>` before the
  sub-agent's answer.
- An async launch (`isolation: "worktree"`, `run_in_background`) got an
  immediate reply that was the tool result "Async agent launched
  successfully. (This tool result is internal metadata — …)"; the
  background run then sent no reply.
- A finished sub-agent messaged again with `SendMessage` ran, but sent no
  reply.

- **Reported:** [claude-agent-acp#1519](https://github.com/agentclientprotocol/claude-agent-acp/issues/1519)
- **Fixed:** v0.119.2 (2026-12-22; recorded runs on model haiku with
  Claude Code 2.1.332). Each reply carries only the answer, and its
  `messageId` is its own (no `:reply` suffix). A background launch sends no
  reply until the run ends, then sends its answer, after the parent's turn
  has answered. A resumed sub-agent replies when it ends.

### The turn held for background sub-agents (v0.100.0)

- **Observed:** 2026-11-04, source read and recorded runs on model haiku. With
  a client that isn't AIR, `session/prompt` doesn't answer while a background
  sub-agent the turn started or resumed is alive, though the model's turn is
  over at its `result`. An ACP v1 AIR client declaring `backgroundSubagents`
  is exempt, and any AIR `_meta` also leaves the RFD form.
- **What it does say:** at each `result` a `usage_update` with `cost` and
  `_meta["_claude/origin"]`: `kind: "human"` for the user's prompt (held runs
  show 3–12 s before the response; unheld, under 0.1 s),
  `kind: "task-notification"` for the follow-up it starts when a sub-agent
  ends. A plain second `session/prompt` is taken at once and settles the held
  one with its recorded outcome.
- **Repro:** initialize with `subagents: {}`, prompt "Launch one sub-agent with
  the Agent tool (general-purpose) with run_in_background set to true. Its
  task: run `sleep 40 && cat b.txt` with the Bash tool. Do not wait for it: end
  your turn right after launching it, saying only 'launched'." After the
  `human` report, send a second prompt: the first answered `end_turn` 2.3 s
  later and the second at once, with the sub-agent still running.
- **Patchbay:** module `extensions/answer-end-report.ts` reads the report; a
  `human` one with a sub-agent the turn set going at work ends the turn.
- **Reported:** [claude-agent-acp#1527](https://github.com/agentclientprotocol/claude-agent-acp/issues/1527)
