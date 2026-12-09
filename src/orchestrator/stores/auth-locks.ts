// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Persisted auth locks (auth-evidence.ts), keyed by agent. Machine
// store: a logout or a wire auth_required is a fact about this machine's
// credentials, not about a workspace — and it must survive window reloads,
// or an autoConnect + lazy-auth probe would launder a witnessed logout
// into "logged in". Not a cache of readable reality: the wire has no auth
// query; the witnessed event is the only record there is.
//
// Known limitation, shared with every machine store: FileKV is
// last-write-wins at key granularity across concurrent VS Code windows —
// two windows writing locks for different agents can clobber each other's
// entry. Accepted for now (the whole store family has this shape and a
// single-window flow is the overwhelming case); a merge-on-write FileKV is
// the visible extension point if multi-window auth flows become real.
import { z } from "zod";
import { savedId } from "./saved-id";
import type { AuthLock } from "../auth-evidence";
import { GlobalRecordStore } from "./global-record-store";
import type { KV } from "./kv";
import type { PatchbayAgentId } from "../../shared/ids";
import { STORAGE_KEYS } from "./storage-keys";

const authLockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("loggedOut"), reason: z.string(), at: z.string() }),
  z.object({
    kind: z.literal("authRequired"),
    method: z.string(),
    reason: z.union([z.string(), z.null()]),
    at: z.string(),
  }),
]);

const authLockEntrySchema = z.object({
  id: savedId<PatchbayAgentId>(),
  lock: authLockSchema,
});
export type AuthLockEntry = z.infer<typeof authLockEntrySchema>;

const KEY = STORAGE_KEYS.authLocks;

/** A lock's key: the agent's id for its default profile — the key a lock
 * always had, so none stored before moves — and the agent's id with the
 * profile's for another: one account's expired sign-in doesn't lock the
 * agent on another. */
export function lockKeyOf(patchbayAgentId: PatchbayAgentId, profileId: string | null): PatchbayAgentId {
  return (profileId === null ? patchbayAgentId : `${patchbayAgentId}#${profileId}`) as PatchbayAgentId;
}

export class AuthLockStore extends GlobalRecordStore<AuthLockEntry> {
  constructor(kv: KV) {
    super(kv, KEY, authLockEntrySchema);
  }

  lockFor(patchbayAgentId: PatchbayAgentId): AuthLock | null {
    return this.get(patchbayAgentId)?.lock ?? null;
  }
}
