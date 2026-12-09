// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// An agent's env profiles: named sets of env values it can run with — one
// account beside another, say. A profile's values sit in SecretStorage like
// the card's own env; here only its name, under an id that outlives a
// rename. Their own key: the agent's record is read through a schema that
// drops what it doesn't know, so a window still on an earlier version
// rewriting that record would take the profiles with it. Which profile a
// window runs the agent with is that window's (AgentProfileChoiceStore).
import { z } from "zod";
import { savedId } from "./saved-id";
import { GlobalRecordStore } from "./global-record-store";
import type { KV } from "./kv";
import type { PatchbayAgentId } from "../../shared/ids";
import { STORAGE_KEYS } from "./storage-keys";

const profileSchema = z.object({ id: z.string().min(1), name: z.string().min(1) });
const entrySchema = z.object({ id: savedId<PatchbayAgentId>(), profiles: z.array(profileSchema) });

export type AgentProfile = z.infer<typeof profileSchema>;
type Entry = z.infer<typeof entrySchema>;

export class AgentProfileStore extends GlobalRecordStore<Entry> {
  constructor(kv: KV) {
    super(kv, STORAGE_KEYS.agentProfiles, entrySchema);
  }

  profilesOf(patchbayAgentId: PatchbayAgentId): readonly AgentProfile[] {
    return this.get(patchbayAgentId)?.profiles ?? [];
  }

  /** The agent's profiles, whole — none removes its record. */
  async setProfiles(patchbayAgentId: PatchbayAgentId, profiles: readonly AgentProfile[]): Promise<void> {
    if (profiles.length === 0) await this.remove(patchbayAgentId);
    else await this.upsert({ id: patchbayAgentId, profiles: [...profiles] });
  }
}

/** Which profile this window runs each agent with — the profile's id, never
 * a value; none is the agent's own default. The workspace's: one window can
 * run an agent on one account while another runs it on another. */
export class AgentProfileChoiceStore {
  constructor(private readonly kv: KV) {}

  private all(): Record<string, string> {
    const stored = this.kv.get<unknown>(STORAGE_KEYS.agentProfileChoice);
    if (typeof stored !== "object" || stored === null) return {};
    return Object.fromEntries(Object.entries(stored).filter((e): e is [string, string] => typeof e[1] === "string"));
  }

  get(patchbayAgentId: PatchbayAgentId): string | null {
    return this.all()[patchbayAgentId] ?? null;
  }

  async set(patchbayAgentId: PatchbayAgentId, profileId: string | null): Promise<void> {
    const { [patchbayAgentId]: _was, ...rest } = this.all();
    await this.kv.update(STORAGE_KEYS.agentProfileChoice, profileId === null ? rest : { ...rest, [patchbayAgentId]: profileId });
  }

  stored(): unknown {
    return this.kv.get(STORAGE_KEYS.agentProfileChoice);
  }

  async wipe(): Promise<void> {
    await this.kv.update(STORAGE_KEYS.agentProfileChoice, undefined);
  }
}
