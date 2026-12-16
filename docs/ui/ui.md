# UI — areas, icons, behaviors

Binding companion to [agent-view-mockup.html](agent-view-mockup.html) and
[settings-mockup.html](settings-mockup.html). **The mockups illustrate; this file
binds.** Anything visible in a mockup but absent here is a mockup artifact (demo
bar, canned data), not a requirement. Kept 1:1 with the mockups — a control that
appears in one and not the other is a bug in whichever lags.

*How* these surfaces are built is [the UI Architecture
doc](ui-architecture.md) — this file says what each surface does; that one says
what it's made of.

## Shared vocabulary

| Element | Appearance | Meaning |
|---|---|---|
| Status dot | ● green (glow) / red / amber (pulsing) / gray / ○ hollow | agent running / crashed / reconnecting / stopped / untested (configured, never connected) |
| Session mark | ● amber (pulsing) / blue / green (pulsing) | waiting on you / finished while no visible surface showed it / a turn or a sub-agent underway — one per session, in the one order of marks — most urgent first |
| Step dot | on a turn's line in the chat: ● green (pulsing) / amber (pulsing) / grey / red / amber / ○ hollow; big / small | how a step stands: running / waiting on you / done, allowed, accepted, or no state to show / failed / blocked, rejected, cancelled, a warning / ended with no verdict — interrupted, withdrawn, stopped, not known; a main entry of the turn / the way to one — a tool call, a command, a thought |
| Speaker | in a dot's place on a turn's line: the agent's registry icon, in the text's color, or a robot where it has none | the agent talking to you — its own words, which have no state to show |
| Matrix states | ● / ◌ / — | used / declared but not used / not declared |
| Lit (teal) | accent color on a chip or control | active or available *right now* (external root plugged, live selection exists) |
| Toast | transient strip, bottom-center | confirmation of an action; never the only record (the audit holds the durable one) |

