# UI Architecture

The UI (frontend) architecture: the **strategy** the webview code follows, then
the concrete **architecture** of the agent-view transcript. Its counterpart is
[the architecture doc](../architecture.md) — the overall system, focused on the
Node/orchestrator side; this file owns what the webviews are made of.

## Strategy

### The stack

The webviews are **React** + **Tailwind v4** + **shadcn/ui** on **Radix UI**
primitives, with **Streamdown** for chat markdown and **Codicons** throughout —
one component layer across every surface, never a per-surface choice. esbuild is
the bundler; Tailwind runs alongside it as a CSS build step.

- **React**, not Preact: Streamdown and Radix are React libraries, and
  `preact/compat` would put permanent compat risk under the two cornerstone
  dependencies. The ~35 KB gzipped costs nothing perceptible in a local webview.
- **shadcn is not an npm dependency** — its CLI copies component source directly
  into the repo (`components/ui/`), so styling can be overridden to track the
  active VS Code theme precisely rather than treated as a black box.
- **Radix** provides accessibility/interaction correctness (focus trapping,
  keyboard nav, ARIA) — load-bearing in a webview, not a nice-to-have.
- **Codicons**, not shadcn's default Lucide, to match the rest of VS Code's own UI
  (source control, Copilot Chat, command palette). shadcn takes icons as
  props/children, so this is a per-component swap, not a rewrite.
- **One theme bridge** (VS Code CSS variables → shadcn/Tailwind tokens), written
  once as a shared module, imported by every webview entry — never duplicated per
  surface. Streamdown's styling assumes the same shadcn custom properties, so the
  one bridge covers markdown too. The bridge also carries the one **wrapping
  policy**: `overflow-wrap: anywhere` on `body`, inherited by every text node of
  every webview, so a token with no break opportunity (a URL, an absolute path, a
  connection string) wraps at its box instead of overflowing the panel or forcing
  a dialog wider than it. No surface re-declares it; a surface that must stay one
  line opts out with `white-space: nowrap` + `text-overflow`, and stays inside the
  box it sits in — a shared control caps itself there (the select trigger ends its
  value in an ellipsis). The ui-gate renders the chat at 280px and measures
  rendered text extents against the viewport; its narrow pass feeds long text to
  every surface and fails on anything that runs past the box clipping it without
  an ellipsis, or hides behind a sideways scroll that isn't code or a table.
- **Styling is utility classes, on the bridge's tokens.** They are written
  where the element is, so what an element looks like is read in one place and
  leaves with it; what several elements share is one component or one named
  constant. A token the bridge lacks is added to it, never reached around. Class
  names that aren't utilities stay where something finds an element by them. A
  stylesheet earns a rule three ways:
  - *The views' own sheets* (`agent-view/style.css`, `settings/style.css`) hold
    what was written before utilities. They only shrink: no new rule, and no
    rule takes on a property it didn't have.
  - *A component's own sheet*, for what class names say badly: geometry drawn
    between elements. `chat/step.css` draws the line down a turn and the dots on
    it, whose pieces meet across rows.
  - *The bridge* (`theme.css`), for markup that isn't ours, and for what only an
    unlayered rule can win.

  `test/stylesheets.test.ts` holds it: the stylesheets are a closed set, each
  with its role; every rule and property the bridge and the views' sheets
  declare is recorded, so nothing enters unseen and nothing retired comes back;
  a component's sheet styles its own classes alone; and a rule goes with the
  last element that used it.
- **CSP is authored here, never widened silently.** Radix needs inline `style`
  attributes (already allowed; no inline `<script>`/`eval`); Shiki's default
  engine needs `wasm-unsafe-eval` *or* Streamdown configured with Shiki's JS
  engine — an explicit implementation choice, never a silent widening. A
  library that would compile code from a string is switched off that path
  where it has one: zod parses jitless in Settings, set before its schemas
  are built, since it reads the switch then. The policy has one home
  (`webview-csp.ts`) and a test pins every directive, so widening it is a
  visible change to that test. The ui-gate renders its pages under that
  same policy, its files served from a stand-in origin as a webview's are
  from its resource origin, so anything the policy refuses — a load or an
  eval — fails the gate.

Why one component layer and not several: the chat view and settings view are
deliberately separate webviews (different update frequency, different data
sensitivity), but that split is about state and lifecycle, not visual identity. If
each surface picked its own library, the product would grow two button styles, two
dropdown behaviors, two focus patterns across what the user experiences as one
thing.

