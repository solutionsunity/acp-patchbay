# ACP architecture

How patchbay speaks ACP: the layer between what patchbay does and what an
agent understands. **Status: ACP v1 ships; v2 is the landed design (#188) —
no v2 code ships yet.** Sections marked *planned* state the decisions as
made, so the build is a matter of execution, not re-derivation; the rest
describes the code as it is.

## The framing: patchbay's vocabulary, versions as routes

Patchbay works in its own terms: the features it can offer (fork a session,
rewind it, set its title, run a terminal) and the facts it reads (a message,
a tool call, a plan, a turn ending). A protocol version is a route between
those terms and the wire — one feature may have a v1 route, a v2 route,
both, or neither. Nothing above the wire layer knows which version carried
a fact or will carry a request.

The layer has two halves, built the same way:

- **Outgoing** — the feature table: what patchbay does, per version.
- **Incoming** — the readers: what an agent says, per version, read into
  the same facts.

The pool is where both halves meet the wire. It owns each connection and
the version that connection negotiated; the orchestrator owns the flow and
asks for features by patchbay's name.

## Versions *(planned)*

A connection's version is negotiated at every connect, and nothing is
remembered between connects. The version is a fact of each launch, not of
an agent's release: Claude's adapter serves v1 or v2 at the same version by
its environment, and environment reaches an agent from more than patchbay's
config, so no remembered key could be complete.

1. Patchbay asks for v2 — a plain v2 `initialize`.
2. An answer is v2 only if it carries v2's required `info`. An answer that
   says 2 without it is a v1 agent mislabeled, and is read as v1. *(Revisit
   when v2 changes: the check is the shape v2 has today.)*
3. A v1 answer is followed by `initialize` again on the same connection,
   with v1's parameters. The spec allows the repeat before any other
   request, and the latest success is the one in force.
4. Only an agent that rejects the repeat is respawned and initialized on v1.

One request carrying both versions' parameters is not sent. The SDK's
agent-side router — which Claude's adapter serves through — chooses by
the number asked for, and when it chooses v1 for a v2 request it rebuilds
v1's parameters from v2's and drops the ones the client wrote: file access,
terminal and session cursors come out absent. The repeat is the only form
every agent reads whole.

The agent card shows each connection's version; a session shows its
agent's. That version is one fact with one home — the connection.

## Features × versions *(planned)*

One table names every feature patchbay offers or declares, in patchbay's
terms, with a cell per version: that version's route, or `null` — the
feature deliberately has none there. The table is exhaustive over features
and versions, so the compiler forces a decision for every cell, and a new
version is a new column that cannot be half-filled.

- **What patchbay declares** at `initialize` is derived from the table for
  the negotiated version — one list, rendered once per version. Today's
  `CLIENT_DECLARES` (`capabilities.ts`) is this table's v1 column alone.
- **What patchbay offers** in the UI is a feature whose cell has a route on
  this connection's version, *and* that the agent declares or announces.
  The vocabulary is patchbay's; the agent's capability is the last gate.
- **Routes live with their version** (below); the table points at them.
  Retiring a version deletes its folder and its column, and the compiler
  names every cell that pointed there.

## Message readers

The pool is the one place an agent's messages enter. What a message *means*
is owned by one reader per ACP message type (`src/orchestrator/readers/`),
run at the pool's chokepoint where the message arrives; what leaves the pool
is the reader's fact, never the raw wire object. The SDK validates the
agent's notifications and requests; a response arrives exactly as the agent
shaped it, so its reader checks what it takes — identity is structural (a
`session/new` without a sessionId fails its call), everything else degrades
to absent, noted. A capability is declared only in its own shape (an object,
or true), and an agent's malformed name never costs its version.

- **One rule.** An absent field is unchanged — never a default — except where
  the spec names one (an announced tool call is pending, of kind other, until
  it says otherwise). A field patchbay renders is rendered; one nothing
  renders yet rides the fact, so a surface can take it up without going back
  to the wire; a vendor's field stays in `_meta`, read by its extension
  module.
- **One message type, one reader.** Every consumer of a type reads the same
  fact: a tool call is read once, for the session's stream and for a
  permission request alike.
- **Nothing dropped without a word.** Every `session/update` kind has one
  fate, decided at compile time: read into a fact, or *carried* — shown in
  the transcript as the agent sent it, its kind on a dim line and its payload
  a click away, until a surface of its own is decided. What a reader can't
  take — a kind with no surface, a value it ignores, an update for a session
  not open here — is a note in the Output channel, said once per agent,
  place and note: the one way a user sees it without the wire log.

Every message is read this way: `session/update` (content, tool calls,
plans, commands, usage, title, knobs, sub-agents and the messages between
sessions); the agent's own requests
(`session/request_permission`, files, terminals, elicitation); and the
answers to every request patchbay sends (`initialize`, the session
lifecycle, `session/list`, `session/prompt`, `session/set_config_option`) —
a session response's knobs through the one normalizer with the extension
doors, where the raw response is read. An agent's error is thrown, not
handed over, so it is read where it is caught, by the one error reader: its
message and what its `data` adds (where agents put the reason), and whether
it bears on auth. A failure the user caused — a turn, a log-in, a knob
change, a fork — says it where they are, in those words; a background one
says it in the Output channel.

- **The boundary is held by the compiler.** A hook's parameter carries its
  type with no import, so an import ban can't hold the line. A test does
  (`test/wire-boundary.test.ts`): every property read in `src/` whose
  property the protocol's schema declares must sit in the reader layer — the
  pool, the readers, the extension modules, the `_meta` table. Building a
  message to send is not reading one; the two files that read back only
  what patchbay itself built are named in the test, each with why. The test
  matches the schema of any version.
- **Every caught error is read whole.** In the extension host an error is
  said through `agentErrorText` — never by its bare message, which drops the
  reason an agent puts in `data`. A source scan holds it
  (`test/source-boundaries.test.ts`), with the rule that no code comment
  names a document.
- **Code reaches one way.** Shared code reaches neither side; a webview
  reaches no extension-host code, Node or VS Code; what an agent spawns
  (`src/mcp`) reaches the extension host only over IPC. A lint rule per
  directory holds it.
- **Rendering is pinned.** A wire corpus (`test/wire-corpus.test.ts`) runs
  the whole `session/update` surface through the real wire, live and as a
  reload's replay, against golden files: a change to what any agent message
  renders as is a reviewed diff of the goldens.

### Readers per version *(planned)*

The facts are patchbay's and carry no SDK type. A second table maps each
message type to its reader per version, with `null` where the type doesn't
exist in that version; the pool picks the reader for the connection's
version at the same chokepoints. Every reader of a type yields the same
fact, so no consumer changes when a version is added.

At SDK 2.14.0, some types exist in one version only — the reader table,
once built, is the list that holds:

- **v1 only** — the `tool_call` announcement, the whole-plan `plan`,
  `current_mode_update` (v2 carries modes as config options, which the knob
  normalizer already reads), and the agent's file and terminal requests.
- **v2 only** — whole messages (`agent_message`, `agent_thought`,
  `user_message`), `state_update`, `replay_complete`, the agent's terminal
  updates, and tool-call content chunks.

## Common, v1, v2 *(planned)*

The wire layer has three parts:

- **`common/`** — readings and builders that hold for both versions, typed
  on patchbay's own structural shapes: the fields both versions share. It
  imports no SDK; TypeScript compares by shape, so a v1 value and a v2 value
  both fit without either version being named.
- **`v1/`, `v2/`** — only what differs, each calling `common/` for the
  parts that don't (a v2 tool-call reader reads its own diff form and the
  common content-block reading for its text).

