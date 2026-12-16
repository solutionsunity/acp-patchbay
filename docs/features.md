# acp-patchbay — Feature Inventory

What must be possible, stated as capabilities — not how, not which component. Sits
between [prd.md](prd.md) (why) and [architecture.md](architecture.md) (how). Every
feature here is in the current release; what is deliberately beyond it is in
[roadmap.md](roadmap.md).

---

## 1. Agent View (sidebar)

Agents, sessions, and chat are one surface, not three stacked panels. The user lives
in the chat; the active agent's status and the session list are one gesture away,
never a navigation maze. The layout that blends them is a first-class design
deliverable.

### Agents

- Starting a chat is one intent, one click: "+" with a single configured
  agent goes straight to it — connecting first, inside the chat pane, when it
  isn't running; with several, a picker lists every configured agent with its
  readiness inline. A connection failure surfaces in that same pane with the
  specific reason and a Retry — never a silent bounce to the empty state.
  While the chat waits, the pane says what the agent is doing (connecting,
  upgrading, …); a chat started while the agent is already connecting —
  at window open, from Settings — waits for that connect instead of
  failing.
- An agent that can say whether it is signed in (ACP's `auth/status`) is
  asked when it connects: signed out, its card asks for a sign-in before any
  session is opened, and a sign-in or sign-out made in a terminal shows
  without waiting for something to fail. Its word is weighed, never trusted
  alone — a sign-in a request found expired stays one until a sign-in or a
  prompt proves otherwise. Its card names the accounts it is set up with,
  the ones in use first; patchbay never logs who they belong to *(#195)*.
- An agent can run under more than one account: env profiles on its card —
  each a name and the env values it lays over the agent's own (another
  account's token, say) — picked per window from the person button without
  opening the card. One window can run the agent on one account and another
  window on another; the default adds nothing, so the agent uses its own
  sign-in. Switching restarts the agent in that window, asking first when
  conversations would be cut off; the sessions are the same and reconnect
  under the new account. A sign-in that expired on one profile doesn't lock
  another. Profiles travel in an export like the card's env *(#200)*.
- Adding an agent is one form in Settings › Agents — registry search or any
  command line that speaks ACP — with a command-palette shortcut for the quick
  case; one agent added twice (two profiles, two argument sets) is two agents,
  told apart by name; a binary agent's download is a phase of its connect, shown on its card
  and confirmed by one modal — never a silent fetch-and-run — and never
  installed unless it matches the checksum its vendor publishes, when there
  is one. The view's picker
  and empty state route to Settings.
- A newer version of a registry agent reaches the user without a visit to
  Settings — while its automatic check is on (Preferences › Network, on by
  default): a notification when patchbay learns of it, with Upgrade one click
  away (several at once: pick which), and the agent's version chip — on its
  name above the chat while one of its sessions is the one open, and on its
  Settings card — turns into the upgrade. Nothing upgrades on its
  own, and an upgrade that would interrupt open conversations asks first —
  once: Upgrade again while one runs and it is the same upgrade, shown on
  the chip as `upgrading to x.y.z…`. The new version becomes the agent's only
  once it has started: one that doesn't start leaves the agent on the version
  it had — running again if it was — and says why; Stop cancels an upgrade
  the same way.
- Every agent shows its version on one chip: the registry version it is
  pinned to, or — for a custom command, or one whose command was edited —
  what it reports itself as; both in the tooltip.
- An upgrade can be undone: Back to previous, in the agent card's menu,
  runs exactly the version the last upgrade replaced.
- Editing a registry agent's command stops it following the registry: what
  was typed is what runs, and its upgrades are the user's — the form says so
  before Save. Reset to ACP registry, in the card's menu, links it again to
  the registry's current version, the user's env kept.
- An agent's env is the user's: the registry's values seed it when the agent
  is added, and an upgrade never changes it — it says what the registry now
  sets differently, for the user to take or leave.
- User can see each agent's live status: untested (configured, never
  connected), running, stopped, crashed, reconnecting — every configured
  agent is visible from the first frame, not only once connected.
- A crash is visible the moment it happens, with its reason and the process's
  own stderr inline; recovery is one action (the crash banner's Restart).
  A message the crash cut off mid-answer is never lost or re-sent on its
  own: it waits above the composer, marked cut off, to send again or remove.
  Stop/restart beyond that are Settings troubleshooting controls — the
  process is never the user's chore: it starts when a session needs it and
  stays warm for the next one. Stop and Remove end whatever the agent is
  doing, a launch still downloading included, and nothing asked of it
  meanwhile runs after them. Before anything that ends the agent's
  connection cuts off open conversations, one question says how many, and
  how many turns are still running; Remove always asks first. A conversation its agent's
  stop disconnected reopens where it was — its knobs, roots and held
  prompts intact, and context attached to it meanwhile waits for its next
  message.
- After reconnect, a session continues natively where the agent supports it:
  `session/load` (full replay) or `session/resume` (context back, no history
  from the agent — said so with an inline notice; what this window still
  shows of the conversation stays up, named as patchbay's view). Where it supports neither, the
  session honestly cannot be reopened — patchbay never mints a new session and
  presents it as a continuation.

### Sessions

- User can create a session with any configured agent — connection is the
  flow's job, not a prerequisite the user manages.
- Multiple sessions run concurrently — same agent or different agents, side by side.
- Sessions are cheap to create and never a process-management chore: all of an
  agent's sessions share its one process in the window, as ACP intends.
- A brand-new session knows it is new: clicking "new session" for an agent that
  already has a never-prompted session focuses that one instead of minting a
  sibling — after a crash too: the row is still the new session, and its next
  use brings it back with everything staged on it. The first prompt is what
  ends newness.
- User can switch sessions, and end one the way its agent allows: delete it
  from the agent's history where the agent can delete (asked first), close
  it where the agent can close — each offered exactly where the agent
  declares it, whether or not it lists its sessions. An agent that declares
  neither offers neither — patchbay hides nothing the agent keeps. Switching never closes the session being left, and coming back
  finds it where it was left: scrolled back, the same message at the top
  and the way to the latest showing; at its end, at its end, still
  following. Each view remembers for itself until it reloads. An idle session releases its agent-side resources on its own (row
  kept, reopened on the next click) only when nothing can be lost: never a new
  session, never mid-turn, never one with a result not yet seen or words still
  held, and only where the agent can bring it back with full replay — patchbay
  persists no transcript to fall back on. The idle time is a user setting;
  zero disables it.
- A session is renamed where its title shows, from its menu, where the agent
  stores titles (`session/set_title`): the agent keeps the title and stops
  replacing it with ones it generates, and the list shows the title it
  stored — trimmed or cut, as it has it. Any session the agent lists can be
  renamed, open or not, mid-turn or not; a rename it refuses says why and
  keeps the title. An agent that stores none offers no Rename — patchbay
  keeps no title of its own — and an in-chat `/rename` still round-trips
  through the agent's own `session/list` / `session_info_update`, which
  patchbay always honors. *(Decided 2026-12-09, #194, superseding
  2026-07-11's "renaming lives in the agent, not patchbay": ACP had no
  rename request then, and a title kept only on patchbay's side would
  disagree with the agent's list.)*
- A session opens apart from the sidebar, in an editor tab or in a window of
  its own, from its row or its menu — several at once as tabs, side by
  side, or across screens. The sidebar stays one view with one switcher:
  no strip of sessions inside it *(decided 2026-10-16, built 2026-11-18,
  #133 — a strip there would be a second switcher in the narrowest
  surface)*. Its tabs and windows return after a window reload, where the
  user left them; one whose session the window no longer has closes.
- The Agent View has two layouts, one click apart in its header: the chat
  of the session the user is in, as it always was — or the sessions list
  itself, always in place with each session's status, where a click opens
  that session's chat as an editor tab and the tab the user is in is the
  session in front. A second way of working beside the first, never in its
  place: the chat layout is the default and loses nothing *(decided
  2026-11-19, #133: the list in place is what shows, while working in one
  session, which other one wants the user)*.
- User can find a session in the Sessions drawer by a word of its title,
  narrow the list to one agent's, and — for the sessions loaded in this
  window, whose conversation is here — by a word of what was said. Each
  row says whether it is loaded, and the drawer how many are: a search of
  conversations reaches exactly those, since patchbay keeps no transcripts
  (#98).
- A session the user keeps coming back to can be pinned, from its row or its
  menu: pinned sessions are first in every list of them — the Sessions drawer,
  the sessions list, Switch Session after the one that flips back — latest
  activity first within them and within the rest. The pin is patchbay's own
  record, on this machine: it outlasts a reload, shows in the other windows
  when they next read the list, stays with a session that is closed and
  listed again, and goes when the session does (#217).
- A session can be forked from its menu where the agent offers it
  (`session/fork`): a new session carrying the original's history opens, and
  the original stays as it is. The fork takes what the window shows: it is
  cut at the end of what the session holds where the agent marks that place,
  and is offered — like Edit — only while the session is loaded here and no
  turn is underway on it.
- A sent prompt can be edited where the agent marks a place to fork before
  it: a new session opens with the history up to that prompt, the prompt's
  words — mentions and files with them — waiting in its composer to change
  and send; the original stays as it is. The first prompt's Edit opens a new
  session with it. Deleting a sent message waits for ACP to allow removing
  history *(#185, #91)*.
- The agent owns the sessions — 100%. The agent's own `session/list` is the
  only session list; patchbay persists no session index and no transcripts.
  What patchbay holds: a **decision audit** (permissions granted or
  refused, changes accepted, questions answered — those events happened in
  patchbay and belong to it); what the user put on a session that the agent
  has no place for — its draft, held prompts, staged attachments, added
  roots, its own MCP servers, its knob choices — kept per session and
  dropped when the agent's list no longer names it; and an in-memory
  **render cache** — disposable, rebuilt
  wholesale from `session/load` replay on every reopen, never merged. Replay
  always wins; there is no reconciliation logic anywhere. Agents without
  `session/list` show only their currently-open sessions, and nothing survives
  a reload — a deliberate scope decision, not a limitation — and the Sessions
  drawer names each such agent, so the missing history is explained where it
  is felt.
- A session continued outside patchbay (the agent's own CLI, another editor) simply
  appears complete on reopen — the replay carries the detour, because the truth was
  never patchbay's.
- Live edge: if a session stays connected in the editor while being continued
  elsewhere, no protocol signal announces the external turns — the connected agent
  process itself has forked from its own store. Patchbay offers one-click session
  reload (re-`load` from the agent) to rejoin truth. Driving one session from two
  places simultaneously is agent-side undefined behavior, out of scope and stated
  as such.
- Opening a closed session rides the ladder: a never-prompted session is
  minted again (the agent holds nothing for it; the draft, chips, held words,
  title, and knob choices carry over) > `session/load` (replay = truth) >
  `session/resume` (context live, a notice says the agent sent no history) >
  cannot open — nothing in hand, nothing to fetch, said as such.
- User can see and change the session's model, mode, and effort when the agent
  offers them, and the result reflects what the agent confirmed — never what
  was merely requested.

### Chat

- Responses stream live, including tool calls, thoughts, and plans as the agent
  reports them.
- While the agent works through many tool calls in a row, the user sees the
  latest ones and any still running; the finished ones before them fold away, and
  all of them once the agent moves on.
- A tool call shows what the tool produced as the agent presented it —
  output, images, embedded files — with the exact arguments and raw result
  one click away. So are a finished command's output and the change a small edit
  made. Without a click the user sees a running command's output as it comes,
  how a command ended, and how much an edit moves.
- When the agent maintains a task list / plan of more than one task, the
  user can follow it live alongside the chat — every list it keeps, and in a
  sub-agent's conversation that sub-agent's. A plan the agent writes as a
  document (one approved in plan mode, a design) shows rendered beside it,
  opens whole in an editor tab, and opens as its file where the agent keeps
  one; a plan the agent drops goes *(#186)*.
- User can paste an image and any agent receives it in the best form it supports —
  paste is never disabled. A sent prompt shows the image as a token among its
  words, as the prompt box did; hovering or focusing the token shows the
  picture, and clicking it opens the picture whole in the editor *(#176)*.
- User can attach files by paste, by picker, or by dropping from the OS with
  Shift held (without Shift, VS Code takes the drop for itself). The picker
  links files or a folder from anywhere on disk, where they are — a pick is
  always a link, an image too; paste or drop sends an image itself. Editor tabs
  and Explorer entries cannot be dropped onto the composer — VS Code blocks
  every webview for the duration of an in-window drag — so open editors and
  workspace files are reached through `@` in the prompt, or added from where
  they already are: *Add to Patchbay Context* on the Explorer's right-click
  menu (files and folders, every row selected), on an editor tab's, and
  inside an editor as *Add File to Patchbay Context*, beside *Add Selection*. Each
  is linked into the draft of the session in front as a pick is — never its
  contents, a folder never expanded — and nothing is sent *(#173)*.
- A failure can be reported from where it is shown: one **Report** control
  on every surface that shows one — an agent that couldn't start or
  stopped, a failed turn or compaction, an agent's error notice, a failed
  sub-agent, an MCP server that wasn't added, is unreachable or is failing
  for a session, a refused sign-in link, a registry that couldn't be read,
  an import or export, a notification, a view's own error. It opens the repository's bug form on GitHub filled in — what was
  shown, whose words it is (the agent's or Patchbay's), the agent and its
  version, Patchbay's, the editor's, the system and the kind of host — for
  the user to review and send, or not. Secrets are masked and the user's
  folders made anonymous (`~`, `<workspace>`) before the report is built.
  Nothing is collected and nothing is sent without that click *(#111)*.
- User can explicitly add editor state to the prompt: current selection, current
  file, diagnostics. The selection is the editor's the user is in, all of
  it: several selections (multi-cursor) are added each as its own
  attachment, in their order down the file *(#173)*.
- Everything attached sits in the prompt's text, at the place the user put
  it, and reaches the agent there: several selections each beside the words
  about them. Deleting it from the text takes it out of the prompt; cutting
  and pasting moves it. A pasted image whose file is gone from disk by the
  time the prompt leaves can't be sent: the rest goes, and a line under the
  prompt says which image the agent didn't get.
- The open workspace's folders are the session's context roots, and the user
  can add external ones (the backend repo while working in the frontend).
  Shown as a chip — added ones removable, workspace folders fixed — and
  handed to the agent through the protocol where it supports that, and to
  the session's MCP servers regardless. The chip says, per root, who holds
  it: the servers always; the agent now, at its next open, or never — never
  pretending. Folders the user always works with are saved once — for this
  workspace (the default), for every workspace, or for the ones they pick —
  and every new session there starts with them; managed in Settings, where
  any window shows and changes where each is saved, with a Save on the chip
  itself — for this workspace, or for every one.
  A session owns its list once started: saving shapes new sessions, never an
  open one. A root whose folder is gone is skipped whenever a session starts
  or reopens, and the session says so; a saved one is flagged in Settings as
  needing the user's action. Roots another client set on the same session show up here, where the
  agent reports them. What the agent's engine does with roots is the
  agent's business — patchbay passes, it does not index.
- Slash commands the agent advertises are discoverable and invokable in the input.
- When an agent predicts the prompt the user will send next, the empty
  composer offers it in grey: Tab puts it in the box, and it is sent only
  when the user sends it. With several, Tab (or their count) opens the list,
  most likely first; a file the prompt links becomes a mention. Typing or
  sending takes the offer away, and the agent's next prediction replaces it.
  A prediction costs the agent a model call per turn, so it can be turned
  off in Preferences, for agents started from then on *(#187)*.
- Every prompt the session asked is one click away: listed newest first, it
  takes the chat to where it was asked, and from any prompt the previous and
  next are one step. An earlier prompt can be reused — put back in an empty
  composer, its mentions and files with it, ready to change and send — and
  what can't come back with it (a snapshot of its moment, a file since gone)
  is named, never dropped silently.
- Permission requests appear inline with the choices the requester actually
  offers — the agent's own options verbatim, patchbay's own for the gates it
  runs — and are impossible to miss when the view is hidden.
- When an agent needs an answer from the user, it can ask with a small form
  in the chat; the user answers, declines, or dismisses it, and the agent
  learns which.
- When an agent needs the user to visit a page — signing in to a service,
  for one — it shows the full address first and opens it in the browser
  only when the user says so; nothing the user does on that page passes
  through patchbay or the agent.
- When the agent hands work to sub-agents, two chips above the composer show
  them: all of them, running, waiting on the user or finished, and those still
  at work. Both go on after the turn ends: one still working says so. Once the agent's answer is over
  the user can prompt it, whatever its sub-agents are still doing; what it
  says later about them lands in the chat and marks the session like a
  finished turn. Handing work to a sub-agent shows as a card in the chat,
  where it happened: its name, how it stands, what it is doing while it runs,
  what it asks of the user with a way to it, and how what went to it and came
  back begins, the rest a click away. Each opens its own conversation inside
  the chat, with the path back through its parents; a prompt can't reach a
  sub-agent, so one sent from there goes to the session, and the chat returns
  to it. A sub-agent's request for permission is a card in the session's chat
  that names it. One the agent lets the user stop can be cancelled wherever its
  state shows; nothing else is done to a sub-agent. Their results stay with the
  session: reopened, it shows them again as the agent kept them.
- Context/token usage is shown when the agent reports it and cleanly absent when it
  doesn't — never a fake number.
- User can stop a running turn at any time.

## 2. Settings Page

### Agents

- User can add, edit, and remove agents, including launch configuration per agent.
- Capability matrix: every agent × every capability, honest states only — not
  declared / declared but never exercised / exercised on the wire / suspect
  (the path that should have proven it failed) — and blank for an agent that
  hasn't connected in this window: nothing is known of it yet. Claims refresh on every
  connect; proof is remembered per agent version, never invented. Rows are
  hand-picked against the ACP spec's declared capability surface, not derived
  automatically.
- User can mark an agent auto-connect: it connects on every window open.
  Independently of the flag, a window opens with the agents left connected
  in it and returns to the session left open, its agent started — after a
  reload or days later alike. An agent stays left connected until the user
  stops, removes or logs out of it, or it crashes.
  In-flight turns and process warmth do not survive a reload — a deliberate
  scope decision; the connection-keeper daemon that would preserve them is
  deferred until mid-turn reload loss demonstrates the need.
- User can set per-agent defaults for the session mode and for every config
  option the agent actually offers (model and effort being the common ones) —
  keyed by the agent's own option id, since ACP defines the semantic category
  as UX-only, never a correctness dependency. Applied at session creation; the
  session shows what actually applied, not what was requested.

### MCP servers

- User can see the server patchbay itself gives every session — what it
  serves and whether it answers — beside the servers they added, and can't
  edit or remove it.
- User can connect GitHub by pasting a token — one field, no app setup — and
  disconnect as easily. Curated entries whose registration is open connect with
  one-click OAuth instead.
- User adds a server from one card at the top of the page, as on the Agents
  page: a curated entry picked from a search, or their own server as a
  command, a URL, or JSON — two views of the same server, in the shape other
  clients write (`mcpServers` with `type`, `command`, `args`, `env`, `url`,
  `headers`). Pasting several servers opens a card for each. Editing a
  server opens the same form.
- Every add and edit is checked against the server before anything is
  stored: a wrong key, a failing command or an unset variable leaves nothing
  behind and the card open with the reason — a refused key said as refused;
  a server that asks for a sign-in gets a Sign in button. One exception, by
  design: a command server added or edited while off in this workspace is
  not run to be checked — a command never runs where its server is off. A sign-in that comes back to another
  window is never lost: that window offers its link to copy, and the card
  waiting on it takes the link pasted. `${VAR}` references are filled in from the
  agent's environment when the server is handed over, never stored filled
  in.
- Two-state lifecycle: **on or off in a workspace** without touching the
  credential; **disconnect is the full clear** — credential, env, headers
  and config — identical to removing a custom server; the catalog entry
  stays, ready to connect again. Nothing is stored until it can actually
  work: a cancelled OAuth consent means nothing was added.
- A curated service can be connected more than once — two GitHub accounts are
  two servers, each under its own name.
- A server's name is chosen once, when it is added — a curated connect or
  your own server's card — and never changes: agents keep the server's tools
  and "always allow" rules under it. The form shows the name exactly as every
  agent will get it while it is typed: characters agents don't keep become `_`,
  and a name another server holds gets `-2`.
- User owns the routing: which servers each agent receives is the user's
  choice, per agent, not all-or-nothing. Default ("auto"): a new server
  attaches to every agent; "only" pins an explicit list; "except" attaches to
  all minus the listed.
- User decides where each server is on: every workspace, the ones they pick,
  or every one but those — combined with which agents get it. A new server is
  on in the workspace it was added in. Servers never ride a repo — a config
  moves only by the owner's explicit act (Copy and paste, or Import/Export),
  and nothing attaches by opening a folder (a production-access server must never follow a user from
  one repo into another). *(Supersedes "binding MCP servers to workspaces is
  deliberately not built", 2026-11-01, #70.)*
- User can give a server to one session only from the composer's MCP chip,
  and Save it for this workspace or every one; a session's servers reach the
  agent when it opens, so the chip offers to reopen it.

### Permissions

- User can define permission rules once — command rules, file-write places —
  one rule set for what patchbay gates: a command rule judges the commands
  an agent runs through patchbay's terminal, a write place the writes it
  makes through patchbay and the edits and reads it asks permission for. An
  agent's other permission requests carry nothing a rule could match: each
  kind ACP names other than edit and read — a command the agent runs itself,
  a delete, a fetch, a plan to approve — asks, or is answered without asking where the user set it so on
  Permissions, per machine and per workspace: allow takes the agent's own
  allow-once option, reject its reject-once, never an option the agent would
  remember for itself; an agent that offers no such option is asked. Allowing
  a kind warns first and shows in the Agent View's header while it holds,
  and the card shows either way, settled, naming the answer *(#192)*. A rule or a write place
  applies to every agent unless it names the agents it is for — all agents,
  only these, or all except these, the choice an MCP server's routing gives.
  On a host running several agents each can be trusted on its own terms: for
  an agent a rule doesn't name, the rule isn't there, and the next layer,
  then asking, answers. *(Decided 2026-11-18, #154, superseding "never
  scoped per agent": one dial for every agent made rules loose enough for
  one agent's routine work lower the floor for all the others.)*
- Command rules layer: machine-level defaults (every workspace on this machine)
  with per-workspace rules evaluated first — a workspace can tighten or loosen
  its own floor, and no rule anywhere means ask — unless the user chose
  otherwise: *When no rule decides* (ask, allow or deny, per machine and per
  workspace) turns the rules into a blacklist or a whitelist, and *Always
  allow terminal commands* runs every command with the rules set aside, for an
  unattended run. Both start off, warn before they let commands run
  unasked, show in the Agent View's header while they do, and never ride a
  repository or an export *(#165)*. Rules answer what the agent
  asks about; the agent's own mode decides what that is. A mode that decides
  for itself asks about nothing, so no rule or write place sees its actions —
  Claude in Auto, its default since adapter 0.101.0, is one (#169). Neither layer ever rides the
  repo.
- Every command a line runs is judged — inside a chain, a pipeline, a loop,
  a `bash -c` or `zsh -c` script, each read as its own shell reads it — by a pattern over the command or by a word wherever
  it sits (`sudo`, `--watch`); a rejected word rejects the line, the order
  rules were added in decides nothing, and a line whose commands can't be
  seen from its text gets what a command no rule decides gets — it asks,
  unless the user chose otherwise. A rule's decision shows its card, settled, naming
  the rule; an agent a rule denies is told it was the rule, by name, not the
  user.
- User can test a command line against the rules before an agent runs it:
  which rules matched, which one decided each command, and the line's verdict —
  with a rule being typed counted as added. Each rule list shows how many rules
  of each kind deny, ask and allow.
- File writes are approved without asking in the places the user picks: the
  workspace (on by default), the roots added to a session, the temp dir, and
  any folder they add — each set for this machine and, where one project needs it
  otherwise, overridden for that workspace alone. An agent asking to read
  a file in one of those places is answered the same way. Always ask sets every
  place aside without forgetting it.

### Configuration placement

- Configuration (agents, MCP servers, routing) lives in developer-owned stores,
  global to this machine — never a repo-committed file. Sharing an MCP server
  is an explicit copy (Copy config, in the well-known `mcpServers` shape).
  The whole configuration — agents, MCP servers, settings, picked by part —
  exports to a file the user keeps and carries to another machine, and
  imports there: reviewed item by item against what that machine holds,
  nothing replaced unless the user ticks it, nothing removed. What the
  owner typed — env values, a header API key — is readable in the edit forms
  and rides the copy and the export; an OAuth token, minted by a login flow,
  never shows, never copies and never exports. Everything is revocable at any
  time.

## 3. Editor Surface

- Agents that route file changes through patchbay get a diff to accept or
  reject before anything touches disk — inline in the chat, with the full
  change one click away in the editor's own diff view. A small change shows
  whole on the card; a larger one shows none of itself there rather than a
  part. An agent that asks before editing on its own gets the same card, and
  the diff view closes once you decide. A change you reject is
  reported to the agent as rejected, never as done. The capability matrix
  shows which agents deliver this brokered tier row by row; for agents that
  write on their own, the matrix's "declared, never used" cells — patchbay
  offers the path, the agent never took it — and live terminal visibility
  carry the honesty in the current release.
- Follow the agent: a file its tool call reports reading, searching or
  editing opens from the chat in one click, at the line the agent named.
- The agent sees what the user sees: unsaved buffers, not just disk state.
- The agent can read the problems panel (diagnostics) — current, not stale.
- Right-click on a selection: add it to the prompt's context.
- Status bar shows the active session, connection health, and usage when available;
  clicking it jumps to the session.
- Command palette covers every core action: new session, switch session, connect
  agent, open settings. Switch Session lists what the drawer's rows say —
  each session's mark, agent and last activity — with the session the user
  was in before first, so one answer flips back, and opens one in a tab from its row — or in
  a window, where detached windows are on (#133).
- Patchbay speaks for its own version, without asking the network: a notice
  with one action, once per window. A fresh install points to adding the
  first agent; an update offers what's new, from the changelog it ships
  with; and when a newer Patchbay is installed while a window runs the old
  one, that window says so and offers to reload — the reload stops the
  window's agents, and it says that too. Finding a newer Patchbay stays the
  editor's, in its Extensions view.
- A session waiting on the user — a permission, a file write, a command, a
  question — says so wherever the user happens to be looking: a native
  notification when the session is not on screen, a strip above the composer
  when its card is scrolled out of view, with the way to it, a count on the
  Agent View's icon, and the header's read-out of the other sessions (waiting,
  finished unseen, running), which lists them and opens any one.
- Commands the agent runs are visible live — output streams where the user can
  watch, gated by the same permission rules as everything else.

## 4. VS Code Native Settings

Deliberately empty: nothing is contributed. A native setting earns its place
only as a genuinely flat scalar, searchable in the standard Settings UI. Never
credentials.
