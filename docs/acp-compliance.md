# ACP Protocol Compliance — facts

Facts as checked **2026-07-12** against the pinned wire surface of
`@agentclientprotocol/sdk` **1.2.1** (ground truth for method names and type unions),
with the type unions and stability markers (§9, §10, §19) re-checked **2026-12-08**
against **2.13.2** (v1 spec schema 1.36.1, stable and unstable)
and https://agentclientprotocol.com/protocol/v1 (ground truth for normative
MUST/SHOULD/MAY language). Patchbay is a **Client**: compliance means (a) every
client-side duty is met, and (b) every agent-side surface the protocol lets a client
consume is either consumed or deliberately declined *on record here*.

This document states the current fact set only — what is true now, against which
version, checked when. It carries no fix history; git holds that. Retired gap ids
(G1–G14) mean "resolved — the resulting behavior is stated as a
present-tense fact in its section below."

Verdict vocabulary, used per row:

- **✅ Implemented** — duty met, anchor cited.
- **🟡 Partial** — works, with a named conformance gap (listed in Open Gaps).
- **⛔ Declined** — deliberately not implemented; the reasoning recorded in place is
  the artifact (scope decision, not limitation).
- **N/A** — an agent-side duty; listed only where confusion is likely.

Anchors are `file.ts:symbol`, not line numbers — this codebase moves.

---

## 1. Transport & framing

| Surface | Verdict | Notes |
|---|---|---|
| JSON-RPC 2.0 over stdio, ndjson framing | ✅ | `pool.ts` spawns the agent subprocess, line-assembles both directions before handing frames to the SDK. |
| `$/cancel_request` (protocol-level request cancellation) | ✅ | Handled inside the SDK's jsonrpc layer (`jsonrpc.js`: `CANCEL_REQUEST_METHOD`, incoming-side dispatch — verified by reading, 2026-07-12); patchbay neither needs nor adds code. |
| HTTP / SSE / WebSocket transports (present in the SDK) | ⛔ | the current release's scope is local subprocess agents — the reference baseline (vscode-acp) and every agent in the registry are stdio. The SDK already carries the transports, so the extension point is visible and costs nothing to leave unfilled. Adopt when a real remote-agent need appears, not before. |

## 2. Initialization

Spec: client MUST send `initialize` with the latest protocol version it supports;
SHOULD send name/version; MUST treat capabilities it omits as unsupported; SHOULD
close the connection if the agent answers with a version it can't speak.

