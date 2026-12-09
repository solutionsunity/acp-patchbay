// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Every name patchbay keeps data under outside its own files: the keys of
// VS Code's state (the machine and workspace stores) and the key families
// of its secret storage. They are the on-disk contract — a renamed key
// reads as nothing, and what the user had under the old one is lost — so
// each is spelled here once, and every store reads its own from here.

/** The state keys, by what each holds. A record whose stored shape changes
 * moves to a new key: every window on this machine shares the store, one
 * not yet reloaded still runs the version before, and that version writes
 * back only the fields it knows. */
export const STORAGE_KEYS = {
  agents: "acpPatchbay.agentConfigs",
  /** The agents as 0.88 and before kept them — still written by a window
   * on such a version. Read once, to fill `agents` where it is empty. */
  agentsBefore090: "acpPatchbay.agents",
  lastKnobs: "acpPatchbay.lastKnobs",
  mcpServers: "acpPatchbay.mcpServers",
  /** The MCP servers as 0.88 and before kept them, each switched on or off
   * everywhere — still written by a window on such a version. Read once, to
   * fill `mcpServers` where it is empty. */
  mcpServersBefore090: "acpPatchbay.integrations",
  preferences: "acpPatchbay.preferences",
  machineCommandRules: "acpPatchbay.commandRulesMachine",
  /** This machine's command rules as 0.90 and before kept them, each for
   * every agent — still written by a window on such a version, which
   * would read a rule for one agent as a rule for all. Read once, to fill
   * `machineCommandRules` where it is empty. */
  machineCommandRulesBefore092: "acpPatchbay.machineCommandRules",
  /** This machine's choices around the command rules: the always-allow
   * switch, and what a command no rule decides gets. */
  machineCommandPolicy: "acpPatchbay.commandPolicyMachine",
  /** This machine's answers to an agent's own requests, by kind. */
  machinePermissionPolicy: "acpPatchbay.permissionPolicyMachine",
  machineWriteScope: "acpPatchbay.writeScopeMachine",
  /** This machine's file-write places as 0.90 and before kept them —
   * read once, to fill `machineWriteScope` where it is empty. */
  machineWriteScopeBefore092: "acpPatchbay.machineWriteScope",
  savedRoots: "acpPatchbay.savedRootList",
  /** The folders 0.88 and before saved for every workspace — read once, to
   * fill `savedRoots` where it is empty. */
  savedRootsBefore090: "acpPatchbay.machineSavedRoots",
  usedCapabilities: "acpPatchbay.usedCapabilities",
  authLocks: "acpPatchbay.authLocks",
  /** Each agent's env profiles, by name — their values are secrets. */
  agentProfiles: "acpPatchbay.agentProfiles",
  sessionContinuity: "acpPatchbay.sessionRows",
  /** The sessions' rows as 0.90 and before kept them, a held prompt's
   * attachments without a place in its words — still written by a window
   * on such a version. Read once, to fill `sessionContinuity` where it is
   * empty. */
  sessionContinuityBefore092: "acpPatchbay.sessionContinuity",
  spawnRegistry: "acpPatchbay.spawnRegistry",
  defaultAgentFolded: "acpPatchbay.defaultAgentFolded",
  legacyStateRecovery: "acpPatchbay.legacyStateRecovery",
  permissionRules: "acpPatchbay.workspaceRules",
  /** A workspace's rules and write answers as 0.90 and before kept them
   * in its workspaceState — read once, to fill `permissionRules` where it
   * is empty. */
  permissionRulesBefore092: "acpPatchbay.permissionRules",
  /** A workspace's own choices around the command rules, in its
   * workspaceState. */
  commandPolicy: "acpPatchbay.commandPolicy",
  /** A workspace's own answers to an agent's own requests, by kind, in its
   * workspaceState. */
  permissionPolicy: "acpPatchbay.permissionPolicy",
  /** A workspace's own saved folders, as 0.88 and before kept them in its
   * workspaceState — moved into `savedRoots`, for that workspace, the first
   * time it opens on a later version. */
  workspaceSavedRootsBefore090: "acpPatchbay.savedRoots",
  lastConnected: "acpPatchbay.lastConnected",
  lastActiveSession: "acpPatchbay.lastActiveSession",
  /** Which env profile this workspace runs each agent with, in its
   * workspaceState. */
  agentProfileChoice: "acpPatchbay.agentProfileChoice",
  seenVersion: "acpPatchbay.seenVersion",
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

/** The secret-storage key families: each secret sits at
 * `<family>.<id>.<what>` — an agent's env, an MCP server's env and token. */
export const SECRET_FAMILIES = {
  agent: "acpPatchbay.agent",
  /** An agent's env profile: `<family>.<agent id>.<profile id>.env`. */
  agentProfile: "acpPatchbay.agentProfile",
  mcpServer: "acpPatchbay.integration",
} as const;
