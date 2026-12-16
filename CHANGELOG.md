# Changelog

## Unreleased

- **Pin a session to the top.** A session you keep coming back to no longer
  sinks under newer ones: **Pin** on its row or in its ⋯ menu keeps it first in
  the Sessions drawer, the sessions list and Switch Session, until you unpin it.
  A row's icons, Open in tab and Pin, now show while you point at it or reach it
  by keyboard, so at rest the title has the room; a pinned session's pin always
  shows. Open in new window is in the ⋯ menu. (#217)
- **A request waiting on you stays in sight.** When its card is scrolled away,
  or you are in a sub-agent's chat, a strip above the composer shows what is
  asked, and **Go to** takes you to the card. Where its one line is all the card
  shows, you can answer right there. On a focused card or strip, `1`, `2`, `3`
  pick the answers and `Esc` returns to the composer. (#216)
- **A sub-agent's card says what it is doing.** While it runs, the card shows
  the tool call it is on; while it waits on you, what for, and a click goes
  there. What it was asked and what it answered show their first line, a click
  for the rest. (#215)
- **You can follow a long run of tool calls while it happens.** Three or more in
  a row still fold into one line, but while the agent is at them the last three
  stay in view, and so does any still running, with its output. The finished
  ones before them fold, and the whole run once the agent moves on. A call you
  opened doesn't fold away while you read it. An opened run keeps its dot, its
  calls indented beneath it. (#218)
- **A tool call is one line, and a click shows what it did.** The line says what
  matters without opening it: the lines an edit moves, and how a command ended —
  `Exit code 2`, `Killed by SIGTERM`. While a command runs, the end of what it
  prints shows beneath its line, and folds once the agent moves on. Opened, a command shows the end of its
  output (click for all of it), and an edit the change itself in its language's
  colors (click for VS Code's diff editor). A read's line opens the file.
  Output Patchbay kept showing after a command ended is now behind the click;
  Preferences › Tool calls › Execute › uncollapsed keeps commands open.
  Permission and write cards show their changes in the same colors; a change of
  few but very long lines now counts as too large for them. (#214)
- **Claude's commands show their output as it arrives, and their exit code.**
  They came as a code block once the command ended, with no exit code; they now
  show as Codex's do. (#214)
- **A turn reads as a timeline.** One line joins the steps of a turn, each
  with a dot that shows how it stands: pulsing green while running, pulsing
  amber waiting on you, red failed, amber blocked, rejected or cancelled, a
  hollow ring for what ended with no verdict, plain grey for the rest. What the
  agent asks and hands to a sub-agent has a big dot, its tool calls and
  thoughts a small one. Cards drop their ✓, ✗ and spinner and keep their
  words. A folded run of tool calls has one dot; opened, each call has its
  own. (#213, #221)
- **The agent's own words carry its icon.** On the timeline its messages are
  marked with the agent's icon instead of a dot, so you find what it tells you
  at a glance, and the line runs beside them to their end. An agent added by its command shows a robot. (#224)
- **A folded run says all that went wrong in it.** Its line counts the calls
  that failed, were blocked and were interrupted, each in its color, also while
  others still run. It used to name only one of them. (#221)
- **What you are reading stays put when something folds.** When a command's
  output or a card folded at the end of the chat, the words above it dropped by
  as much. They now stay where they are, and what comes next fills the space
  below. (#222)
- **A question nobody answered no longer reads "cancelled".** One cut off by
  the turn, the session or the agent ending now says "stopped before anyone
  answered"; "cancelled" is kept for your own Cancel. An ending other than
  an answer is no longer shown in green. (#213)
- **A folded run agrees with its calls.** After you rejected a call, the run
  around it kept spinning, or read "interrupted", while the call itself read
  "blocked by permission". (#213)
- **An agent that dies while Patchbay is sending it something no longer leaves
  an uncaught error.** The crash shows as before, and the failed write is
  written to the log. (#220)

## 1.4.3 — 2026-12-16

Answered decision cards fold to one line, and a window reopens on the chat
you left; fixes for Fork, the session in front, and requests an agent
takes back.

- **Answered cards fold to one line.** A permission, command or file-write
  card, once settled, folds to what was asked and how it ended — by you,
  by a rule (named: the command rule, the Permissions answer, or the
  approved place on Edits), stopped, or withdrawn by the agent; a click
  opens it whole. Cards no longer append "(rule)" to an ending nobody
  decided — a withdrawn request read "Withdrawn by the agent (rule)" — nor
  call a write the turn's stop cut off "rejected". (#210)
- **A window reopens on the chat you left.** Patchbay returned to the
  session open when the window closed only if its agent started on its
  own (auto-connect on, or a quick reload whose bookkeeping VS Code let
  through) — otherwise the window opened empty. Now the agents you left
  connected start with the window, after a reload or days later, and so
  does the agent of the session you left open. An agent stays left
  connected until you stop, remove or log out of it, or it crashes. (#209)
- **Fork takes the session as you see it.** The session menu's Fork left
  the cut to the agent, so a session another client was prompting could
  fork past what Patchbay showed. Fork now cuts at the end of what the
  chat shows, where the agent marks that place (recent Claude and Codex
  adapters do), and — like Edit — is available only while the session's
  chat is loaded in this window and no turn is running on it. (#208)
- **The session in front follows the tab you're in.** In the list
  layout, picking a session whose tab wasn't open asked for that tab
  twice, and the second ask could land after you'd moved to another tab,
  putting the picked session back in front. And going to another
  session's tab while the picked one was still loading could leave the
  list and the status bar on the session you'd left. A pick now opens its
  tab once, and the session in front is the one whose tab you're in, read
  the moment you go to it. (#212)
- **A write or command the agent takes back no longer runs.** When an
  agent withdrew a file write or a terminal command it had asked about,
  its card stayed open, and accepting it afterwards still wrote the file
  or ran the command. Now the card settles as withdrawn, as a permission
  request's already did, and nothing runs. And an agent that crashes
  with a card open leaves it stopped, no longer "Withdrawn by the agent".
  (#211)

## 1.4.2 — 2026-12-13

Bug fixes: agents no longer outlive VS Code, and picking the session in
front in the list brings its tab forward.

- **Picking the session in front brings its tab forward.** In the list
  layout, clicking the session whose tab you last used, while a file or
  Settings was in front, did nothing. Picking a session — in the list,
  the header's other sessions, a fork's "Forked from" link — now takes
  you there as Switch Session does: its tab comes forward (the Agent View,
  in the chat layout), with the cursor in its prompt box. (#206)
- **Agents no longer outlive VS Code.** Closing a window or quitting could
  leave agents running, for good on Windows: the shutdown stopped at a
  bookkeeping write VS Code cancels at exit, before ending any agent or
  terminal. The shutdown now ends them first. And where VS Code ends
  without a shutdown (a crash, the process killed), the next start now
  finds the agent behind a launcher (a `.cmd`, `npx`) and ends it too. (#205)
- **A chat tab left open since 1.4.0 may open blank.** If you skipped
  1.4.1, a chat you had open in its own tab comes back empty once. Close
  it and open the session again from the list.

## 1.4.1 — 2026-12-11

Bug fixes: a failed sign-in no longer shuts the prompt box, and a session
keeps one tab, also across restarts.

- **A failed sign-in no longer locks the prompt box.** A sign-in that
  failed or was cancelled, or a request the agent refused for its sign-in,
  left the prompt box shut until a sign-in succeeded — a dead end for an
  agent that takes its key from its own config, and for credentials fixed
  outside Patchbay. Now only a sign-out done in Patchbay holds prompts. Any
  other lock keeps its note and its sign-in, but you can send: a prompt
  that completes clears the lock, and one the agent refuses raises it
  again. (#202)
- **One tab per session, also after a restart.** VS Code brings back a
  background tab without loading it, and Patchbay couldn't tell which
  session such a tab held — opening that session from the list opened a
  second tab, and they piled up across restarts. A session's tab now names
  its session in its own resource, so Patchbay finds it, loaded or not,
  and brings it forward where it is. Tabs kept from 1.4 open as their
  session's tab once, when you click them. (#203)

## 1.4.0 — 2026-12-09

Rename sessions, edit a sent prompt in a fork, take the prompts and plans an
agent offers, see whether it is signed in and with which account, and run one
agent on several accounts with env profiles.

- **Rename a session.** Where the agent stores titles (Claude and Codex
  do), the session menu offers **Rename**: the title turns into a field
  where it shows, in the session row and in the Sessions list, and Enter
  renames. Any session the agent lists can be renamed, open or not. The
  agent keeps the title and stops replacing it with ones it makes up, and
  patchbay shows the title the agent stored. (#194)
- **Prompt suggestions.** When an agent predicts the prompt you'll send
  next (Claude does), the empty prompt box shows it in grey: Tab puts it in
  the box, and it is sent only when you send it. With several, Tab opens the
  list. Predicting costs the agent a model call per turn; Preferences ›
  Prompt suggestions turns it off. (#187)
- **Plans by id.** Patchbay takes ACP's plan operations: an agent can keep
  several plans and drop one. Checklists share the Plan chip, newest first;
  a plan written as a document — Claude's approved plan-mode plan — gets a
  Plan document chip, rendered, that opens whole in an editor tab or as its
  file. Inside a sub-agent's conversation the strip shows its plans. (#186)
- **Edit a sent prompt.** Where the agent marks a place to fork before a
  prompt (Claude does), the prompt offers Edit: a new session opens with the
  history up to it and the prompt waiting in its composer, files and
  mentions included, to change and send. The original stays. (#185, #91)
- **Signed in or not, before anything fails.** An agent that can say (Claude
  and Codex can) is asked when it connects: signed out, its card asks for a
  sign-in before you open a session, and a sign-in or sign-out in a terminal
  shows up on its own. The card names the accounts it uses. (#195)
- **Env profiles: one agent, several accounts.** An agent's card holds named
  env profiles — another account's token, say — and a person button picks
  one per window, so one window can run Claude on your work account and
  another on your personal one. Switching restarts the agent in that window;
  its sessions carry on under the new account. (#200)

## 1.2.0 — 2026-12-09

Answer every agent request by kind from the new Permissions page, search the
model list, see Cursor's model settings as their own selects, and keep queued
prompts through a Stop — on the current ACP SDK.

- **Permissions: answer an agent's own requests without asking.** Patchbay
  could already answer edits and reads (Edits) and its own terminal
  (Commands), but every other request an agent sends — a command it runs
  itself, a delete, a fetch, a plan to approve — always asked, so an
  unattended run waited on a card. The new **Permissions** page sets each
  kind to Ask, Allow or Reject, per machine and per workspace. Allow answers
  with the agent's own allow-once option and Reject with its reject-once —
  never an "always" option, which the agent would remember for itself. The
  card still shows, settled, naming the answer; allowing a kind warns first
  and shows in the header's unasked mark. **Commands** is now **Terminal
  commands**, to say which request it covers. (#192)
- **ACP SDK 2.13.** Patchbay is on the current ACP SDK, which the next
  protocol features build on. The unstable protocol surfaces patchbay uses
  are listed in code with the proposal each comes from, and checked at every
  release. (#184)
- **Fast mode is marked as speed.** An option the agent tags as speed (fast
  mode in Claude and Codex) shows ⚡ beside its switch in the composer, in
  place of its name, which its tooltip gives with its state. The composer
  and Settings now take an option's icon from one table of ACP's categories;
  an option with no known category shows the same icon in both, where they
  had differed. An agent's auto-connect switch now shows the connect icon,
  so the speed icon means speed alone. (#189)
- **Search the model list.** The model picker in the composer, and an
  agent's model default in Settings, open with a search field: typing
  narrows the list by a model's name, description, id or provider, and says
  so when nothing matches. Nothing changes until you pick a model. (#190)
- **Lists take the same keys everywhere.** In the composer's `/` and `@`
  lists, the model list and every select, the arrows wrap from one end to
  the other, Page Up / Page Down move a page, and Home / End go to the first
  and last entry (in the composer, rather than moving the cursor, while a
  list is open). Menus wrap too. (#198)
- **Stop keeps your queued prompts.** Stopping a turn used to discard the
  prompts queued behind it. They now stay, paused: the first one waits for
  its Send, and the rest follow it. A new prompt you send goes first, and
  the queued ones after it. (#196)
- **A tool call names its sub-agent.** A call that runs a sub-agent (Claude
  marks each one) names it in its details, and the name opens the
  sub-agent's transcript. (#197)
- **Cursor's model settings are their own selects.** Cursor now sends its
  model list as plain model names, with the current model's settings —
  context size, effort, fast — as separate selects, instead of one entry per
  combination of them. A Cursor model remembered from before (last used, or
  a saved default) is offered again only once chosen anew; Cursor itself
  keeps your model. (#191)
- **A `~` in an agent's environment means your home folder.** A value such
  as `CLAUDE_CONFIG_DIR=~/.claude-work` was passed on as written, so the
  agent and its login each made a folder named `~` where they started — two
  different places — and the login signed in where the agent never looked.
  It is now read as the home folder, as a shell would. (#199)

## 1.0.2 — 2026-11-27

Bug fixes: agents served as a `.zip` install on Linux, the sessions list keeps
up with the agents and takes their list as given, and long text and Settings
fit a narrow editor.

- **Long text stays inside its box.** A choice in an agent's question whose
  value was longer than the card ran past its edge, cut off with no sign of
  the rest. It now ends in an ellipsis inside the card, and the open list
  shows it whole. The same held for a permission option's label (it now
  wraps), a mention in a sent prompt, a command or its hint in the `/` menu,
  the version chip while an upgrade is offered, and the catalog picker on
  Settings' add cards — each now fits and ends in an ellipsis. (#178)
- **An agent's list of a folder's sessions is taken as it gives it.**
  Patchbay re-checked each listed session's folder against its own
  spelling and dropped any that differed — on Windows, a session kept
  under `C:\…` where VS Code writes `c:\…`, though Windows reads both as
  one folder. Which sessions belong to the workspace is now the agent's
  to say. OpenCode's own list still matches the folder by exact spelling
  (anomalyco/opencode#66397); its sessions made elsewhere show once that
  is fixed. (#181)
- **An agent served as a `.zip` installs on Linux.** The registry serves
  some Linux builds as `.zip` — Google Antigravity, Junie, Kiro's musl
  builds — and Patchbay handed every archive to the system `tar`, which on
  Linux cannot read one: the install stopped with "This does not look like
  a tar archive". A `.zip` is now read by Patchbay itself on every
  platform, each file keeping the mode it was archived with, so the helpers
  and runtimes an agent bundles stay runnable. (#182)
- **Settings fits a narrow editor.** In a split, a side panel or a small
  window, Settings kept its 210px nav and squeezed every page into what
  was left — buttons ran past the edge. Below 600px the nav is now a rail
  of icons, each named by a tooltip, and the page takes the rest. (#179)
- **The sessions list keeps up with the agents.** The list was read only
  as it came on view, so in the list layout — open for hours — a session an
  agent gained since stayed off it, and a search, which filters the rows
  held, couldn't find it. The list now reads every running agent's sessions
  again every minute while it is on view (never while hidden), when you
  come back to it and when a search starts (not per keystroke), and a
  refresh button beside the search reads them on demand. The drawer does
  the same. (#183)

## 1.0.1 — 2026-11-22

A read where writes are auto-approved no longer asks, and a sent image is a
token that opens whole on click.

- **A read goes unasked wherever writes do.** An agent asking to read a file
  in a place the File writes settings approve without asking — Temp,
  Workspace, a session root, a folder you added — used to put a card in
  front of you anyway. It is now approved like a write there. Anywhere else,
  and under Always ask, reads still ask; a delete, a move or a command still
  asks everywhere. (#177)
- **A sent image is a token, as in the prompt box.** A sent prompt used to
  show each image as the full picture in its bubble. It now shows the same
  token as the prompt box: hovering or focusing it shows the picture, and a
  click (or Enter) opens it whole in an editor tab, where VS Code's image
  viewer zooms it. (#176)

## 1.0.0 — 2026-11-20

1.0.0 numbers what Patchbay has been for some time. New: sessions as a list
with each chat in a tab, unattended command runs, zsh reading, and Report on any failure.

- **The Agent View can be the sessions list, with each chat in a tab.** A
  new button in the view's header switches between two layouts, one click
  either way: the chat, as before — or the list of sessions, always in
  place with each one's status, where a click opens that session's chat
  as an editor tab. You see which session is running, finished or waiting
  on you while you work in another, and each chat gets the editor's
  width. The chat layout stays the default and loses nothing; the choice
  is also in Preferences and the command palette. (#133)
- **Session tabs come back after a window reload**, where they were:
  same group, same order, same split — in either layout. A tab whose
  session is no longer there closes. (#133)
- **A session opens in an editor tab, as well as in a new window.** A
  session's row has **Open in tab** beside **Open in new window** — as
  icons while the row has the room, and in its ⋯ menu always — so several
  sessions sit as tabs beside your files, side by side, or on other
  screens. **Switch Session** (command palette; bind a key to it) now
  shows each session's status, agent and last activity, puts the session
  you were in before first, so Enter flips back, and can open one in a tab
  or a window. The sidebar keeps one view and one switcher: no strip of
  sessions was added to it. (#133)
- **The Sessions drawer finds a session.** Type a word of its title, or of
  what was said in it, and pick one agent's sessions where you run
  several. Each row says whether the session is loaded in this window,
  and the drawer how many are: a search of conversations reaches those,
  since Patchbay keeps no transcripts of the rest — any session is still
  found by its title. (#98)
- **Rules can apply to specific agents.** A command rule or a file-write
  place applied to every agent, so on a host running several, rules loose
  enough for one lowered the floor for all. Each now says which agents it
  is for — all agents, only these, or all except these — and an agent it
  doesn't name never meets it: the next layer, then asking, answers.
  Existing rules keep applying to every agent. In Settings › Trust ›
  Commands each rule list has a filter by pattern and by agent, shows how
  many rules it shows, and sets the agents of every rule shown at once;
  "Test a command" judges as the agent you choose. On Edits each place
  shows its agents. Rules answer what an agent asks about: one that runs
  commands itself, or in a mode that asks nothing, reaches no rule. (#154)
- **A Terminal card's "Always allow" is saved for the agent that asked.**
  It used to save a rule for every agent. With several agents the card
  names the agent and adds "Always for all agents" beside it; with one,
  it looks as before, and an agent you add later asks for itself.
- **An Upgrade decides on a registry read made after you click.** Starting
  a chat reads the registry in the background, and an Upgrade clicked while
  that read was still on its way took its answer — the registry from
  before the click — so it could ask to stop the agent for a version the
  registry no longer listed. A Refresh, Add, Upgrade or Reset now waits for
  a read that leaves after it; update notices still share the read on its
  way.
- **Pasting a folder says it wasn't attached.** A folder copied in the file
  manager and pasted into the composer attached nothing and said nothing,
  and any files pasted with it were lost too. It is now named in a notice
  that points to **+** › **Attach folder…**, and the rest of the paste is
  attached. A dropped folder's notice points there as well. (#172)
- **A link to a folder outside the workspace opens it.** Clicking one did
  nothing and said nothing: VS Code's Explorer shows only workspace
  folders. Such a folder now opens in your system's file manager; in a
  remote window (WSL, SSH), where no file manager here can reach it, a
  message names the folder and offers to copy its path. A folder inside
  the workspace is revealed in the Explorer, as before. (#171)
- **Settings no longer promises that every write asks.** An agent whose
  mode decides for itself — Claude in Auto, its default since adapter
  0.101.0 — sends no ask, so no rule or approved place sees what it does,
  yet Settings › Trust › Edits said writes "anywhere else ask". The texts
  now say that rules answer what the agent asks about, and the agent's
  mode decides what that is. Patchbay doesn't override the mode: choose
  Manual with the session's mode chip or the agent's default mode. (#169)
- **A permission card's raw input starts folded, with its first line
  showing.** It used to start open on a pending card with no diff, and
  stay open after you answered, so a long input filled the transcript; the
  same card reloaded started folded. Every card now starts folded, and the
  folded row shows the input on one line, so a card whose title names only
  a tool still shows what it asks for. (#170)
- **Everything you attach sits in the prompt, where you put it.** A
  selection, the current file, the problems, a pasted or dropped image or
  file: each is now a token in the text at the cursor (`@xyz.go:12-34`),
  and reaches the agent at that place — so two selections can each sit
  beside the words about them. They used to be chips above the input, all
  sent ahead of the text. Backspace takes a token out of the prompt, Undo
  brings it back, cut and paste move it. A prompt held while a turn runs
  keeps its attachments in place, and reusing a sent prompt puts each
  image and file back where it was. How an agent treats what it receives is
  its own: Claude keeps every attachment in place; OpenCode keeps
  selections in place and gathers links and images apart from the text.
  (#163)
- **The + menu attaches files, or a whole folder, from anywhere on disk.**
  "Attach files…" takes several at once and "Attach folder…" a folder; each
  is linked where it is and lands in the prompt as a token, for the agent
  to read itself. A pick is always a link, an image too — paste or drop an
  image to send the image itself. (#147)
- **An agent is told when to ask for the session's folders.** In a
  workspace with several folders, an agent that isn't handed them when the
  session opens could answer "what folders do you have" from its own shell
  directory and name only one. The `get_roots` tool now says when to call
  it and that a shell's directory is not the list, the workspace snapshot
  (`get_workspace_state`) carries the folders too, and Patchbay's server
  says at connect that the editor's state comes from its tools. A
  description can't force the call: an agent may still need to be asked
  about the workspace. (#161)
- **Patchbay's own tools say they only read.** An agent in a read-only mode
  (an ask mode) refused `get_roots` and the other editor tools unasked,
  because they carried no `readOnlyHint` and MCP treats a silent tool as one
  that may write. Every tool now states that it changes nothing and stays
  inside the editor. (#162)
- **Settings says less and keeps why a hover away.** The MCP add card's
  Add button sits at the top of the card, its explanations moved behind an
  info icon, and a pasted JSON shows the name agents will get. The
  capability matrix leaves an agent that hasn't connected in this window
  blank, where it used to read "not declared".
- **An image that couldn't be sent is said so.** A pasted image whose file
  had vanished from disk before sending was left out of the prompt
  silently, while your message still showed it. A line under the message
  now says which image the agent didn't get.
- **A new session keeps its draft when its agent restarts.** With an agent
  that lists its sessions, a session you had not prompted yet was dropped
  when that agent crashed or was stopped and came back — and what you had
  typed and attached went with it. It now stays, as it already did for
  agents that list nothing.
- **A refused API key says so.** Connecting a catalog MCP server with a key
  the server rejects read "the server asks you to sign in" and offered a
  Sign in button that did nothing. It now says the key was refused.
- **A session's MCP chip shows a failing server.** The chip under the
  composer listed a session's servers and never said one was failing,
  though Settings did. It now marks a server whose requests fail for this
  session, with the reason — seen by Patchbay's bridge, which until now
  told only the agent — and a server Patchbay's own last check found
  unreachable. Each can be reported from its row. A server the agent
  connects to by itself is marked "by agent": the protocol gives the
  agent no way to tell us whether it works, so no mark there is not a
  claim that it does. (#175)
- **Report a failure from where you see it.** Wherever Patchbay shows a
  failure — an agent that didn't start or stopped, a failed turn, an MCP
  server that wasn't added or is unreachable, a warning notification, and
  more — a **Report** button opens our bug form on GitHub already filled
  in: what was shown, whether those are the agent's words or Patchbay's,
  and the versions and system we would otherwise have to ask you for. You
  review it there and send it, or close the tab. Secrets are masked and
  your folders replaced with `~` and `<workspace>` before the report is
  built; Patchbay still collects nothing and sends nothing by itself. (#111)
- **Unattended runs: two new choices on the Commands page.** A long task
  no longer has to wait on a card. **Always allow commands** runs every
  terminal command without asking, with your rules set aside while it is
  on. **When no rule decides** sets what a command gets when no rule
  matches it — ask (as before, and the default), allow or deny — so your
  rules can work as a blacklist (allow, plus deny rules) or a whitelist
  (deny, plus allow rules); a part of a line Patchbay can't read gets the
  same answer. Each is set per machine or per workspace, kept in
  Patchbay's own storage — never in a repository file or an export — and
  off until you turn it on. Turning one on says what will run unasked
  first; under "allow", a deny rule stops only what Patchbay can read.
  While commands run unasked, the Agent View's header shows it, and one
  click turns "Always allow commands" off. File writes and an agent's
  other requests are not affected. (#165)
- **zsh scripts are read.** A command run through zsh (`/bin/zsh -l -c
  '…'`, the default shell on macOS) always asked, whatever your command
  rules said, because Patchbay read only bash; the card could offer no
  rule to keep. A zsh script is now read with zsh's own grammar, so your
  rules judge each command in it, as in a bash script. What can't be known
  from the text (a command substitution, `eval`) still asks. The Commands
  page's tester can run a line as zsh. (#165)
- **Add files to the chat from where they already are.** A new right-click
  entry, "Add to Patchbay Context", in the Explorer (files and folders,
  several at once) and on an editor tab, and "Add File to Patchbay
  Context" inside an editor, beside "Add Selection". Each is added to the current
  conversation's draft as a link the agent reads itself, the way "Attach
  files…" adds one; nothing is sent until you send. Dragging a tab or an
  Explorer row into the chat stays blocked by VS Code. (#173)
- **Add Selection takes every selection.** With several selections in a
  file, "Add Selection to Patchbay Context" and the composer's selection
  chip added only one. Each selection is now added as its own attachment,
  in order down the file, and the chip says how many it will add. (#173)
- **An agent hears every selection, not only the first.** With several
  selections in a file (multi-cursor, Alt+drag), `get_selection` reported
  one — and nothing at all when the first cursor placed held no text. It
  now reports each selection in the editor you are in, with its lines and
  text, from the top of the file down; its answer names the file once and
  lists the selections under it. (#174)
- **A long queue of held prompts no longer takes the panel.** Each prompt
  sent while a turn runs added a row above the composer with no limit, so a
  deep queue pushed the chat and the composer out of view. The band now
  takes at most a quarter of the panel and scrolls inside it, the newest
  prompt in view. (#166)
- **Installing OpenCode V2 on Windows stops failing at `tar exited 128`.** The
  installer asked PATH for `tar`, and an editor started from a Git Bash shell
  hands its extension host a PATH where GNU tar comes first: it read the
  staging path `C:\…\download.zip` as `host:path` and died. It now names
  System32's `tar.exe` — bsdtar, which reads `.zip` and takes Windows paths —
  and a tool that won't start reports the path it tried.

## 0.90.4 — 2026-11-15

Bug fixes: local-file links in agent answers open in the editor, picker rows
insert on click, rule denials and failed registry reads say what happened.

- **A link to a local file in an agent's answer opens it.** Clicking one used
  to do nothing. A file now opens in the editor, at the line `#L42` or `:42`
  names; a directory is revealed in the Explorer; a link that names nothing
  on this machine says why. Relative paths resolve against where the agent
  works, a sibling project's included, and absolute paths, Windows drive
  paths and `file:` links work too. Web links open as before. (#159)
- **Clicking a row in the @ or / picker inserts it.** A click used to insert
  nothing, and only Enter or Tab picked a row. (#158)
- **A command a rule denies is reported to the agent as the rule's answer.**
  The agent used to hear "The user rejected the command …" whether you
  clicked Reject or a deny rule stopped it. It now hears "A rule denies the
  command … (rule: …)", naming the rule, so it can tell you why and stop
  retrying what the rule matches. Your own Reject still reads as yours. (#157)
- **A registry check that fails now says so in Settings.** Refresh registry, and
  every other read of the ACP registry, used to fail with only a line in the log,
  leaving the old "last checked" date looking current. The Add Agent card now
  shows when the read failed and why (a proxy refusing the connection, an HTTP
  error), until a read succeeds. While a read is on its way, Refresh registry
  spins and waits for it. (#156)

## 0.90.3 — 2026-11-08

A local MCP server launched with npx or uvx can now be added on a machine
without Node.js or uv: Patchbay offers the runtime, as it does for agents.

- **A local MCP server launched with npx or uvx can be added on a machine
  without Node.js or uv.** Patchbay offers to download the runtime into its own
  storage, as it already did for agents, and hands it to the server when a
  session opens. Servers and agents launched with `node`, `npm` or `uv` get the
  same offer. (#153)

## 0.90.2 — 2026-11-07

A failed action now says what didn't happen and why, and one failure no longer
takes down what didn't depend on it. A registry version lower than the pinned
one is no longer offered as an Upgrade.

- **A failed action now says so.** Adding a folder the agent refuses, attaching a
  file that can't be read, saving a command rule, a preference or an MCP setting,
  and the rest of what you click report what didn't happen and why, instead of
  leaving a line in the log or nothing at all. (#152)
- **One failure no longer takes down what didn't depend on it.** Agents still
  connect when a leftover process can't be struck from the record. A malformed
  stored token no longer freezes the MCP and Data pages, an import that can't
  finish no longer stays on "applying", a failed audit write no longer stops the
  ones after it, and a line from an agent that isn't JSON no longer ends the
  editor's MCP server. (#152)
- **A registry version lower than the pinned one is no longer offered as an
  Upgrade.** An entry that moves back shows no update on the Settings card, the
  agent's chip or the notice. An Upgrade clicked after it moved back says so and
  leaves the agent as it is. (#148)
- **An agent's defaults no longer stay on "reading this agent's knob
  offering…" when its probe folder can't be created.** The Settings card now
  says the session couldn't open and why, and opening the editor again retries.
  (#151)
- **A capability check that can't create its folder now ends as a failed
  check.** It used to end with no result and nothing in the log, and right
  after a successful login it made the login read as failed. Thanks to
  @mikemikimike. (#150)

## 0.90.1 — 2026-11-05

Sub-agents get their own card in the chat and a chip for those at work, and a
background sub-agent no longer holds a Claude session's turn open. An agent
also no longer reads a command's output as empty right after it exits.

- **A background sub-agent no longer holds a Claude session's turn open.**
  Once the agent's answer is over the turn ends, so Stop goes away and
  prompts send, while the chip keeps showing the sub-agents at work. What
  the agent says about them later lands in the chat, marks the session
  unseen and chimes like a finished turn, and a session with only a
  sub-agent at work shows as running. A turn that ends this way shows no
  token usage, and what the agent says later has no Stop. (#144)
- **A sub-agent has its own card in the chat.** Handing work to one used to
  be two text blocks that said nothing of the work, with the whole task in
  the conversation and a reply landing wherever it arrived. Now each
  delegation is one card where it happened: the sub-agent's name (opening its
  transcript), how it stands, Cancel where granted, and what went there and
  came back, collapsed. A sub-agent's own view shows the same head under the
  whole path back through its parents. A prompt sent from there, or going to
  a prompt from the prompts chip, takes the chat back to the session. (#143)
- **A sub-agent that completed its run reads "finished".** It read "idle",
  which sounds like it is waiting for work or has stalled. A report with no
  stop reason still reads "idle", since the agent gave no reason, and other
  stop reasons read as before. (#142)
- **An agent no longer reads a command's output as empty right after it
  exits.** When the extension host was busy and another process ended at the
  same moment, the agent could be told a command had exited before its output
  had been read, and believe it printed nothing, while the chat's terminal
  card showed the output. The exit is now reported only after that output has
  been read, with no added delay. (#146)
- **The sub-agents at work have their own chip.** The chip showed the running
  count but opened the whole roster, leaving you to pick out the ones still
  at work. One chip now opens all of them and reads `4 sub-agents`; a second,
  present only while any are at work, reads `1 running · 1 waiting on you` and
  opens only those. To make room, the plan always has its own row above the
  strip. (#141)

## 0.90.0 — 2026-11-03

Sub-agents show up, MCP servers get one reworked add card and can be on per
workspace, and every agent gets one version chip with an upgrade you can undo.
Sessions reopen where you left them, and Patchbay is on ACP SDK 2.4.0.

- **Sub-agents show up.** When an agent hands work to sub-agents (Claude
  does, from claude-agent-acp 0.100.0), a chip above the composer lists
  them: running, waiting on you, done. It stays after the turn ends, and
  one still working keeps saying so. Each opens its own conversation
  inside the chat, read-only, with a way back. The messages between the
  session and its sub-agents show in the chat where they happened. A
  sub-agent's permission request is a card in the session's chat that
  names it, and the session shows it is waiting on you. A sub-agent the
  agent lets you stop can be cancelled from the list. Reopen the session
  and its sub-agents' results are there again. (#60)
- **A session comes back where you left it.** Switching away and back
  used to land a session at its end, wherever you were reading. Now one
  left scrolled back comes back with the same message at the top and the
  jump-to-latest arrow showing; one left at its end comes back at its
  end, still following. Each view remembers for itself — the sidebar and
  every detached panel — until it reloads. (#132)
- **Reading back no longer jumps forward.** In a long session, each time
  earlier messages loaded above you, the view was thrown forward by
  dozens of messages. It now keeps your place and goes on moving up.
- **An MCP sign-in that comes back to the wrong window is no longer
  lost.** VS Code can open a sign-in's return in a window other than the
  one waiting on it, which then dropped it without a word. That window now
  says the sign-in was started elsewhere and offers Copy link; the card
  waiting on the sign-in takes the link pasted and finishes it. A server
  that doesn't support PKCE (S256), the proof a public client signs in
  with, is refused before anything is registered; servers already signed in
  keep refreshing. A server that refuses Patchbay's registration now gets
  both possible reasons named — approved clients only, or not accepting
  Patchbay's sign-in address — with both ways forward. (#137)
- **A page opens at exactly its address.** Patchbay handed VS Code each
  link in a form it re-encodes on the way to the browser, so an encoded
  `?`, `#`, `&`, `=` or `+` inside a link's query arrived changed. An MCP
  server's sign-in carries its return address that way, and a server that
  checks it exactly refused it (DigitalOcean). Sign-in pages and the pages
  an agent asks you to open now open as written. (#138)
- **Settings no longer reports an error on every open.** Its errors chip
  read 1 and the log said `CSP blocked script-src: eval`: the config
  readers' library checked whether it may compile code, which the page's
  policy rightly refuses. It no longer asks. (#139)
- **Patchbay says what its own version just did.** A fresh install points
  to adding the first agent; after an update, a notice offers what's new,
  from this changelog. And when a newer Patchbay is installed while a
  window still runs the old one — which it does until it reloads, for days
  if left open — that window says so, with Reload Window, and that the
  reload stops its agents. Each is said once per window, and nothing is
  asked of the network: the newer copy is read off the editor's own
  extensions folder. (#65)
- **Claude's plan usage shows its percentage.** Claude Code sends a
  window's percentage at the top of its reading only once a warning
  threshold is crossed, so under it the plan gauge had a label and no
  number. Each window's percentage now comes from the per-window readings
  in the same message; one Patchbay can't read is left out, never guessed.
  A window run past its cap reads past 100% (it read as 1%). (#117)
- **The composer's read-outs show their numbers.** The context gauge and
  the plan-usage gauge can each be hidden, shown, or shown with details:
  the context window's tokens used of its size beside the ring
  (`184.3K / 1M`), the plan window's reset beside its percentage
  (`7d 57% · resets Thu 14:00`). The session's cost is its own read-out
  (`$0.42`), shown when the agent reports one — it was in the context
  gauge's tooltip. The plan gauge's tooltip is the shared one, so the
  keyboard reaches it. Everything shows by default, the gauges with
  details; a gauge you had hidden stays hidden, and the cost stays hidden
  if the context gauge was. The read-outs move to a line above the knobs
  whenever the two don't fit side by side, at any panel width, so no knob
  label is cut short to make room. (#117)
- **Adding an MCP server is one card at the top, checked before it's
  saved.** As on the Agents page, the add tile opens one card: pick a
  curated server from a search, or add your own as a command, a URL, or
  JSON — two views of the same server, either way. Pasting several servers
  opens a card for each. Every add ends on who gets it — the workspaces,
  then the agents — and is checked against the server first: a wrong key,
  a failing command or an unset variable leaves nothing stored and the card
  open with the reason; a server that asks for a sign-in gets a Sign in
  button; on success the card closes into the new server's card. Editing a
  server opens the same form. The config is the shape other clients write
  — `mcpServers` with `type`, `command`, `args`, `env`, `url` and
  `headers`, read from `servers` too — so pasted `headers` are kept (they
  were dropped before), and `${VAR}`, `${VAR:-default}` and `${env:VAR}`
  are filled in from the agent's environment when the server is handed
  over, and so when an add is checked — a variable only an agent's env sets
  passes the check of a server given to that agent — never stored filled
  in; `${input:…}` and `${workspaceFolder}` are refused with the reason,
  and so is `type: "sse"`, the transport MCP deprecated — before, it was
  taken as a plain URL and failed at first use. A custom server's key
  moves into the header it was sent in, and an exported file from an
  earlier version reads the same way. (#130)
- **MCP servers and saved roots can be on in some workspaces.** Each MCP
  server and each saved root is on in every workspace, in the ones you
  pick, or in every one but those. A server's card switch turns it on or
  off in this workspace only, and its settings show who gets it — the
  workspaces first, then the agents. Settings › Saved roots and each
  server's card say where it is on, and any window can take any workspace
  out; a workspace is added from inside it. A server's stdio command is
  never run in a workspace where the server is off, not even to check its
  tools. What you had carries over: a server that was on is on everywhere,
  one that was off is off everywhere, and a root saved for every workspace
  stays so. A workspace's own saved roots move into the one list the first
  time it opens, still saved for that workspace, so any window's Settings
  can show them, and an export now carries them. An MCP chip beside the
  roots chip shows the session's servers and gives one to this session
  alone; its Save makes it stick for this workspace or every one. A
  session's servers ride its open, so the chip offers to reopen it. (#70)
- **The turn-end chime plays where you are.** It now plays from the Agent
  View, so in a WSL, SSH or container window it reaches the machine you sit
  at; before, it played on the remote machine, or through Windows from WSL
  only. It plays with the view hidden behind another tab, in a collapsed
  sidebar or a minimized window. It is one chime, on or off, now on by
  default for a machine that never set it; the system-sound picker is gone,
  and ▶ plays the chime. A view you haven't clicked since it opened can't make a
  sound, and with no view open the badge alone marks a finished turn.
  (#127)
- **The MCP tool check starts servers the way agents are started.** The
  check Patchbay runs when a stdio MCP server connects now starts the
  command through the same door as agents: a program of that name in the
  workspace folder is never run in place of the one on PATH, and
  everything the server started ends when the check is done, so a server
  run through a launcher no longer outlives it. Stopping an agent and
  unpacking a downloaded one no longer flash a console window on Windows.
  (#127)
- **Agent update checks can be switched off.** Patchbay reads the ACP
  registry when the window starts, a new session starts and Settings opens,
  to tell you about newer agent versions. Preferences › Network › *check
  for agent updates automatically* (on by default) turns those reads off;
  the registry is then read only when you act on it — opening the registry
  search or adding an agent, say — and the Network card names every such
  moment. (#128)
- **One version chip per agent, and an upgrade you can undo.** Every agent
  card, and the agent above the chat, shows its version: the registry
  version it is pinned to, or — for a custom command, or one whose command
  you edited — what the agent reports, with both in the tooltip. While a
  newer version exists the same chip is the upgrade (`0.36.0 → 0.37.0`);
  it no longer hides when the running agent reports the newest version,
  since that report is named differently from the registry's. The card's ⋯
  menu adds **Back to previous**, which runs exactly the version the last
  upgrade replaced, and **Reset to ACP registry** for an agent whose
  command you edited: it now remembers where it came from and links to the
  registry's current version again, your env kept. An agent edited before
  this release didn't keep that and stays custom. Upgrade and Reset say so
  when the registry no longer lists anything this machine can run for the
  agent. Agents are now kept under a new name in the machine store, so a
  window still on 0.88 after the update can't strip what this version
  adds; what such a window changes before it reloads stays its own.
  Settings › Data lists that earlier copy, and erasing removes it. A
  configuration exported from this version carries its agents under the
  new name, which 0.88 can't read. (#129)
- **Fixes from one rule per action.** An MCP server added or edited as
  JSON with its key in a header other than `Authorization` now sends the
  key as it is — it used to get `Bearer ` in front, as only
  `Authorization` should. New chat on an empty session whose agent had
  stopped no longer leaves the pane on its spinner, and a New chat asked
  for while an Upgrade is pending waits for it instead of opening on the
  old process. The roots chip and the session agree on whether a session
  has had its first prompt, so the chip no longer says "live" for one whose
  transcript hasn't loaded yet. Restart asks before cutting off open
  conversations, like Stop. Log out is never sent to an agent that doesn't
  offer it. An agent's one-line summary of its capabilities counts a
  suspect one, as the matrix does; the Agents drawer says "stopped" or
  "crashed" where it showed nothing for an agent that never fully
  connected. Saving an agent's form after the agent was removed — in
  another window, say — no longer adds it back. A custom HTTP MCP server
  whose header name is left blank sends its key as `Authorization: Bearer`
  — it used to send no key at all. (#135)
- **On Windows, any argument reaches an npm-launched program.** A `.cmd`
  runs only through `cmd.exe`, so Patchbay refused an argument holding a
  space or a shell character for one — an agent launched by `npx` or
  installed with npm given a path under `C:\Users\John Doe\…`, a
  terminal command like `npm test -- --grep "a b"`, an MCP server checked
  with such an argument. npm's own `npx.cmd` and `npm.cmd`, and the shims
  npm writes for an installed bin, now run as `node` and their script, with
  no shell in between, so every argument arrives exactly as given; an npm
  updated with `npm i -g npm` is still the one that runs. Any other `.cmd`
  or `.bat` runs through `cmd.exe` as before, and an argument `cmd.exe`
  would act on is refused, saying which. (#136)
- **A crashed agent's card says why, every time.** The last lines an agent
  writes before it dies can reach Patchbay just after its exit does, and
  the card then showed the crash without them. They now join the card
  whenever they arrive.
- **On ACP SDK 2.4.0.** The protocol library Patchbay speaks to agents
  through moves from 1.8.0 to 2.4.0 (ACP schema 1.29.1). Patchbay declares
  to agents exactly what it did. The library now reads a few values the way
  ACP's reference implementation does: an agent asking for a terminal with
  `null` for its arguments or environment gets one, run with none, where
  it used to be refused.

## 0.88.4 — 2026-10-26

Two fixes: Log in works on a machine without Node installed (#126), and a
failed upgrade keeps the version you had (#125).

- **Log in works without Node installed.** On a machine with no Node.js
  of its own, an agent launched through `npx` connected on the Node
  Patchbay downloads for it, but its terminal Log in ran without that
  Node and could not start — on Windows the task named a file that never
  existed (`C:\Users\<you>\npx`). A terminal login now runs from the same
  launch as the agent it signs in, managed runtime included. (#126)
- **A failed upgrade keeps the version you had.** Upgrade saved the new
  version before starting it, so one that couldn't install — a package
  your registry policy holds back, say — left the agent pinned to a
  version that wouldn't run. The new version now becomes the agent's only
  once it has started; one that doesn't start leaves the agent on its
  version, running again if it was, and says why. (#125)

## 0.88.3 — 2026-10-23

Three fixes: an edited registry agent runs the command you typed (#121),
an upgrade leaves your env alone (#123), and a message an agent crash cut
off waits for you to send again (#120).

- **An edited command is what runs.** Changing the command of an agent
  added from the ACP registry kept its registry link: a binary agent still
  downloaded and ran the registry's build, never the command typed —
  declining the download left it crashed — and an Upgrade would have
  written the registry's command back over any edited one. Editing the
  command now makes it a custom agent, which the form says before Save; an
  agent edited before this release is made custom at first start, wherever
  it can be told from the registry's own. The way back to the registry is
  adding it again. (#121)
- **An upgrade leaves your env alone.** Each upgrade of a registry agent
  wrote the registry's env values over the agent's env: a value you had
  changed was set back without a word, and a key the registry stopped
  setting stayed forever. The registry's env now seeds the agent's env
  when it is added, and an upgrade only tells you what the registry now
  sets differently, so you can take it in Settings › Agents. (#123)
- **A message an agent crash cut off waits for you.** When the agent's
  process died while answering, its reconnect read the session back and
  left your message as the last line — no error, no answer, nothing to
  resend it with. The message now waits above the composer marked cut
  off: send it again or remove it; it is never re-sent on its own, since
  the agent may already have acted on it. The session read back ends with
  a note saying the turn was cut, and messages written after it wait their
  turn behind it. (#120)

## 0.88.2 — 2026-10-21

Security updates to the tools that build and test Patchbay; nothing you
run changes.

- **The build and test toolchain is past its security advisories.** The
  packages flagged — hono, vite, markdown-it and braces — were never in
  the extension you install; they sat in the tools that package and test
  it, now updated past each advisory. The one change inside the
  extension is its schema-validation library, zod, moving from 4.4 to
  4.6.

## 0.88.1 — 2026-10-21

One fix: text you select copies again — in the chat, its error pages and
Settings (#118).

- **Copying selected text copies it.** Text you selected — in the chat, on
  its error pages, in Settings — copied as nothing, by Ctrl+C or
  right-click › Copy alike, and the cursor jumped into the prompt box or
  the last field you typed in. Before copying, VS Code puts focus back
  where it last was, and putting it in a text field cleared the
  selection. A press anywhere now keeps focus where you pressed, so what
  you selected is what you copy — and the keys that scroll what you
  pressed still scroll it. (#118)

## 0.88.0 — 2026-10-17

Permissions, reworked: every command a line runs is judged, with word rules and
a tester (#95, #104), and file writes are approved where you say (#102); your
configuration exports to a file (#46); and a round of Windows and window fixes.

- **On Windows, terminal commands find your tools — and only your tools.**
  A command an agent ran through patchbay's terminal was started without
  Windows' own lookup: `npm`, `npx`, `tsc` and other `.cmd` tools didn't
  start at all, and `npm.cmd` named in full failed as an error to the agent
  after you had approved it. Worse, a bare name was looked up in the
  command's own folder first, so a repository carrying, say, a `git.exe` at
  its root would have run that in place of the real one. Commands are now
  found the way agents themselves are launched: through your PATH, never
  the working folder; a `.cmd` runs only when no argument is one Windows'
  shell would act on; and a command that can't start says why in its own
  output. (#116)
- **A decision a rule made no longer calls you.** An edit or a file write
  your write places allowed showed its card open for an instant before the
  rule settled it — long enough, in a session you weren't looking at, to
  raise a notification asking you to decide what was already decided. A
  card a rule answers now shows settled from the start.
- **Command rules judge every command a line runs.** A rule matched the
  whole command line, so `kubectl get pods && rm -rf /` passed on an
  allow for `kubectl get *`, and the first matching rule in the list won.
  Now each command in a chain, a pipeline, a loop or a `bash -c` script is
  judged on its own and the line takes the most severe verdict. A new kind
  of rule, a word, matches one word wherever it sits (`--watch` catches
  `kubectl get pods --watch`, never `cat watch.log`) and can deny or ask.
  Within a layer, deny beats ask beats allow, whatever the order. A line
  whose commands can't be seen from its text — `eval`, `$(…)`, a command
  named by a variable — asks. Your rules keep their meaning, as patterns
  over one command; a rule written for a whole chain now needs each of
  its commands allowed. Thanks to @mwielgosz-esky. (#104)
- **A rule's decision shows its card.** A command a rule allowed or
  rejected left only a line in the audit log; its card now shows, settled,
  naming the command and the rule that decided it, and a card that asks
  says why. Settings › Commands tests a line against your rules before an
  agent runs it, counting the rule you are typing, and each list shows how
  many rules allow, ask and deny. An agent that runs commands itself still
  asks through its own permission requests: ACP gives those no command a
  rule could match. Thanks to @mwielgosz-esky. (#95)
- **Stopping an agent never ends someone else's process.** A stop ended
  with one more kill of the agent's process tree by its process id, even
  after the agent had already exited. Windows hands a freed id to the
  next process at once, so on Windows that kill could land on an
  unrelated program and everything it started — another window's agent,
  or anything else running. A kill now goes only to a process patchbay
  still holds; once one has exited, what it left behind is ended only
  where that is safe. Terminals an agent runs are stopped the same way.
  (#115)
- **On Windows, an env value you set wins whatever its case.** Windows
  reads env names without regard to case, and an agent's process got both
  spellings when yours differed from the editor's (`path` beside `Path`,
  `npm_config_cache` beside `NPM_CONFIG_CACHE`): the one that sorted first
  won, often the editor's, so your value was silently ignored. Yours now
  replaces it, for the agent, its package install, a login, a terminal it
  runs, and an MCP server's check. (#109)
- **Your messages read in every theme.** The bubble around your message
  took the theme's badge color but kept the page's text color: in Light
  2026 and High Contrast Light that was dark text on blue. The text now
  takes the badge's own text color, the pair the theme defines together.
  Thanks to @maple367. (#106)
- **A snapshot you sent reads inside your message too.** Opening the
  embedded file under a sent message showed it in the page's dim text on
  the bubble's color — about 1.2:1 in Light 2026, effectively invisible —
  and a chip in your message could take the page's background. Everything
  in your message now takes the bubble's own colors. (#107)
- **Opening or reloading a window no longer ends other windows' agents.**
  At its start a window ends what a crashed window left running, and it
  took every agent and terminal still recorded on the machine for a
  leftover — so a reload, or any new window, killed the agents of every
  other window mid-turn. Each process is now recorded with the window that
  started it, and only a gone window's are ended. Thanks to
  @mwielgosz-esky for the report. (#108)
- **One bad entry in the ACP registry no longer hides every agent.** The
  registry was read as one piece, so a single vendor's entry that didn't
  fit failed the whole read: patchbay kept its last copy, and every other
  agent's new versions and new agents stayed unseen — on a fresh install,
  the agent list stayed empty. Each entry is now read on its own; one that
  can't be read is left out and named in the Output channel with why.
  (#110)
- **Permissions is now two pages: Edits and Commands.** Where file writes
  are approved and which commands are allowed are different things that
  grow apart, so each has its own page under Trust. A long command-rules
  list now scrolls within its card, about ten rows tall: a few hundred
  rules no longer push the next card, or the list's own add row, off
  screen. (#103)
- **File writes can be approved outside the workspace — where you say.**
  Settings › Permissions › File writes offered one choice per workspace:
  the workspace, the workspace and temp, or always ask. A folder outside
  them, such as an agent's own config under your home folder, asked on
  every write. File writes is now a list of places for this machine:
  Always ask, the workspace, session roots, Temp (its folder shown), and
  any folder you add, each switched on or off. A workspace can make
  exceptions, so a folder can be approved everywhere, or in one project
  only. Always ask dims the rest and keeps them as you set them. Your
  current choice carries over as this workspace's exception. One change in
  what is approved: roots added to a session (saved roots included) were
  approved with the workspace; they now ask unless you switch Session
  roots on — a root is most often source to read beside the code you
  write. File writes live on the new Edits page. (#102)
- **A dropped file keeps its own name.** Patchbay stores a dropped file as
  `chip-…-name` so two drops of the same name never meet, and the prompt
  took the file's name from that stored copy: the chat showed
  `chip-…-my_notes.txt`, and the agent was told the same. Both now read
  `my notes.txt`. Files staged in an open session before this update get
  their name back from their chip.
- **Earlier prompts can be reached again.** A long session's prompts could
  be found only by scrolling. A prompts chip now sits beside the
  edited-files chip: it lists what you asked, newest first; a prompt's words
  take the chat to it, and **Reuse** puts it back in an empty composer —
  words, `@file` mentions and attached files — for you to change and send.
  Each prompt in the chat also steps to the previous and next one. The
  prompt count left the stats under the composer, along with its switch in
  Preferences: the chip carries it now. (#59)
- **The composer ring says its numbers are the session's.** Its tooltip
  read "121,459 / 1,050,000 tokens · 0.02 USD", which looked like a rival
  to the tokens under each reply. It now reads "Context … tokens · session
  cost …": how full the context window is now and what the session has
  cost so far, while the count under a reply stays that turn's. (#105)
- **The edited-files panel keeps your project apart from everywhere else.**
  It was one list in the order the agent first touched each file, so a
  file in `/tmp` or another repo sat between two of your own. Files now
  group under the root that holds them: your workspace folders first, then
  folders you added to the session, then "Outside the roots". A session
  that only touched a single-folder workspace still shows a plain list.
  (#61)
- **Patchbay's own MCP server shows in Settings.** Every session is given
  a server named `patchbay` (the editor's selection, open files and
  problems, the session's roots, and a way to ask you a question), and
  nothing showed it. MCP Servers now opens with it, read-only: what it
  serves and whether it answers, checked the first time the page opens.
  Patchbay now names itself by the extension's version everywhere — to
  agents, to the servers it checks, and from its own server — no longer a
  fixed 0.0.1. (#43)
- **Your configuration exports to a file.** Agents, MCP servers and
  settings could only be re-entered by hand on a second machine. Settings
  › Import/Export now writes them to a file you name, picked by part:
  agents with their env values and composer choices, MCP servers with their
  env values and API keys, and your preferences, machine-wide command rules
  and saved roots. The file holds those secrets in plain text and is
  written readable only by you; an OAuth sign-in never leaves, so such a
  server needs a fresh connect. From a remote window (WSL, SSH) it can be
  saved on either machine. The file names the patchbay version that wrote
  it. Importing it on the other machine shows what it would bring, item by
  item — new, the same, or different from what is there — with anything to
  know first (a command not found, a folder missing, a sign-in needed).
  Nothing is replaced unless you tick it and nothing is removed; applying
  restarts patchbay in place. README now says where patchbay keeps your
  configuration. (#46)

## 0.86.0 — 2026-10-10

A context compaction shows where it happened (#101) and an agent's notices
stand outside its answer (#100), on ACP SDK 1.8.0 (#99); every release now
reaches the Marketplace on its own too.

- **A context compaction shows where it happened.** When an agent
  summarizes older conversation to free room, the transcript now carries a
  rule at that point: "Compacting context" while it runs, then "Context
  compacted", with the agent's summary of what it kept one click away, or
  the reason when it failed. Before, it read as a tool the agent ran (Claude)
  or showed nothing at all, and after a reload the summary could appear as a
  message you never wrote. (#101)
- **What an agent tells you outside its answer stays outside it.** A model
  falling back to another, fast mode turning off, a warning from its own
  tooling: agents folded these into their reply as bold text, so they read
  as the answer and stayed in its history. Now each is its own line where
  it happened, named as the agent's, a warning in yellow and an error in
  red. Like the agent's own record of them, they don't come back after a
  reload. (#100)

## 0.84.4 — 2026-10-10

Tool-call titles show whole and commands can stand on their own (#96), an
agent whose download was cut repairs itself (#97), and every release now
reaches Open VSX on its own.

- **A command's title shows whole, and commands can stand on their own.** A
  tool call's title was one clipped line even on an opened card, so a long
  command could only be read in the raw input, if the agent sent one; and
  commands folded into "N tool calls" with everything else. An opened card
  now shows its whole title, and hovering a clipped one (or a folded run,
  listing each call) shows it whole. Preferences › Tool calls › Execute sets
  how the calls an agent marks as execute (usually shell commands) sit:
  grouped as before, a card each on one line, a card each with its whole
  title, or open. (#96)
- **An agent whose download was cut no longer stays broken.** When a
  connection dropped while an agent's platform binary was downloading, npm
  skipped it silently and called the install done, so the agent connected
  and then failed every session (Claude: "native binary not found") until
  its cache folder was deleted by hand. Patchbay now checks the install
  against what npm meant it to hold, removes one that came up short, and
  tries the download again up to three times, saying so where it says
  downloading. Each try fetches only what's missing. If it still fails, the
  card names the missing package and the likely cause. (#97)

## 0.84.3 — 2026-10-08

Reasoning stays one row while it streams (#92), MCP servers are named once and
OdooSurface joins the catalog (#88, #63), OpenCode's to-dos fill the plan (#87),
and fixes from outside reports, most of them filed by Hermes Agent users.

- **Reasoning stays one row while it streams.** A thought opened on its own
  while it streamed, so a model that reasons at length scrolled the panel
  through reasoning nobody asked to read. It now stays collapsed, showing
  "Thinking…" and its newest line, the sign the agent is working; a click
  opens it. Preferences › Thinking opens it while it streams, as before.
  (#92)
- **You name an MCP server, once — and the catalog gains OdooSurface.**
  Connecting a curated server took the catalog's name with no say, so a
  second GitHub could only be "GitHub 2"; and a name went to agents as
  typed, where they rewrote what they don't keep, so Settings and the agent
  showed different names. Every add now asks for the name, the curated
  connect too, and shows it as every agent will get it: characters agents
  don't keep become `_`, a taken name gets `-2`. A JSON import shows its
  entries for naming before anything is added. A name can't change later,
  since agents keep the server's "always allow" rules under it; names
  stored before are rewritten once to the form agents already used, so
  those rules still hold. An agent's name can no longer be edited to one
  another agent holds. New in the catalog: OdooSurface, which gives an agent
  the same Odoo access the signed-in user has in the browser, nothing more.
  It runs only on your machine, so Connect… opens straight to its local
  server and fills in the four values to enter (the Odoo address, database,
  user and an API key); add it once per Odoo instance, each under its own
  name. (#88, #63)
- **OpenCode's to-do list is its plan.** OpenCode keeps its plan in its own
  to-do tool and sends no ACP plan, so its list used to appear as "N todos"
  tool cards and the plan chip stayed empty. A to-do write that completes
  now fills the plan chip, cancelled tasks included, and shows no card; a
  write that fails or is rejected still shows as the card it is. A plan
  task's status and priority show as the agent said them. (#87)
- **An ask ends with what it belongs to.** A permission or question left
  open by a turn that ended on its own stayed clickable, and answered
  nothing; now every turn end answers what that turn left open, as
  cancelled, while something asked between turns (an agent asking to sign
  in to an MCP server as a session opens) waits for the user. Codex's
  "ChatGPT (device code)" login, which asks outside any session, used to
  fail every time; its page to open now shows on the agent's card in
  Settings, where the login was started. (#81)
- **A command's name stays whole in the `/` menu.** A command with a long
  description, the way agents advertise skills, squeezed its own name onto
  several lines, a letter per line in a narrow sidebar. Each row is now one
  line, the description cut short, and the selected row shows it in full
  under the name. The menu also stays inside the narrowest sidebar, where it
  used to slide the view sideways as it opened. (#89)
- **An agent's edit request shows the change, and Settings says when one
  is answered for you.** An agent that asks before editing (Hermes Agent
  does) showed its raw request, and its diff was a click on a small count;
  the diff tab then stayed open after the answer. Its card now shows the
  change the way a write card does, with **Open diff** beside the answers,
  and the tab closes once the request is answered, on either card. A write
  card used to preview the first 40 lines of the file, so an edit further
  down showed nothing of itself; a card now shows a small change whole,
  with three lines of context, and a larger one only as its counts. Under
  "workspace only", an agent mode that asks before editing (Claude's
  Default) edits the workspace without a card, as its accept-edits mode
  would: the scope answers the ask for you. The File writes note now says
  so, and that "always ask" leaves each agent's mode to decide when you are
  asked. (#90, #84)
- **Connecting an agent no longer opens patchbay's own script in the
  editor.** Patchbay's editor server and its MCP bridge run on the editor's
  own binary, which runs them as Node only when told to — and that word
  reached them only when the agent passed its whole environment along. An
  agent that hands its servers a filtered one (Hermes Agent does) launched
  the editor instead, which opened `mcp-server.js` as a tab and kept taking
  focus as the agent retried. Both now carry it themselves. (#94)
- **Log in runs the agent you connected.** An agent that offers ACP's
  terminal login also sends an older-style login command beside it, for
  editors that don't support the new one — and Patchbay ran that one. For
  OpenCode 2.x it names a bare `opencode`, so the login ran whatever
  `opencode` your PATH held, or failed with nothing there. Patchbay now runs
  the agent's own launch with the login's arguments. An older-style login
  that is an agent's only one also gets the keys you set for the agent. (#93)

## 0.84.2 — 2026-10-07

One store per kind of state (#69) and one reader per kind of agent message (#80),
three security fixes, no more clocks cutting downloads, starts or stops (#85, #86),
and the bugs the refactors surfaced.

- **Security:** patchbay's local socket now answers only the processes an
  agent was started with for a session. Before, any program running as the
  same user could ask it for a connected MCP server's credential, read the
  open editors (unsaved edits included) or show a form in a chat; session
  tokens are now random, and a bridge gets a credential only while its
  server is still given, switched on and routed to that agent. (#72)
- **Security:** a terminal now answers only the session that started it;
  before, any agent could read, wait on, kill or release another session's
  command by guessing its counter id. A request naming a session patchbay
  doesn't hold is refused or answered at once. (#76)
- **Security: a permission card shows what it approves.** An agent's
  request now shows the call it asks about — its files with each diff one
  click away, what it produced, and the input it will run with — where the
  card used to show only a title. An edit is judged by its diff's own path
  as well as the files it names, an edit a rule allows still shows its
  card (settled), a notification answers a request only when its line shows
  everything the card does (otherwise it opens the card), a request the
  agent takes back can no longer be answered, and the write card's diff is taken against the open
  editor, unsaved edits included. (#80)
- **What the agent says is shown as it says it.** One reader per kind of
  agent message replaces the places that each read the wire their own way
  (#80): a running tool call no longer reads finished when an update says
  nothing of its status, the session's cost stays when a reading leaves it
  out, and a kind patchbay has no view for yet appears as a line naming it,
  its content a click away — never dropped. A reply missing its knobs no
  longer wipes them (or saves the empty set over the agent's defaults), a
  reopened session keeps the knobs its history set, a session listed
  without a title takes its first prompt's, a page of the session list that
  can't be followed no longer prunes the sessions it didn't reach, and a
  capability is declared only in its own shape. A failed turn says why
  under its turn line, and a failed log-in, log-out, knob change, fork or
  delete says why in a warning — with the reason agents put in an error's
  data, which used to reach no one. A command the agent runs itself shows
  its output as it arrives — Codex's commands showed none — and a terminal
  patchbay knows nothing of no longer reads "not started"; a killed command
  shows its signal, a command that never started says why, and an
  agent's question patchbay can't present is answered "cancel", not a
  "decline" no user gave. Model options with the same name are told apart
  by their descriptions, and what agents send beside their content now
  shows: a tool's own name, a plan entry's priority, a link's title,
  thinking and cache-write tokens, a form's own title. What the agent
  addresses to the model alone shows collapsed, "meant for the model",
  instead of reading as its word to you. Each case patchbay
  can't show is said once in the Output channel.
- **Sessions offer what the agent offers.** The menu shows **Delete…**
  (asks first; a refusal keeps the session and says why) and **Close**
  wherever the agent declares them. Close no longer deletes the session from
  the agent's history: it stops the session's work and takes it off the list
  until the history is read again, keeping everything patchbay saved for
  it. (#77)
- **Files given to a session live with it,** in patchbay's storage instead
  of the system temp folder, which a reboot could empty while a chip or the
  agent's link still pointed at the file. They leave with the session, and
  files staged before move in on the first start. (#78)
- **Agents get ids of their own.** Two custom agents with the same
  executable no longer overwrite each other, a registry agent can be added
  more than once ("npx 2"), and Connect agent… lists your saved agents
  first (#51). An MCP server can likewise be connected more than once, and
  a second server of one name takes a number (#58). Sessions carry
  patchbay's own id too, so two agents numbering sessions alike no longer
  collide, and a never-prompted session created again stays the same one.
- **One process per agent per window**, shared by its sessions as ACP
  intends; the auto/shared/isolated setting is gone. (#62)
- **Work takes turns.** Upgrade, Restart and Log in on an agent,
  and opens, reloads, messages and knob changes on a session, wait for each
  other instead of racing; a session's work also waits for its agent's
  (#69). A
  chat started while its agent is still connecting waits for it (#53); a
  second Upgrade is the same upgrade, one question and one restart (#68);
  MCP server work takes turns too, and several requests at a sign-in's
  expiry refresh it once.
- **Stop, Upgrade, Remove and Log out ask one question**, the same from
  every button, and only when conversations would be cut off. Stop and
  Remove end whatever the agent is doing, starts and downloads included;
  stopping disconnects its conversations at once, and they reopen later
  with their knobs, roots and held prompts. Stop on a message works from
  the moment it is sent.
- **A held prompt sends the attachments staged with it.** Before, a prompt
  sent while a turn ran took no chips, and whichever prompt fired next took
  everything staged at that moment, so a screenshot could go out with the
  wrong message. The held row shows its attachments, and taking it back
  returns them to the composer. (#83)
- **An agent installed over a slow connection now connects.** Patchbay used
  to stop a package download after 3 minutes and an agent's start after 15
  seconds. On a slow link that cut the install part-way, and npm then read
  the half-written package as installed, so every connect after failed at
  once (on npm 11, with an ENOENT on its package.json). Downloads and starts
  now take as long as they take, and Stop still ends them. Before each
  launch, a package whose install never finished is removed and installed
  fresh. A failed install shows npm's own words on the agent's card, and
  testing an MCP server started with npx works the same way. (#85)
- **Waits end on what they wait for, not on a clock.** A stopped turn now
  waits for the agent's answer, so its last words and its real stop reason
  stay. It shows as stopping meanwhile, and pressing Stop again ends it at
  once. Before, it was cut after 3 seconds. Deleting or closing the session
  doesn't wait at all. A browser sign-in for an MCP server takes as long as
  you need, where it used to fail after 10 minutes, and Cancel still ends
  it. A login whose terminal is slow to start keeps its result, where after
  15 seconds the result used to be dropped. A login command containing
  `${…}`, which VS Code's task runner would rewrite, is refused before it
  runs, saying why. A chat opened for typing gets the cursor however late
  its view takes focus. (#86)
- **Fork a session** from its ⋯ menu where the agent offers it: a new
  session carrying the original's history opens, and the original stays as
  it is. The fork's title row names its original and opens it.
- **The capability check no longer forks or deletes its throwaway
  session.** A never-prompted session can't fairly prove either (Claude's
  refused both), so a failed fork marked Claude's fork with a false warning
  and stopped the check before its close. Fork, delete and close are now
  proven by real use; the check only opens and closes its session. The
  Settings card's Verify button and the Add form's "Verify after add" are
  gone: every connect already runs the check. (#82)
- **Upgrade and Add read the registry first,** so they no longer install
  a version the registry has moved past (the saved copy stands in only when
  the registry can't be reached); an agent the registry no longer
  lists keeps running. (#75)
- **Nothing is dropped quietly anymore:** context attached while the agent
  is stopped waits for the next message; a message to a session that can't
  reopen waits with the held prompts; a reload cancels the agent's pending
  questions, as ACP requires; an unreadable settings file stops patchbay
  with its name instead of being overwritten; a failed MCP sign-in names
  the server and the reason.
- **Two windows no longer erase each other's saves:** every save starts
  from what the file holds at that moment. (#71)
- **Opening a chat puts the cursor in the composer**, from New Session,
  Connect agent…, adding a selection, revealing a session or the status
  bar item; a view you aren't in never takes focus. (#55)
- **Every overlay behaves the same way.** The drawers, a diagram's download
  menu and fullscreen view, and the token gauge's tooltip now close on
  Escape, keep the keyboard inside while open and give focus back when they
  close; a drawer's rows are picked from the keyboard. An open menu,
  popover or dialog now also closes when you click an expand chevron or a
  tool card's file link or ± elsewhere in the chat. The composer's `/` and
  `@` menus no longer run past the edge of a short view. (#79)
- **Nothing hides off a narrow panel:** every menu, popover, list and
  tooltip fits the space it opens into, Settings rows wrap, and long model
  names shorten. (#67)
- Smaller fixes: a renamed agent shows its new name at once; switching off
  auto-connect for the old default agent stays off; a stopped reply no
  longer marks its content suspect; removing an agent takes it off every
  MCP server's routing; Settings says "MCP server" instead of
  "integration"; the decision audit names sessions by the agent's own id;
  the capability matrix's chip reads `handshake <time>` instead of claiming
  used marks reset on every reconnect.
- New logo, with a 256px Marketplace icon and a VS Code-style activity-bar
  icon.
- Dependencies: dompurify 3.4.16 (a sanitizer bypass in a mode patchbay
  never uses) and KaTeX 0.19.0, one copy for chat math and diagrams (a
  prototype-pollution gadget; patchbay pollutes no prototype).

## 0.84.1 — 2026-09-29

Two security fixes and two bug fixes.

- **Security:** a write the agent sent to a path that only looked like it was
  inside the workspace no longer skips the prompt. The scope compared path
  text, so `/ws/../etc/x` and a symlink in the workspace that points outside
  it were auto-accepted, and an agent's own edit request was judged by its
  first file alone. Writes are now judged by where they actually land, and
  an edit request by every file it names. "Workspace" now also covers every
  folder of a multi-root workspace and the roots added to the session, which
  used to ask. (#56)
- **Security:** downloads are now checked against their published SHA-256
  before anything is installed or run. An agent downloaded from the ACP
  registry is checked against the digest its registry entry publishes (10
  of the registry's 19 binary agents publish one today), and the Node.js or
  uv that patchbay downloads when the system has none is checked against
  the digest its publisher lists. A download that doesn't match is retried
  once, then the connect fails naming both digests. The download prompt
  now says whether the download will be checked, and when it can't be,
  why: nothing published, or the registry couldn't be reached. It used to
  say the registry publishes no checksum at all. (#54)
- The agent registry is now read when it matters — at startup, a new
  session, opening Settings, and right before a download — instead of on a
  12-hour timer, and costs almost nothing when unchanged. A registry read
  that fails is logged with its reason instead of silently leaving an
  outdated list in place; a failed OAuth discovery request now fails the
  connect with its reason instead of quietly trying a fallback server. (#54)
- A command's approval card now shows everything that will run: the
  directory and each environment variable the agent sets, and arguments
  keep their boundaries (`rm "a b"` no longer reads as `rm a b`). A value
  patchbay handed the agent, like an integration token, shows masked.
  Settings › Permissions now says what an allow rule trusts: the command
  itself, under whatever directory and environment the agent runs it with.
  A command rule is matched against the line as the card now shows it, so
  a rule written as plain text for an argument that contains a space
  (`rm -rf /my dir`) now asks instead of matching; rules using `*` are
  unaffected. (#57)
- A command the agent runs without naming a directory now runs in the
  session's directory — the one the agent was told it works in — instead
  of the editor's own process directory. A relative directory, which the
  protocol rules out, is refused. (#64)

## 0.84.0 — 2026-09-26

13 enhancements, 17 fixes, one removal, plus a documentation refresh and
dependency security updates.

- **Agents ask, and you see it** — questions arrive as forms in the chat, and
  a session waiting on you is flagged wherever you are looking.
- **Tool calls read as the agent meant them** — the tool's own output, files
  that open at the line named, and edit counts that match the change.
- **Roots that stick** — saved folders for every new session, every folder of
  a multi-root workspace, and roots handed to MCP servers too.
- **Agent updates find you** — a notice with Upgrade one click away, and an
  upgrade that asks before cutting off a running conversation.
- **Composer and catalog** — per-item stats, held prompts you can copy or take
  back, and a searchable MCP catalog with a request form.

### Changes

- Edited-line counts now match the change the agent made. They ran far
  higher before — two one-line edits could read `+41 −1` — because some
  agents (Claude among them) report only the changed part of a file and
  patchbay took that part for the whole file, and because a file's final
  newline counted as one more, empty line. Each edit's card now shows its
  own `+a −d` next to the file link; click it to open that edit in VS
  Code's diff editor, and a card that edited several files lists each with
  its own count. An edit that fails no longer shows a count for a change it
  never made, and the write card you accept or reject counts lines the same
  way. The files chip above the composer lists the files the agent edited
  and opens them, but no longer counts lines: once an agent writes a file
  itself, nothing can tell reliably what it looked like before the session.
  Its icon is a little smaller, too. Counting is also fast on big files: a
  one-line edit to a 10,000-line file used to stall patchbay for about two
  seconds. (#48)
- The composer's stats are no longer all-or-nothing. Preferences › Composer
  stats now has a switch for each read-out — prompts, tool calls, the
  context-window gauge, the plan-usage gauge — so you keep the ones you want.
  The edited-files chip moved up beside the plan chip, above the composer, and
  no switch hides it any more: it was the only way into the files panel, and
  turning off read-outs used to take it away too. Its panel now grows up from
  that strip like the plan's, and opening one closes the other. If you had the
  stats hidden, all four stay hidden after the update. (#42)
- A newer agent version now reaches you without a visit to Settings. When
  patchbay learns of one, a notification says so with Upgrade one click
  away — for several agents at once, one notification lets you pick which
  to upgrade. While a session with that agent is open, an amber chip with
  the new version sits on the agent's name above the chat; click it to
  upgrade. The agent's Settings card shows the same chip where the "update
  available" badge and a separate, easy-to-miss Upgrade button used to be.
  Nothing upgrades on its own, and each upgrade still asks first when it
  would disconnect open conversations. (#37)
- A session waiting on you now says so wherever you are looking. A question
  from an agent used to wait silently until you happened to open the
  Agent View, and a session waiting in the background looked like any
  other in the list. Now every kind of ask — a permission, a file write, a
  command, a question — raises a notification when its session isn't on
  screen (a question's notification opens the session), the Agent View's
  icon shows how many sessions are waiting, and the header shows the other
  sessions that are waiting on you, finished while you weren't looking, or
  running — click it for the list and pick one to open. In the sessions
  list, a waiting session carries an amber dot. A session that finishes
  while the view is hidden now keeps its blue "unseen" dot until you
  actually see it, and one you watched finish in its own window no longer
  gets one. A permission or question still open when its agent stops or
  crashes is now closed as cancelled, instead of waiting forever on a
  process that can no longer take the answer. (#38)
- Upgrading an agent now asks first when it would interrupt your work.
  Upgrade restarts the agent, and it used to do so right away, cutting off
  every conversation on that agent — a running turn included. It now says
  how many conversations the restart disconnects and how many are mid-turn,
  and does nothing unless you confirm. An agent with no conversation yet
  upgrades straight away, as before. (#47)
- Everything in the chat that expands — a thought, a turn's summary line,
  an embedded file, an injected message, a tool call and a run of them —
  now opens the same way and can be reached with the keyboard; the turn
  line shows its arrow too, so it no longer hides that it opens. A linked
  file (an `@file` in your message, a link in a thought or a tool's output)
  now opens in the editor when clicked; it used to do nothing. Content the
  chat can't show says so plainly: audio reads "audio · not playable here".
- An agent's images and embedded files now show in the chat. Anything but
  text in an agent's message or thought used to appear as a line like
  "[image content — not rendered]", even though the same content showed
  fine in your own messages. Images now preview, and an embedded file's
  contents show as a labeled snapshot you can expand, the same way they do
  everywhere else in the chat. Audio still shows as a labeled line: nothing
  in patchbay plays it yet. (#45)
- A tool call now shows what the tool produced, the way the agent meant it
  to be read. Expanded, a call used to show two boxes of raw data — the
  arguments as JSON and the tool's unformatted result — while the output
  the agent had prepared for you (a command's console output, a summary,
  an image, an embedded file) was thrown away. That content now renders in
  the call's details, formatted like the agent's messages, and the raw
  data sits behind a "raw" toggle for when you need to see exactly what
  ran. A command that runs in a VS Code terminal now shows inside its tool
  call, output streaming live, instead of as a separate block further down.
  The show-details arrow is now a real button, so the keyboard reaches
  it. (#44)
- A file an agent's tool call reports can now be opened from the chat, at
  the line the agent named. The file's name sits in the call's header —
  click it and the file opens with the cursor on that line, whether or not
  the call carried a diff; "+2" says the call touched two more files.
  Expanded, a call lists one row per file: its name, every line the agent
  pointed at, its folder relative to the workspace, and the lines the
  call's diff changed in it, when there is one. A line past the end of the
  file opens at the last line, an image opens in its preview, and a folder
  the agent reported shows in the Explorer. Before, the line was dropped on arrival and the card had no way
  to open the file at all. The files panel's folder labels also stop
  misreading a folder whose name merely starts like a workspace root's. (#41)
- A file change you reject is now reported to the agent as rejected. Before,
  the agent was told the write succeeded, carried on as if the file had
  changed, and its picture of your workspace no longer matched the disk. A
  rejected command gets the same honest reply instead of a generic internal
  error, and a stopped turn with a card still open is reported as cancelled
  rather than rejected. Reading a file that doesn't exist now tells the
  agent "not found" for that path, so it no longer mistakes a missing file
  for patchbay breaking; asking about a terminal it was never given is
  answered as the agent's mistake, not as patchbay failing. (#39)
- Agents can now ask you questions with a form in the chat. ACP's
  elicitation reached the stable protocol, and patchbay declares its form
  mode: the question arrives as a card naming the agent, with one control
  per field (text, number, Yes/No, a choice, or several) and the agent's
  defaults already filled in. Send stays disabled until required fields
  are filled and the form's limits hold; Decline and Cancel reach the
  agent as themselves, so a "no" is not mistaken for a dismissal. Claude
  Code's multiple-choice questions arrive this way. A form with a field
  patchbay cannot show is declined rather than guessed at. The
  `request_user_input` tool that patchbay's MCP server offers every agent
  now uses the same card and rules, including defaults, and tells the
  agent whether you declined or cancelled.
  Agents can also send you to a page — Claude Code uses this to sign in to
  an MCP server, and Codex passes on an MCP server's own requests. The card shows the full address with its site
  in bold, warns about addresses built to mislead (an encoded look-alike
  name, a user name placed before the site, a bare IP address, an
  unencrypted link), and opens nothing until you click Open; the page then
  opens in your browser, where neither patchbay nor the agent sees what you
  type. Only web addresses ever open. While the agent waits, Open again
  brings the page back if you closed it, and the card marks it completed
  when the agent reports it done — also when the sign-in finished another
  way before you answered. A question the agent takes back now reads as
  withdrawn instead of staying open, forms included. Questions asked
  outside any session (during connect or login) are declined for now: no
  agent asks them yet. (#36)
- A login method patchbay cannot run is now shown without a button instead
  of being offered as if the agent handled it. Auth method types reached
  the stable protocol, so the type an agent declares is read directly: a
  terminal method runs in a terminal as before, an agent-handled one asks
  the agent, and anything else — a type from outside the spec, or a
  terminal whose details didn't parse — is listed and left alone, never
  answered with a call the spec reserves for agent-handled logins.
- An agent that writes something other than protocol messages to its
  protocol channel (a banner, a debug print) is now named once in the
  Patchbay log, without the content, pointing at the wire log for the full
  case. The session is not interrupted.
- Folders you always work with can be saved once, for this workspace or for
  every workspace, and every new session starts with them. Before, each
  extra directory (a backend repo beside a frontend, a framework's source
  checkout) cost a click in every new chat. Settings › Saved roots manages
  both lists; the roots chip saves an added root in one click and links
  there. Saved roots ride the new session's first request, so an agent that
  cannot take roots later still gets them; the session's MCP servers get
  them too, and now hear a new session's list once it exists instead of
  finding none. A session owns its list once started: saving changes new
  sessions only. A saved path is stored absolute and must be a folder; a
  root whose folder is gone is skipped at every session start or reopen,
  with a notice in the chat, and a saved one is marked in Settings until
  you restore or remove it. (#32)
- A session's roots now reach its MCP servers, not only the agent. The
  agent learned them through ACP, and the servers attached to the session
  learned nothing: patchbay's own editor-state server served without
  knowing the session's scope, and a remote integration behind the bridge
  was never told. The local server now offers the list as a `get_roots`
  tool, and the bridge declares MCP's client-side `roots` capability on the
  agent's behalf, answers `roots/list` with the session's folders, and
  sends `list_changed` the moment the list moves. Since a root always
  reaches the servers, adding one is no longer refused where the agent
  could not take it; the chip names, per root, who holds it — the servers
  always, the agent now, at its next open (with a "Reopen now"), or never.
  Servers the agent connects to itself are the agent's own MCP client's
  affair. (#34)
- A session's roots set by another client are no longer overwritten by
  patchbay's own list at the next open. An agent that lists its sessions
  may report each one's complete root list, and patchbay never read it: the
  persisted user-added list was the only truth even where the agent could
  contradict it. A reported list now replaces the persisted one for any
  session not open in this window (workspace folders subtracted, never
  merged, per spec); an omitted field changes nothing, since the report is
  optional and the agents that declare the field send none today. (#33)
- A prompt that was already running when an agent's auth lock was raised
  can no longer clear that lock by finishing. A completed prompt is the
  wire fact that proves credentials, but it proves them as of the moment
  the call left, and the authority table judged only what the evidence
  was, never when it was earned — so a long turn started before a sibling
  session hit `auth_required`, or before a logout, unlocked the composer on
  completion and the next prompt hit the wall again. Every success now
  carries when its call started and bears only on a lock older than that.
  The special case that suspended clears during a logout is gone, covered
  by the rule. (#35)
- The feature inventory (docs/features.md) is re-read against the code and
  says what the product does today, at the altitude of a promise rather than
  a mechanism. (#31)
- After a crash or process death, "new session" no longer mints a blank
  sibling next to a dead never-prompted one. The newness fact lived on the
  live attachment, which the drop discards while keeping the row, so the row
  was still there but no longer counted as new — and even found, it could
  not be used: the agent holds nothing for a zero-turn session, so load and
  resume have nothing to open. Newness (and whether a title has been set)
  now live on the session row, and the attach ladder gains a zero-turn rung:
  a never-prompted session is minted again from its row on its next use —
  new-session focus, a drawer click, or a prompt typed into it — carrying
  the draft, chips, held words, title, and knob choices, with the dead id
  retired. One row, one session, by every door. (#30)
- Per-session continuity rows (knobs, roots, held prompts, chips, draft) no
  longer accumulate for sessions nothing can bring back. A row's only reader
  is the agent's own `session/list` naming the session again after a reload,
  followed by `session/load` or `session/resume` to open it; rows were
  written for every agent regardless, and reclaimed only through an in-memory
  index that a reload empties — so an agent without `session/list` left a
  row per session forever, and even a list-capable agent leaked the rows of
  sessions deleted while no window was open. Now one predicate gates the
  writer: no row unless the agent declares the list and a rung. Each row
  records its workspace, and every complete list walk reconciles that
  workspace's rows against what the agent reported; an agent whose handshake
  cannot bring sessions back drops all its rows at connect, and agent removal
  drops them by agent rather than by index. Rows from earlier builds carry no
  workspace: the first walk that names one stamps it, one that does not
  drops it. The Sessions drawer now names each agent that declared no
  `session/list`, so a missing history is explained where it is felt. (#29)
- In a multi-root workspace every folder now reaches the agent. The first
  folder was the session's working directory and the rest went nowhere,
  while the roots chip counted them all. Folders beyond the first ride as
  ACP additional directories — on session open, on every roots change, and
  when a folder is added or removed while sessions are live — composed once
  from the same facts the chip shows. Roots now follow the protocol's own
  rules: the field is sent only to agents that advertise it (the spec's
  MUST — it used to go to every agent), a change after the first turn
  re-applies through `session/resume` only (a full `session/load` replay is
  too high a price for a root), and where neither applies the chip says so
  instead of counting a root that never landed. A root added during a live
  turn now lands before the next
  held prompt fires. The capability matrix's `roots.listChanged` row is
  gone: an MCP-side placeholder ACP superseded before it was ever built. (#28)
- A write proposal's diff card no longer ends silently at forty lines. The
  body is a bounded preview that now says how many lines it is not showing,
  and while the proposal is open the card offers "Open diff": the full change
  in VS Code's own diff editor, the file as it is against what the agent
  wants to write. Accept and Reject stay on the card; the texts are held
  only until the decision lands. (#27)
- Removed: the Settings section "Rules · skills · commands" and the capability
  matrix's "locations mapped" row. It listed files the user already manages in
  each agent's own native locations, which is a mirror, not a capability. The
  feature as intended is delivery — author once, patchbay supplies each agent
  in its own standard — and ACP carries no channel for it yet; it returns when
  one exists (roadmap). Skills never appeared in the old list because the
  resolver kept only files and a skill is a directory; removal supersedes the
  fix. (#26)
- Attaching a file with the picker no longer corrupts anything that is not
  UTF-8 text. A picked file used to be decoded as text into a chip, so an
  image, a PDF, or an archive reached the agent as mojibake with no error.
  The picker now takes the same decision paste and drop take — one shared
  admission table for both runtimes — and a picked file rides in the form
  it is: a wire-set image under the cap as an image chip, everything else
  as a link to its real path that the agent reads itself. (#25)
- Stop works mid-turn even when the agent is flagged as needing login. The
  flag is per agent and a turn is per session, so a second chat hitting
  `auth_required` used to disable the Stop button of a turn still streaming
  in the first — "Stop" showed, looked live, and did nothing. The button now
  gates each of its roles on its own precondition: Send on a healthy agent,
  Stop on a turn in flight. (#24)
- Adding a binary-distributed agent (OpenCode, Kimi CLI, Cursor, …) shows its
  card at once, with the archive download as a phase on it — the same way an
  npx agent shows its package download. The download used to run before the
  card existed, so two binary adds looked queued and a second install prompt
  replaced the first; the prompt is now the one modal every launch download
  passes, asked once per version. (#22)
- Curated MCP servers can be requested: a "Curated MCP server request" issue
  form asks for the facts an entry needs and the vendor page they come from;
  CONTRIBUTING says how an entry is written and lands. The catalog file is
  now `data/mcp-catalog.json` (it holds MCP servers, and "registry" already
  means the ACP agent registry), and the architecture doc no longer restates
  its entries — the data file is the record. (#18)
- The curated MCP catalog can be narrowed: a search box over name and
  description, and the key / OAuth / local chips double as filter toggles
  (all selected mechanisms must be offered). Every entry gained a one-line
  description, shown on its row — search only hits what the row shows, so
  a match never looks like a false positive. The full list stays the
  default — the catalog is data meant to grow, and a fifty-row list needs
  a way in. (#16)
- Held prompts (sent mid-turn) can be copied and, for the last one in the
  queue, taken back into the composer for editing — exactly as typed,
  mentions included; the other rows are edited by copy, ×, paste. The rows
  moved out of the composer into their own band above it: they are messages
  already written, not part of the one being written. Take-back needs an
  empty composer — merging two messages is your call, not the tool's — and
  the button says so instead of hiding. (#15)
- Session order and the Settings tile now read one activity stamp. The
  drawer's "latest first" stayed frozen in a second VS Code window until
  its agent reconnected — opening the drawer (and the palette's "Switch to
  session…") now re-reads every running agent's own `session/list`, so
  another window's activity is on the rows when you look. The Settings tile
  is now "active today" (sessions whose last activity is today) instead of
  a creation count that meant two different things for wire-listed and
  locally created rows, and that showed 0 after a reload until a session
  was created. Root cause: `updatedAt` was written in two places with two
  rules; it now has one home, the Agent View's canonical row — and so does
  the title, which had the same second copy. The session-manager keeps a
  routing index (session → agent, knob seed), nothing the view shows. (#14)
- "Open in new window" on a session that isn't loaded now loads it: the
  pinned window ran connect-on-demand but never the attach ladder, and an
  agent coming up re-hydrated only the sidebar's active session — a pinned
  one stayed blank until Reload. The palette's "Switch to session…" had the
  mirror gap (ladder, no connect). Opening a session is now one ceremony
  for every entrance: pointer unless pinned, ladder, connect-on-demand; an
  agent coming up hydrates everything on view. (#13)
- Knob seeding converges instead of setting once: an entry a later set reset
  (an agent that resets `effort` when the model changes) is re-asked until
  the surface reads the seed back, and an entry the agent already holds
  costs no wire call. A rejected entry is never nagged — re-asked only when
  a different entry fired after it. Seeds from agent defaults, the
  composer's per-agent combination, and the Settings defaults editor all
  ride the one loop.
- Dependency advisories on code that ships: mermaid 11.16.0 → 11.17.2 (XY
  and radar diagram DoS, `%%{init}%%` prototype pollution, CSS injection),
  dompurify 3.4.11 → 3.4.15 (two sanitizer bypasses — both already blocked
  here by mermaid's strict default and the webview CSP), fast-uri 3.1.3 →
  3.1.8 (six host-confusion advisories in the MCP SDK's schema validator —
  inert in this usage, it resolves `$ref`s and never makes a request). The
  rest of the Dependabot list lives in build and test tooling that never
  reaches the VSIX. (#9)

## 0.82.9 — 2026-09-19

- *Copy config* on an MCP server card now copies a `{"mcpServers": {name:
  entry}}` document — the well-known shape patchbay's own *Import JSON* and
  other clients read. It used to copy patchbay's internal store record,
  which nothing could import back. Curated servers copy as their resolved
  endpoint and auth shape. (#11)
- Env values are readable again where you edit them. The agent form and the
  MCP server *Edit JSON* used to show existing variables as bare `KEY=` /
  `"KEY": ""`, with a blank meaning "keep whatever is stored" — the only
  way to check a value was to remove the entry and add it back. Both forms
  now show what is stored and save what is in the box, and *Copy config*
  carries the values too, so a copy actually reproduces the server. The
  rule: what you typed you can read — env values and a header API key;
  an OAuth token, minted by a login flow, still never shows or copies.
  Storage is unchanged: values live in VS Code SecretStorage and reach only
  the Settings page while it is open. (#12)
- *Current file* and *Selection* in the composer now mean the file you were
  last in, not whichever tab happens to be active. They used to come up empty
  whenever the active tab wasn't a text editor — a detached Patchbay panel,
  Settings, a preview, an image — and the live selection chip vanished the
  moment you clicked into a detached panel to use it. The `get_current_file`
  and `get_selection` tools agents call follow the same rule. When there
  genuinely is nothing — no file open, no selection in a visible editor —
  the adder now says so instead of doing nothing. (#7)
- Drag-and-drop into the composer, stated as it is: a file dropped from the
  OS attaches only while **Shift** is held — without Shift, VS Code takes
  the drop for itself and either opens the file as an editor or does
  nothing. Editor tabs and Explorer entries cannot be dropped onto the
  composer at all; VS Code blocks every webview for the length of an
  in-window drag. Use `@` for open editors and workspace files, paste or
  the picker for anything else. The code path that expected tab and
  Explorer drops never received one and is removed. (#10)
- Typing during *New chat* no longer lands in the previous session. The
  composer used to stay on the session that was open before the click, so
  whatever you typed while "Connecting…" was up vanished when the new
  session appeared and turned up later as the old session's draft. While a
  chat starts, the previous session's row is gone and the box is locked
  with "Starting <agent>…" until the new session is ready. (#6)
- Custom stdio MCP servers are now probed in the workspace directory — the
  same one agents are launched in and their servers inherit — so a server
  that reads project-local config (a `.env`, a local settings file) passes
  or fails the probe exactly as it will in a real session; previously the
  probe ran in the editor's own directory and failed servers that then worked
  fine. A failed probe now names the directory it ran in. (#3)
- Long unbreakable text — URLs, absolute paths, connection strings — now
  wraps inside the panel everywhere instead of being cut off at the edge:
  agent and user messages, dialogs (the download-confirm URL), popovers, and
  settings boxes. A context chip with a long path truncates with an ellipsis
  and keeps its × reachable at any panel width. (#2)
- Agent defaults in Settings now show every knob the agent offers *for the
  defaults you've chosen*, not just the ones it offers out of the box: pick a
  model and its own thinking/effort levels appear as a default you can set,
  because the card reads the surface back from the agent after each change
  (a throwaway session, no LLM turn, ended when the card collapses). New
  sessions then apply the saved combination in dependency order, so a
  default that only exists once another is set still lands. (#1)
- *Log in* on Windows now works under PowerShell and cmd. The login used to
  be pasted into a terminal as a POSIX-quoted command line, which PowerShell
  rejects before running anything; it now runs as a VS Code task that
  receives the executable and its arguments as-is, so no shell quoting
  exists to get wrong on any platform. The login opens in the task panel,
  stays open after it finishes, and takes pasted input as before. (#4)
- A Claude session whose sign-in expired mid-use now locks the agent card
  and offers *Log in*, instead of failing every prompt with an internal
  error while the card still reads as signed in. claude-agent-acp reports
  that case with a different error code than the protocol's auth signal;
  patchbay now reads its structured error data as the same fact. (#5)

## 0.82.8 — 2026-07-22

- Agents offering the ACP draft's typed terminal login (`type: "terminal"`)
  now get a working Log in button — patchbay runs the agent's own command in
  a visible terminal and verifies the result; previously these showed as
  declared but couldn't run.
- Reworked state handling around a single source of truth so the UI always
  reflects what actually happened. Fixes: logged-out agents showing as logged
  in after a reconnect, reload, or Verify (Claude's logout used to vanish); a
  prompt to a logged-out agent fabricating a phantom message and error turn
  (it now holds as a queue row and sends after login); knob selections
  resetting to agent defaults after a reload; and assorted ghosts — chips and
  queued prompts after a crash, an overwritten session title, a reset
  plan-usage gauge, a resurrected upgrade badge.
- Anything prepared but not sent now survives a window reload, per session:
  context folders, pasted images and files, queued prompts, and your
  in-progress message (the prompt box is per-session now — switching chats
  keeps drafts apart). Queued prompts survive an agent crash too, holding as
  visible rows until you reconnect; only Stop or removing a row discards them.
- The edited-files panel is sharper and its numbers now agree with the diffs
  they open: the per-file diff no longer marks the whole file new when an
  agent's edit omitted the original (the real file is the comparison base,
  and tool-call cards recover the same pre-image), CRLF/LF differences no
  longer count every line as changed, opening the panel re-reads the live
  files so outside edits show, and the header totals the session's +/− lines.

## 0.82.7 — 2026-07-20

- Session identity is now honored end to end: a session id recycled by the
  agent (after patchbay's connect-time probe, or by a second agent minting
  the same string) can no longer capture another session's traffic — which
  used to silently auto-deny every permission request (~2ms, no dialog),
  swallow all live rendering until a reload, or land a late MCP
  `request_user_input` form in the wrong transcript.
- Removing an agent now also purges its recorded knob combination and auth
  recipe, so a future re-add under the same id starts clean instead of
  inheriting the old agent's settings.
- UI polish: agent and MCP server cards reorder by drag-drop (order persists),
  boolean composer knobs show their name with a toggle, and session reload
  shows the same loading page as opening a session instead of holding the
  stale transcript.
- **Recovers the data 0.82.6 appeared to lose.** 0.82.6 changed the
  publisher casing (`solutionsunity` → `SolutionsUnity`), and VS Code
  namespaces an extension's stored state by the cased id — so on upgrade,
  every agent, MCP server, and preference looked gone. Nothing was deleted:
  the data sat unreachable under the old id. 0.82.7 reads it back directly
  from VS Code's storage db on first start (once, never clobbering anything
  re-added since). Credentials live in the OS keychain under the old id and
  can't be carried over — API keys and OAuth logins must be re-entered.
  The machine store also no longer writes an empty state file when a
  migration finds nothing, so an unreadable source can never again latch
  into permanent-looking loss.

## 0.82.6 — 2026-07-19

- Malformed agent data can no longer break patchbay: every agent response and
  notification is now validated at one boundary and degrades gracefully — a
  bad field drops or defaults with a log entry instead of killing a turn's
  rendering, blanking the session drawer, erasing session history, or failing
  a connect. A render error in the view itself now shows an inline fallback
  with retry instead of a permanently blank pane.
- Your prompts now render richly, and identically after a session reload:
  `@file` mentions as inline tokens, pasted images with an inline preview,
  attached files and context as labeled chips (context expands to its
  snapshot) — replacing the raw markdown, "[image content — not rendered]"
  placeholders, and vanished attachments that reloads used to show.
- A cancelled turn now replays with the same "cancelled" line a live cancel
  shows, instead of a raw `[Request interrupted by user]` bubble.
- Permission request cards no longer clip: long button rows and long
  command/path subjects wrap instead of sliding out of reach.
- Error and status messages no longer show a stray "§" where a plain
  arrow separator belongs.
- Opening a session whose history is still replaying shows a "Loading
  session history…" page instead of a blank pane.
- Agent configs, MCP server configs, preferences, and the rest of patchbay's
  machine-scoped data moved out of VS Code's shared state database (which an
  unclean shutdown can wipe — and did, taking every agent config with it)
  into a JSON file patchbay owns, written atomically. Existing data migrates
  over automatically on first load.
- npx/uvx agents no longer require Node.js or uv on the machine: when the
  system runtime is missing or below the version floor, patchbay downloads a
  pinned one into its own storage (first download always asks, never silent)
  and equips just that agent's spawn with it — the system itself is never
  modified.
- Windows: agent commands now resolve to their real executables through
  PATH and PATHEXT before spawning. Bare commands that are npm shims
  (`gemini`, `codex`) work instead of failing with ENOENT, a missing
  command fails the connect with "not found on PATH" instead of a cryptic
  error, and the workspace folder can never shadow a launcher — a
  repo-planted `npx.cmd` no longer runs on connect.

## 0.82.5 — 2026-07-14

- Attachments got one shared entry point with clear rules: paste and drag-drop
  both accept images and files, with a size cap you can set in Preferences
  (default 10MB) — anything refused says so in a warning toast, never silently.
- Fixed image attachments failing the whole turn on some agents (Auggie
  rejected formats outside png/jpeg/gif/webp with an opaque 400): exotic image
  formats are now converted to PNG on entry, and ones that can't be converted
  (e.g. SVG) attach as files instead.
- Drag-and-drop into the composer: files from the VS Code explorer or editor
  tabs attach in place — images as images, everything else as a file link the
  agent reads itself.
- Auggie's code-snippet markup now renders as a proper captioned code block
  (file path + excerpt badge) instead of raw tags in the chat.
- Login and logout are now honest end-to-end: terminal logins report their
  real exit code and restart the agent when fresh credentials need it, and
  logging out immediately marks the agent as needing login again (it no longer
  "verified away" the logged-out state).
- Refactored the agent card's buttons (Log in, Log out, Verify, Stop, Connect,
  Upgrade, Edit, Remove) onto one tested control model, fixing the
  logout/verify inconsistencies that came from scattered per-button rules.

## 0.82.4 — 2026-07-13

- Refactored chat's chunk-to-block accumulation into one message-identity gate,
  fixing adjacent agent messages fusing into a single markdown block (e.g. a
  closing code fence gluing to the next heading, breaking mermaid rendering).
- Fixed the composer footer clipping at narrow widths: session read-outs now
  wrap to their own line, so the knobs and the Send button always stay on
  screen.

## 0.82.3 — 2026-07-13

- Refactored core to handle non-ACP Auggie's MCP-server and model-list onto a new
  extendable wire-extension architecture (fixing both along the way), also
  now used for `_meta` processing — e.g. Claude's plan/rate-limit readout.

## 0.82.2 — 2026-07-13

- Fixed the composer's / and @ suggestion menu: it now opens at the line
  you're typing and keeps the keyboard selection in view.

## 0.82.1 — 2026-07-13

- Fixed z-index layering across the sidebar so overlay menus can no longer
  render invisibly behind other UI.
- Fixed several menu/panel open-close bugs: switching the sessions list's
  ⋯ menu straight from one row to another, "Add or manage agents" not
  navigating Settings when it was already open, and overlay panels
  (composer files, plan) not closing on an outside click.

## 0.82.0 — 2026-07-12

First public stable release.