| Duty | Verdict | Notes |
|---|---|---|
| `initialize` first, version + capabilities | ✅ | `pool.ts:connect` — `acp.PROTOCOL_VERSION`, `clientCapabilitiesWire(choices)` (the user's choices read at each agent's start). |
| `clientInfo` name/version | ✅ | `pool.ts:connect` sends `{ name: "acp-patchbay", version }`. |
| Honest capability advertisement | ✅ | `capabilities.ts:CLIENT_DECLARES` is the single source for both the wire claim and the matrix's client-side cells — they cannot drift. Declared: `fs` (read+write), `terminal`, `session.compaction`, `session.notices` and `session.cursors` (no matrix rows either: the transcript's compaction divider and notice line, and a sent prompt's Edit, are the claims' visible proof), `session.configOptions` incl. `boolean` (the knob surface supports both types end to end — knobs.ts; wire-verified accepted at initialize by claude-agent-acp 0.58.1 and auggie 0.32.0, 2026-07-12; deliberately no matrix row — rows are hand-picked, the knob strip is this claim's visible proof). `elicitation` is declared per mode, each only once its path is wired end to end (declaring earlier is exactly the lie the capability-verification rule exists to prevent): `form` and `url` are both declared. `auth.terminal` is declared there too (spec surface since the 1.5.0 schema), and only because its executor is wired. `plan` (plan operations) is declared because both plan kinds show and removal is honored (#186) — declaring alone would move an agent's checklist to an update the plan view didn't read; no matrix row, the plan chips are its proof. One claim is the user's to make (`capabilities.ts:ClientChoices`): `session.promptSuggestions` (`{}` — text and file links, the kinds the composer holds), declared by default and left out while Preferences › Prompt suggestions is off, since a prediction costs the agent a model call per turn; read when an agent starts, so a change reaches it at its next start. No matrix row: the suggestion offered in the composer is its visible proof. Adopted wire extensions declare their own opt-ins outside `CLIENT_DECLARES` (`_meta` keys via meta.ts's table) — each claim lives and retires with its module. |
| Close on unsupported agent version | ✅ | Pool refuses a mismatched negotiated version with a named reason (`markDead`); the negotiated version is agent-level truth, shown as an "ACP vN" badge in the Settings capability matrix, refreshed per connect. |
| Record agent capabilities per connect | ✅ | `capabilities.ts:matrixFromDeclared`, rebuilt wholesale every connect (reset-on-reconnect by construction); *used* state is version-keyed per the capability-verification rule. |

## 3. Authentication

Spec: `authMethods` advertised at initialize; client calls `authenticate` with an
advertised `methodId`; `logout` MUST NOT be called unless `auth.logout` is advertised;
client SHOULD expect post-logout operations to fail with auth errors.

| Duty | Verdict | Notes |
|---|---|---|
| Consume `authMethods` (id/name/description) | ✅ | Matrix `auth` row + method passthrough incl. description. |
| `authenticate` with advertised method | ✅ | `pool.ts:authenticate` (stable call, not the unstable terminal-auth variant). |
| Evidence-gated auth state | ✅ | One writer (`agents-store.ts:noteAuthEvidence`) over one authority table (`auth-evidence.ts`): wire `auth_required` and a successful `logout` lock; `authenticate` success, terminal login exit 0, a completed prompt, or a success contradicting the lock's own method clear; a bare connect or a lazy-auth agent's `session/new` success bears nothing. Locks persist machine-side (`stores/auth-locks.ts`) — reload/reconnect cannot launder a witnessed logout, a success bears only on a lock older than its call (every success carries when its RPC started; a prompt in flight when the lock was raised clears nothing), and evidence for removed agents is dropped. The matrix `auth` row is proven only by the affirmative actions (authenticate round-trip, terminal login exit 0), never by `session/new` or by a lock merely clearing. |
| `auth/status`, `auth/status_update` | ✅ | Asked only where `auth.status` is declared (the spec's MUST), once the agent runs (`pool.ts:askAuthStatus`); updates followed (the connection's notification handler); one reader for both (`readers/auth-status.ts`) — a state it doesn't know reads as `unknown` (the spec's MUST). Evidence for the one authority (`auth-evidence.ts`, `statusReport`), never a verdict: `unauthenticated` locks where nothing stands; `authenticated`/`not_required` clears only a lock it can honestly contradict — its own earlier word, a witnessed logout, or any lock after its own `unauthenticated` (a sign-in) — never one a request's `auth_required` raised (present is not valid; the spec says as much); `unknown` bears nothing. Accounts for display only (the spec's MUST NOT decide by them): on the agent's Settings card, in memory per connection; never logged — the wire log masks their `name`, `email` and `organization` by shape (`wire-log.ts:withAccountsMasked`, the spec's SHOULD NOT). `auth.status` capability row, proven by the call's success. |
| `logout` gated on `auth.logout` declared | ✅ | `agents-store.ts:logout` refuses an undeclared one, by `agent-offers.ts`; `auth.logout` capability row. |
| Post-auth-error honesty | ✅ | The pool's chokepoints report the wire fact — `-32000`, or a rejection the extensions door reads as an auth failure (`extensions/turn-auth-failure.ts`: `-32603` carrying an auth-classified `data.errorKind`, the claude-agent-acp shape for a credential failing mid-turn); `noteAuthEvidence` is the single writer (row above). `auth_required` never raises capability suspicion (per capability-verification rule). Spec names no numeric code; `-32000` is the observed convention — recorded as such, not as spec. |
| Auth method types (`terminal \| agent`; stable in the 1.5.0 schema, `env_var` retired with the RFD) | ✅ | Core: `readers/initialize.ts:terminalAuthOf` parses the executable half (the SDK types these fields but validates no response) and the method's kind is classified from it — the one rule the matrix row and the login executor both read. `auth.terminal` is declared at initialize, which is what makes an agent offer terminal methods at all; such a method runs as the agent's own spawn command with its args appended and env merged, in a visible terminal, then re-probes (`agents-store.ts:typedLoginViaTerminal`, exit-code-then-probe evidence chain included). It runs this way even when the agent also hangs a `_meta["terminal-auth"]` recipe on it — the copy for clients that don't declare `auth.terminal` (Claude agent 0.88.0 and OpenCode 2.0.25 send both, measured 2026-10-08); a recipe runs only on a method with no valid typed half. `authenticate` is never called on it — login success is always terminal-ran-plus-reprobe, never the RPC's word. Anything patchbay cannot run — a type outside the spec's pair, or a terminal whose args/env didn't parse — classifies `unsupported`: shown as declared, never a button, and never passed to `authenticate` (the spec's MUST NOT), so there is no fallback that would call it. |

## 4. Session setup — new / load / resume / fork

Spec (session-setup): `session/new` with cwd + MCP servers; `session/load` gated on
`loadSession`, agent MUST replay the **entire** conversation as `session/update`
notifications before responding — no pagination or lazy loading exists anywhere in
the chapter. `session/resume` and `session/fork` are SDK surface beyond the published
chapters (see §19).

| Surface | Verdict | Notes |
|---|---|---|
| `session/new` | ✅ | `pool.ts:newSession`; cwd, mcpServers, and `additionalDirectories` only when the agent advertises `sessionCapabilities.additionalDirectories` (client MUST — `pool.ts:dirsIfAdvertised`, one gate for new/load/resume/fork). |
| `session/load` full-replay consumption | ✅ | Every replayed update kind is consumed (§9), with message-boundary fidelity per `messageId` (§8). Replay reduces silently into canonical state and lands in the webview as one wholesale swap (`loadSilently`/`ChannelHost.resync`); a running-turn guard (the session's `turn`) keeps live prompt echoes from double-rendering. |
| `session/resume` | ✅ | `pool.ts:resumeSession`; capability-gated on declared + used per the capability rule; an honest seam notice marks where the cached view ends and the agent's unreplayed memory continues (`sessions-store.ts:resumeReattach`). |
| `session/fork` | ✅ | `pool.ts:fork`, through the one attach chokepoint (`sessions-store.ts:attachSession`); offered by the session menu where declared (`session-offers.ts`), and only while the session is loaded here and no turn is underway on it (`session-offers.ts:forkRefusal`); the `session.fork` capability row only shows how it held up. At a cursor (`cursorId`, the session-cursors RFD): the menu's Fork sends the one after the last entity the transcript holds where the agent announced one (the RFD's SHOULD, #208), and a sent prompt's Edit the one at the prompt — only one the agent announced on this attachment and forks at now (`sessions-store.ts:fork` refuses others before the wire — the RFD's MUST); a `-32602` refusal takes the cursor out of the offer (its SHOULD). |
| Roots re-apply (`additionalDirectories` set-complete-list) | ✅ | `sessions-store.ts:reapplyRoots` — the three-case rung (recreate on a zero-turn session / in place via `session/resume` only, never `load` / deferred to turn end and awaited before the held queue drains) is a recorded design; where no rung applies the list is still recorded and the session's MCP servers told (they read `sessions-store.ts:rootsOf`), and the roots chip says the agent takes it at the next open, or never. |
| Roots read-back (`SessionInfo.additionalDirectories` on `session/list`) | ✅ | `sessions-store.ts:adoptReportedRoots` — a present list replaces the intended user-added list (never merged: spec MUST NOT), workspace folders subtracted, for sessions not open here; a malformed list degrades to not reported (`readers/responses.ts:readSessionList`). **Deliberate departure:** an omitted field is read as *not reported*, not as *no roots* — the spec makes the report a MAY, so omission cannot distinguish the two, and it lets the client's list differ from any reported list. Observed: claude-agent-acp 0.81.0 and codex-acp declare the field and omit it on every row. A proposal to restore the RFD's earlier wording (#1227) was declined upstream (agentclientprotocol/agent-client-protocol#2212, 2026-09-23): the published spec keeps "omitted and empty are equivalent". |

## 5. Session list / rename / delete / close

Spec (session-list): cursor is opaque; missing `nextCursor` = end; MUST NOT call
without the capability; list is read-only. Delete: idempotent (SHOULD succeed
silently on unknown id). Close: frees resources, history intact.

| Duty | Verdict | Notes |
|---|---|---|
| `session/list` pagination, opaque cursor | ✅ | `sessions-store.ts` sync walk (`MAX_LIST_PAGES` guard); stricter than spec: a *truncated* walk never prunes local rows — "a truncated read must never erase". |
| Capability gating | ✅ | Every session op follows what the agent declares; the capability matrix decides nothing. The session menu offers what the agent declares, and the store refuses anything else (`session-offers.ts`): Fork where `session/fork` is declared — a new session the agent seeds with this one's context; Rename where `sessionCapabilities.title` is declared — the agent stores the title typed; Delete where `session/delete` is declared — the agent removes the session from its history, then patchbay forgets what it kept for it; Close where `session/close` is declared — the session leaves the list and the agent frees it, patchbay keeps what it saved, and an agent that lists its sessions lists it again at the next read. |
| `session/delete` idempotency tolerance | ✅ | The agent goes first: the session leaves patchbay only once the delete succeeds — an unknown id included, as the spec has it — and a refused delete leaves it where it was, with the reason shown to the user. |
| `session/set_title` | ✅ | `pool.ts:setSessionTitle`, sent by the menu's Rename on any session the agent lists, attached or not, mid-turn or not. The title shown is the one the response carries (the spec's SHOULD), and the session is marked titled, so neither patchbay's first-prompt title nor a later list read replaces it; an answer without one leaves the title as it was. It rides the session's attachment line, so a load's replay, which may carry the agent's earlier title, never lands after it. A refusal (`-32602`, an unknown session) leaves the title, with the reason shown. |
| `session/close` | ✅ | `pool.ts:closeSession`, sent by the idle release and by the menu's Close (after the session leaves; a failure only means the agent frees it when its process ends); `release()` additionally requires declared `session/load` — **deliberately not** `load || resume`: patchbay persists no transcripts, so closing anything less than fully-replayable would destroy the only history there is. Recorded guard, do not relax. |

## 6. Prompt turn & stop reasons

Spec: prompt content restricted to negotiated capabilities; all five stop reasons
(`end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled`) must be
recognized.

| Duty | Verdict | Notes |
|---|---|---|
| Capability-gated prompt content | ✅ | `sessions-store.ts:runTurn` — images ride as `ImageContent` only when `promptCapabilities.image` is declared, else bytes go to a temp file sent as `resource_link` (baseline every agent MUST accept). Mentions ride as positional `resource_link` parts. |
| Stop reason handling | ✅ | `stopReason` flows through `turnEnded` verbatim and renders; non-`end_turn` reasons logged. No per-reason branching is required by spec; display is honest. Stop reasons exist only on the live prompt response — replay carries no turn resolution anywhere in the protocol, so a replayed turn's boundary renders with `stopReason: null` (absence over fake; wire-verified on claude-agent-acp and auggie, 2026-07-12). |
| A failed prompt | ✅ | The turn ends as `error`, its reason on a line under the turn — the error's message and what its `data` adds (`readers/agent-error.ts:agentErrorText`, the one reading every catch site shares: a failed log-in, log-out, knob change, fork or delete says it in a warning the same way). |
| Usage on response (`usage`; UNSTABLE, §19) | ✅ | `readers/responses.ts:readTurnEnd` on the prompt response + `usage_update` notifications both feed the ticker; every count the agent breaks out rides along. |

## 7. Cancellation

Spec: client MAY send `session/cancel` (notification). On cancellation the client
**MUST respond to pending permission requests with `cancelled`**, SHOULD preemptively
mark incomplete tool calls cancelled, SHOULD still accept trailing tool updates.

| Duty | Verdict | Notes |
|---|---|---|
| `session/cancel` notify | ✅ | `pool.ts:cancel` ← `sessions-store.ts:runTurn`, when its turn is told to stop — the composer's Stop, a Reload, a Delete, a Close (`session-gates.ts`). The turn then waits for the agent's `cancelled` answer (the spec's MUST on the agent), however long it takes, reading "stopping"; a second Stop ends it locally, and a Delete, a Close or the window's end ends it locally at once — an answer that comes later changes nothing. |
| Cancel pending permission requests | ✅ | `asks-store.ts:endTurn`, called by `sessions-store.ts:runTurn` through the `endTurnAsks` hook: right after the `session/cancel` it sends, it answers every permission the session still has pending — whenever it was asked — plus every other ask the turn left open (patchbay's own gates alike); and at every turn end, however it ended, it answers what that turn left open, so no card stays clickable after its turn (#81). A delete or close ends everything the session asks (`stopSession`, through the `cancelAsks` hook). Cards close as stopped ("Cancelled — stopped before anyone answered", folded to that line; a question reads "stopped before anyone answered", its request answered `cancel`), audited as `turn-cancelled`. |
| A sub-agent's cancel, and its pending requests | ✅ | `sessions-store.ts:cancelSubagent` sends `session/cancel` with the child's id only where its current capabilities grant it, and answers the child's pending permissions `cancelled` (`asks-store.ts:cancelSubagent`). A sub-agent's asks belong to it, never to the session's turn: the parent's Stop leaves them standing (its work may go on), a child reporting itself `idle`/`cancelled` answers them, and closing the session answers all of them with the session's own. |
| Preemptively mark incomplete tool calls cancelled | ✅ | A *sidecar fact* (`ToolCallBlock.interrupted`), not the ACP `status` field — the wire has no cancelled tool status, so patchbay doesn't put words in it. Set once, at the real quiet points, by `session-stream.ts:sweep` (the tool-call analogue of `asks-store.ts:stopSession`): **every** turn end (any stop reason — even a claimed clean `end_turn` leaves nothing running, so a call still open then is stranded; the error path included) and **replay end** (`finishReplay` — live cancel and its later replay normalize identically). Turn-scoped by construction: a later turn in the same session never revives an old turn's stalled spinner. A trailing `tool_call_update` still wins — any fresh upsert clears the flag, since the wire is still talking about the call. A persisted last-known view (`transcriptSeeded`, resume-without-replay) normalizes the same way: a snapshot with no live turn behind it is interrupted on sight. |

## 8. Content types

Spec: five ContentBlock types — six shapes: an embedded `resource` is text-formed
(`TextResourceContents`) or blob-formed (`BlobResourceContents`). Client-side receive
support is not individually mandated, but silently dropping renderable content is
against this project's own honesty rules, which bind harder than the spec here.

| Direction / type | Verdict | Notes |
|---|---|---|
| Prompt out: text | ✅ | Baseline. |
| Prompt out: image | ✅ | Capability-gated with `resource_link` fallback (§6). |
| Prompt out: audio | ⛔ | Patchbay has no audio capture surface; nothing to send. Revisit only if a recording feature ever exists. |
| Prompt out: embedded resource (`embeddedContext`) | ✅ ⛔ | Split by semantics: **context chips** are snapshots the user took — they ride as embedded `resource` blocks where the capability is declared (uri-attributed; selections carry a `#L` fragment), labeled-text fallback otherwise — capability first, fallback second, switched at the `runTurn` chokepoint; each is sent at the place its token holds among the prompt's words (2026-11-17, #163 — until then, ahead of them). **@mentions** deliberately stay `resource_link` even when declared: a mention is a reference, not a snapshot — the agent pulls the slice it wants through brokered fs (live buffer, `line`/`limit`). |
| Receive: text chunks | ✅ | `handleUpdate` text cases. |
| Receive: `ContentChunk.messageId` (message identity on every chunk) | ✅ | Governs run continuation on all three chunk channels (one gate: `runBlockFor`, session-stream.ts): two non-null ids decide alone — equal continues, different splits (a fused agent-message boundary un-closes markdown fences). With an id missing on either side: user runs never merge (id-less agents replay whole messages per chunk; an agent splitting one message across id-less chunks would be unreconstructable by any client); agent/thought runs always merge — an id-less wire carries no boundary, and splitting on a guess would shred live stream deltas and chunk-log replays alike. Wire-verified 2026-07-12: claude-agent-acp 0.58.1 replays multi-part prompts as several chunks under ONE id and adjacent messages under distinct ids; auggie 0.32.0 omits the field (its agent-chunk replay granularity is uncaptured — until a capture lands, its agent message boundaries are invisible by honest necessity). |
| Receive: non-text in message chunks (image/audio/resource_link/resource) | ✅ | Never a silent drop, and never a placeholder for content the chat can show. All three chunk paths (user/message/thought) go through the one content reader (`readers/content.ts`) and the one content mapping (`content-parts.ts:contentPartOf`), shared with tool-call content: images are stashed and previewed (the webview's `img-src` already trusts its own resource root — no CSP change), embedded text-formed `resource` renders as a labeled, expandable snapshot, `resource_link` as `@name` in user prose or a `[name](uri)` link in agent prose. An agent's non-text piece is its own block between prose runs (`agentPart`, `thought` kept). Audio and blob-formed resources keep a type-labeled placeholder — a recorded floor (decided 2026-09-25): nothing plays or saves them until a surface for that is justified. Whitespace-only chunks never *open* a run (an open run still takes them — mid-stream spacing is real content) and never sever a neighboring run. |
| Annotations on content (`audience`) | ✅ | Content whose audience names no user is the agent addressing the model alone (`readers/content.ts:forModelOnly`, one rule): it never joins what the agent tells the user — a message chunk becomes its own part, and wherever agent content shows (a message, a thought, a tool's content) it renders collapsed, "meant for the model", a click away. The user's own messages always show. `priority` and `lastModified` are not read, nor is a content block's `_meta` — no adopted convention rides there. A resource link's title and description show on its token; an image sent by address only is a link to it, never fetched. |

## 9. Session updates — the full union

SDK 2.13.2 v1 `sessionUpdate` union (21 kinds, 19 of them stable), read by `readers/session-update.ts` (an exhaustive switch: every kind read or carried) and consumed by `sessions-store.ts:handleUpdate` (title, knobs, sub-agents and prompt suggestions) and `session-stream.ts:apply` (the transcript):

| Kind | Verdict | Notes |
|---|---|---|
| `agent_message_chunk` | ✅ | Fully consumed: text streamed; non-text rendered as its own part block (§8). |
| `agent_thought_chunk` | ✅ | Block-interruption rule per the UI Architecture doc; non-text rendered like message chunks, reading as a thought. |
| `user_message_chunk` | ✅ | Delta semantics with `messageId`-governed boundaries (§8); running-turn guard against live echo. |
| `tool_call` / `tool_call_update` | ✅ | See §10. |
| `plan` | ✅ | Whole-replace per spec ("Client MUST replace the current plan completely") — read as the session's one checklist with no id (`planId: null`), replaced whole by the next; an agent that doesn't take plan operations keeps sending it. |
| `plan_update` / `plan_removed` | ✅ | Stable by SDK 2.13.2 (the plan-operations RFD, Completed 2026-11-20); `plan` declared (#186). Read by `readers/session-update.ts`: an update is its id's whole plan, of either type, replacing what that id held even of another type; a markdown plan's `path` must be absolute — one that isn't is noted and left out, its content still shown; a removal names an id. Session state, not transcript (`session-stream.ts` → `planUpdated` / `planRemoved`): a session holds its plans by id, the most recently changed first (`AgentViewState.plans`); a removal of an id it doesn't hold changes nothing (the spec's MUST); a replay rebuilds them, a transcript rebuild clears them first. Checklists show under the Plan chip, the most recent on the chip, each in its panel; an emptied one hides (the spec's MAY). A markdown plan shows under the Plan document chip, rendered as agent prose, its `path` opened as a file, otherwise the content opened whole in a read-only editor tab that follows the plan. A sub-agent's plans are kept on it and shown inside its conversation. Validated against claude-agent-acp 0.115's senders (checklist `plan`, approved plan `plan-mode`, `plan_removed` on reset). |
| `compaction_update` / `compaction_summary_chunk` | ✅ | Stable as of 1.8.0 (compaction RFD; UNSTABLE through 1.7.0); `session.compaction` declared. Read by `readers/session-update.ts` with the spec's patch rules (absent = unchanged; `null` or an empty summary clears). One block per `compactionId` (`session-stream.ts:applyCompaction`): the first update fixes its place and ends the prose run it interrupts, later ones patch it in place, summary chunks append — a chunk for a compaction never announced opens it with no status. Rendered as a rule across the transcript (`blocks.tsx:CompactionDivider`): status as sent (an open-string status shown verbatim), the summary as agent content on a click, a failure's `error` beneath. One still `in_progress` when nothing runs (turn end, replay end) is marked interrupted by the same sweep as tool calls — no spinner — and a later update clears the mark. Replayed like any history; not turn activity, so it never synthesizes a turn line. |
| `notice` | ✅ | Stable as of 1.8.0 (session-notices RFD; UNSTABLE through 1.7.0); `session.notices` declared. Read by `readers/session-update.ts` (a null description is none). A line in the transcript where it arrived, ending the prose run it interrupts (`blocks.tsx:NoticeLine`): named as the agent's, title and description as plain text, a `warning` and an `error` in their verdict colors; `info` and a hint the spec leaves open stay quiet. Live only, per the spec: never replayed, so it lasts until the transcript is rebuilt — no native notification, no attention mark (the spec lets an agent rely on none being seen, and the attention surfaces are for what waits on the user). |
| `prompt_suggestions_update` | ✅ | UNSTABLE (prompt-suggestions RFD, Draft); `session.promptSuggestions` declared unless the user turned it off (§2). Read by `readers/session-update.ts`: the list in the agent's order, each suggestion whole or not at all — one carrying a block kind patchbay never declared, or nothing but blank words (both forbidden), is skipped and noted, the RFD's SHOULD; the update still replaces the list. Session state, not transcript, with both its writes in one place (`sessions-store.ts:offerSuggestions`, `spendSuggestions`): the agent's latest list, an empty one withdrawing it; a sub-agent's are never offered. The client's MAY to stop offering, taken twice: the user's send spends the list at once (at the prompt door) without waiting for the agent's withdrawal, and a typed word hides it. Not history: one read before a load answered (by its place on the connection, as sub-agents' history is told) is noted and not offered, and a transcript rebuild clears the list. Offered in the composer's empty box, never sent without the user's send (the RFD's MUST): the first in place of the placeholder, Tab to take it, or with more than one to open the list (`menus.tsx:SuggestionMenu`) — a pick fills the box, a file link becomes a mention. Validated against claude-agent-acp 0.115 (one suggestion per turn, after its result). |
| `cursor_update` | ✅ | UNSTABLE (session-cursors RFD, Draft); `session.cursors` declared (#185). Read by `readers/session-update.ts` as an upsert by `cursorId`: `capabilities` under the patch rules (omitted unchanged, `null` cleared), of which `fork` is read; `anchor` omitted and `null` alike say nothing; an anchor type or position patchbay doesn't know is noted and never placed. `session-stream.ts:applyCursor` places a cursor when first announced, on the block of the entity its anchor names (it records each message's first and last blocks), and never moves it — the first anchor is kept (the RFD's rule); one naming nothing the transcript holds is never placed by a guess (the RFD's MUST NOT). History: a replay rebuilds them, a transcript rebuild clears them first. Offered before a prompt, by decision: a cursor before it, or after the last entity before a prompt sent live (the RFD's v1 note); and the session menu's Fork cuts at the one after the last entity (#208) — `shared/prompt-edit.ts`; a sub-agent's are never offered. Validated against claude-agent-acp 0.115 (`before:<uuid>` cursors before each user message after a load, anchored after the previous entity live). |
| `subagent_update` / `session_message` / `session_message_chunk` | ✅ | Stable by SDK 2.13.2 (the subagents RFD, Completed 2026-11-20; new in 1.8.0); `subagents` declared, last, once every child request and update routes (#60, 2026-11-02). Read once each by `readers/subagent.ts` under the spec's patch rules (absent = unchanged, `null` clears, a value replaces; a relative `cwd` or directory is noted and left out; an idle `error` read by `agentErrorText`). A child hangs under its parent session (`sessions-store.ts:noteSubagent`, nested ones under their own parent) — never a row, never in the list — on the attachment, so it leaves with it through the shared drop helper. Updates and requests naming a child's id are attributed to it inside the session (`session-owner.ts`): its own transcript (`session-stream.ts:adopt`), its configuration shown and never set, its commands never offered, its own conversation title kept apart from the parent's label. **History vs live:** what was read before a `session/load` answered is history — by its place on the connection (`pool.ts:answeredBefore`, the read count at the answer), not by when it is handled — so no work is confirmed and no grant holds; a resume's current reports count, but Cancel waits for its answer. `unknown` keeps the last state known and is never shown live; the connection going leaves every child unconfirmed, nothing cancellable. A child going idle sweeps what it left open, as a turn's end does. **The one mutation** is `session/cancel` where the child's current capabilities grant it (`sessions-store.ts:cancelSubagent` refuses anything else; a child is no row, so no other session operation finds it). Messages with a transcript's own sub-agent render inside one card per delegation (`view-model.ts:deriveTranscript`), a reply joining that sub-agent's latest card by sender and arrival order — `senderMessageId`/`recipientMessageId` link a message's own two views, not a reply to its request; any other message renders where it arrived, the other side a link; content is agent prose, collapsed; one side named is enough to read the direction. Results stay with the session: the agent replays child history through the parent's load, so patchbay stores nothing. |
| `available_commands_update` | ✅ | Name/description/input-hint all consumed; the hint shows in the composer's slash menu. |
| `current_mode_update` | ✅ | Modes surface only; config surface deliberately owns its own confirmations (knobs.ts normalizer — spec forbids category as a correctness key). |
| `config_option_update` | ✅ | Spec: notification carries complete state — consumed as a whole-replace. |
| `session_info_update` | ✅ | Title-authority rule: the agent's title wins; null title is a clear, not a rename. Handled before the live-session guard (agent may retitle sessions patchbay isn't attached to). |
| `usage_update` | ✅ | Declared+used marked on first sight at the pool chokepoint (no initialize-time claim exists for usage). An update without `cost` leaves the standing cost as it was. |
| *Unknown / future kinds* | ✅ | A kind newer than the SDK never reaches patchbay: the SDK's schema layer rejects the notification first (the SDK's behavior, outside patchbay's reach — reported upstream when seen). The reader's switch is compile-time exhaustive over the SDK union — an SDK upgrade adding a kind fails typecheck and demands its fate here, read or carried, never silent. Same forcing pattern as `CAPABILITY_PROOFS`. |

## 10. Tool calls

`ToolCallContent` union: `content` | `diff` | `terminal` | `session` (re-checked at 2.13.2). The
optional `ToolCall.name` (programmatic tool name, stabilized 2026-09-17) rides the
block and shows as the card icon's tooltip: the card names the call by its
`title`, which every agent sends.

| Duty | Verdict | Notes |
|---|---|---|
| `tool_call` create + `tool_call_update` merge semantics | ✅ | One reader for both (`readers/tool-call.ts`): an update carries only what it sent, status included — a progress-only update leaves a running call running. Upsert with "absent field inherits" in both the reducer and the bus coalescer — matches "only the fields being changed need to be included". An update for a call never announced stands in for the announcement: the spec's default status, pending. Present `content` replaces the call's display content and its diff collection — content without a diff clears the count, which is how a failed edit reads (its update carries only the error); absent keeps both (`toolContentOf`, `stashToolDiffs`). |
| Statuses (`pending/in_progress/completed/failed`) | ✅ | Rendered on the tool card. |
| Kinds (read/edit/delete/move/search/execute/think/fetch/other) | ✅ | `toolKind` drives iconography; unknown → `other`. |
| Content `diff` | ✅ | Rendered where it was reported: the tool call counts the lines its diffs add and remove, shows the change itself once the call is opened, when the whole of it fits in twelve rows, and opens it in the native diff editor (`stashToolDiffs`, `toolCallDiff`). The spec's "the original content" doesn't say whole file, and agents differ — whole files (Gemini, Codex) or changed regions (Claude, OpenCode's edit input) — so each entry is counted only against its own counterpart; several regions of one path sum and open joined. A missing `oldText` counts every new line as added, as the agent said. No session-wide total: a file the agent writes itself leaves the client no trustworthy "before". A permission request's diff shows on its card — whole when its hunks fit twelve rows, else only counted (`diff.ts:changeOf`) — and opens from the ask while it is open (`asks-store.ts:proposals`). |
| Content `content` (regular blocks) | ✅ | Rendered in the card's details in the agent's order, read by the one content reader (`readers/content.ts`) and mapped by the one content mapping every chat surface shares (`content-parts.ts`): text as the agent's markdown (bounded, like the raw fields), `resource_link` as a mention, images previewed from the attachments stash, embedded text resources as labeled snapshots; audio and blob resources keep a labeled placeholder — a recorded floor, nothing plays or saves them. |
| Content `terminal` (embedded by id) | ✅ | The terminal renders beneath its tool call while it prints, and once that is opened — command, output as it streams, kept after release — with how it ended on the call's line; it is no block of its own in the transcript (`embeddedTerminalIds`). A terminal no call claims is a line of its own, which opens the same way. A terminal the agent runs itself fills from its tool call's `_meta` (the Zed display-only convention, `meta.ts` toolCall site): that there is one, output chunks as they arrive or the whole output in their place, then the exit — codex-acp's commands ride only there, and claude-agent-acp's do for a client declaring `_meta.terminal_output_delta`, as patchbay does. One patchbay knows nothing of — an earlier window's — says so beneath the call. |
| `locations` follow-along | ✅ | Each location rides the block as path + line (read in `readers/tool-call.ts`) and opens from the tool-call card — the cursor on the named line's first non-blank character, clamped into the file; a directory is revealed in the Explorer. The spec leaves `line`'s base unstated; it is read **1-based** (decided 2026-09-25), because the agents that send one count from 1 — claude-agent-acp (Read `offset ?? 1`, Edit hunk `newStart`), Gemini CLI 0.50 (`start_line`, documented 1-based) — and a whole-file read reports `line: 1`. `0` is taken as the first line. Zed reads it 0-based (its own tools send `start_line - 1`); OpenCode and codex-acp send no line. Covered by `test/readers.test.ts`, `test/tool-locations.test.ts` and `test/vscode/open-location.test.ts`. |
| `rawInput`/`rawOutput` | ✅ | Bounded (`boundedRaw`) with an explicit truncation marker, and shown behind a collapsed **raw** toggle in the card's details: the exact arguments and unformatted result, kept for transparency, never the main view — that is the agent's content. |

## 11. Permission requests (`session/request_permission`)

| Duty | Verdict | Notes |
|---|---|---|
| Respond with `selected` / `cancelled` | ✅ | `broker.ts:resolveAgentPermissionRequest`; dismissal → `{ cancelled: true }`. |
| The tool call being asked about | ✅ | Read by the one tool-call reader (`readers/permission.ts` → `readers/tool-call.ts`) — the same reading as the session's `tool_call_update` — and shown over what the transcript holds for that `toolCallId`: its files (each diff openable), its content, and its raw input, open while pending. An edit is judged by every location and every diff path it carries; a read, by every location. |
| The agent withdrawing a request (`$/cancel_request`) | ✅ | Every ask patchbay holds — a permission request, a question, a write, a command: the card settles as withdrawn, nothing it asked for runs, and the request is answered `-32800`; a later click answers nothing. A withdrawal after the decision changes nothing — the decision is answered, since what it allowed may already have run (the spec's MUST is one of the two: `-32800` or a valid response). The SDK aborts a request's signal for the agent's cancel-request and for a closed connection alike; the pool reads the agent's own withdrawal out of it (`pool.ts:withdrawalOf`) — a closed connection withdrew nothing, and the cards it leaves read stopped. |
| Option kinds inform UI | ✅ | allow/reject × once/always rendered distinctly. |
| Auto-resolution per user settings (MAY) | ✅ | An edit or a read by the write scope; every other kind by the answer set for it on Permissions (#192), which picks the agent's own `allow_once` or `reject_once` — never an `_always` option, which the agent would remember for itself — and asks where the agent offers none (`broker.ts:resolveAgentPermissionRequest`). A request an answer settles still shows its card, settled, saying what decided it; per the capability rule, an auto-*rejection* is patchbay's own gate working and never marks the agent suspect. |
| Cancelled turn → pending requests resolve `cancelled` | ✅ | See §7. |

## 12. File system (client-exposed)

| Duty | Verdict | Notes |
|---|---|---|
| `fs/read_text_file` returns live editor state | ✅ | `orchestrator-host.ts:readTextFileLive` — open (possibly dirty) buffer wins over disk; "the agent sees what the user sees". |
| `fs/read_text_file` `line`/`limit` params | ✅ | `sliceTextFileRead` applies the 1-based line and max-line-count limit after the live-buffer read. |
| A read names a session patchbay holds | ✅ | `client-host.ts:readTextFile` — a session it doesn't hold is refused (-32602), as every request naming one is. A sub-agent's id is held: its requests are its session's, judged by the session's rules and write scope over the child's own root set (`sessions-store.ts:subagentRoots` — its reported `cwd` and `additionalDirectories`, each inherited from its parent while unreported), and their cards show in the session's chat under the child's title. |
| Paths are absolute | ✅ | A relative path on a read or a write is `-32602` before anything is asked or touched — it would otherwise land wherever the extension host runs. |
| `fs/write_text_file` creates file (MUST) | ✅ | `client-host.ts:applyFileWrite` — `mkdir -p` + write. |
| Write vs. open dirty editor | ✅ | `orchestrator-host.ts:writeTextFileLive` — the mirror of `readTextFileLive`. An open editor gets the write via `WorkspaceEdit` + save: visible, undoable, buffer and disk agree at once. No editor → plain disk write. A failed apply throws to the agent — a silent disk fallback would recreate the buffer/disk divergence this exists to prevent. Covered end-to-end in `test/vscode/live-write.test.ts`. |
| Permission gating | ✅ | Writes gate through the broker; reads are free by design (recorded stance: read = editor state the user already shows the agent). |
| Error replies say what happened | ✅ | `client-replies.ts` — the one place a client-side "no" becomes a reply, for fs and terminal alike. Missing file on read → `-32002` (`RequestError.resourceNotFound`, spec-defined) for that path, from VS Code's `FileNotFound` or Node's `ENOENT`. Turn stopped, or the agent withdrawing the request, under an open write/command card → `-32800` (the spec's Request cancelled; the cancellation MUST names only `session/request_permission`, and the request-cancellation RFD answers `-32800` regardless of cancellation source). A rejection → `-32803` with the message naming the request and who said no — the user's click ("The user rejected the …") or a deny rule, named ("A rule denies the … (rule: …)"): ACP's `ErrorCode` is open (`\| number`) but defines no permission-denied code, so this takes LSP's RequestFailed, the lineage ACP took `-32800` from — a choice within the spec, not a deviation (decided 2026-09-25). A terminal id the agent never got from `terminal/create` (or already released) → `-32602` (`unknownTerminal`) — the agent's mistake, not the client breaking. Never success. Any other failure stays `-32603`. Covered by `test/fs-terminal.test.ts` (real handlers, `client-host.ts`) and, for VS Code's own not-found error, `test/vscode/live-write.test.ts`. |

## 13. Terminals (client-exposed)

| Duty | Verdict | Notes |
|---|---|---|
| All five methods | ✅ | `client-host.ts` handlers → `terminal-runner.ts`; create hands the broker the run itself — command, args, env, cwd, the same params the runner spawns — and a refused command is answered like a refused write (§12). |
| A terminal answers the session that started it | ✅ | `client-host.ts:owned` — output, wait, kill and release resolve the session the request names; another session's terminal, the same agent's or another's, reads as unknown (-32602) — a kill or release included, never an untrue "killed" — and a session patchbay doesn't hold is refused. Ids are random (`term-<uuid>`), so a replayed call naming an earlier window's terminal never binds to a new one. |
| Exit status | ✅ | The exit code, or the signal that ended a killed command, reaches the agent and the terminal block; a command that never started says why in its own output. |
| `cwd` absolute; omitted → the client's choice | ✅ | An omitted `cwd` runs in the session's own — the one the pool sent at that session's open on this connection (`client-host.ts:createTerminal`); a sub-agent's, in its effective `cwd`, as the subagents RFD sets it. A relative `cwd` or a session the connection never opened is `-32602`, before the gate. |
| Kill ends the whole tree | ✅ | Process-group spawn (`treeSpawnOptions`) — ACP's contract is "the command stops", not "its top process stops". |
| Truncate from the beginning when over `outputByteLimit` | ✅ | `tailBytes` counts real bytes and cuts at a UTF-8 code-point boundary — surrogate pairs stay whole by construction. |
| Output survives release when embedded in tool calls | ✅ | Terminal blocks live in the transcript; release invalidates the id, not the rendered history. |
| Non-blocking `terminal/output` + `truncated` flag | ✅ | `currentOutput()` is synchronous state. |
| What a command wrote is there once its exit is told | ✅ | `terminal-runner.ts`: the exit is reported two event-loop turns after the child's `exit` event, so one more poll has read its output; on Linux `exit` can come first when another child's exit shares a long callback's batch of events. Not `close`, which also waits for anything the command left running with its output. Output written after the exit by what it left behind still arrives, after the exit. |

## 14. Agent plan — ✅

Whole-replace consumed (§9). The pinned strip mirrors only what the agent reports and
dies with `transcriptReset` — a stale plan never outlives its source. An entry's
priority shows beside it when the agent gives one. Status and priority are carried
as the agent said them: `cancelled` (in the v2 draft's vocabulary) has its own mark,
and a word outside the known ones shows beside its entry, never coerced. An agent
that keeps its plan in a to-do tool instead (OpenCode's `todowrite`) is read as its
plan by a wire-extension module (`extensions/todowrite-plan.ts`).

## 15. Session modes — ✅

Modes read from new/load/resume responses; `session/set_mode` sent (response carries
no state — display waits for the agent's own `current_mode_update`, because bridges
have returned success for rejected changes); agent-initiated switches consumed.
Exit-mode permission requests ride the generic §11 path. The spec's own deprecation
note (modes will fold into config options) is already matched by the knobs.ts
normalizer treating both as one surface with spec-mandated exclusivity.

## 16. Session config options — ✅

`session/set_config_option` with complete-state response consumed;
`config_option_update` whole-replace consumed; seeds/defaults applied through the
same guarded route (`applySeed`), rejections swallowed because the agent's own
responses are the display truth. The `session.configOptions` client capability
(incl. `boolean`) is declared (§2) — the consumption and the claim match.

An option's `category` is UX-only, as the spec requires: it picks the option's icon
and nothing else, from one table of the categories the spec defines
(`webview/shared/knob-categories.ts`, held to the SDK's schema by a test); a missing,
unknown or `_` custom category takes the fallback icon. `speed` (the speed config
option category RFD, Completed 2026-11-26) shows a speed icon; a boolean speed
option is that icon beside its switch, in place of its name. The RFD's other examples are
declined for now: the option keeps the agent's order rather than moving next to the
model selector, and no keyboard shortcut is bound.

## 17. Slash commands — ✅

`available_commands_update` consumed dynamically; invocation is plain text in the
prompt, which works by construction — the composer sends the user's text verbatim.
The per-command input hint rides through to the slash menu.

## 18. Extensibility

| Duty | Verdict | Notes |
|---|---|---|
| MUST NOT add custom root-level fields to spec types | ✅ | Patchbay adds none. |
| SHOULD ignore unrecognized notifications | ✅ | The `default: break` — kept deliberately at *runtime* alongside the compile-time-exhaustive switch (§9): exhaustive over the SDK union, tolerant beyond it. |
| Unknown custom methods → `-32601` | 🟡 | Expected from the SDK connection layer; not independently verified. → Verify list V2. |
| Content `session` (a reference to another session the call works on) | ✅ | Read (`readers/content.ts`); mapped (`content-parts.ts:toolContentOf`) to patchbay's id for the sub-agent the session holds by that id — the same roster `subagent_update` keeps. The card's details name it, a link opening its transcript, as its card does; display-only, as the spec says (no ownership, no control). A session this window doesn't hold — the spec says the client must know it already — is said to be unknown, never dropped. claude-agent-acp (0.115.1) adds one to every call that runs a sub-agent. |
| `_meta` consumption / emission | ⛔ | Neither consumed nor emitted beyond the adopted extensions in `meta.ts` (declare flags there are the single source). No current integration needs more; W3C trace keys reserved by the spec are therefore trivially respected. Extension point visible, unfilled on purpose. |

## 19. Unstable SDK surface — adoption stances

Stability markers as of SDK **2.13.2**. Stance: adopt only what has
a proven consumer, always offered on what the agent declares, never silently.

Since SDK 2.0 its default entrypoint carries the stable v1 surface alone, and its client
checks what an agent sends against that. Patchbay uses unstable surfaces, so it speaks the
SDK through the `/unstable` entrypoint, the full v1 surface, in one module (`acp.ts`; no
other file imports the SDK) — the SDK's own rule is one entrypoint for everything. Which
unstable surfaces it uses is `acp.ts:UNSTABLE_SURFACES`, each with its RFD where one carries it; a test holds
the list against the SDK's two schemas both ways (an entry gone stable leaves it; a
surface the source names joins it), blind only to a field read from a raw object, and
each release checks every listed RFD's stage. The entrypoint widens what patchbay can
type, not what it claims: everything `clientCapabilitiesWire` declares is stable v1 but `session.promptSuggestions` and `session.cursors` (listed below), and
every client handler the pool registers is a stable method (re-audited 2026-12-08
against 2.13.2).

| Surface | 2.14.0 marker | Stance |
|---|---|---|
| `session/resume` | stable | **Adopted** — real agents declare it; capability-gated and used-tracked. |
| `session/fork` | UNSTABLE (`methods.agent.session.fork`, the unstable entrypoint's) | **Adopted** — the session menu's Fork, offered where declared. |
| `session/set_title`, `sessionCapabilities.title` | stable (UNSTABLE through 2.13.2; new since 1.8.0; the RFD Completed 2026-12-09) | **Adopted** (§5, #194) — the session menu's Rename, offered where declared. |
| Turn `usage` on the prompt response | UNSTABLE | **Adopted** (§6) — read where an agent sends it; nothing to declare. |
| `session/close` | stable | **Adopted** (§5). |
| `session.configOptions` client capability | stable | **Declared** (§2, §16). |
| `session_info_update`, `usage_update` | stable | **Adopted** — purely additive notifications with visible value. |
| Elicitation (form and url modes, `elicitation/create` + `elicitation/complete`) | stable (spec 2026-07-24; SDK 1.4.0) | **Adopted** (decided 2026-09-23) — **form** mode declared and wired: the question renders as a chat card naming the agent, answers are checked against the schema's limits before Send, and Decline and Cancel reach the agent as themselves; a schema with a field patchbay cannot present is answered `cancel`, never guessed at — no user saw it, and `decline` is the user's own no (decided 2026-10-07, superseding a decline). **url** mode declared and wired: the card shows the full address and its host before consent, marks punycode hosts, a user name before the host, bare IP hosts and unencrypted non-loopback links, and opens nothing until the user clicks Open — then in the system browser, exactly the address shown, outside the editor and the model's reach; only `http(s)` addresses are ever opened (anything else is declined). `elicitation/complete` settles the card as completed, matched per agent connection in whichever order it and its request (or the agent's withdrawal) arrive — the SDK calls handlers in arrival order (since 2.9) but does not await them, so a notice can overtake its request's handling; a repeat for an already-completed id is ignored. An agent withdrawing a request (`$/cancel_request`) settles its card as withdrawn and gets `-32800`. A mode patchbay never declared gets `-32602`. **Request-scoped** asks (`requestId`, no session) are **adopted** (2026-10-07, #81, superseding the 2026-09-24 cancel): codex-acp (2.1.x; read in source at 2.1.2-preview.1) sends its ChatGPT device-code login page this way during `authenticate`, offered only to clients declaring url mode — refused, that login always failed. `readers/elicitation.ts` reads the scope; the agent owns the ask (`asks-store.ts`), its card shows on the agent's card in Settings, where the login was started, and stays while it waits on the user or on the page the user opened; the agent's connection ending cancels it. |
| Context compaction | stable (since 1.8.0; new in 1.2.1) | **Adopted** (§9) — `session.compaction` declared. |
| Session notices | stable (since 1.8.0; new in 1.2.1) | **Adopted** (§9) — `session.notices` declared. |
| Subagents (`subagent_update`, `session_message`, `session_message_chunk`; the `subagents` client capability) | stable (UNSTABLE through 2.4.0; new in 1.8.0) | **Adopted** (§9, #60, decided 2026-11-02) — `subagents` declared once child routing held end to end; validated against claude-agent-acp 0.100.0 (the first agent to send the RFD's form). The RFD reached Completed 2026-11-20. |
| `plan_update` / `plan_removed`, the `plan` client capability | stable (UNSTABLE through 2.4.0) | **Adopted** (§9, #186) — `plan` declared. |
| Prompt suggestions (`prompt_suggestions_update`, `session.promptSuggestions`) | UNSTABLE (new since 1.8.0) | **Adopted** (§9, #187) — offered in the composer; declared unless the user turned it off. |
| Session cursors (`cursor_update`, `session.cursors`, `cursorId` on `session/fork`) | UNSTABLE | **Adopted** (§5, §9, #185, #208) — a sent prompt's Edit, and the session menu's Fork at the end. |
| Providers config (`providers/list`, `providers/set`, `providers/disable`) | UNSTABLE | **Declined** — no consumer in patchbay's feature set; re-evaluate per feature, not per SDK release. A `models` root field observed from auggie on new/load responses is outside even this SDK's schema — an agent-side preview surface, nothing to consume (the Auggie dossier). |
| NES, position encoding | not in v1 (SDK 2.x moved them to its separate `experimental/nes` entrypoint) | **Not adopted** — nothing of them left in the v1 surface. |
| Auth status (`auth/status`, the `auth/status_update` notification) | stable (UNSTABLE through 2.4.0; new since 1.8.0; the RFD Completed 2026-12-07) | **Adopted** (§3, #195) — weighed by the auth authority; accounts on the agent's card. |
| Session status and archive (`session/status`, `session/archive` / `unarchive`, `SessionInfo.archived`) | UNSTABLE (new since 1.8.0) | **Not adopted** — no consumer yet. |
| System prompt (`systemPrompt` on new / load / resume / fork, its session capability) | stable (UNSTABLE through 2.4.0; new since 1.8.0) | **Not adopted** — no consumer yet. |
| MCP-over-ACP (`McpServerAcp`, `mcp/message` both ways; the SDK's caller, provider and HTTP bridge since 2.1) | UNSTABLE | **Not adopted** — no consumer yet; it bears on patchbay's MCP bridge. |
| Proxy chains (`proxy/initialize`, `proxy/successor`) | UNSTABLE (new since 1.8.0) | **Not adopted** — a conductor's surface between chained components; a client at the head of a chain has no part in it. |

## Open gaps

None open as of 2026-09-25. A new gap takes the next id (G15).

**Verify:** V1 — that the SDK surfaces load-replay notifications before the
`session/load` response resolves in all transports we use (stdio: confirmed by
design). V2 — `-32601` for unknown methods (§18).

---

*Maintenance rule: this document re-checks on every SDK version bump and on any
change to `handleUpdate`, `clientCapabilitiesWire`, or the pool's client-handler
table. A new `sessionUpdate` kind or method in the SDK diff must land here as a
verdict — adopted or declined, never silent. The check date and SDK version in the
header move together; rows state facts, git states history.*
