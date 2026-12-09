// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Agents: stat tiles + Add Agent, one card per known
// agent — status live, capabilities claimed-until-exercised, knobs offering
// only what the agent actually offered.
import { ReportFailure } from "../shared/report-failure";
import { crashOf } from "../shared/shown-failures";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { AgentConfigView, AgentProfileView, AgentSummary, AuthAccountView, AuthMethodView, SettingsState } from "../../shared/protocol";
import { formatCommandLine } from "../../shared/command-line";
import { count } from "../../shared/count";
import { agentCardControls, runnableLoginMethods } from "./card-controls";
import { capabilityOneLiner } from "../../shared/capability-format";
import { Dot } from "../shared/dot";
import { Icon } from "../shared/icon";
import { knobIcon, knobSearchNoun } from "../shared/knob-categories";
import { SearchSelect } from "../shared/search-select";
import { optionText } from "../shared/option-label";
import { ElicitationCard } from "../shared/question-card";
import { VersionChip } from "../shared/version-chip";
import { Field, Toggle } from "./controls";
import { formatEnvLines, parseEnvLines } from "./parse-env";
import { SortableItem, SortableList } from "./sortable";
import { AddTiles, SearchPicker } from "./add-controls";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { PatchbayAgentId } from "../../shared/ids";

/** ✎ Edit: launch line, env. Parsing the line is the
 * orchestrator's job — it's sent raw, and only when it was changed. Env shows what is
 * stored and saves what is in the box. Default model/mode/effort
 * deliberately do NOT appear here: the card's knob selects own them,
 * offering only what the agent has actually offered — a free-text
 * duplicate would let the user type options that don't exist. */