A table cell is typed on its version's SDK type. Where a common function
fits, the cell points at it directly — no wrapper — so the compiler checks,
at every SDK update, that it still fits that version; a version that drifts
fails to compile at its cell, and the reading splits into its folder there.
"Common" is a claim the compiler re-checks, never a column of its own.

The split is earned: against SDK 2.14.0, of the 36 schema types patchbay
touches that exist in both versions, 24 read the same and 12 differ; 17
more exist in v1 only.

**Fences.** `common/` imports no SDK; `v1/` imports the v1 SDK and
`common/`; `v2/` the v2 SDK and `common/`; neither version folder imports
the other; nothing outside the wire layer imports an SDK. The wire-boundary
test holds reads; an import fence holds the rest.

## Where the versions differ *(planned)*

Each of these becomes one fact that both versions' readers produce, decided
when its reader is built:

- **Turn state** — v1 ends a turn by answering `session/prompt`; v2 reports
  idle, working and background through `state_update`.
- **Replay finished** — v1's `session/load` answer; v2's `replay_complete`.
- **Messages** — v1 streams chunks; v2 also sends whole messages.
- **Terminals** — on v1 patchbay runs the agent's terminal; on v2 the agent
  runs it and reports it. One terminal view reads both.
- **Prompt receipt** — v2 says whether the agent took a prompt into its
  history or refused it before; v1 has none (`null`).

v2 removes the client's file and terminal methods. Write scope and command
rules meet v2 through the permission request's `command` subject alone, and
their behavior there is taken from live v2 agents, not assumed.

## Building it *(planned)*

1. **On v1.** The facts and features move to patchbay's own terms, the
   readings split into `common/` and `v1/`, the tables and fences land, and
   the turn-state fact and its siblings are decided — while every agent
   still speaks v1. The wire corpus passing unchanged is the proof that
   nothing moved.
2. **v2.** The `v2/` routes and readers, the negotiation, and the version
   on the card — tested against v2 traffic recorded live from Claude and
   Codex.
