// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Reading a configuration file a patchbay exported. The file comes from
// outside this extension host, so nothing in it counts until it reads as
// ours — and it reads the way this machine's own store does: its entries
// loaded under their keys into the same stores, so each migration a store
// runs on its own file runs on this one, and each schema skips what isn't
// the shape. Whatever the file holds that this version couldn't read is
// named, never dropped in silence.
import { z } from "zod";
import { count } from "../shared/count";
import { isNewer, PRODUCT } from "../shared/product";
import type { AgentProfileView, ExportPart, KnobSeed, PreferencesView, WriteEntry } from "../shared/protocol";
import { STORED_KEYS } from "./config-export";
import { STORAGE_KEYS, type StorageKey } from "./stores/storage-keys";
import { AgentConfigStore, type AgentConfig } from "./stores/agent-configs";
import { AgentProfileStore } from "./stores/agent-profiles";
import { ComposerKnobsStore } from "./stores/composer-knobs";
import { MemoryKV } from "./stores/kv";
import { headersBefore090, McpServerConfigStore, type McpServerConfig } from "./stores/mcp-server-configs";
import { MachineRulesStore, type CommandRule } from "./stores/permission-rules";
import { PreferencesStore } from "./stores/preferences";
import { SavedRootsStore, type SavedRoot } from "./stores/saved-roots";
import { MachineWriteScopeStore } from "./stores/write-scope";

type Env = Record<string, string>;

export interface ConfigurationRead {
  /** The version that wrote the file, when it names one. */
  patchbayVersion: string | null;
  /** Written by a newer patchbay: it may hold what this one doesn't know. */
  newer: boolean;
  exportedAt: string | null;
  /** The parts the file carries. */
  parts: ReadonlySet<ExportPart>;
  agents: readonly AgentConfig[];
  knobs: Readonly<Record<string, KnobSeed>>;
  /** Each agent's env profiles, with their values, by the agent's id. */
  profiles: Readonly<Record<string, readonly AgentProfileView[]>>;
  mcpServers: readonly McpServerConfig[];
  /** Only the preferences the file holds. */
  preferences: Partial<PreferencesView>;
  machineCommandRules: readonly CommandRule[];
  machineWriteScope: readonly WriteEntry[];
  savedRoots: readonly SavedRoot[];
  /** By the id of the record they belong to, as the file has it. */
  secrets: {
    agents: Readonly<Record<string, Env>>;
    mcpServers: Readonly<Record<string, { env: Env; headers: Env; key?: string }>>;
  };
  /** What the file holds that didn't read, each said once. */
  unread: readonly string[];
}

export type ReadOutcome = { ok: true; read: ConfigurationRead } | { ok: false; reason: string };

const envSchema = z.record(z.string(), z.string());
const agentSecretSchema = z.object({ env: envSchema.optional(), profiles: z.record(z.string(), envSchema).optional() });
const serverSecretSchema = z.object({
  env: envSchema.optional(),
  headers: envSchema.optional(),
  key: z.string().min(1).optional(),
});

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