Interaction principles that bind everywhere: UI gates on **used**, not declared ·
absence over fake (a gauge that can't be trusted is not rendered) · requested ≠
confirmed (displays update from agent state, never optimistically) · one approval
surface · a crash is visible the moment it happens and recovery is one action.

---

## Agent View (sidebar)

Vertical order: **header → session row → chat → read-out strip (conditional) →
composer**. Two drawers overlay from the top; the read-out strip's panels overlay
from the bottom. Chat is home; agents and sessions are one gesture away — drawers,
never split panels.

### 1 · Header

| Control | Glyph | Behavior |
|---|---|---|
| Agent chip | ● dot + name (+ ⬆ version) | live status of the session's agent — a read-out, not a picker. While the agent has a newer registry version, an amber `⬆ 1.2.0` chip inside it upgrades on click (asking first when open conversations would be disconnected) |
| Other sessions | ● n per session mark, centered in the header | appears only when a session other than the ones on screen is waiting on you, finished unseen, or running; one trigger — click → a list grouped waiting / finished / running (a waiting row names what it is blocked on); a row opens that session. Always the list, even for one: the counts move, and the list names the session before the user leaves the one they are reading |
| Layout | ☰ / 💬 | the view's two layouts, one click apart: the chat (default), or the sessions list in place with each chat in a tab (below). Also the palette's *Toggle Sessions Layout* and Preferences › Agent View layout |
| Sessions | 🕘 | click → **Sessions drawer** (chat layout; in the list layout the list is the view) |
| New chat | ＋ | one intent, one click: zero agents → Settings; exactly one → starts it directly, connecting in-pane if needed; several → Agents drawer as the picker |
| Settings | ⚙ | opens the Settings editor tab **directly** — no menu until a menu earns it |

### 2 · Session row

| Control | Behavior |
|---|---|
| Title | click → Sessions drawer; the menu's **Rename** turns it into its field — focused, the title selected; Enter or leaving the field renames, Escape keeps the title, and a blank or unchanged title renames nothing. The same on a Sessions drawer row, where Escape leaves the drawer open and typing never picks the row |
| Forked from | a fork's line under the title row: `Forked from ‹original›` opens the original; `Forked from a session no longer listed` once the list no longer names it |
| Open in tab · Pin | icons beside ⋯, shown while the row is pointed at or the keyboard is on one of its buttons; at rest the title has their room. **Pin** keeps the session at the top of the lists (**Unpin** on a pinned one), and stays on view while the session is pinned — there it says so |
| Kebab ⋯ | open in tab · open in new window (when detached windows are on) · pin / unpin · reload from agent (rejoin truth) · copy session ID · **Fork** where the agent declares `session/fork` — a new session carrying this one's history opens, and this one stays as it is; disabled while the session isn't loaded here or a turn is underway on it (#208) · **Rename** where the agent declares `sessionCapabilities.title` — the title is typed in place (above); the title shown after is the one the agent stored, and a refusal says why and keeps the title · **Delete…** where the agent declares `session/delete` — asks first, then the agent removes the session from its history and patchbay forgets what it kept for it; a refusal says why and keeps it · **Close** where the agent declares `session/close` — its work stops and it leaves the list, keeping everything patchbay saved for it; an agent that lists its sessions lists it again the next time the history is read. The same menu sits on every row of the Sessions drawer |

### 3 · Read-out strip

One row between chat and composer — live-turn read-outs at the eye's resting
point, deliberately **outside** the composer: its binding rule ("above the input =
what the agent will see") stays intact because nothing here is context. The strip
holds what this session has been through — the agent's plan, its sub-agents,
what you asked it, and the files it edited; it is absent while none exists — no
placeholder.

| Chip | Where | Behavior |
|---|---|---|
| Plan | its own row, above the others | `▸ Plan n/m — current step`, truncating — the most recently changed checklist; present only while the agent keeps a checklist with >1 tasks; a task completing mid-turn pulses the chip — expand is manual, never forced |
| Plan document | the plan row, after Plan | `▸ Plan document`, `2` and up beside it when there are more — present while the agent keeps a plan written as a document (an approved plan-mode plan, a design) (#186) |
| Sub-agents | left | `⑂ n sub-agents`, truncating, opening the full roster; present once the agent announces one, and it stays once all have stopped; a way in, not a read-out, so no preference hides it |
| At work | left, after Sub-agents | the most urgent mark, then `k running · j waiting on you · l not confirmed`, each only when there are any, truncating first, whole on hover. The marks are the session marks' dots (amber waits on you, green runs), or a hollow ring in the color it was last seen with once a sub-agent's work is no longer confirmed (the agent lost sight of it, or the connection went). Opens only those; present only while there are any — not the turn's: one still working after the turn ended keeps it; a way in, not a read-out, so no preference hides it |
| Prompts | right | `💬 n prompts` — present once you have asked something; counts your prompts, never a message the agent's harness injected; a way in, not a read-out, so no preference hides it |
| Files | right, after Prompts | `✎ n files edited` — present once the agent has touched a file; a way in, not a read-out, so no preference hides it |

A chip opens its panel overlaying the chat, growing up from the strip at the
strip's full width (the drawers' mechanic, mirrored) — X, Escape, re-click, or a
click elsewhere closes; one panel is open at a time, so opening the other chip's
panel closes this one. Plan panel: the full checklist (✓ done, ▸ active, ○
pending, ⊘ cancelled; any other status word shows beside its task) — every
checklist the agent keeps, newest first, a rule between: ACP gives a plan no
title, so they are told apart by order. Plan document panel: each document
rendered as the agent's messages are, newest first, with **Open file** where
the agent keeps it in a file and **Open in editor** where not — a read-only
tab, the Markdown preview where one exists, that follows the plan as the agent
replaces it. A removed plan leaves; an emptied checklist hides. The strip
follows the conversation in view: inside a sub-agent's, the plans are that
sub-agent's.
Sub-agents panel: each sub-agent in tree order (nested ones indented under
their parent) — its mark, its name, what it is doing or why it stopped (`finished` for an
`idle` report whose stop reason is `end_turn`; with no reason, `idle` as sent),
and where it works when its agent placed it apart (a worktree); **Cancel** only
where its agent granted it and it has work to cancel; the at-work panel the
same rows for those at work, flat, in the same order; a row opens its
transcript inside the chat, under a bar: the path back through its parents,
each a link, then its head again, with its settings. A prompt sent from
there goes to the session and takes the chat back to it, as does going to a
prompt from the prompts chip. Prompts
panel: the session's prompts newest first, each numbered in the order asked
and shown at most three lines long; its words take the chat to that prompt
(the prompt lands at the top, the view unpinned, the bubble flashing once);
**Copy** takes its readable form; **Reuse** puts it back in the composer —
words, line breaks and `@file` mentions as tokens, the cursor after them,
**Undo** taking them out again — and stages its images and attached files
again, each token where it was among the words. Reuse lands only in an empty composer, as taking a held
prompt back does, and says so on the button rather than hiding; what can't
come back is named in a warning: a selection or problems snapshot was of
its moment (take a fresh one), a file no longer where it was is gone.
Prompts reach as far as the transcript does — an agent's replay brings back
what it keeps. Files
panel: one row per file the agent edited, click opens it in the
editor; rows group under the root that holds them — workspace folders, then
the session's added roots, then "Outside the roots" — each group in the order
the agent first touched its files, with no group heads while every file sits
in a single-folder workspace; a row reads relative to its workspace folder and
by its full path anywhere else, an added root included — the rule every path
in the view follows; a dot marks a file whose open editor holds unsaved changes — editor
reality, never a stored flag. It lists files and never counts lines: a change is
counted only on the tool card of the edit that reported it, because a file the
agent writes itself leaves patchbay no trustworthy "before" to measure a
session's worth of change against.

### 4 · Chat blocks

**A turn reads as a timeline.** One line joins a turn's steps, the first after
the prompt to the last before its summary line, and runs beside the agent's words
to their end, the last included; prompts and summary lines stand off it. Each step has its dot on the line (Step dot, above), level with its
first line of words, and the dot is the step's state: a card shows no ✓, ✗ or
spinner of its own, only words, and only where they say more than the dot —
`failed`, `blocked by permission`, `exit 1`. Most steps go through, so done is
plain grey: a color on the line is a step to look at, or the green of one at
work. What the agent says has its icon there instead (Speaker, above), so the eye
finds it; what it asks and hands to a sub-agent has a big dot; the tool calls and
thoughts on the way there have a small one. A folded run of tool calls is one
small step. Its line counts all that went wrong in it — `1 failed`,
`1 blocked`, `1 interrupted`, each in its color, also while other calls still
run — and its dot is at work while any call is, else the worst of them, in that
order; opened, it keeps its dot
and its calls stand in beneath it, each with a dot on a line of their own.
Patchbay's own notices take no dot; the line passes them. It is how the
transcript reads, not a preference.

**What is being read stays put.** The chat follows its end, and when something in
it folds — a command's output, a settled card — the words above stay where they
are: the space below stays blank until what comes next fills it, the next prompt
where the turn has ended. Scrolling up, Jump to latest and changing session end
it.

| Block | Glyph | Behavior |
|---|---|---|
| User message | right-aligned bubble | plain content, with what it carried as tokens among the words — a mention, a file, a snapshot, an image; an image's token shows the picture on hover or focus, as in the prompt box, and a click opens it whole in an editor tab; no picture sits in the bubble (#176); on hover, to its left: ↑ previous prompt, ↓ next prompt (each absent where there is none, its place kept), copy, and ✎ Edit where the agent can fork before the prompt (or it is the first), absent while a turn is underway — a new session opens with the prompt in its composer, nothing sent (#185, #91). A step lands the prompt at the top of the chat, unpinned. No Up/Down history in the composer: there the arrow keys move the cursor in a multi-line prompt — the prompts chip is the way back |
| Agent text | flat, no bubble | markdown, streams live. A link to a local file — a path relative to where the agent works (a sibling project's too), an absolute one, a Windows drive path, a `file:` URI — opens the file in the editor, at the line a `#L42` or `:42` names; a link to a directory reveals it in the Explorer — one outside the workspace opens in the system's file manager, or, in a remote window, says where it is and offers to copy its path; one that names nothing here says why. A web link is VS Code's, opened as any webview link is |
| Thought | 💭 collapsed line | click to expand; dimmed; never rendered as answer text. While it streams: `Thinking…` + its newest line, one row (opens instead under Preferences › Thinking); after: `Thought` |
| Meant for the model | dim line | content the agent addressed to the model alone (its audience names no user) — `meant for the model`, and the content as it renders on a click; never woven into the agent's prose |
| Shown as sent | ⓘ dim line | an update kind patchbay gives no surface yet: `‹kind› · not shown here`, and what the agent sent on a click — never dropped |
| Compaction | ── rule ── | a rule across the transcript where the agent compacted its context: what sits above it, the agent now holds only as its summary. `Compacting context` while it runs; `Context compacted` once done, the summary (rendered as agent text) on a click; `failed` in red with the agent's reason beneath, `cancelled` in yellow, `interrupted` when nothing runs anymore and the agent never said it ended. It comes back with the history on reload when the agent replays it |
| Notice | ⓘ line | something the agent tells you outside its answer: `Agent: title`, the description beneath, plain text; a warning in yellow, an error in red, info quiet. Live only — the agent never replays one, so a reload doesn't bring it back |
| Tool call | line | one line, and a click shows the rest; a running command's output shows on its own while it prints, until the turn moves on. The line: title + the first reported file as a link (`name:line`, **+N** for the others) + the lines the call's diffs add and remove (**+a −d**) + its state in words, none once done — where it ran a command that did not end simply well, how that ended: `Exit code N`, `Killed by SIGTERM`, colored as the step's dot is: by the call, so plain for one the agent calls done. A read's title is itself the link, with no file name beside it. The link opens the file at the line the agent named; the ± opens the edit in VS Code's diff editor, or the rest when several files carry a diff. The count is what the agent reported, whole file or changed regions, each against its own counterpart. Opened, each boxed: the terminal it runs in (below), never a separate block; the change to each file, in its language's colors, when it fits in twelve rows and 2,000 characters, else a line saying it is too large — a click on either opens the diff editor; then one row per file — name, each reported line, folder relative to the workspace, its own **+a −d** (opening its diff) when the call carried one — listed only when it says more than the line; each session the call works on — `Sub-agent:` and its name, opening its transcript as its card does, or "another session, not known here" for one this window doesn't hold; what the tool produced for the user (the agent's markdown, images, embedded files); and a collapsed **raw** toggle with the wire input and output. The title is clipped to one line while closed and whole once open; hovering it shows it whole either way. Three or more calls in a row fold into one "N tool calls" row, whose hover lists each call's title — once the turn has moved on past them. While it is at them, the last three stay in view and so does any still running, in its place; the finished ones between fold, three or more at a time. A call opened by hand stays where it is until it is closed. Preferences › Tool calls sets, per routed kind, how its calls sit: grouped, ungrouped on one line, ungrouped with the whole title, or uncollapsed |
| Terminal | line | a command: what its call opens to, or, where no call claims it, a line of its own — the command and how it ended — that opens, shows its output while it runs, and follows Preferences › Tool calls › Execute as a call does. Opened: **IN**, the command, left out where the line already says it; **OUT**, the last eight lines of its output as it streams, the top fading — a click, or OUT itself, shows all of it; a terminal patchbay didn't run here says so |
| Permission | 🛡 card | tool + exact command shown (argument boundaries kept); a terminal card also lists its cwd and each env var the agent sets, handed-out values masked; an agent's own request shows the call it asks about: each change it carries as the diff card shows one, then its files at the lines it named, what it produced, and its raw input behind its toggle, folded on every card, pending or answered — the folded toggle shows the input's first line, so a card whose title names only a tool still shows what is asked; with a change, **Open diff** leads the answers; a request a rule decides shows its card settled ("Allow once — by rule: *why*", the rule named); a request the agent takes back reads "Withdrawn by the agent"; once settled, the card folds to that one line, and a click opens it whole; **Allow once / Always / Reject** — on patchbay's own Terminal card "always" saves a command rule for the agent that asked, and where the host holds other agents the card names it and offers a second answer for every agent (*Always for Hermes · Always for all agents*); resolution line notes the decision audit; when no visible surface shows the session the same request surfaces as a native notification, whose buttons answer it too, beside **Open**, but only when its one line shows everything the card does — a request with a diff, content, input, or a command's directory and environment offers **Open** alone, and is decided at the card — answered in the card instead, the notification stays until dismissed (VS Code gives no way to close it), and its answers then do nothing |
| Question | ❓ card | "*Agent* asks:" + the agent's message; one control per field (text, number, Yes/No, choice, multi-choice), declared defaults pre-filled; **Send** stays disabled until required fields are filled and limits hold; **Decline / Cancel** reach the agent as themselves; resolution line records the outcome — green only when answered, and "stopped before anyone answered" when the turn, session or agent ended first, never "cancelled", which is the user's own. The same card serves the MCP `request_user_input` tool. Off screen, a native notification names the question with **Open**, which brings the session up — the answer is given in the card, and the notification stays until dismissed (VS Code gives no way to close it) |
| Link | 🔗 card | "*Agent* asks you to open a page:" + the agent's message; the host in bold and the full address as plain text (never a clickable link), with a warning line per suspicious trait; **Open in browser / Decline / Cancel** — Open is the consent and opens the system browser; once opened, "waiting for *Agent* to finish" with **Open again** until the agent reports it done ("completed"); a question the agent takes back reads "withdrawn by the agent" |
| Diff | 📝 card | file + its **+a −d** (the tool card's count, one rendering: only the sides that moved), then the whole change when it fits — every hunk with three unchanged lines each side, at most twelve rows and 2,000 characters — or, when it doesn't, none of it and a line saying so: a card never shows part of a change; while the proposal is open, **Open diff** (VS Code's own diff editor, current vs proposed, one tab per file, closed when the ask ends) leads the answers; **Accept / Reject before disk is touched**; auto-accept rules change who clicks, never what can be read — the card folds once settled ("Accepted — by rule: *the approved place*"), and a click opens the change; off screen, a native notification offers **Open** — the change is decided at the card, never from a line that can't show it |
| Sub-agent | card | one per delegation, where it was handed over: the sub-agent's head — mark, name (opens its transcript), what it is doing or why it stopped, **Cancel** where granted, the same head as its roster row — and after the state, while it runs, the title of its latest call still open. While a request of its own waits on the user, a line names it, and a click goes to it. Then `→ To` and `← From`, one row each showing how the message begins; a click opens it whole. A reply goes to that sub-agent's latest card, whenever it arrives. Sent back to work, the sub-agent gets a new card and the older one keeps only its name, since state is the sub-agent's now, not that delegation's |
| Message between sessions | `→ To` / `← From` line | any other message between sessions, such as the task in a sub-agent's own transcript: the other side a link, what it says collapsed, rendered as agent text |
| Crash banner | ⚠ red strip | shown the moment the agent dies; `Restart` is the one action; after restart, the continuation is labeled |

### Request strip

While a request waits on the user at a card out of view — scrolled away, or in
the session's chat while a sub-agent's is open — a strip directly above the
composer shows it: its icon, what it asks on one line, **Go to**, `1 of 2` when
several wait (the first out of view is the one shown), and which sub-agent
asks when one does. **Go to** brings the card into view with the keyboard on
it. The strip answers in place only when its line shows everything the card
does, the native notification's rule; the line then shows whole. The card in
the transcript stays the request's home, and the strip goes as it comes into
view.

On a focused card or strip each answer shows its number, and `1`–`9` picks it;
the composer then has the keyboard again. Digits typed in the composer or in a
question's field are text. `Esc` returns to the composer and answers nothing.

### 5 · Composer

**Held prompts** sit in a band above the composer: prompts sent while a turn
runs (or while the agent is signed out), in firing order. Each row shows its
words and, with a 📎 count, the attachments its words place — a held prompt
sends those, never what is staged when it fires. Every row copies and
removes; the tail row takes back into the composer, its words and its
attachments together. A message an agent crash cut off mid-answer comes back in front,
marked **cut off** (warning border): it sends only by its own Send again —
the agent may already have acted on it — and the rows behind it wait on it;
removing it lets them go. A **Stop** pauses the band in the same way: the front row
reads **stopped —** and sends by its own Send, the rows behind it waiting on it;
a prompt sent meanwhile goes ahead of them, and they follow it; removing the
front row passes the wait to the next. The band takes at most a quarter of the panel: a deeper
queue scrolls inside it, the newest row in view.

Binding rule: **above the input = what the agent will see (context, nouns); below
the input = how the turn fires (dials + dispatch).**

Context row (above):

| Control | Glyph | Behavior |
|---|---|---|
| Roots chip | ⧉ n roots | session context roots (workspace folders + added external ones); lit when an external root is active; click → manage popover; roots pass via protocol — patchbay never indexes. Adding is always on: the session's MCP servers take a root at once. Each row names who holds it, from one gate — "agent + MCP" (the cwd always; every root where the agent takes it now), "MCP · agent at next open" (advertised, after the first turn, no `session/resume` but `session/load` — the note offers "Reopen now"), "MCP only" (the agent doesn't advertise the field, or can neither re-apply nor reopen); the note says why, and points at `@` for an agent that never takes roots. An added row saved for this workspace says where it is saved ("saved · this workspace", "saved · every workspace", "saved · this and 1 other workspace", read-only) or offers **Save** — a menu, this workspace first (adds this workspace to where it is saved), disabled with no workspace open; "Manage saved roots…" opens Settings › Saved roots, the one place a saved root is removed |
| MCP chip | ▤ n MCP servers | the session's MCP servers, mirroring the roots chip: each the session's last open gave — `built-in`, or where it is saved ("saved · this workspace") — and those given to this session alone ("this session"), which take **Save** (the roots chip's menu: this workspace joins where the server is on, or every workspace) and a take-back; "+ Add for this session…" lists every configured server it hasn't. The agent gets MCP servers only when the session opens, so an add or a take-back waits ("this session · at next open", "until next open") and the note says so — offering "Reopen now" where the agent can load or resume, or saying a new session gets them. "Manage MCP servers…" opens Settings › MCP Servers. A server known to be failing says so under its row, in the warning color, with the reason and a **Report** control — "failing for this session: …" as patchbay's bridge sees its requests, else "unreachable at Patchbay's last check: …" — and the chip itself carries a warning mark while any row does. A given server the agent connects to itself reads "· by agent", and one line under the rows says what that means: nothing is known of it (#175) |
| Selection ghost chip | ⌖ dashed, lit | **the live-selection indicator**: appears only while the IDE has a selection; click puts it in the prompt as a token. With several selections it names the first and how many more ("a.ts:7-12 +1"), and a click adds each as its own token. Editor-side twin: right-click → add to context. These two are the whole selection story. Files have their own right-click entry — *Add to Patchbay Context* in the Explorer (every selected row, folders too), on an editor tab, and inside an editor as *Add File to Patchbay Context* beside the selection entry — which links each into the draft as the attach pickers do |
| Adder | ＋ dashed | one popover: Selection · Current file · Problems · Attach files… · Attach folder… — each lands in the prompt as a token at the cursor. A pick is linked where it is, never read (an image too) |

Input: placeholder teaches the two typed triggers; both menus are walked by
the keyboard with focus never leaving the input — Enter or Tab picks, Escape
closes, and the list keys every list takes: the arrows go round, past either
end to the other; Page Up / Page Down move as many rows as show and stop at
the ends; Home / End go to the first and the last row, not the caret's line
ends, while a menu is open. Searched lists and selects take the same keys;
a menu's arrows go round too, its Page keys going to the ends. **`/`** →
advertised-commands menu (typed-only — a `/` *button* is a vendor-menu pattern
that doesn't apply here); each row is one line — the command's name and input hint
whole, its description cut short — and the selected row shows the description in
full under the name; an accepted command becomes an inline token. **`@`** →
context mention picker: open editors first, then workspace files (queried from the
orchestrator; the input never reads the filesystem), plus the adder's fixed rows.
A picked file becomes an inline token sent at its position in the prompt; the fixed
rows attach like the adder's, the token landing where the `@` was typed.

**Prompt suggestions** (#187): while the box is empty, a prompt the agent predicts
takes the placeholder's place, in the same grey, cut at four lines, with how to take
it under it — `Tab to accept`, or with more than one `Tab to choose · N suggestions`,
the count clickable. Tab takes the one suggestion, or opens the list: the third menu,
placed and walked like the other two, each row the whole prompt up to three lines,
most likely first, a linked file by its `@` name, its footer naming the update it
came from. A pick — Enter, Tab or a click — puts the prompt in the box as one
undoable edit, its link a mention token, and nothing is sent. Tab is taken only while
something is offered; Shift+Tab, and Tab in a box with words in it, move the focus as
anywhere. A word typed takes the offer away; Undo back to an empty box brings it back
while it stands. Sending spends it, an empty update withdraws it, and Preferences ›
Prompt suggestions off offers none.

**Attachments are tokens in the text.** A selection, the current file, the
problems, a pasted or dropped image or file, a picked file or folder: each is
one token at the cursor, named as the user knows it (`@xyz.go:12-34`,
`@shot.png`), its hover saying what it is, and it is sent at that place among
the words. Backspace deletes it as a unit and takes it out of the prompt; Undo
brings it back; cut and paste move it. Pasted into another session's box it is
its text. Nothing attached sits above the input. The input takes the cursor when a chat
opens for typing — a new session, a connect, a selection added from the editor, a
session revealed, the status bar item — and when a session is switched to in the
view the user is in; it never pulls focus into a view the user isn't in.

Action row (below):

| Control | Glyph | Behavior |
|---|---|---|
| Model / Mode / Effort / Speed | pills and switches | **only the knobs this agent offers**, in the agent's order — an unoffered knob does not render; a change shows ⏳ until the agent's state confirms; display never optimistic. A select is a pill with its category's icon. The model's opens a list with a search field, always shown, the cursor in it: typing narrows the list by words — each word typed must appear, in any case, inside a model's name, its description, its id or its group's name (a provider), never letters scattered across them — a group with no match hides, `No model matches "…"` when none does; nothing is picked until one is — closing the list leaves the model as it was — and each open starts from the whole list. Every other select is a plain list. A yes/no option is a switch beside its name — or, where its category says what it is (speed), beside its category's icon in place of the name, the name and state in its tooltip (`Fast mode: on`). An icon would tell nothing of an option whose meaning is unknown, so any other keeps its name. The icon comes from one table of ACP's option categories, the same one the Settings defaults read: model ✦ (`sparkle`), thought level (`dashboard`), speed ⚡ (`zap`), mode and model settings ⚙ (`gear`), and ⚙ for a missing, unknown or custom (`_`) category. Each option's description shows under it in the list; options sharing a name carry their description in the label (`Sonnet · Deep`), so the pill tells them apart — the Settings defaults list too |
| Stats strip | 🛠 count + ring + cost + plan usage | the one read-out in the dials row: the whole-session tool-call count; the context gauge — ring, orange arc = `used/size`, live mid-turn, with details `used / size` beside it (compact, `184.3K / 1M`); the session's cost so far (`$0.42`, only when the agent reports `usage_update.cost`); and the plan-usage gauge — the most severe plan window, labeled, with its percentage, with details when it resets (`7d 57% · resets Thu 14:00`). Hover or keyboard focus on any of them: the shared tooltip — context tokens in full, the cost, every plan window with its full reset. Gauges and cost are **absent** (not grayed) until the agent reports them; the count hides at zero. Each read-out stays whole: the strip sits beside the knobs while both fit at their natural widths and takes its own line above them once they don't — by what they hold, never at a fixed panel width — and a strip wider than even that line wraps between read-outs. Send stays bottom-right. The prompt count is the read-out strip's prompts chip — one number, one surface. Each read-out has its own preference (Preferences › Composer stats) |
| Send / Stop | ↑ / ■ | send prompt / stop the turn underway — mid-stream, or still waiting for its session to attach. A stopped turn waits for its agent's answer, the button spinning ("Stopping"); pressed again, it ends the turn here |

### 6 · Drawers

Both are sheets dropping from the top over a dimmed view: Escape, a click
outside or the ✕ closes one, the keyboard walks and picks its rows, and
focus goes back to the button that opened it.

**Agents drawer** — the picker: one row per **configured** agent — status dot ·
name · readiness sub-line (crash reason when crashed; else `ready` / `never
connected` / capability one-liner); picking the row starts a chat with it,
connecting in-pane when it isn't running. Footer: `＋ Add or manage agents —
Settings…` — adding lives in Settings only; stop/restart are Settings
troubleshooting controls plus the crash banner's `Restart`. **Sessions drawer** —
first a find box ("Find by title, or by what was said…"), a refresh (`↻`, "Read
the sessions again") and, with more than one agent, an agent filter. The rows are
the agents' own lists as last read: read again as the list comes on view, as the
user comes back to it, as a search starts (not per keystroke), on the refresh, and
every minute it stays on view — never while its view is hidden.
Under them a line saying what is listed and how many are
loaded ("4 sessions · 2 loaded", "1 of 4 sessions · 2 loaded" while narrowed). A
session is *loaded* when its conversation is in this window: its row says so, and
only its conversation can be searched — a match there shows a few words around it
under the row; a session that exists only in its agent's history is found by its
title. Then, per session: session mark (waiting on you / turn or sub-agent underway / finished unseen) · title · agent + last activity (+ "loaded") · open in tab · pin · kebab
(the session row's own, shown the same way). The pinned ones come first, latest activity first
within them and within the rest; there is no manual order. Below the rows, one line per agent whose
handshake declared no `session/list`: `{agent} doesn't report its sessions —
only the ones open in this window are listed`. Footer: `＋ New session` (the
same smart ＋).

**The list layout** — the Agent View as the sessions list itself: the header (agent
chip, the read-out of the other sessions, the layout switch, New session), then the
list the drawer shows — find box, agent filter, "n sessions · m loaded", a row per
session with its mark — in place, scrolling under the header. A pick opens that
session's chat as an editor tab, or brings its tab to the front; New session opens
into a tab. The session in front is the tab the user is in: its row is the one
marked, and the status bar and "add selection" follow it. Whatever puts a session
in front opens its tab — Switch Session, a notice's Open, the status bar. A row
offers no second way to open its tab. Switching to the list
opens the session in front as a tab, so its chat stays on screen; switching back
leaves the tabs as they are, apart from the view again. After a window reload the
session tabs come back where they were — group, order, split — in either layout:
the editor keeps the tabs and hands each back. A tab whose session this window
no longer has closes.
The title-bar *Open Agent View in New Window* mirrors the view in whichever layout
it is in.

**Switch Session** (the palette command; the user binds its key) is the keyboard's
way between sessions, in VS Code's own pick: each row the session's mark as an icon
and in words (a pick draws no coloured dot), its title, its agent and last
activity, and two buttons — open in tab, open in new window. The session the user
was in before the one in front is first, so Enter flips back; the rest follow as
the drawer orders them. There is no strip of sessions in the sidebar: several at
once are tabs or windows (#133).

### 7 · Chat pane states

Empty (zero agents → `Set up an agent…` → Settings; otherwise `New chat` → the
smart ＋) · in-progress takeover (spinner + while the chat waits on its
agent, what the agent's queue runs for it: `Connecting {agent}…` with the
launch phase while it starts, `Upgrading {agent} to {version}…`,
`Restarting {agent}…`, …; `Starting a chat with {agent}…` once the agent
runs — a running agent serves a chat at once, never behind its other work)
· connect-failed takeover (the specific
reason + `Retry` / `Settings` / `Dismiss`) — a failure never bounces silently
back to the empty state, and a session arriving clears the takeover. The pane
is one place: the latest connect on demand owns it, and an earlier one whose
pane was taken stands down — its agent still comes up, its chat doesn't land. The crash banner carries the process's stderr tail inline — the reason
readable without the Output panel.

---

## Settings (editor tab)

Left nav + cards, grouped in two non-collapsing headers that *are* the placement
contract: **This machine** (Agents · Capability matrix · MCP Servers · Preferences
· Saved roots · Import/Export — everything kept on this machine; MCP servers and
saved roots say per item the workspaces they are on in), **Trust** (Edits · Terminal
commands · Permissions · Audit · Data — the one trust surface: the contract, the
evidence, what's held and the way out; one verb per page, and one subject per rules
page — edits, terminal commands and an agent's other requests are different
mechanisms that grow apart; the two specific ones first, Permissions — which answers
every request they don't — after them, #192). Groups don't collapse: a nav this short doesn't earn the
interaction.
Nav footer restates the credential rule: SecretStorage only.
In a narrow editor (below 600px — the width where each form's label also
stacks over its control) the nav gives way to a rail of icons, each named by a
tooltip shown there only; a rule stands between the two groups, whose names and
the footer stay for screen readers. The page takes the rest of the width.

### Agents

Stat tiles (agents / running / active today — sessions whose last activity
falls on today, the drawer's own stamp counted), auto-width, with an `add agent`
tile-button riding the same row — same box as the counters, but it reads as an
action (accent ＋, hover lift). Collapsed by default once any agent exists, open by
default on first run (nothing to collapse to yet). Toggling reveals the Add Agent
card; adding one collapses it back.

Add Agent card: one mode at a time behind a toggle, never a registry field and a
command field half-filled together — a searchable combobox (type to filter, click
to pick, ✕ to clear; opening it reads the registry fresh, the list updating as the
read lands) or a custom command line. Under the card's title, the registry's
freshness: how many agents it lists and when it was last confirmed, and,
after a read that failed, when and why — until a read lands. While any read is
on its way, whichever moment started it, `Refresh registry` spins and takes no
click. Buttons in order: `Add` (submits
whichever mode is active) · the mode toggle itself (`Add custom…` in registry
mode, `Add from list` in custom mode). A
registry agent already added is listed with `— added`; adding it again adds a
second agent under a numbered name.

Per-agent card: the person button beside the version chip (#200) — the env
profile this window runs the agent with, named on the button, only the person
for its default; its menu lists the default ("its own sign-in") and each
profile, the one in use checked — picking another switches, restarting the
agent here after the host's one question when conversations would be cut off
— then `Edit profiles…`, which opens the profile editor under the head: each
profile a name and its env values one per line (as the card's env), a trash to
remove it, `Add profile`, Save refused with the reason while a name is blank or
repeated. A profile removed under this window shows a note: the agent runs
with its default from its next start. The version chip beside the name — the same chip as the Agent
View's: the pinned version for a registry agent, the reported one otherwise
(muted, cut to fit, both in its tooltip); the amber `⬆ pinned → latest`
upgrade while the registry has a newer version, indicator and action in one;
while a move of the version runs it reads `upgrading to {version}…` (or
`resetting…`, `going back…`) with a spinner and takes no click · `⋯` menu,
present only with an item: `Reset to ACP registry` (an edited agent from the
registry) and `Back to previous ({version})` (after an Upgrade) · the accounts
the agent says it is set up with (ACP's `auth/status`), one line under its
head: each as the agent describes it — label, what it is, then name · email ·
organization as far as said — the ones in use first, the others dimmed,
wrapping rather than running past the card; absent where the agent says none
or isn't running (#195) · launch command (mono) · `✎ Edit` (launch config + env) · `Remove`
(spins and takes no click while the agent is being removed) — no dialog of
its own: every operation that ends the agent's connection puts the host's one question, a
modal with the open conversations and running turns they would cut off,
and only when there are any; Remove always asks, since it also forgets the
agent · default knobs render **exactly what the agent
offered**: the mode selector (when modes exist) plus one select per offered config
option, keyed by the option's own id — category is UX-only in ACP, so it only
picks the icon, from the composer's table, and makes the model's default the
composer's search list, `(agent default)` first; boolean options render a tri-state default
(agent default / on / off). Offerings come from the agent itself, for the
defaults being edited: expanding the card opens a throwaway session seeded with
the saved defaults, every change re-reads the surface the agent answers with (a
model's own effort levels appear the moment that model is the default), and
collapsing the card ends it — never persisted, so the card states exactly one
honest fact per situation: stopped → the stored selections as text (`saved
defaults: … — connect to edit`); connected with the session still opening →
`reading this agent's knob offering…`; an agent that can't open one yet (a
latched agent before its first session) or a session that failed to open
states why; an agent that offered nothing reads `this agent offered no session knobs`, and saved selections the
current surface doesn't offer are stated rather than silently blanked · Stop —
offered whenever there is something to stop: the process, its launch (a
download included), or work the agent's queue holds; it spins while a Stop
runs and never dims; `Connect` shows only when there is nothing to stop ·
`Diagnostics…` → modal that **discloses cost before running**
(behavior probes consume real turns; ephemeral session in a temp directory — never
the workspace). Crashed card: red note with time + one `Restart` + the process's
stderr tail (mono, scrolling) — for a launcher package that couldn't install,
the launcher's own words. A connecting agent that writes something other than
ACP before its first answer names interactive first-run setup as the likely
cause, and waits until it answers or is stopped. A never-connected config shows the hollow `untested`
dot with a `Connect` button, never a claimed `stopped`.

Anything the queue holds for the agent dims the controls that would only wait
behind it (Log in, Log out); Stop never dims.

What an agent asks outside any session — its login's page to open, sent
while Log in runs — shows on its card, under the header, as the same Link or
Question card the chat shows. It stays while it waits on the user or on the
page the user opened, leaves once settled, and leaves with the connection.

### Capability matrix

Legend ● ◌ — · one column per agent · a reconnected agent wears a `handshake <time>`
chip: the time of its last handshake, when declared was read again (used carries
over while the agent's version stays the same). Protocol rows from the handshake. Rows are
hand-picked against the ACP spec's declared capability surface, not derived
automatically — noted above the table. Cell tooltips explain consequences ("not
declared — this capability is unavailable"). An agent that hasn't connected in this
window has claimed nothing yet: its cells are blank, never "not declared", and the
legend says what blank means. Footer note: behavior rows get marked
used opportunistically during real use; patchbay runs no probe that spends an
agent turn to mark a row, on a schedule or otherwise.

### MCP Servers

**Built in** comes first: patchbay's own server (`patchbay`), read-only — name ·
`built-in` chip · one line on what every session is given · the tool probe
strip (checked the first time the section opens in a window; refresh reads
again). Nothing to switch, copy, route, or remove.

**Adding is one card at the top, as on the Agents page.** Counter tiles
(`servers` · `on here`) with the `add server` tile at the row's end; the tile
opens one add card above the list — open by default with no servers. The
curated catalog is a search picker in the card, not a list: each entry with
its vendor's monochrome mark, its mechanism chips (`key` · `OAuth` ·
`local`), `— added` once connected (connecting again adds a second server —
two accounts); the search matches name and description, never the caveat
note. A picked entry shows its details in the card — description, note,
Docs, the name field, a per-account endpoint where the service has one, key
paste (with a `Get a key ↗` link) `— or —` OAuth `— or run it locally —`;
an entry with no remote opens straight to `run it locally:`. **Use local
server** turns the card into your own server, prefilled; nothing runs until
it is added.

**Your own server** is a type: `command` (command · arguments one per line ·
env `KEY=value` lines) or `URL` (URL · headers `Name: value` lines — a key
goes here whole), only the selected type's fields shown — or `JSON`, another
view of the same server, in the shape other clients write (`{"mcpServers":
{name: {type, command, args, env}}}` or `{type, url, headers}`): typing it
fills the type and fields, and the fields show in it, every field of the type
present, an unfilled one empty. Pasting several servers opens a card for
each, after this one, each its own add; one that doesn't read is a card
saying why. `Add` sits in the card's first row, beside Close, with what came
of it — checking, the reason it wasn't added — right under that row; an empty
command or URL keeps it off and says so beside it. `${NAME}` references stay
as typed. The form's standing notes — what each type needs, where values are
kept, that nothing is stored until the server is checked — sit behind one
info mark at the end of the type row, as a tooltip.

Every add names its server once — the field starts as the entry's name, or
as typed or pasted — and shows the name as agents will get it (characters
agents don't keep become `_`, a taken name gets `-N`) — under the name field,
and under a pasted JSON, whose key names the server — with why it can't be
changed later behind an info mark: agents keep the server's tools and "always
allow" rules under it. Every add ends on **Who gets it**: the workspaces it is on
in (this workspace preselected; in a window with no workspace nothing is,
and the add waits for the pick), then the agents (all, preselected).

**Checked before it is saved.** An add shows `Checking the server…` with
`Cancel`; a refused key, a failing command or an unset variable stores
nothing and keeps the card open with the reason (`Dismiss`); a server that
asks for a sign-in gets `Sign in`, which runs its browser flow and adds
again. The browser is waited on as long as the user takes — the card says
`Waiting for your sign-in in the browser…`, with a `Paste link` field
beside `Cancel` for a sign-in whose callback opened in another window
(that window offers `Copy link`); a pasted link is sent as it lands or on
Enter, and one that isn't this sign-in's is refused, the reason under the
field. Cancel ends an abandoned tab with no outcome invented. On success the card closes and
the new server's card is brought into view.

Then the working set, one card per server (dot · mark · name ·
`curated`/`custom-*` chip · **switch: on in this workspace** · `Copy config`
· `Disconnect` for curated / `Remove` for custom), the tool probe strip, and
a line saying where it is on ("on in this and 1 other workspace" — and, off
here, that it is configured with its credential intact and given to no
session here). The gear opens its mono command/URL, **Edit…** for a custom
server — the add card's form on the server as kept, env and header values as
stored, its name final, checked before it is saved — **Who gets it** (the
workspaces: this workspace and every workspace its scope names, by path and
host, any of them unticked from any window; then the agents), and the
bridge pin for a remote server.

Lifecycle, two-state: **on or off in a workspace** (config and credential
intact, given to no session there); **Disconnect is the full clear**
(credential + env + headers + config — identical to removing a custom
server; the catalog entry stays, ready to connect again). No third state:
nothing is stored until the server answers.

Per-server `Copy config` — the explicit, visible act of copying the server
as a `{"mcpServers": {name: entry}}` document, the shape the add card's JSON
reads and other clients take. It carries what the owner typed — env values,
headers, `${NAME}` references as typed — and never an OAuth token; copy and
paste are the owner's explicit acts. Records are kept on this machine and
shown in every window; where each is on is per workspace. *(Supersedes
"servers are global to this machine; binding to workspaces may return as an
opt-in", 2026-11-01, #70; supersedes the separate custom form, Import JSON
review, and catalog list, #130.)*

### Preferences

Machine-scoped behavior defaults (non-sensitive), in cards, each a full read of
the stored truth — the page never assumes its own write landed:

- **Turn end** — chime toggle (default on), also for an answer the agent gives
  with no turn open; a cancelled turn never chimes. One
  open Agent View plays it, on the machine the user sits at, hidden or not —
  behind another tab, in a collapsed sidebar, in a minimized window. The card
  says the two cases that stay silent: a view not clicked since it opened
  (Chromium's rule for starting audio), and no view open, where the badge alone
  marks the turn. Two tones made in the view, no sound to pick; ▶ plays them
  in Settings itself (the click is the touch Chromium asks for).
- **Prompt suggestions** — whether agents are asked for the prompts they
  predict, and offered them in the composer (default on). The card says the
  cost — a model call per turn, the agent's — and that an agent learns it when
  it starts: a change reaches a running agent at its next start, while off
  stops the offering at once.
- **New sessions** — knob seed source: `agent defaults` (the config's saved
  defaults) or `last used` (the last agent-confirmed combination, recorded per
  agent; falls back to the defaults when none). Either way a stale knob is
  skipped, never forced.
- **Idle sessions** — the idle-close timer in minutes, default 60, `0` disables;
  read fresh every sweep, applies without reconnect. The card restates the close
  guards: replayable history only, never the open session, an unseen result, or a
  turn in flight.
- **Composer stats** — one preference per read-out, a row each: tool calls
  and cost are switches; the context window and plan usage are one stored
  display each (`off | on | details`), shown as a switch and a details
  checkbox, greyed while the gauge is hidden — never two booleans, since
  details on a hidden gauge means nothing. Default: everything shown, the
  gauges with details. Pure render furniture: hiding one changes nothing
  else. The prompts and files chips are not among them — they are
  ways in, not read-outs, and live in the read-out strip.
- **Thinking** — whether a thought opens on its own while it streams (default
  off: one row, `Thinking…` and its newest line). It folds once the turn moves
  on either way; a click opens it.
- **Tool calls** — per routed tool kind (today ACP's `execute`, shown as
  **Execute**: what the agent marks as execute — usually shell commands, for
  some agents also code runs or browser actions; a row's hover says so), one
  step of a ladder where each adds one thing: `grouped` (default — runs of
  three or more fold into one row, past the last three while the agent is at
  them), `ungrouped, one line` (a line per call),
  `ungrouped, whole title` (its title whole while closed),
  `uncollapsed` (opened from the start). A kind with no row stays grouped; a click
  opens or closes any call either way.
- **Detached windows** — whether a session, or the whole Agent View, can open
  in its own floating window (default on). Off hides the ways in; windows
  already open stay open.
- **Attachments** — the size cap per image or file entering the composer
  (default 10 MB); anything over it is refused with a message, never
  trimmed.
- **Network** — one switch per call patchbay makes on its own, for something
  extra: *check for agent updates automatically* (default on) — the registry
  reads that exist for update notices; off, the registry is read only when
  the user acts on it. The card names both sets of reads, composed from the
  one list of read moments — never a copy of it.
  One sentence beside the switches says what they don't cover: what the user
  does still reaches the network (examples: a runtime download, an MCP
  server's sign-in or check), and what an agent sends is the agent's own
  settings'.

### Saved roots

The folders new sessions start with, beyond the workspace's own — one list,
each folder with where it is saved ("this workspace", "every workspace",
"this and 1 other workspace", …): opening that opens the same workspace
control a server's **Who gets it** has — this workspace and every one the
folder names, by path and host, any of them unticked from any window, a
workspace added from inside it. Each row: change (the native folder picker,
replacing the entry in place, where it is saved kept) and remove. Two adds:
`Add for this workspace…` (off with no workspace open, saying why) and `Add
for every workspace…`. A saved folder gone from disk carries a warning mark
— needs the user's action: restore, change, or remove; sessions skip it
meanwhile, each with a notice in its chat. The page states the ownership
rule: a session owns its list once started, so a change here reaches new
sessions only, and removing a root from one session leaves this list alone.
The roots chip's Save writes the same list. *(Supersedes the two cards —
this workspace in workspaceState, every workspace in the machine store —
2026-11-01, #70.)*

### Import/Export

This machine's configuration carried to a file. The **Export** card ticks
three parts, each with what it carries counted: *Agents* (with their env values
and composer choices), *MCP servers* (with their env values and API keys — an
OAuth sign-in never leaves, so such a server needs a fresh connect), *Settings*
(preferences, machine-wide command rules, file writes, and saved roots with
where each is saved). This workspace's own rules stay with the workspace. A note says the
file holds secrets in plain text; `Export…` (off with nothing ticked) opens the
save dialog, and the file is written readable by its owner only — except one
saved, from a remote window, to the machine the editor runs on (Windows, from
WSL), which takes that machine's usual permissions. The outcome is a
notification, as Copy config's is.

The **Import** card reads a file in three stages. `Import…` opens the file
picker of the machine the user sits at — the webview's own, since in a remote
window (WSL, SSH) the extension's open dialog reaches only the remote side —
and the file can be dropped on the card too (holding Shift, as any OS drop
into a webview); the file's text goes to the host to read. A file that isn't
one patchbay can read is refused in the card, with why and `Choose another
file…`. A read file is reviewed: its name, when and by
which version it was exported (a newer version is warned of: something in it
may not work here), anything it holds that didn't read, then each part with a
checkbox ticking all of its items and each item beside its own — `new` (starts
ticked), `differs` (starts unticked, with what differs: replacing is the
user's call) or `same as here` (no box and no click: it lands nothing; a part
with nothing to take has no box either) — and, on an item that would land, its
flags: a command not found here, a root that doesn't exist here, a server that
needs a fresh sign-in, an agent downloaded again for this machine. Nothing is
removed by an import, so the review lists only what the file brings. `Apply`
(off with nothing ticked, saying "Tick what to import") asks the one question
first when conversations are open, then restarts patchbay in place; the card
says it is restarting, then what landed and anything that didn't, until
`Done`. A file holding nothing that isn't already here says so — "nothing to
import" — with only `Close`.

### Edits

Where an agent's file writes — through patchbay's own write gate, or the edit asks it
sends itself — are approved without asking, in two cards; the read asks it sends go
by the same places. Each answer shows the
agents it is for — "all agents" unless it names some — on a control that changes
them (#154); an agent an answer doesn't name goes by the next answer down. *File writes — this
machine* lists every place, each with its switch — *Always ask* first, then
*Workspace* (every workspace folder, on by default), *Session roots* (the folders
added to a session — the saved roots it started with and any added since — off by
default), *Temp* with the temp dir it names shown muted, then each folder the user
added on the machine, with its remove (from this machine) — and `Add folder…`. A
row this workspace overrides says what holds here ("on here" / "off here"). *File
writes — this workspace* holds two lists, each with its own add. **Exceptions** —
"No exceptions — this machine's answers hold here" until one exists — each with its
switch, the machine's answer beside it, and a remove that follows the machine again;
`Add exception` picks a place still followed and starts it as the other answer (one
that agreed would change nothing). **Folders** approved in this workspace only — the
machine's list never shows them — each with its switch and a remove; `Add folder…`
sits on its own row under them, where it stays whatever the exceptions hold, as on
the machine card. Each remove clears its own card's answer and nothing else. While Always ask holds,
every other row is dimmed and kept as set, both `Add folder…` buttons are disabled,
and the note says so; `Add exception` stays open — it is how one workspace lifts the
mute. The note: writes
surface as diffs regardless, judged by where a write lands; approved places also
answer an agent's own edit and read asks over the mode picked for the session, and anywhere
else each agent's mode decides. The placement statement in green: **this machine's
list and this workspace's exceptions live in developer-owned storage, never in the
repo; a cloned repository cannot arrive pre-authorized.**

### Terminal commands

Rules for the commands an agent runs through patchbay's own terminal
(`terminal/create`, named in the intro; the page was **Commands** until #192 —
renamed so it says which request it answers); the intro says each
command in a line is judged and the line takes the most severe verdict, that within
a layer deny beats ask beats allow, and that a command an agent runs itself and
asks about carries no command a rule could match — Permissions answers it, as an
Execute request (decided 2026-10-17, #95 #104; refined 2026-12-07, #192). Each
layer's rules card holds that layer's two choices in one row under its
title (#165): the **Always allow terminal commands** switch, and **When no rule decides** — a
select of ask, allow, deny, and for the workspace "as this machine". What each means
sits behind an info mark beside it, as a tooltip; no card is added for them. One line
above the rule cards says how the two layers come out here. With the switch on at
either layer, both cards' rules and their select are shown dimmed and inert — the
switches stay live. Turning the switch on, or choosing allow, opens a confirm that
says what will run unasked; turning off, ask and deny are saved at once.
While commands run unasked the Agent View's header shows an **unasked** mark: with
the switch on a click turns it off at every layer, otherwise it opens this page. The
same mark stands for Permissions (below): its title names every reason, and its click
takes the first — the one switch, then the page that holds the choice.

First, **Test a command**: a line in, run as *No shell* (the program and its
arguments, as `terminal/create` runs them — `&&` is an argument) or *bash* or *zsh* (the
script that shell's `-c` is handed, read with that shell's grammar), and how the rules of both layers judge it —
each command it runs with its verdict, the rule that decided it (with its layer, or
"no rule matched") and the rules that matched and lost; each part that can't be
seen, with why; the line's verdict. The rule being typed in either card's add row
counts as added, marked "being typed", so a rule's catch shows before it is saved.
The orchestrator makes the run the gate would receive and judges it with the gate's
own judge; the page only asks and renders the answer for the line and shell on
screen.

Command rules in **two layers**, one card each, identical shape: *this workspace*
(evaluated first — the repo's own tightening or loosening) and *this machine* (the
fallback floor for every workspace — consulted only where the workspace layer stays
silent; no rule anywhere means ask — for what the agent asks about: an agent
whose mode decides for itself asks about nothing, and no rule sees its
actions). Each card opens on its counts — a grid of kind
(command, word, total) × verdict (deny, ask, allow, total; a word never allows) —
then the list, deny first, then ask, then allow, by pattern within each: the order
rules were added in decides nothing, so the list doesn't pretend it does. A row is
verdict, kind, pattern, ×. The add row: kind (Command | Word), pattern (the example
follows the kind: `kubectl get *`, `sudo`), verdict — a word offers only deny and
ask, and takes no spaces — then Add rule; the note under it says what the kind
matches (a word: one word wherever it sits; a command pattern: one command's whole
text, an allow trusting the command itself — the cwd and env the agent runs it with
ride along). Each list is bounded at about seven rows and scrolls within itself: a
list grows with every "always", and hundreds of rules must not push the card
after it, or its own add row, out of reach (#103).

**Rules for named agents (#154).** A rule applies to every agent unless it names
the agents it is for. A long list is worked through its filter row, above the
counts: a search over patterns, and — where agents exist — *all rules*, *for every
agent*, or *applies to <agent>*: the rules that agent is judged by, every agent's
among them. The counts and the list follow the filter, which says how many it
shows ("11 of 341 rules shown") and offers **Agents for these n…**: the one scope
control (all agents / only these / all except these), then *Apply to n rules* —
the agents of every rule shown, set at once. A rule's row carries a small agents
control: silent for a rule for every agent, reading "only Hermes" or "all except
OpenCode" where it names some, and opening the same control for that rule alone,
saved as it is chosen. The add row has it too, kept until the rule is added. The
tester is asked *as* an agent — any other agent, or one by name — and answers
with that agent's rules. The placement statement in
green, as on Edits.

### Permissions

What the requests an agent makes itself get, by the kind it marks them (#192) —
every kind ACP names but edit and read, which Edits answers, in the order the code
lists them, each named with an info mark saying what the agent usually marks that
way. Two cards, as on Edits: this machine's answers, then
this workspace's over them. Each kind's row is one select — Ask, Allow, Reject (each
with a few words: a card; the agent's allow-once option, unasked; its reject-once,
unasked), and on the workspace card "as this machine (…)". The intro says an
answer picks the agent's own once-option — never an "always" one, which the agent
would remember for itself, out of Patchbay's reach — that an agent offering no such
option is asked, that the card shows either way, settled, and that only what an
agent asks comes here. Allowing a kind, or handing it back to a machine that allows
it, opens a confirm saying what it lets through (Other: it can be anything); Ask and
Reject are saved at once. A card the answer settled names the kind, the answer and
the layer that set it; one the answer couldn't settle says the agent offered no such
option.

### Audit

Decision audit: recent entries, mono, append-only. Wire log below it, off until
confirmed.

### Data

Storage inventory: what patchbay holds on this machine; secrets that can't be read say so on their row. Last card, the danger zone:
**Disconnect & erase all data** — AlertDialog-confirmed; states what dies (every process now; configs,
credentials, caches, rules, saved roots, session records permanently) and the reach limit (other
workspaces' records need their own window). Explicit and user-triggered, never a
lifecycle side effect.

