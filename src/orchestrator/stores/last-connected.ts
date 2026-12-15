// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The agents left connected in this workspace — what the next window starts
// with, beside the agents flagged auto-connect. Kept as the "last open
// session" pointer is: written the moment it changes, never at shutdown,
// and good at any age. An agent enters once it runs, and leaves by the
// user's own stop — Stop, Remove, Log out — or a crash; the stops of the
// window's end, an erase or an import leave it in, since none is the user
// letting it go. Nothing is written as the window goes down: VS Code
// cancels a workspace-state write made while its host terminates, and a
// set written then landed only sometimes.
// workspaceState: the working set is a workspace fact (sessions are
// cwd-bound), machine-local, non-sensitive — agent ids only.
import { type KV, rewriteAtOpen } from "./kv";
import type { PatchbayAgentId } from "../../shared/ids";
import { STORAGE_KEYS } from "./storage-keys";

const KEY = STORAGE_KEYS.lastConnected;

/** The ids as stored — or as an older version stored them: the agents
 * running as its window went down, with the time, under `patchbayAgentIds`
 * or, older still, `agentIds`. That was the set as it was left, so its ids
 * are kept, whatever its age. */
function idsOf(stored: unknown): PatchbayAgentId[] {
  const older = typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as Record<string, unknown>) : undefined;
  const ids: unknown = older === undefined ? stored : (older.patchbayAgentIds ?? older.agentIds);
  return Array.isArray(ids) ? ids.filter((id): id is PatchbayAgentId => typeof id === "string") : [];
}

export class LastConnectedStore {
  constructor(private readonly kv: KV) {
    // Once, at construction: an older version's shape is rewritten as the
    // ids it holds.
    const stored = kv.get<unknown>(KEY);
    if (stored !== undefined && !Array.isArray(stored)) rewriteAtOpen(kv.update(KEY, idsOf(stored)));
  }

  list(): PatchbayAgentId[] {
    return idsOf(this.kv.get<unknown>(KEY));
  }

  /** The agent runs. */
  async add(patchbayAgentId: PatchbayAgentId): Promise<void> {
    const ids = this.list();
    if (ids.includes(patchbayAgentId)) return;
    await this.kv.update(KEY, [...ids, patchbayAgentId]);
  }

  /** The user stopped it, or it crashed. */
  async drop(patchbayAgentId: PatchbayAgentId): Promise<void> {
    const ids = this.list();
    if (!ids.includes(patchbayAgentId)) return;
    await this.kv.update(KEY, ids.filter((id) => id !== patchbayAgentId));
  }

  /** "Disconnect & erase all data". */
  async wipe(): Promise<void> {
    await this.kv.update(KEY, undefined);
  }
}