export function readConfiguration(text: string): ReadOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "The file isn't JSON." };
  }
  const file = record(parsed);
  if (file === null || file.patchbay !== "configuration") {
    return { ok: false, reason: "This isn't a patchbay configuration file." };
  }
  const state = record(file.state);
  const secrets = record(file.secrets) ?? {};
  if (state === null) return { ok: false, reason: "The file's configuration can't be read." };

  const unread: string[] = [];
  const kv = new MemoryKV();
  const parts = new Set<ExportPart>();
  for (const [key, value] of Object.entries(state)) {
    const fate = Object.hasOwn(STORED_KEYS, key) ? STORED_KEYS[key as StorageKey] : undefined;
    const part = typeof fate === "object" && "readInto" in fate ? fate.readInto : fate;
    if (typeof part !== "string") {
      unread.push(`an entry this version doesn't carry (${key})`);
      continue;
    }
    parts.add(part);
    kv.set(key, value);
  }
  if (record(secrets.agents) !== null) parts.add("agents");
  if (record(secrets.mcpServers) !== null) parts.add("mcpServers");
  if (parts.size === 0) return { ok: false, reason: "The file holds nothing to import." };

  // Built over the file's entries: each store's migrations run here, as
  // they do over this machine's own file.
  const agents = new AgentConfigStore(kv).list();
  const knobs = new ComposerKnobsStore(kv).all();
  const serverStore = new McpServerConfigStore(kv);
  const mcpServers = serverStore.list();
  const preferences = new PreferencesStore(kv).chosen();
  const machineCommandRules = new MachineRulesStore(kv).get().commandRules;
  const machineWriteScope = new MachineWriteScopeStore(kv).get();
  const savedRoots = new SavedRootsStore(kv).list();

  // What an entry held against what read from it — a list's items, a
  // record's keys, any other value as one.
  const short = (key: string, read: number, said: (n: number) => string) => {
    const raw = kv.get<unknown>(key);
    const held = Array.isArray(raw) ? raw.length : raw === undefined ? 0 : Object.keys(record(raw) ?? { raw }).length;
    if (held > read) unread.push(said(held - read));
  };
  short(STORAGE_KEYS.agents, agents.length, (n) => count(n, "agent"));
  short(STORAGE_KEYS.lastKnobs, Object.keys(knobs).length, (n) => `composer choices for ${count(n, "agent")}`);
  short(STORAGE_KEYS.mcpServers, mcpServers.length, (n) => count(n, "MCP server"));
  short(STORAGE_KEYS.preferences, Object.keys(preferences).length, (n) => count(n, "preference"));
  short(STORAGE_KEYS.machineCommandRules, machineCommandRules.length, (n) => count(n, "command rule"));
  short(STORAGE_KEYS.machineWriteScope, machineWriteScope.length, (n) => count(n, "file-write place"));
  short(STORAGE_KEYS.savedRoots, savedRoots.length, (n) => count(n, "saved root"));

  const agentSecrets: Record<string, Env> = {};
  const profileSecrets: Record<string, Record<string, Env>> = {};
  for (const [id, row] of Object.entries(record(secrets.agents) ?? {})) {
    const read = agentSecretSchema.safeParse(row);
    if (read.success && agents.some((a) => a.id === id)) {
      agentSecrets[id] = read.data.env ?? {};
      profileSecrets[id] = read.data.profiles ?? {};
    } else unread.push(`the env values of an agent the file doesn't carry as one (${id})`);
  }
  const profileStore = new AgentProfileStore(kv);
  const profiles: Record<string, AgentProfileView[]> = {};
  for (const agent of agents) {
    const named = profileStore.profilesOf(agent.id);
    if (named.length > 0) profiles[agent.id] = named.map((p) => ({ ...p, env: profileSecrets[agent.id]?.[p.id] ?? {} }));
  }
  const serverSecrets: Record<string, { env: Env; headers: Env; key?: string }> = {};
  const serverRows = new Map<string, z.infer<typeof serverSecretSchema>>();
  for (const [id, row] of Object.entries(record(secrets.mcpServers) ?? {})) {
    const read = serverSecretSchema.safeParse(row);
    if (read.success && mcpServers.some((s) => s.id === id)) serverRows.set(id, read.data);
    else unread.push(`the secrets of an MCP server the file doesn't carry as one (${id})`);
  }
  // Written when a custom remote server's key rode beside the header its
  // record named: the two are the header now, as this machine's own move
  // makes it.
  const keyed = headersBefore090(serverStore.copiedBefore090 ?? [], (id) => serverRows.get(id)?.key);
  for (const [id, row] of serverRows) {
    const server = mcpServers.find((s) => s.id === id);
    const headers = keyed.get(id) ?? row.headers ?? {};
    const key = server?.source.kind === "catalog" ? row.key : undefined;
    serverSecrets[id] = { env: row.env ?? {}, headers, ...(key !== undefined ? { key } : {}) };
  }

  const patchbayVersion = typeof file.patchbayVersion === "string" ? file.patchbayVersion : null;
  return {
    ok: true,
    read: {
      patchbayVersion,
      newer: patchbayVersion !== null && isNewer(patchbayVersion, PRODUCT.version),
      exportedAt: typeof file.exportedAt === "string" ? file.exportedAt : null,
      parts,
      agents,
      knobs,
      profiles,
      mcpServers,
      preferences,
      machineCommandRules,
      machineWriteScope,
      savedRoots,
      secrets: { agents: agentSecrets, mcpServers: serverSecrets },
      unread,
    },
  };
}