function AgentConfigForm(props: {
  initial: AgentConfigView;
  /** The names the other agents hold — no two agents share one. */
  taken: readonly string[];
  onSave(config: AgentConfigView, commandLine?: string): void;
  onCancel(): void;
}) {
  const [name, setName] = useState(props.initial.name);
  const initialLine = props.initial.command === "" ? "" : formatCommandLine(props.initial.command, props.initial.args);
  const [command, setCommand] = useState(initialLine);
  const [autoConnect, setAutoConnect] = useState(props.initial.autoConnect);
  const [envText, setEnvText] = useState(formatEnvLines(props.initial.env));

  const nameTaken = props.taken.includes(name.trim());
  const commandChanged = command.trim() !== initialLine;

  const save = () => {
    if (name.trim() === "" || nameTaken || command.trim() === "") return;
    props.onSave(
      { ...props.initial, name: name.trim(), env: parseEnvLines(envText), autoConnect },
      commandChanged ? command.trim() : undefined,
    );
  };

  return (
    <div className="connect-form">
      <Field label="name">
        <Input type="text" placeholder="display name" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </Field>
      {nameTaken && <div className="note m-0 basis-full">name taken — another agent holds "{name.trim()}"</div>}
      <Field label="command" hint="command and args — quotes supported">
        <Input
          type="text"
          placeholder="npx some-acp-agent --flag"
          value={command}
          onInput={(e) => setCommand((e.target as HTMLInputElement).value)}
        />
      </Field>
      {commandChanged && props.initial.link !== null && (
        <div className="note m-0 basis-full">
          a changed command stops following the ACP registry — what you type is what runs, and its upgrades are yours
          until you reset it to the registry from the card's menu
        </div>
      )}
      <Field label="auto-connect" hint="connect this agent when the window opens">
        <Toggle icon="plug" label="connect on window open" checked={autoConnect} onChange={setAutoConnect} />
      </Field>
      <Field label="environment variables" hint="KEY=value, one per line — stored in VS Code SecretStorage">
        <Textarea
          rows={3}
          className="resize-y"
          placeholder={"MY_API_KEY=…"}
          value={envText}
          onInput={(e) => setEnvText((e.target as HTMLTextAreaElement).value)}
        />
      </Field>
      <div className="form-actions">
        <Button size="sm" disabled={name.trim() === "" || nameTaken} onClick={save}>
          Save
        </Button>
        <Button variant="outline" size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Existing config for this agent, or one synthesized from its live launch
 * command — editing defaults on an agent connected without a
 * config yet (transient — Add always persists one) creates its record on
 * first save. */
function configFor(state: SettingsState, agent: AgentSummary): AgentConfigView {
  const existing = state.agentConfigs.find((c) => c.id === agent.id);
  if (existing !== undefined) return existing;
  // The raw line rides in `command` with args empty — its first save sends
  // it as the line, which the orchestrator parses — no parsing in the
  // webview.
  return {
    id: agent.id,
    name: agent.name,
    command: (agent.command ?? "").trim(),
    args: [],
    env: {},
    profiles: [],
    autoConnect: false,
    defaults: {},
    origin: null,
    link: null,
    previousVersion: null,
    lastSeenVersion: null,
  };
}

/** The registry's own icon for an agent (a host-fetched data URI riding
 * RegistryAgentView — CSP-safe by the authored `img-src data:`). Renders nothing
 * when there is none: absence over a generic placeholder that would make
 * every local/custom agent wear the same fake brand.
 *
 * Drawn as a CSS mask over currentColor, not an <img>: the registry ships
 * monochrome marks (fixed dark fills — invisible on dark themes as-is), so
 * the icon takes exactly the color its row's text has, in every theme —
 * the codicon technique. Deliberate trade: a genuinely multicolor logo
 * would flatten to a silhouette; theme-correct beats brand-exact here. */
function AgentIcon({ icon }: { icon: string | null | undefined }) {
  if (icon == null) return null;
  const mask: CSSProperties = {
    backgroundColor: "currentColor",
    maskImage: `url("${icon}")`,
    maskRepeat: "no-repeat",
    maskSize: "contain",
    maskPosition: "center",
  };
  return <span aria-hidden className="inline-block h-4 w-4 shrink-0" style={mask} />;
}

/** Registry search or custom command — the one way
 * to add an agent, which is also how it's activated: persisted, connected,
 * and (by default) Verified in one action. A registry agent already added
 * is marked, and adding it again adds a second agent — two profiles of one
 * agent are two agents. The two ways of naming an agent are mutually exclusive modes behind one toggle,
 * never two half-filled fields at once. */
function AddAgentRow(props: {
  state: SettingsState;
  onAdd(source: { registryId: string } | { command: string }): void;
  onRefreshRegistry(): void;
  onBrowseRegistry(): void;
}) {
  const added = new Set(props.state.agentConfigs.flatMap((c) => (c.origin === null ? [] : [c.origin])));
  const registryCount = props.state.registryAgents.length;
  const [mode, setMode] = useState<"registry" | "custom">("registry");
  const [registryQuery, setRegistryQuery] = useState("");
  const [registryId, setRegistryId] = useState("");
  const [customCommand, setCustomCommand] = useState("");

  const canAdd = mode === "registry" ? registryId !== "" : customCommand.trim() !== "";

  const resetFields = () => {
    setRegistryQuery("");
    setRegistryId("");
    setCustomCommand("");
  };

  const add = () => {
    if (mode === "registry" && registryId !== "") {
      props.onAdd({ registryId });
    } else if (mode === "custom" && customCommand.trim() !== "") {
      props.onAdd({ command: customCommand.trim() });
    } else {
      return;
    }
    resetFields();
  };

  return (
    <div className="card">
      <div className="row">
        <h2 className="m-0">+ Add Agent</h2>
        <span className="flex-1" />
        <Button
          variant="outline" size="sm"
          onClick={props.onRefreshRegistry}
          disabled={props.state.registryReading}
          title={props.state.registryReading ? "Reading the ACP registry…" : "Re-check the official ACP registry for new agents and versions"}
        >
          <Icon name={props.state.registryReading ? "loading" : "refresh"} spin={props.state.registryReading} /> Refresh registry
        </Button>
      </div>
      {props.state.registryFetchedAt !== "" && (
        <div className="note mx-0 mb-0 mt-1">
          {count(registryCount, "agent")} in the ACP registry · last
          checked {new Date(props.state.registryFetchedAt).toLocaleString()}
        </div>
      )}
      {props.state.registryFailure !== null && (
        <div className="note mx-0 mb-0 mt-1 text-warn" data-registry-failure>
          The ACP registry couldn't be read at {new Date(props.state.registryFailure.at).toLocaleString()}:{" "}
          {props.state.registryFailure.reason}
          <ReportFailure failure={{ where: "registry", said: `The ACP registry couldn't be read: ${props.state.registryFailure.reason}` }} className="ml-1 align-middle" />
        </div>
      )}
      <div className="connect-form mt-2">
        {mode === "registry" ? (
          <SearchPicker
            entries={props.state.registryAgents.map((r) => ({
              id: r.id,
              name: r.name,
              description: r.description,
              icon: <AgentIcon icon={r.icon} />,
              added: added.has(r.id),
              unavailable: r.unavailableReason,
            }))}
            placeholder="search the registry…"
            emptySource="no registry agents — try Refresh registry"
            query={registryQuery}
            selectedId={registryId}
            onQueryChange={setRegistryQuery}
            onSelect={setRegistryId}
            onBrowse={props.onBrowseRegistry}
          />
        ) : (
          <Input
            type="text"
            className="w-full"
            placeholder="custom command that speaks ACP…"
            value={customCommand}
            onInput={(e) => setCustomCommand((e.target as HTMLInputElement).value)}
          />
        )}
      </div>
      <div className="row mt-2 gap-2 flex-wrap">
        <Button size="sm" disabled={!canAdd} onClick={add}>
          Add
        </Button>
        <Button
          variant="outline" size="sm"
          onClick={() => {
            setMode(mode === "registry" ? "custom" : "registry");
            resetFields();
          }}
        >
          {mode === "registry" ? "Add custom…" : "Add from registry"}
        </Button>
      </div>
    </div>
  );
}

/** The profile this window runs an agent with, and the switch: the default
 * first — the agent's own sign-in — then each profile, the one in use
 * checked; picking another restarts the agent here. Its button names the
 * profile in use, and only the person where it's the default. */
function ProfileMenu(props: {
  agentName: string;
  profiles: readonly AgentProfileView[];
  inUse: AgentSummary["profile"];
  open: boolean;
  onOpenChange(open: boolean): void;
  onPick(profileId: string | null): void;
  onEdit(): void;
}) {
  const current = props.inUse !== undefined && "id" in props.inUse ? props.inUse : null;
  const label = current === null ? `${props.agentName}: its default profile` : `${props.agentName}: profile ${current.name}`;
  const item = (profileId: string | null, name: string, hint?: string) => (
    <DropdownMenuItem key={profileId ?? ""} onSelect={() => profileId !== (current?.id ?? null) && props.onPick(profileId)}>
      <Icon name={profileId === (current?.id ?? null) ? "check" : "blank"} />
      <span className="min-w-0 truncate">{name}</span>
      {hint !== undefined && <span className="ml-auto pl-3 text-xs text-muted-foreground">{hint}</span>}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="profile-trigger h-8 min-w-0 max-w-[12rem] gap-1 px-2" title={label} aria-label={label}>
          <Icon name="person" />
          {current !== null && <span className="min-w-0 truncate">{current.name}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {item(null, "Default", "its own sign-in")}
        {props.profiles.map((p) => item(p.id, p.name))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={props.onEdit}>
          <Icon name="edit" /> Edit profiles…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The agent's env profiles, edited whole: each a name and its env values,
 * one per line as the card's own env — laid over the card's env when a
 * window runs the agent with it. The default isn't here: it adds nothing. */
function ProfilesForm(props: {
  initial: readonly AgentProfileView[];
  onSave(profiles: readonly { id?: string; name: string; env: Readonly<Record<string, string>> }[]): void;
  onCancel(): void;
}) {
  const [rows, setRows] = useState(() => props.initial.map((p) => ({ id: p.id as string | undefined, name: p.name, envText: formatEnvLines(p.env) })));
  const names = rows.map((r) => r.name.trim());
  const problem = names.some((n) => n === "")
    ? "Every profile needs a name."
    : names.some((n, i) => names.findIndex((m) => m.toLowerCase() === n.toLowerCase()) !== i)
      ? "Two profiles have the same name."
      : null;
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="profiles-form mt-2 flex flex-col gap-2">
      <div className="note">
        A profile is a set of env values laid over this agent's own — another account's token, say. Each window picks one from the person
        button; the default adds nothing, so the agent uses its own sign-in.
      </div>
      {rows.map((row, i) => (
        <div key={row.id ?? `new-${i}`} className="profile-row flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Input className="h-8 min-w-0 flex-1" aria-label="Profile name" placeholder="name — work, personal…" value={row.name} onInput={(e) => set(i, { name: e.currentTarget.value })} />
            <Button variant="outline" size="icon" className="size-8" title="Remove this profile" aria-label="Remove this profile" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <Icon name="trash" />
            </Button>
          </div>
          <Textarea
            rows={2}
            className="resize-y"
            aria-label={`${row.name.trim() || "New profile"}: environment variables`}
            placeholder={"CLAUDE_CODE_OAUTH_TOKEN=…"}
            value={row.envText}
            onInput={(e) => set(i, { envText: e.currentTarget.value })}
          />
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setRows([...rows, { id: undefined, name: "", envText: "" }])}>
          <Icon name="add" /> Add profile
        </Button>
        <span className="flex-1" />
        {problem !== null && <span className="note m-0">{problem}</span>}
        <Button variant="outline" size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={problem !== null}
          onClick={() => props.onSave(rows.map((r) => ({ ...(r.id !== undefined ? { id: r.id } : {}), name: r.name.trim(), env: parseEnvLines(r.envText) })))}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

/** An account as its agent describes it: its label, what it is (an API key
 * helper, say), and whose — name, email, organization — as far as said. */
function accountText(account: AuthAccountView): string {
  const whose = [account.name, account.email, account.organization].filter((t) => t !== undefined).join(" · ");
  return `${account.label}${account.description !== undefined ? ` (${account.description})` : ""}${whose !== "" ? ` — ${whose}` : ""}`;
}

/** `needsAuth` gate — runnable methods per card-controls.ts's
 * `runnableLoginMethods` (the one filter for "can patchbay drive a login
 * here?"); an "unsupported" method stays declared but never wired to a
 * button. Same action either way: the orchestrator routes by method. */
function LoginControl(props: {
  patchbayAgentId: PatchbayAgentId;
  methods: readonly AuthMethodView[];
  disabled: boolean;
  onAuthenticate(patchbayAgentId: PatchbayAgentId, methodId: string): void;
}) {
  const actionable = runnableLoginMethods(props.methods);
  const [methodId, setMethodId] = useState(actionable[0]?.id ?? "");
  if (actionable.length === 0) {
    return (
      <span className="note crashed-note">
        <Icon name="warning" /> needs login — no runnable login method declared (use the agent's
        own CLI; its instruction, if it gave one, is below)
      </span>
    );
  }
  const selected = actionable.find((m) => m.id === methodId) ?? actionable[0]!;
  return (
    <span className="row gap-1.5">
      {actionable.length > 1 && (
        // `selected.id`, not the raw state: a reconnect may refresh the
        // declared methods under an open popover, and the display must
        // follow the same stale-id fallback the button already fires with.
        <Select value={selected.id} onValueChange={setMethodId}>
          {/* Explicit value: the closed control shows the title only — a
              bare SelectValue echoes the item's children, description
              included, and the widest description would set the trigger's
              width. The open list keeps both lines. */}
          <SelectTrigger><SelectValue>{selected.name}</SelectValue></SelectTrigger>
          <SelectContent>
            {actionable.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
                {m.description !== null && (
                  <span className="block text-[11px] text-muted-foreground">{m.description}</span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Button
        size="sm"
        title={selected.description ?? undefined}
        disabled={props.disabled}
        onClick={() => props.onAuthenticate(props.patchbayAgentId, selected.id)}
      >
        Log in
      </Button>
    </span>
  );
}

const DEFAULT_SENTINEL = "__agent_default__";
const BOOL_ON = "__on__";
const BOOL_OFF = "__off__";

/** One default-knob select for an option the agent actually offered —
 * patchbay never invents an option, so unoffered knobs simply don't render
 * (the card states the observed reality instead). `offered: null` marks a
 * boolean option: a tri-state select (agent default / on / off), since a
 * checkbox can't express "no default saved". */
function DefaultKnob(props: {
  icon: string;
  label: string;
  /** The noun its search field names, when the option is a list long
   * enough to search (a model); null keeps a plain select. */
  searchNoun: string | null;
  offered: readonly { value: string; name: string; description?: string }[] | null;
  value: string | boolean;
  onChange(value: string | boolean): void;
}) {
  // Radix Select items can't carry value="" — DEFAULT_SENTINEL maps to the
  // config's "unset" at this boundary only, never persisted; booleans ride
  // the BOOL_ON/BOOL_OFF sentinels the same way.
  const selectValue =
    props.value === "" ? DEFAULT_SENTINEL : typeof props.value === "boolean" ? (props.value ? BOOL_ON : BOOL_OFF) : props.value;
  const pick = (v: string) => props.onChange(v === DEFAULT_SENTINEL ? "" : v === BOOL_ON ? true : v === BOOL_OFF ? false : v);
  if (props.searchNoun !== null && props.offered !== null) {
    const offered = props.offered;
    return (
      <label className="knob-default">
        <Icon name={props.icon} /> {props.label}
        <SearchSelect
          items={[{ value: DEFAULT_SENTINEL, label: "(agent default)" }, ...offered.map((v) => ({ value: v.value, ...optionText(v, offered) }))]}
          value={selectValue}
          onPick={pick}
          noun={props.searchNoun}
          label={props.label}
        />
      </label>
    );
  }
  return (
    <label className="knob-default">
      <Icon name={props.icon} /> {props.label}
      <Select
        value={selectValue}
        onValueChange={pick}
      >
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_SENTINEL}>(agent default)</SelectItem>
          {props.offered === null ? (
            <>
              <SelectItem value={BOOL_ON}>on</SelectItem>
              <SelectItem value={BOOL_OFF}>off</SelectItem>
            </>
          ) : (
            props.offered.map((v, _i, all) => {
              const text = optionText(v, all);
              return (
                <SelectItem key={v.value} value={v.value} description={text.description}>
                  {text.label}
                </SelectItem>
              );
            })
          )}
        </SelectContent>
      </Select>
    </label>
  );
}

/** The stored selections, stated as text while the agent isn't connected —
 * offerings are connection state (read fresh each connect, never persisted),
 * so with no connection there is no list to render, only what's saved. */
function StoredDefaultsLine({ defaults }: { defaults: AgentConfigView["defaults"] }) {
  const entries = Object.entries(defaults).map(([id, v]) => `${id}=${String(v)}`);
  return (
    <span className="note m-0 self-center">
      {entries.length === 0
        ? "no session defaults saved — connect to see this agent's knobs"
        : `saved defaults: ${entries.join(" · ")} — connect to edit`}
    </span>
  );
}

export function AgentsSection(props: {
  state: SettingsState;
  onConnectConfigured(patchbayAgentId: PatchbayAgentId): void;
  onAddAgent(source: { registryId: string } | { command: string }): void;
  onSave(config: AgentConfigView, commandLine?: string): void;
  onRemove(patchbayAgentId: PatchbayAgentId): void;
  onStop(patchbayAgentId: PatchbayAgentId): void;
  onRestart(patchbayAgentId: PatchbayAgentId): void;
  onAuthenticate(patchbayAgentId: PatchbayAgentId, methodId: string): void;
  onLogout(patchbayAgentId: PatchbayAgentId): void;
  onUpgrade(patchbayAgentId: PatchbayAgentId): void;
  onReset(patchbayAgentId: PatchbayAgentId): void;
  onGoBack(patchbayAgentId: PatchbayAgentId): void;
  onRefreshRegistry(): void;
  onBrowseRegistry(): void;
  onReorder(patchbayAgentIds: PatchbayAgentId[]): void;
  /** A card's knob editor is showing (open) or gone — the host opens or
   * ends the throwaway session that reads the agent's surface. */
  onEditDefaults(patchbayAgentId: PatchbayAgentId, open: boolean): void;
  /** Runs the agent in this window with another env profile — null, its
   * default. */
  onSetProfile(patchbayAgentId: PatchbayAgentId, profileId: string | null): void;
  onSaveProfiles(patchbayAgentId: PatchbayAgentId, profiles: readonly { id?: string; name: string; env: Readonly<Record<string, string>> }[]): void;
}) {
  const { state } = props;
  const [editing, setEditing] = useState<PatchbayAgentId | null>(null); // the agent being edited
  // The cards' menus are siblings: one open at a time, and a close clears
  // only its own — a cross-card click's dismiss can land after the other's
  // open, and must not stomp it.
  // A card has two: its ⋯ menu, keyed by the agent, and its profile menu.
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const menuChange = (menu: string) => (open: boolean) => setMenuOpen((current) => (open ? menu : current === menu ? null : current));
  // the agent whose env profiles are being edited
  const [editingProfiles, setEditingProfiles] = useState<PatchbayAgentId | null>(null);
  // Card body (command line, capabilities, knobs) is collapsed by default —
  // the header row carries status and actions; the gear opens the rest.
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({});
  // The knob editor reads the agent's surface through a host-side session
  // that exists while a card is expanded AND its agent is running — a card
  // expanded while stopped gets its session the moment the agent comes up.
  // Opening is derived here; collapse is the gear click; unmount releases
  // whatever is still open.
  const editingIds = Object.keys(openDetails)
    .filter((id) => openDetails[id] && agentCardControls({ agent: state.agents.find((a) => a.id === id), config: undefined }).knobs.editable)
    .join("\n");
  const onEditDefaults = useRef(props.onEditDefaults);
  onEditDefaults.current = props.onEditDefaults;
  useEffect(() => {
    for (const patchbayAgentId of editingIds.split("\n").filter(Boolean) as PatchbayAgentId[]) onEditDefaults.current(patchbayAgentId, true);
  }, [editingIds]);
  const editingRef = useRef(editingIds);
  editingRef.current = editingIds;
  useEffect(
    () => () => {
      for (const patchbayAgentId of editingRef.current.split("\n").filter(Boolean) as PatchbayAgentId[]) onEditDefaults.current(patchbayAgentId, false);
    },
    [],
  );

  // One card per known agent id — the union of connected-this-session
  // (state.agents) and persisted (state.agentConfigs); Add always persists,
  // so in steady state every agent has both. No more separate "workspace
  // configs" list — one set of cards, not two.
  const patchbayAgentIds = [
    ...state.agentConfigs.map((c) => c.id),
    ...state.agents.filter((a) => !state.agentConfigs.some((c) => c.id === a.id)).map((a) => a.id),
  ];
  // Open by default only when there's nothing to collapse to — otherwise
  // the trigger button next to the stat tiles is the one way in, so adding
  // stays a click away instead of a permanent card taking up the page.
  const [addOpen, setAddOpen] = useState(patchbayAgentIds.length === 0);

  return (
    <section className="section">
      <h1>Agents</h1>
      <div className="sub">
        Any command line that speaks ACP. Status is live; capabilities are
        claimed until exercised.
      </div>
      <AddTiles
        tiles={[
          { n: state.agents.length, label: "agents", icon: "hubot" },
          { n: state.agents.filter((a) => a.status === "running").length, label: "running", icon: "pulse" },
          { n: state.sessionsActiveToday, label: "active today", icon: "comment-discussion" },
        ]}
        addLabel="add agent"
        open={addOpen}
        onToggle={() => setAddOpen(!addOpen)}
      />
      {addOpen && (
        <AddAgentRow
          state={state}
          onAdd={(source) => {
            props.onAddAgent(source);
            setAddOpen(false);
          }}
          onRefreshRegistry={props.onRefreshRegistry}
          onBrowseRegistry={props.onBrowseRegistry}
        />
      )}
      {patchbayAgentIds.length === 0 && (
        <div className="card">
          <div className="note m-0">
            No agents yet — add one above.
          </div>
        </div>
      )}
      <SortableList ids={patchbayAgentIds} onReorder={props.onReorder}>
        {patchbayAgentIds.map((patchbayAgentId) => {
          const a = state.agents.find((x) => x.id === patchbayAgentId);
          const config = state.agentConfigs.find((c) => c.id === patchbayAgentId);
          const effectiveConfig = config ?? (a === undefined ? undefined : configFor(state, a));
          if (effectiveConfig === undefined) return null;
          // Registry row for this config: the entry it came from.
          const registry = state.registryAgents.find((r) => r.id === config?.origin);
          const knobs = state.agentKnobs[patchbayAgentId];
          // No summary at all = the orchestrator never saw this config — the
          // honest unknown is "untested", never a claimed "stopped".
          const status = a?.status ?? "untested";
          const command = a?.command ?? (config !== undefined ? formatCommandLine(config.command, config.args) : undefined);
          // Editing forces the body open — the form lives there.
          const detailsOpen = openDetails[patchbayAgentId] === true || editing === patchbayAgentId;
          // The action cluster's one derivation (card-controls.ts) — every
          // show/disabled rule lives there, unit-tested; the JSX below reads
          // `controls.x` and nothing else.
          const controls = agentCardControls({ agent: a, config });
          // An agent with no stored config has no command to keep — the
          // line it was connected with goes with its first save.
          const save = (c: AgentConfigView, commandLine?: string) =>
            props.onSave(c, commandLine ?? (config === undefined ? c.command : undefined));
          const saveConfig = (patch: Partial<AgentConfigView>) => save({ ...effectiveConfig, ...patch });
          // One normalized knob list (the orchestrator's knobs.ts already
          // resolved the wire's modes/configOptions split) — no dedup here.
          const offeredKnobs = knobs?.knobs ?? [];
          const setKnobDefault = (knobId: string, value: string | boolean) => {
            const defaults = { ...effectiveConfig.defaults };
            if (value === "") delete defaults[knobId];
            else defaults[knobId] = value;
            saveConfig({ defaults });
          };
          // Saved selections the current connection doesn't offer (a model
          // retired, an option gone) — stated, never silently blanked; apply
          // time already guards per session.
          const savedNotOffered: string[] = [];
          if (knobs !== undefined) {
            for (const [knobId, value] of Object.entries(effectiveConfig.defaults)) {
              const offered = offeredKnobs.find((k) => k.id === knobId);
              const valueOffered =
                offered !== undefined &&
                (offered.type === "boolean"
                  ? typeof value === "boolean"
                  : typeof value === "string" && offered.values.some((v) => v.value === value));
              if (!valueOffered) savedNotOffered.push(`${knobId}=${String(value)}`);
            }
          }
          return (
            <SortableItem key={patchbayAgentId} id={patchbayAgentId} disabled={config === undefined}>
              {(handle) => (
                <div className="card">
                  {/* flex-wrap + min-w-0: at narrow widths the action cluster wraps
                      to its own line instead of pushing past the card border */}
                  <div className="row flex-wrap">
                    {handle}
                    <Dot status={status} />
                    <AgentIcon icon={registry?.icon} />
                    <span className="nm min-w-0">{a?.name ?? effectiveConfig.name}</span>
                    {controls.version !== null && (
                      <VersionChip
                        agentName={a?.name ?? effectiveConfig.name}
                        chip={controls.version}
                        onUpgrade={() => props.onUpgrade(patchbayAgentId)}
                      />
                    )}
                    {config !== undefined && (
                      <ProfileMenu
                        agentName={a?.name ?? effectiveConfig.name}
                        profiles={effectiveConfig.profiles}
                        inUse={a?.profile}
                        open={menuOpen === `profile:${patchbayAgentId}`}
                        onOpenChange={menuChange(`profile:${patchbayAgentId}`)}
                        onPick={(profileId) => props.onSetProfile(patchbayAgentId, profileId)}
                        onEdit={() => setEditingProfiles(patchbayAgentId)}
                      />
                    )}
                    <span className="flex-1" />
                    {controls.login.show && (
                      <LoginControl patchbayAgentId={patchbayAgentId} methods={a?.authMethods ?? []} disabled={controls.login.disabled} onAuthenticate={props.onAuthenticate} />
                    )}
                    {/* Log out and Remove ask nothing here: the host puts the
                        one question before a connection ends, with what it
                        would cut off, whichever door the operation came by. */}
                    {controls.logout.show && (
                      <Button
                        variant="outline" size="icon" className="size-8"
                        title="Log out — signs the agent out and stops it"
                        aria-label="Log out"
                        disabled={controls.logout.disabled}
                        onClick={() => props.onLogout(patchbayAgentId)}
                      >
                        <Icon name="sign-out" />
                      </Button>
                    )}
                    {controls.stop.show && (
                      <Button
                        variant="outline" size="icon" className="size-8"
                        title={controls.stop.busy ? "Stopping…" : "Stop"}
                        aria-label="Stop"
                        onClick={() => props.onStop(patchbayAgentId)}
                      >
                        <Icon name={controls.stop.busy ? "loading" : "debug-stop"} spin={controls.stop.busy} />
                      </Button>
                    )}
                    {controls.connect.show && (
                      <Button variant="outline" size="icon" className="size-8" title="Connect" aria-label="Connect" onClick={() => props.onConnectConfigured(patchbayAgentId)}>
                        <Icon name="plug" />
                      </Button>
                    )}
                    {controls.edit.show && (
                      <Button variant="outline" size="icon" className="size-8" title="Edit" aria-label="Edit" onClick={() => setEditing(patchbayAgentId)}>
                        <Icon name="edit" />
                      </Button>
                    )}
                    {controls.remove.show && (
                      <Button
                        variant="outline" size="icon" className="size-8"
                        title={controls.remove.busy ? "Removing…" : "Remove — stops the agent and forgets it"}
                        aria-label="Remove"
                        disabled={controls.remove.busy}
                        onClick={() => props.onRemove(patchbayAgentId)}
                      >
                        <Icon name={controls.remove.busy ? "loading" : "trash"} spin={controls.remove.busy} />
                      </Button>
                    )}
                    {controls.menu.show && (
                      <DropdownMenu open={menuOpen === patchbayAgentId} onOpenChange={menuChange(patchbayAgentId)}>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="icon" className="size-8" title="More" aria-label="More">
                            <Icon name="ellipsis" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {controls.reset.show && (
                            <DropdownMenuItem
                              disabled={controls.reset.disabled}
                              title="Replace the edited command with the ACP registry's current version of this agent — your env stays"
                              onSelect={() => props.onReset(patchbayAgentId)}
                            >
                              Reset to ACP registry
                            </DropdownMenuItem>
                          )}
                          {controls.goBack.show && (
                            <DropdownMenuItem
                              disabled={controls.goBack.disabled}
                              title="Run the version the last upgrade replaced, exactly as it was"
                              onSelect={() => props.onGoBack(patchbayAgentId)}
                            >
                              Back to previous ({controls.goBack.to})
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    <Button
                      variant="outline" size="icon" className="size-8"
                      title={detailsOpen ? "Hide settings" : "Settings"}
                      aria-label={detailsOpen ? "Hide settings" : "Settings"}
                      aria-expanded={detailsOpen}
                      onClick={() => {
                        if (editing === patchbayAgentId) setEditing(null);
                        setOpenDetails({ ...openDetails, [patchbayAgentId]: !detailsOpen });
                        // Opening is derived (expanded ∧ running — the effect
                        // above); collapsing is this click, stated once.
                        if (detailsOpen) props.onEditDefaults(patchbayAgentId, false);
                      }}
                    >
                      <Icon name={detailsOpen ? "chevron-up" : "settings-gear"} />
                    </Button>
                  </div>
                  {/* The auth_required error's own message — the agent's login
                      instruction in its words, and the only guidance there is when
                      it declares no actionable method (Auggie names the exact CLI
                      command here). */}
                  {a?.needsAuth === true && a.authReason !== undefined && (
                    <div className="note mt-1.5">
                      <Icon name="info" /> {a.authReason}
                    </div>
                  )}
                  {a?.profile !== undefined && "gone" in a.profile && (
                    <div className="note mt-1.5">
                      <Icon name="warning" /> The profile this window ran {a.name} with was removed — it runs with its default from its next start.
                    </div>
                  )}
                  {editingProfiles === patchbayAgentId && (
                    <ProfilesForm
                      initial={effectiveConfig.profiles}
                      onSave={(profiles) => {
                        props.onSaveProfiles(patchbayAgentId, profiles);
                        setEditingProfiles(null);
                      }}
                      onCancel={() => setEditingProfiles(null)}
                    />
                  )}
                  {/* The accounts the agent says it is set up with (ACP's
                      auth/status) — shown, never acted on; the ones in use
                      first, the rest dimmed. */}
                  {a?.accounts !== undefined && a.accounts.length > 0 && (
                    <div className="note agent-accounts mt-1.5">
                      <Icon name="account" />
                      <span className="accounts">
                        {[...a.accounts]
                          .sort((x, y) => Number(y.active) - Number(x.active))
                          .map((account, i) => (
                            <span key={i} className={account.active ? "account" : "account idle"} title={account.active ? "In use" : "Set up, not in use"}>
                              {accountText(account)}
                            </span>
                          ))}
                      </span>
                    </div>
                  )}
                  {/* What the agent asks outside any session — its login's
                      page to open — shows here, where the login was started. */}
                  {(state.agentQuestions[patchbayAgentId] ?? []).map((question) => (
                    <div key={question.id} className="mt-2">
                      <ElicitationCard block={question} agentName={a?.name ?? effectiveConfig.name} />
                    </div>
                  ))}
                  {/* The connect warmup's honest phase label ("downloading the
                      agent package…") — pool.ts sets it only while a launcher
                      download is genuinely in flight, and clears it itself. */}
                  {status === "reconnecting" && a?.detail !== undefined && (
                    <div className="note mt-1.5">
                      <Icon name="cloud-download" /> {a.detail}
                    </div>
                  )}
                  {controls.restart.show && (
                    <div className="note crashed-note mt-1.5">
                      <Icon name="warning" /> crashed{a?.detail !== undefined ? ` — ${a.detail}` : ""}
                      <Button variant="outline" size="sm" className="ml-2" onClick={() => props.onRestart(patchbayAgentId)}>
                        Restart
                      </Button>
                      {a !== undefined && <ReportFailure failure={crashOf(a)} />}
                      {a?.stderr !== undefined && a.stderr.length > 0 && (
                        <pre className="stderr-tail">{a.stderr.join("\n")}</pre>
                      )}
                    </div>
                  )}
                  {detailsOpen && command !== undefined && (
                    <div className="mono mt-1.5">
                      {command}
                    </div>
                  )}
                  {detailsOpen && a?.capabilities !== undefined && (
                    <div className="note mt-1.5">
                      {capabilityOneLiner(a.capabilities)}
                    </div>
                  )}
                  {!detailsOpen ? null : editing === patchbayAgentId ? (
                    <AgentConfigForm
                      initial={effectiveConfig}
                      taken={state.agentConfigs.filter((c) => c.id !== patchbayAgentId).map((c) => c.name)}
                      onSave={(c, commandLine) => {
                        save(c, commandLine);
                        setEditing(null);
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  ) : (
                    // one knob per line — auto-connect, then mode/model/effort/…
                    // (whatever the agent actually offered), never a wrap soup
                    <div className="mt-2 flex flex-col items-start gap-2">
                      <Toggle
                        icon="plug"
                        label="auto-connect"
                        title="connect this agent when the window opens"
                        checked={effectiveConfig.autoConnect}
                        onChange={(v) => saveConfig({ autoConnect: v })}
                      />
                      {!controls.knobs.editable ? (
                        // Offerings are connection state — no connection, no list
                        // to render, only the stored selections stated as text.
                        <StoredDefaultsLine defaults={effectiveConfig.defaults} />
                      ) : knobs === undefined ? (
                        // Connected, the editor's session still opening —
                        // pending, not "none".
                        <span className="note m-0 self-center">
                          reading this agent's knob offering…
                        </span>
                      ) : knobs.unavailable !== undefined ? (
                        <span className="note m-0 self-center">{knobs.unavailable}</span>
                      ) : (
                        <>
                          {offeredKnobs.map((knob) => (
                            <DefaultKnob
                              key={knob.id}
                              icon={knobIcon(knob.category)}
                              searchNoun={knobSearchNoun(knob.category)}
                              label={knob.name}
                              offered={knob.type === "boolean" ? null : knob.values}
                              value={effectiveConfig.defaults[knob.id] ?? ""}
                              onChange={(v) => setKnobDefault(knob.id, v)}
                            />
                          ))}
                          {offeredKnobs.length === 0 && (
                            <span className="note m-0 self-center">
                              this agent offered no session knobs
                            </span>
                          )}
                          {savedNotOffered.length > 0 && (
                            <span className="note m-0 self-center">
                              saved but not currently offered: {savedNotOffered.join(" · ")} — applied
                              only where a session actually offers it
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </SortableItem>
          );
        })}
      </SortableList>
    </section>
  );
}
