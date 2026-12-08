# Cursor CLI (`agent acp`) — ACP conduct notes

Identity: the Cursor CLI's ACP server, `cursor-agent acp` (installed by the
ACP registry as a binary; `agent acp` as Cursor ships it). Vendor channel:
forum.cursor.com, Bug Reports (GitHub issues are off for `cursor/cursor`).

## Compliance issues

### `authenticate` never answers while logged out

- **Observed:** 2026-12-09, 2026.12.04-3564be9, Linux x64 (WSL). Found
  adding Cursor in patchbay: Login spun with nothing to show.
- **Spec:** `authenticate` is a request; the agent answers it, with a result
  or an error.
- **Repro:** with no Cursor login (`agent logout`, or an empty `HOME`),
  start `agent acp`, then `initialize` and
  `{"jsonrpc":"2.0","id":2,"method":"authenticate","params":{"methodId":"cursor_login"}}`.
  No response, no stderr, no browser — waited 40 s and longer. `session/new`
  in the same state answers `-32000` "Authentication required. Please run
  'agent login' first…". After `agent login` in a terminal, the same
  `authenticate` succeeds at once.
- **Impact:** a client's login waits forever; the method's description
  ("Run 'agent login' first if not logged in") is the only hint.
- **Patchbay workaround:** none — patchbay waits for an agent's answer by
  rule. The user runs `agent login` first.
- **Reported:** not yet.

## Capability gaps

*(none observed)*

## Behavioral notes

- **The model picker has two forms, chosen by a `_meta` declaration**
  (2026.12.04-3564be9: read in the shipped CLI 2026-12-07, checked live
  2026-12-09). Without it, Cursor sends Mode and one Model select whose ids
  carry every setting combination
  (`claude-opus-5-5[context=300k,effort=medium,fast=false]`; 56 entries
  live). With `clientCapabilities._meta.parameterizedModelPicker: true`, it
  sends Mode, a Model select of base names (`claude-opus-5-5`, 56 live), and
  one select per setting of the current model — rebuilt when the model
  changes, none for Auto: live, Claude Opus 5.5 gave Context (300K / 1M,
  `model_config`), Effort (Low…Max, `thought_level`) and Fast (Off / Fast,
  `model_config`, not `speed`); Grok 4.7 gave Context 256K / 500K,
  `reasoning_effort` and Fast. A setting the current model lacks is refused
  as invalid params. On opening a session with the declaration, Cursor moves
  its own saved choice (`selectedModelVariantId`) to model plus settings.
  **Adopted 2026-12-09 (#191), declare-only:** the `clientCapabilities` site
  of `src/orchestrator/meta.ts` declares it; the answer is standard config
  options, read by the knob normalizer as any agent's. A choice patchbay
  remembered by a combined id (last used, a saved default) is no longer
  offered and is skipped once, without an error. Retire when Cursor sends
  this picker unasked.
- **Approval modes are not on the wire.** Cursor exposes Mode (Agent / Plan /
  Ask) only; no approval or permission mode is offered over ACP
  (2026.12.04, read 2026-12-07), so there is nothing for a client to show.