Where it lands: in **settings**, `Card`/`Button`/`Badge`/`Switch` for agent cards
and action rows; `Select`/`DropdownMenu` for process mode and default knobs;
`Dialog` for the cost-disclosure modal; `Table` + `Tooltip` for the capability
matrix; `Checkbox`/`Command` for permission allowlists; `Form` + labeled fields
for the MCP/agent forms; the sidebar keeps its 3-group nav (the placement
contract), never regressing to flat `Tabs`. In **chat**, the same layer covers
`Tooltip` (completion-time hover), `Dialog` (permission prompts), `Badge`
(status chips). Inline show/hide (a tool call's details, a thought, a turn
line, an embedded file's snapshot) is not an Accordion: it is one small
`Disclosure` atom — a native button with `aria-expanded` and the chevron.
An inline disclosure has none of the four problems Radix is here for (no
layer to escape, nothing to dismiss, no placement, focus is the button's
own), so a primitive would add a dependency and solve nothing (decided
2026-09-25). Pull only the components a surface
uses — tree-shakeable, the same principle as the Streamdown plugins.

Radix renders overlays via portals; the portal target lives within the webview's
own document, and the CSP allows the inline `style` attributes Radix uses for
positioning (no inline `<script>`/`eval`, so this is compatible with a strict CSP
by default).

### Overlay surfaces — one behavior, one owner

A transient overlay (a menu, a popover, a tooltip, a confirm dialog) is not a
`<div>` you position and toggle. It is four hard problems braided together —
**z-escaping** (rendering above whatever it overlaps regardless of stacking
context), **dismissal** (outside-click and Escape, without swallowing the next
click), **placement** (anchored to a trigger, flipping/shifting to stay
on-screen), and **focus/keyboard/ARIA**. Radix already solves all four,
uniformly, for every primitive; that is the load-bearing reason it's the chosen
primitive layer, not the component styling. So the rule:

- **Every transient overlay is a Radix primitive** — `DropdownMenu`, `Popover`,
  `Tooltip`, `ContextMenu`, `Dialog`, `Select`. Building one from a bare
  `useState(open)` + a positioned `<div>` re-implements those four problems by
  hand, always incompletely: the recurring failures — a menu painting *behind* a
  drawer, a panel that only Escape (never an outside click) would close, a popup
  pinned to a fixed corner instead of the caret — were each a surface that opted
  out of Radix, not a gap in Radix. A drawer is a sheet — a `Dialog` dropping
  from the top edge (`components/ui/sheet.tsx`); a view opens its sheets from
  buttons of its own rather than a Radix trigger, so the sheet returns focus
  to whatever had it when it opened. `test/overlay-surfaces.test.ts` fails on
  the shapes a hand-made overlay takes — a document or window pointer or key
  listener, a portal mounted by hand, a CSS rule showing an element only
  while its parent is hovered — and the ui-gate drives the overlays
  themselves: each opens, takes the keyboard and closes on Escape. One
  trigger is not React's: a token in the prompt box is the editor's own
  element, so an image token's hover preview anchors its `Tooltip` to a
  stand-in laid over the token, opened while the pointer rests on it —
  Radix still places, bounds and portals it (2026-11-17, #163). A sent
  image's token in the bubble is React's, so it is the preview's trigger
  itself; both render the one preview (2026-11-22, #176).

- **No control keeps its click to itself.** An open popover or dialog reads
  a click whose propagation the page stopped as handled by the page, and
  stays open. A clickable container that holds controls of its own (a tool
  card's header with its chevron, file link and ±) ignores clicks that came
  from one of them instead, and the same scan fails on any
  `stopPropagation` in app code.

- **App CSS never enters the `z-index ≥ 50` band.** That band is Radix's portal
  band (its content mounts at `document.body` at `z-50` to escape stacking
  contexts). An app layer that climbs into it wins the paint but loses the
  interaction: the portal's modal lock still routes pointer events to the
  now-invisible overlay, so clicks fire blind. App layers occupy the documented
  ladder below 50 (agent-view `style.css` § Z LADDER) — a closed set of
  rungs. Anything else that floats over the content is a shared-layer
  primitive, so a new rung is a decision, recorded in the ladder and the test
  together. `test/z-ladder.test.ts` enforces both the
  band and the rungs — a new violation fails CI, not a reviewer's memory.

- **An overlay is bounded by the space it opens into.** Placement keeps an
  overlay's corner on screen; its size is a second problem. Each anchored
  content primitive in `components/ui` — popover, dropdown menu, select,
  tooltip — caps its width and height with the available-space variables
  Radix measures for it (`--radix-…-content-available-width` / `-height`),
  and scrolls inside when the space runs out; a centered dialog keeps a margin
  inside the view and scrolls when tall. The bound lives in the shared
  primitive, not at each call site, and a call site never gives an overlay a
  minimum width that could outgrow it — CSS lets a `min-width` beat a
  `max-width`, so it clamps instead: `min-w-[min(14rem,var(--radix-popover-content-available-width))]`.
  Inside a bounded overlay, a row with a long path lets the path wrap and keeps
  its controls whole. Two gates hold it: `test/overlay-bounds.test.ts` scans
  every primitive and call site, and the ui-gate's narrow sweep opens the
  views at a narrow width with long unbreakable content and fails on any
  control or overlay outside the panel — none may hide behind a sideways
  scroll.

- **Sibling overlays coordinate through one controlled open-state**, never N
  independent uncontrolled instances. A list of row-action menus rendered as N
  self-managed `DropdownMenu`s races on a cross-row click — Radix defers an
  outside-pointerdown dismiss to the following `click`, which reaches the next
  row's open handler first, so the fresh open is then stomped by the stale
  dismiss. Lift to a single `openId`, and guard the close so only the
  currently-open row can clear it. The same race reaches focus: a sibling
  closed by the shared state rather than by its own outside-click hands focus
  back to its trigger, which the fresh sibling reads as focus-outside and
  closes on — so a closing sibling returns focus only when focus has nowhere
  else to be.

- **The one recorded exception is editor-anchored autocomplete** — the composer's
  `/` and `@` menus. These *cannot* be a `DropdownMenu`/`Popover`, because those
  move focus into the overlay (FocusScope + roving tabindex), which breaks typing;
  the caret must stay in the editor while the list is open (the combobox pattern,
  which Radix ships no primitive for). There, and only there, the interaction is
  hand-rolled — but the **placement still is not**: it uses `@floating-ui/react`
  (the same engine Radix wraps internally via `@radix-ui/react-popper`), a virtual
  anchor at the caret's line across the prompt box, with `flip` and `size`
  middleware — the menu opens on the side with more room and is shortened to
  it. So no bespoke popup-positioning math exists anywhere in the tree; the
  exception is scoped to *focus behavior*, not to reinventing collision handling.

Flag as an architecture violation, in review: a webview overlay assembled from raw
open-state + a positioned `<div>`; a hand-written outside-click or Escape handler;
a tooltip shown by a CSS hover; a click kept from propagating; an app `z-index ≥ 50`
or off the recorded rungs;
or popup positioning math written outside the Radix / Floating-UI path.

### Control logic — derived once, rendered dumb

A control cluster (a card's action row, a toolbar, any group of buttons whose
show/disabled/label rules read shared state) is not a set of inline JSX
conditionals. The chat view already votes for the alternative:
`agent-view/chat/view-model.ts` is the one derivation between reducer state and
chat components — components consume the result and stay dumb. The settings agents
card was the surface that never got this, and it produced three bugs from the same
structural failure: rules about *one* cluster scattered across *N* inline
predicates with no place to state cross-control invariants (a control
surviving logout, an `AlertDialog` unmounted mid-close, a check offered as a
logout bypass).
So the rule:

- **Every control whose rules read domain state goes through the surface's
  derivation function** — a pure function (e.g. `settings/card-controls.ts`'s
  `agentCardControls`) taking the state slices and returning the complete controls
  contract: an entry per control with `show`/`disabled`/whatever that control's
  JSX needs. The line is **provenance, not complexity**: a trivial `version !==
  null` still goes through the derivation, because thresholds that depend on
  counting conditions erode — the next condition gets bolted onto the inline
  predicate instead of graduated into the pattern. With the derivation in place,
  the JSX has nowhere to put a second condition.
- **Cross-control invariants live — and are unit-tested — in the derivation**,
  never implied by predicates that happen to agree: Log in and Log out are
  mutually exclusive, and so are Connect and Stop — one starts what isn't
  there, the other ends what is; every control that would only wait behind
  the agent's queue disables while the row's `busy` holds anything; Stop
  stays enabled always (the escape hatch). Pure function → vitest covers the state matrix
  without rendering.
- **Local ephemeral UI state stays local.** `useState` that is born and dies
  inside the component and observed by no other control's rules — an open
  accordion, a form draft, which row is editing — does not thread through the
  derivation; forcing it there inverts the pattern (the derivation stops being
  pure over domain state).
- Shared predicates the **orchestrator also gates on** stay in `shared/`
  (e.g. `sessionOffers`) and the derivation calls them; webview-only derivations
  live next to their surface, parallel to chat's `view-model.ts`.

Flag as an architecture violation, in review: a JSX conditional in a control
cluster that reads `state.` / a capability matrix / an agent summary instead of
the derived `controls.x`; a show/disabled rule added inline "because it's just one
condition"; a cross-control invariant enforced only by two inline predicates
happening to test the same field.

## Architecture

The concrete rendering architecture of the chat/agent view: how ACP
`session/update` output becomes a transcript.

### Markdown rendering

**Streamdown** (MIT, Vercel AI SDK team) as a drop-in `react-markdown`
replacement. It handles unterminated/incomplete markdown gracefully (unclosed code
fences, unclosed bold/links) during streaming, Shiki syntax highlighting, GFM, and
`rehype-sanitize` — load-bearing, not optional, since agent output is
attacker-controllable content rendered into a webview with real DOM access: no
script, no event handler, no link scheme off its list. *(Refined 2026-11-15, #159,
from "built-in security hardening (`harden-react-markdown` + `rehype-sanitize`,
allowed image/link origin prefixes)": Streamdown runs `harden` allowing every
prefix and protocol, so it guarded nothing sanitize doesn't, while it resolved
each relative link against a placeholder origin — `../ui/plan.md` became
`/ui/plan.md`, a bare `plan.md` was dropped. The chat runs Streamdown's steps
less `harden`; sanitize's link schemes gain `file`, and a Windows drive path
(`C:\…`, a `C:` scheme to any URL reader) is carried as its `file:` URI. A
local link is opened by the extension host, never by the page; VS Code itself
opens a webview's http, https, mailto and `vscode:` links only, so a local one
is never opened twice. Two smaller differences: links lose `harden`'s
`target="_blank"`, which VS Code's own click handling never read; and a bare
relative image (`![x](a.png)`) no longer shows the "Image blocked" placeholder,
but fails to load like `../a.png` already did.)*
Memoized block-level re-rendering so only the actively-streaming tail re-parses per
update. Tree-shakeable plugins as needed: GFM, Mermaid, KaTeX math, CJK.

Three integration notes:
- Map VS Code's injected theme CSS variables onto the shadcn/Tailwind variable
  names Streamdown expects, so rendered markdown matches the user's active theme
  rather than a hardcoded default palette.
- Shiki's grammars and themes come one each from its own family packages
  (`@shikijs/langs/<language>`, `@shikijs/themes/<theme>`) — shiki's index
  would bundle every grammar it has. Shiki pins its family to its own exact
  version, so the manifest pins all three to one version: they move
  together.
- Tool calls, diffs, and plans never go through Streamdown as structure. Parse
  `session/update` content by type upstream; markdown-rendered text is the
  agent's prose — `agent_message_chunk` / `agent_thought_chunk` text deltas
  — and the text entries of a tool call's `content`, which is the agent's own
  presentation of the result and is written as markdown by convention (a
  command's output arrives in a fenced `console` block). Everything else gets
  its own dedicated component. A tool's raw JSON (`rawInput`/`rawOutput`)
  never goes through the parser: it renders verbatim in a `pre` behind the
  card's raw toggle — feeding it through markdown is a second, independent
  source of "broken formatting."

### The transcript: interleaved, heterogeneous, streamed updates

A single turn's `session/update` stream looks like:

```
agent_message_chunk   (text)
agent_message_chunk   (text)
tool_call             (started)
tool_call_update      (completed)
tool_call             (started)
tool_call_update      (completed)
agent_message_chunk   (text)
```

The fix is not to bucket by type ("all text up top, tool calls below," or vice
versa) — that destroys the actual reasoning-acting sequence the agent followed,
which is exactly what gives users a legible, trustworthy sense of what happened.
Render a **single ordered timeline of blocks**, in the literal order updates
arrive.

#### Block model

Maintain an ordered array of blocks for the current turn:

```ts
type Block =
  | { type: 'text';    id: string; content: string; streaming: boolean }
  | { type: 'thought'; id: string; content: string; streaming: boolean }
  | { type: 'tool_call'; id: string /* = tool_call_id */; kind: string;
      title: string; status: 'pending' | 'in_progress' | 'completed' | 'failed';
      input?: unknown; output?: unknown }
```

Rules for appending vs. updating:

- **Text/thought chunks**: append to the *last* block if it's the same type,
  nothing has interrupted it since (no tool call in between), and message identity
  continues — two non-null `ContentChunk.messageId`s that differ mean a new message
  and split the block (fused boundaries corrupt markdown: a message ending ``` `` ``
  glued to the next message's heading un-closes the fence). Id-less chunks keep
  merging: no boundary on the wire means no guessed split (live they're stream
  deltas; replayed they may lawfully be the recorded chunk log). User chunks are
  stricter — id-less never merges (whole-message-per-chunk, wire-verified). One
  gate owns this rule: `runBlockFor`, session-stream.ts. This merges "stream /
  stream" into one continuous flowing paragraph instead of fragmenting every chunk
  into its own component — a common bug in other ACP clients — without fusing what
  the wire proves separate.
- **Tool calls are updated in place, never appended twice.** `tool_call` creates
  the block keyed by `tool_call_id`; a later `tool_call_update` for the same ID
  mutates that same block's `status`/`output`, it does not create a second card.
  This is the single most common interleaving bug — apps that treat `tool_call`
  and `tool_call_update` as independent events end up with duplicate or orphaned
  cards.
- **A tool call always closes the preceding text block.** When a `tool_call`
  arrives, the currently-streaming text block (if any) stops accepting further
  chunks and its streaming caret disappears; a *new* text block starts fresh after
  the tool resolves and text resumes. This visually confirms "the agent paused to
  act," rather than implying the prose and the tool call happened simultaneously.

#### The turn's line

A turn's steps hang on one line, each with a dot that says how it stands
*(decided 2026-12-15, #213)*. Three parts, each with one job:

- **How a step stands** is judged once, in `step-state.ts` — pure, tested state by
  state. The dot and the card's words read the same judgement, so they cannot
  disagree. A folded run is judged from its calls' own states, never from their
  statuses again: read apart, a call just rejected showed as blocked on its card
  while the run around it still spun. Its line counts every kind of wrong in it
  *(decided 2026-12-16, #221)*, also while others still run: one state for the
  whole run would hide the rest.
- **Where the line runs** is derived in the transcript's one pass
  (`view-model.ts`): from a turn's first step to its last, past what is no step,
  never across a prompt or a turn's end. It is derived over the whole
  transcript, so mounting a window of it changes nothing.
- **An opened run is a group** *(decided 2026-12-16, #218, superseding its calls
  taking the run's place on the turn's line)*: it stays the one step it was, and
  its calls hang on an indented line beneath it. On the turn's own line the run
  lost its dot as it opened, and nothing showed where it ended.
- **Drawing** is `step.tsx` and its styles. A row paints nothing outside its own
  box (`content-visibility`), so a row the line reaches takes the gap above into
  itself and neighbors' pieces meet at the shared edge. The dot is placed by
  baseline alignment with the step's first line of words — no offset per kind of
  card.

The dots are a vocabulary of their own, apart from the session marks and the
agents' status dots. Color means "look here" *(decided 2026-12-16, #213,
superseding green for done and a spinner for running)*: most steps succeed, and
a line of green hid the one that failed. Done is plain; running is a pulsing dot,
green as a running session's mark is *(#221)*, and not a spinner — the turn's
own spinner, below the line, says the turn is live, and the dot says which step
is. A title is given to the dots that alone carry a state
(running, waiting on you, done); every other state is in the card's words.

Size says what a step is *(decided 2026-12-16, #221)*: a main entry of the turn
has the big dot, and the work on the way to it — a tool call, a command, a
thought, a folded run — the small one. `step-state.ts` decides it, kind by kind,
so a new kind of block has to be given one. Size never carries state, and color
never carries rank.

**The agent's own words carry its icon, not a dot** *(decided 2026-12-16, #224)*.
They have no state for a dot to show, and as one big dot among several nothing said
who was speaking. A shape says it without spending a color, which is state. The icon
is the agent's, never Patchbay's, whose own notices stand in the same chat. It is
the registry's, found by the entry the agent was added from (`AgentSummary.origin`)
in the registry list the view already holds, and drawn by the one `AgentIcon`
Settings uses; an agent without one gets the robot Settings counts agents by — not
the speech bubble, which stands for the user's prompts. The line runs beside the
words to their end even where no step follows, so a long last answer still reads as
one block; any other last step ends it at its mark, where a tail would be a stub.

#### Tool call card design

- **Icon by `kind`** (ACP's own taxonomy: read, edit, delete, move, search,
  execute, think, fetch, other) rather than a generic spinner-only look — lets
  users pattern-match at a glance without reading the title.
- **Icon color by weight, one axis**: did this call change reality or observe it?
  Observing kinds stay chrome-dim; mutating (edit, move, execute) and destructive
  (delete) kinds take one cold hue — `editorInfo` blue — at two intensity steps:
  mutate at 55% alpha, destroy at full (`TOOL_WEIGHT`, blocks.tsx; contract rows
  in theme.css). The axis is ordinal, so it's a ramp within one hue, not a hue pair
  — CVD-safe by construction, and "more weight, more ink" is the honest mapping.
  Cold, not warm: mutate is the majority class for a coding agent, so a warm
  saturated glyph at the row's scan entry point would light nearly every row and
  out-shout the content it annotates; a referential note must rank below the row
  text, and the alpha step doubles as the salience reducer. Weight, not verdict:
  the step's dot and words keep ok/warn/err, so a full-ink trash icon on a successful delete
  marks the kind's gravity, not an error. Never a color per kind (decoration, and
  it collides with status colors on the same row), and never a whole-line tint —
  card-vs-prose shape already says "tool call", and full-width tints fight the theme
  bridge across light/dark. A grouped run's header takes the heaviest weight present
  (destroy > mutate > observe).
- **One line; a click shows the rest** *(decided 2026-12-16, #214)*. A turn is mostly
  calls, and a panel is small: what a call did must read from its line — its title,
  the lines its diffs move, how its command ended — and nothing a finished call did
  shows beneath it unasked, a failure included, since agents run many commands that
  fail harmlessly. The one thing worth room unasked is output still coming: a
  command's box shows from when it prints while running, and folds once the turn
  moves on past it — not as it ends, so its last lines can be read and the page
  moves once. One whose output comes with its exit stays a line. A permission
  request is about the call before it, not a step past it. A click overrides. A
  user who reads every command has a step for it (`executeCalls`, uncollapsed). The
  line is plain, since the dot says how the call stands and the line joins it to its
  turn; what it opens to is boxed, and follows what the call carries, never its kind
  or its agent:
  - a terminal → the command's box (`CommandBox`, the same one a command no call
    claims opens to). An agent's own terminal has no command of its own — the call's
    title names it, and an agent may title the call before it knows the command — so
    the block stores none, and the box names a command only where the line doesn't;
  - a change → its lines, in the one rendering the decision cards use
    (`change-view.tsx`), when the whole of a file's change fits, else only that it
    doesn't. A click opens VS Code's diff editor, where a larger one is read;
  - then the files it named, what it produced, and its raw input and output behind a
    toggle of their own.
- **Status treatment**: the step's dot carries it, the card only the words. A
  **permission-denied** tool call (blocked by the permission broker) has its own
  state, distinct from a genuine execution failure — "blocked by permission" and
  "command failed" are different facts the user needs to tell apart at a glance,
  not the same red dot.
- **Auto-group runs of sequential tool calls.** When an agent fires several small
  tool calls back-to-back with no intervening text (common during search/glob-heavy
  work), collapse them into a single "3 tool calls" summary row, expandable to the
  individual cards — otherwise a search-heavy turn buries the actual prose under a
  wall of small cards. Grouping is per kind, routed by one table: a kind the
  table names follows its preference (`execute` today, for a user who reads every
  command the agent runs — under the kind's own name, since the agent decides
  what it marks as execute, and some mark browser actions or code runs that
  way), and a kind it doesn't stays grouped. The preference is
  a ladder — grouped, ungrouped on one line, ungrouped with the whole title on a
  closed card, uncollapsed — so a combination that can't show (an open card in a
  closed group) can't be chosen. An open card always shows its whole title; a
  title clipped on a closed card shows whole on hover.

- **The run a live turn is at stays readable** *(decided 2026-12-16, #218)*. Folded
  whole, the run would hide the one thing worth watching: what just happened, and
  whether it worked. So only calls that ended fold, and not the last three; one
  still running stands in its place, however far back — a long-running early
  command holds its own row, not the whole run open. The transcript's one pass
  (`view-model.ts`) gives what stands rows of its own and each gap a fold, so the
  line, the dots and a row's identity need no second rule: a call keeps its row,
  and what is open in it, from its first moment until it folds. A permission
  request is about the run's last call, not a step past it. Nothing folds away
  while it is read: a call opened by hand says so (`KeepCall`) and stands until it
  is closed, in a run gone by too. The last three stay when nothing is running
  either: between two calls nothing runs for a moment, and the run would fold and
  unfold at each.

#### Thinking / reasoning feed

`agent_thought_chunk` blocks are not the final answer and should read that way:
muted/italic styling, and collapsed unless asked for. While a thought streams it
stays one row: "Thinking…" and its newest line, plain, its end pinned in view and
a long line fading out the start side. That row is the sign the agent is working;
some models reason at a length nobody asked to read, and an open thought would
scroll the panel through all of it. One preference (Preferences › Thinking, off by
default) opens a streaming thought instead. Either way it folds to "Thought" once
the turn moves on — the answer starting, or a tool call. Keep it expandable on
demand rather than deleting it; users debugging a bad answer often want to see the
reasoning that led there, but it shouldn't compete visually with the answer.

#### Plans

`session/update` `plan` events represent persistent **session-level** state, not a
per-turn transcript event — a plan spans many prompts, so it must not reset or
repeat each turn. Render it as a single widget anchored to the read-out strip above
the composer (only when a plan exists and has more than one task), independent of
the per-turn timeline. Plan ticks are live-turn signals and during a turn the eye
rests at the bottom of the stream, so the read-out strip — between chat and
composer — is where it belongs; expansion is an overlay panel over the chat
(X/Escape closes), not inline growth that would shove the composer around.

- **Collapsed state** (default): just the fraction (`2/16`) plus the current
  in-progress task's title, truncated.
- **Expand is manual, never forced.** When a task flips to completed mid-turn,
  don't auto-expand the widget — that yanks attention from whatever the user is
  currently reading. A brief, subtle highlight/pulse on the collapsed pill (the
  fraction ticking up) is enough peripheral signal; expanding is the user's choice.
- **Expanded view**: full checklist with each item's status (done / in-progress /
  pending). Persists across turns until the plan is superseded or the session ends.
- **Optional polish, not required for the current release**: expanded plan items
  clickable to scroll/highlight the transcript block where that task was actually
  completed — ties the plan back to the literal evidence of the work.

#### Per-turn summary

Once a turn closes, compute a rollup from the block array already built for it — no
separate tracking needed:

- **Tool call count** — total `tool_call` blocks in the turn.
- **Distinct files touched** — unique paths across tool calls with
  `kind: edit/delete/move`, **deduped**. If the agent edits the same file three
  times in one turn, that's 1 file, not 3 — raw event count and distinct-file count
  are different numbers and both are useful, but "N files edited" must mean the
  latter.
- **Duration**, **token usage** — as in Per-turn completion metadata below.

Show as a compact one-line summary (e.g. "9 tool calls · 6 files · 1m 29s · 12,025
tokens"), itself expandable on click to a breakdown by kind (reads vs. edits vs.
execute vs. search) — the same collapse-by-default principle as individual tool
cards, rather than a flat, unexpandable line.

#### Streaming caret

Show a blinking caret at the end of whichever block is actively streaming (text or
thought). This is the cheap detail that disambiguates "still generating text" from
"waiting on a tool call" from "turn is fully done" — without it, a mid-turn pause
(e.g., waiting on a slow tool) reads as indistinguishable from a stalled UI.

### Per-turn completion metadata

Once a turn resolves (a `stop_reason` is received on the `PromptResponse`), render
a subtle metadata line under that turn — not loud, but present:

- **Duration** — compute client-side from first chunk to stop event. Always
  available regardless of what the agent reports; don't depend on the agent for
  this one. Show a live-updating elapsed ticker *while* the turn is still in
  progress (small stopwatch, updates per second) so a slow response has visible
  feedback instead of silence.
- **Completion time** — wall-clock timestamp, shown as a subtle hover tooltip
  rather than always-visible text (standard chat-UI convention — Slack-style).
- **Token usage** — from `PromptResponse.usage` when the agent reports it
  (input/output/cached counts). This is optional/unstable per-agent (see [the
  architecture doc](../architecture.md) on protocol confirmations) — show it when
  present, omit cleanly when absent. Never render a "—" placeholder that looks like
  a broken feature; just don't show the row.
- **Stop reason chip** — only surface this when it's *not* a clean `end_turn`:
  `max_tokens`, `refusal`, `cancelled`, etc. are meaningfully different completion
  states the user should notice, not silently identical to a normal finish. A
  turn that failed (`error`) says why on a line under it — the error's own
  words, with what its `data` adds.
- **Cost estimate** — only if you maintain your own per-agent/per-model price table
  client-side; ACP does not give you cost directly in most agents (the
  `context_update`/`usage_update` cost field is itself optional and inconsistently
  populated). If shown, label it clearly as an estimate — prices change and this is
  inherently something the orchestrator is guessing at, not reporting
  authoritatively.

### Transcript scale: three costs, three mechanisms

A transcript has three independent rendering costs, and each gets its own mechanism
— no single tool covers them, and no platform default covers the one that hurts
most:

| Cost | When it's paid | Handler |
|---|---|---|
| **Mount** — React reconciliation, Streamdown parse, DOM construction | Every page load — an agent surface is kept alive while hidden, so a tab switch costs none, but its page loads again on opening, Hide view and reload, and Settings on every show | Windowed mount, below |
| **Layout/paint per frame** | Every scroll/update frame | `content-visibility: auto` + `contain-intrinsic-size` on the block wrapper — opt-in, one CSS line; Chromium then skips offscreen subtrees entirely |
| **Update** — re-render on each streaming delta | Every bus flush during a live turn | `React.memo` on the block renderer; blocks are immutable objects out of the reducer, so identity is the memo key for free — only the streaming block re-renders |

The platform owns exactly one cost: memory of *hidden* webviews. Agent surfaces
pay it — kept alive while hidden, for the turn-end chime — which justifies never
unmounting in-session; it does **not** make whole-render safe, because the full
mount cost still recurs on every page load.

#### Windowed mount (reverse infinite scroll)

Opening a session is recency-anchored task resumption — users read the last
exchange first (the same behavioral fact that makes chat UIs bottom-anchor). So
mount the tail, extend upward, and engineer for one invariant: **the user never
sees the window's top edge.** With `H` = viewport height:

- **Initial window** `R = k·H`, `k = 3` (three "pages" of content, mounted
  bottom-anchored, viewport jumped instantly to the bottom — no smooth scroll).
- **Extension trigger**: when the viewport enters the top 25 % of the rendered
  strip — i.e. remaining margin `M = 0.25·R = 0.75·H`. Safety condition
  `M ≥ v·(t_detect + t_mount)`: fast wheel/trackpad scrolling sustains
  `v ≈ 3–4·H/s`, one batch commits in `t ≈ 50–100 ms` with memoized blocks →
  required `M ≈ 0.4·H`; the 25 % rule passes with ~2× headroom.
- **Batch size**: one viewport-page per trigger, keeping each prepend under the
  ~100 ms perceptually-instant threshold.
- **Scroll anchoring on prepend**: the browser's — Chromium's native
  `overflow-anchor` keeps the row being read in place as a batch mounts above
  it, and as rows above it later render out of their `contain-intrinsic-size`
  placeholders. At offset 0 nothing anchors, which is what lets the teleport
  fill below keep filling. *(Refined 2026-11-02, superseding "manual — record
  `scrollHeight` before the batch, `scrollTop += Δ` after; native anchoring
  doesn't survive React list prepends": measured, both ran, and the manual
  delta landed on top of the native adjustment — every load of earlier
  messages threw the reader forward by a whole batch. A manual delta alone
  can't cover rows that render after the batch.)*
- **Teleport contract**: scrollbar-drag-to-top / `Ctrl+Home` cannot be beaten by
  prefetch. Split the promise: *smooth for scrolling, chunked fill for jumps* —
  rAF-batched mounts behind a slim "loading earlier…" shim, each chunk under 100 ms.
- **Live appends** are end-anchored and bypass the window entirely.
- The window's size (`mounted`) is **ephemeral webview state** in chat.tsx —
  exactly what the render-only rule assigns to the UI. The full transcript still
  rides the snapshot from the orchestrator; only *mounting* is windowed. No
  protocol change, no new actions.
- **Going to a prompt** (the prompts chip, a prompt's ↑/↓) is a jump to a known
  item: the window grows to hold it in one render, then the view lands on it —
  no chunked fill, since the target, not the top, is the destination.
- **Coming back to a session** is a landing too. As the chat leaves a session it
  records, once, where the user was: nothing when pinned — the session comes
  back at its end, following — otherwise the item at the viewport's top edge and
  the offset into it. An item, not pixels: pixels drift with the width and with
  late rendering (diagrams, formulas). Coming back lands on that item the way
  going to a prompt does, unpinned, so jump-to-latest shows as it was left; an
  item the transcript no longer has means the end, pinned. The record is taken
  in `getSnapshotBeforeUpdate`, the one point before the next session's rows
  replace the DOM. One map per view, in chat.tsx's render state — the sidebar
  and each detached panel keep their own, a reload starts every session at its
  end, and nothing reaches the orchestrator.
- **A landing holds its row** while the view stays where the landing put it: in
  the frames after a jump, rows render out of their placeholders and move it,
  and native anchoring doesn't hold through them yet. The ResizeObserver that
  re-sticks a pinned tail re-lands a held row; any other move of the view lets
  it go.
- **Self-scoping**: when the window is larger than the transcript it renders
  everything and the mechanism is a no-op — it only engages for sessions long
  enough to hurt.

#### No in-session unmounting

Blocks, once mounted, stay mounted for the webview's lifetime. Three reasons:

1. `content-visibility: auto` *is* un-rendering, done by the compositor per frame —
   offscreen blocks cost zero layout/paint; what remains is text DOM, a few MB per
   thousand blocks.
2. The platform already un-mounts everything at a coarser grain: every page load
   (opening the view, Hide view and reload, a window reload) is a fresh mount where
   the initial window applies. In-session unmounting would duplicate that while taking on the
   genuinely hairy part of list virtualization (bidirectional edge anchoring).
3. Unmounting below the viewport would make jump-to-bottom — the *common* move in a
   live agent session — the janky path, to save a cost nobody has demonstrated.

Revisit only on evidence. (Corollary: no react-window/virtualization library —
variable-height blocks with embedded terminals, diffs, and permission cards make it
a complexity sink; containment gets the paint win for zero deps.)

#### Scroll-follow contract

Force-scrolling to the bottom on every block change is wrong during live turns — it
makes scrollback physically impossible while streaming. The contract: track whether
the user is **pinned** to the bottom (within a small threshold, from the scroll
handler); auto-follow only while pinned; on transcript seed, jump instantly to the
bottom once, and on session switch too, unless the session was left reading back
(above). Scrolling up detaches; returning to the bottom re-pins.

The two directions use different signals — the asymmetry is the design. **Unpin on
intent** (upward wheel, touch drag), not position: under a fast stream the first
few upward pixels are still inside the bottom band, so a threshold-only unpin loses
the race — the next re-stick yanks the gesture back and the user can never escape.
**Re-pin on position**, direction-guarded: reaching the bottom band while not
moving up re-pins. Going to a prompt is intent too — the user asked to read
back — so it unpins before it lands. Programmatic sticks scroll downward, so they re-affirm an
existing pin but can never re-pin over a user's upward intent; the wheel gesture's
own scroll event moves up, so it can't undo the unpin it just caused. Whenever
unpinned, a "jump to latest" control floats at the scrollport's bottom corner — the
way back without scrolling through a long transcript, and during a live turn the
visible read-out of pin state. Because it is present during plain scrollback reading
too, it is a corner nav control, dimmed at rest — never a centered banner in the
reading path.

**Following never slides the words down** *(decided 2026-12-16, #222)*. New
content moves the view up to the new end; a fold — a command's output, a settled
card, a run — makes the content shorter, and held to its end the whole chat would
drop by that much. So the first row in view keeps its place, and the room the fold
gave up stays blank below the content until what comes next fills it. A turn that
ends in a blank leaves it for the next prompt. The same holds for a user reading
back near the end, whom the browser would push down.

- `fold-hold.ts` decides the place, pure, from how the rows that were in view moved.
  Only a fold makes a blank: not a taller viewport, not a width that lays every row
  out anew, not a row drawn smaller than the placeholder it had.
- The blank is its own element after the body, so it never counts as content. The
  end of the content, not of the blank, decides the pin.
- The user's own scroll up takes the blank as it leaves the view, so the chat moves
  by what was scrolled and no more. Jump to latest and a session switch drop it.
- A scroll event can come from the browser for a change not yet settled; the handler
  settles first, or a row opened by hand reads as the user scrolling away.

#### Hydration delivery (orchestrator side, recorded here for the seam)

`session/load` replay is a bounded window (request sent → RPC resolved). Streaming
it to the webview as live-style patches is the wrong shape — dozens of flushes,
each a postMessage + reducer pass + re-parse, pane visibly churning. During replay,
transcript events reduce into the orchestrator's render cache but are withheld from
the webview; on completion one `transcriptSeeded` swaps the pane wholesale (the
standing rebuilt-wholesale rule expressed in one message), and the old view stays
up until then — no blank flash. The replay-correctness side of the same seam is in
[the ACP Compliance doc](../acp-compliance.md).

### Summary of the ordering principle

Every rule above serves one goal: the transcript should look like *exactly what the
agent did, in the order it did it* — prose, a pause to think, a tool call, another
pause, more prose — because that sequence is the actual value of watching an agent
work instead of just reading its final answer. Bucketing, reordering, or hiding
parts of that sequence for tidiness is the wrong trade every time; collapsing
verbose detail (long tool output, finished reasoning, grouped tool runs) while
preserving order is the right one.
