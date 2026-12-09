// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What patchbay declares to every agent, and the used-proof table — the one
// place that knows how each row gets marked used. Declared ≠ used: declared
// is what the agent claims at initialize (its reader fills the declared
// table), refreshed every connect; used is proven by CAPABILITY_PROOFS
// below, consulted at pool.ts's wire chokepoints and by the auth authority.
import { methods, type ClientCapabilities, type PromptRequest } from "./acp";
import type { CapabilityMatrix, CapabilityRowId, DeclaredCapabilities, PreferencesView } from "../shared/protocol";
import type { AuthEvidence } from "./auth-evidence";
import { clientMetaWire } from "./meta";

/**
 * What patchbay itself declares to every agent — the single source for both
 * the wire claim (`clientCapabilitiesWire`, sent at initialize) and the
 * matrix's client-side cells (`matrixFromDeclared`), so the two can never
 * drift. Each elicitation mode is declared on its own and only once its
 * path is wired end to end — declaring one earlier would be the exact lie
 * the capability rule exists to prevent.
 */
const CLIENT_DECLARES: {
  fs: boolean;
  terminal: boolean;
  /** Form mode: the agent asks a question, the card collects the answer. */
  elicitationForm: boolean;
  /** URL mode: the agent sends the user to a page (OAuth and the like). */
  elicitationUrl: boolean;
  sessionConfigOptions: boolean;
  /** The agent reports context compactions as their own updates — shown
   * as a divider in the transcript, live and on replay. */
  sessionCompaction: boolean;
  /** The agent tells the user things outside its answer as notices —
   * shown as a line in the transcript, never folded into the reply. */
  sessionNotices: boolean;
  /** The agent names positions in a session's history it can act at —
   * placed on the transcript, a fork cursor before a prompt is where the
   * prompt can be edited. */
  sessionCursors: boolean;
  /** The agent may show the sub-agents its sessions start: each one's
   * updates and requests are attributed to it inside its session, it is
   * judged by the session's rules over its own root set, and only a
   * granted cancel reaches it. */
  subagents: boolean;
  /** Plan operations: the agent may keep several plans, each by its id — a
   * checklist or a markdown document — and remove one. */
  plan: boolean;
  authTerminal: boolean;
} = {
  fs: true,
  terminal: true,
  elicitationForm: true,
  elicitationUrl: true,
  // Agents MUST only offer terminal-type auth methods to a client that
  // declares this, so declaring is what makes the surface reachable at all
  // — true because the executor is wired (the orchestrator's terminal
  // login path).
  authTerminal: true,
  // Stabilized in SDK 1.2.1: patchbay consumes config
  // options end to end — knobs.ts normalizes select AND boolean types — so
  // not declaring was the honesty gap in reverse: an agent honoring
  // "omitted = unsupported" would have withheld the whole knob surface. No
  // matrix row: the row list is hand-picked,
  // and this claim's visible proof is the composer knob strip itself.
  sessionConfigOptions: true,
  // No matrix row either: the transcript's compaction divider is the
  // claim's visible proof.
  sessionCompaction: true,
  // Nor here: the transcript's notice line is the proof.
  sessionNotices: true,
  // Nor here: a sent prompt's Edit is the proof. Unstable (the
  // session-cursors RFD), read with the RFD's rules.
  sessionCursors: true,
  // Nor here: no agent-side claim exists to set it against — the first
  // sub-agent an agent announces is the proof, and the sub-agents chip
  // shows it. Declared only because every request and update a sub-agent
  // makes routes to it: without that, declaring would turn the agent's
  // delegated work into requests refused for an unknown session.
  subagents: true,
  // No matrix row: the plan chips are the claim's visible proof. Declared
  // only because both kinds show and removal is honored — declaring alone
  // would move an agent's checklist to an update patchbay didn't read.
  plan: true,
};

/** What the user decides patchbay declares — read when an agent starts, so
 * a change reaches an agent at its next start. Prompt suggestions: the
 * composer offers the prompts the agent predicts (text and file links, the
 * kinds every agent takes); declaring them costs the agent a model call per
 * turn, so the user may decline. No matrix row: the suggestion offered in
 * the composer is the claim's visible proof. */
export type ClientChoices = Pick<PreferencesView, "promptSuggestions">;

/** CLIENT_DECLARES in its wire form, with the user's choices. Elicitation is
 * object-shaped, one key per mode: a mode patchbay does not present is left
 * out entirely, which is how ACP says "unsupported" — an agent then never
 * sends that mode. */
export function clientCapabilitiesWire(choices: ClientChoices): ClientCapabilities {
  const meta = clientMetaWire();
  const session = sessionWire(choices);
  return {
    fs: { readTextFile: CLIENT_DECLARES.fs, writeTextFile: CLIENT_DECLARES.fs },
    terminal: CLIENT_DECLARES.terminal,
    ...(Object.keys(elicitationWire()).length > 0 ? { elicitation: elicitationWire() } : {}),
    ...(Object.keys(session).length > 0 ? { session } : {}),
    ...(CLIENT_DECLARES.authTerminal ? { auth: { terminal: true } } : {}),
    ...(CLIENT_DECLARES.subagents ? { subagents: {} } : {}),
    ...(CLIENT_DECLARES.plan ? { plan: {} } : {}),
    // Adopted _meta extensions (meta.ts — the declare flags there are the
    // single source; nothing here names a key).
    ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
  };
}

/** The declared session surfaces, exactly as they ride initialize. */
function sessionWire(choices: ClientChoices): {
  configOptions?: { boolean: Record<string, never> };
  compaction?: Record<string, never>;
  notices?: Record<string, never>;
  cursors?: Record<string, never>;
  promptSuggestions?: Record<string, never>;
} {
  return {
    // `{ boolean: {} }` = "agents may include type:'boolean' entries" —
    // knobs.ts supports them, so the claim is the truth.
    ...(CLIENT_DECLARES.sessionConfigOptions ? { configOptions: { boolean: {} } } : {}),
    ...(CLIENT_DECLARES.sessionCompaction ? { compaction: {} } : {}),
    ...(CLIENT_DECLARES.sessionNotices ? { notices: {} } : {}),
    ...(CLIENT_DECLARES.sessionCursors ? { cursors: {} } : {}),
    // `{}`: text and file links only — the composer holds no other kind.
    ...(choices.promptSuggestions ? { promptSuggestions: {} } : {}),
  };
}

/** The declared modes, exactly as they ride initialize. */
function elicitationWire(): { form?: Record<string, never>; url?: Record<string, never> } {
  return {
    ...(CLIENT_DECLARES.elicitationForm ? { form: {} } : {}),
    ...(CLIENT_DECLARES.elicitationUrl ? { url: {} } : {}),
  };
}

function cell(declared: boolean): { declared: boolean; used: boolean } {
  return { declared, used: false };
}

/**
 * Builds the full capability matrix (the hand-picked row list) from the
 * agent's declared table. Fired fresh on every connect, so every cell starts
 * at used=false — reset-on-reconnect falls out of always replacing the
 * whole matrix, never patching it in place.
 */
export function matrixFromDeclared(declared: DeclaredCapabilities): CapabilityMatrix {
  return {
    "fs.readTextFile": cell(CLIENT_DECLARES.fs),
    "fs.writeTextFile": cell(CLIENT_DECLARES.fs),
    terminal: cell(CLIENT_DECLARES.terminal),
    // One row for the feature: declared once patchbay presents any mode,
    // used when an agent actually asks.
    elicitation: cell(Object.keys(elicitationWire()).length > 0),
    // MCP-level (not ACP) capability of the agent's own MCP client, only
    // observable once the local MCP server exists to capture that handshake.
    "resources.subscribe": cell(false),
    "prompt.image": cell(declared.promptImage),
    "prompt.audio": cell(declared.promptAudio),
    "prompt.embeddedContext": cell(declared.promptEmbeddedContext),
    "session.fork": cell(declared.sessionFork),
    "session.load": cell(declared.loadSession),
    "session.resume": cell(declared.sessionResume),
    "session.list": cell(declared.sessionList),
    "session.delete": cell(declared.sessionDelete),
    "session.close": cell(declared.sessionClose),
    "session.title": cell(declared.sessionTitle),
    "session.additionalDirectories": cell(declared.sessionAdditionalDirectories),
    "mcp.http": cell(declared.mcpHttp),
    "mcp.sse": cell(declared.mcpSse),
    // No initialize-time claim exists for these — only ever observed directly.
    usage: cell(false),
    concurrentSessions: cell(false),
    // Declared the moment authMethods is non-empty; used only once the
    // auth path demonstrably fired (CAPABILITY_PROOFS above — an
    // authenticate round trip, or the auth authority clearing a lock).
    auth: cell(declared.authMethods.length > 0),
    "auth.logout": cell(declared.authLogout),
    "auth.status": cell(declared.authStatus),
  };
}

// ── used-proof table ─────────────────────────────────────────────────────────
// Marking a row used is centralized: pool.ts
// observes wire facts at three chokepoints — an agent RPC resolving, an
// incoming client request handled, a session/update kind tag arriving — and
// the auth authority reports a lock it cleared; each asks `rowsProvenBy`
// which rows the fact proves. No row name ever appears
// at a call site: adding a CapabilityRowId forces an entry here (the Record
// is exhaustive) and nowhere else. An empty entry means no wire path pool.ts
// can observe yet — the comment beside it says why.

/** One way a row is proven used on the wire. */
export type CapabilityProof =
  | {
      /** An outgoing agent RPC resolved without error. */
      via: "agentRequest";
      method: string;
      /** Extra condition on the successful call (e.g. the prompt actually
       * carried an image block). `prior` is the connection as it stood when
       * the call was made — session count, and the declared table for rows
       * whose wire field rides requests unconditionally (a success must not
       * upgrade a claim the agent never made). Omitted = the method
       * resolving is enough. */
      when?: (
        params: unknown,
        prior: { sessionCount: number; declared: DeclaredCapabilities | null },
      ) => boolean;
    }
  | {
      /** The agent called one of patchbay's client methods and the handler
       * answered — resolved, or refused on purpose (client-replies.ts): a
       * rejected write or command is the gate working, which *is* the
       * brokered path firing. A fault never marks. */
      via: "clientRequest";
      method: string;
    }
  | {
      /** A session/update notification arrived with this kind tag. */
      via: "sessionUpdate";
      updateKind: string;
    }
  | {
      /** The auth authority cleared a lock on this evidence (with this
       * method, for an RPC's). */
      via: "lockCleared";
      by: AuthEvidence["kind"];
      method?: string;
    };

/** The capability is about the *field*, not any one method — proven the
 * moment any lifecycle request actually carried extra roots. */
const carriesAdditionalDirectories = (params: unknown): boolean => {
  const dirs = (params as { additionalDirectories?: readonly string[] }).additionalDirectories;
  return Array.isArray(dirs) && dirs.length > 0;
};

const promptCarries =
  (blockType: "image" | "audio" | "resource") =>
  (params: unknown): boolean =>
    (params as PromptRequest).prompt.some((block) => block.type === blockType);

const CAPABILITY_PROOFS: Readonly<Record<CapabilityRowId, readonly CapabilityProof[]>> = {
  "fs.readTextFile": [{ via: "clientRequest", method: methods.client.fs.readTextFile }],
  "fs.writeTextFile": [{ via: "clientRequest", method: methods.client.fs.writeTextFile }],
  terminal: [{ via: "clientRequest", method: methods.client.terminal.create }],
  // Fires the moment the elicitation handler is registered — no table change needed then.
  elicitation: [{ via: "clientRequest", method: methods.client.elicitation.create }],
  // MCP-side: observable only in the local MCP server's handshake with the
  // agent's own MCP client, not on the ACP wire.
  "resources.subscribe": [],
  // The sessions store only sends these block types where declared (the
  // resource-link fallback otherwise), so a mark can't outrun the claim.
  "prompt.image": [
    { via: "agentRequest", method: methods.agent.session.prompt, when: promptCarries("image") },
  ],
  "prompt.audio": [
    { via: "agentRequest", method: methods.agent.session.prompt, when: promptCarries("audio") },
  ],
  "prompt.embeddedContext": [
    { via: "agentRequest", method: methods.agent.session.prompt, when: promptCarries("resource") },
  ],
  "session.fork": [{ via: "agentRequest", method: methods.agent.session.fork }],
  "session.load": [{ via: "agentRequest", method: methods.agent.session.load }],
  "session.resume": [{ via: "agentRequest", method: methods.agent.session.resume }],
  "session.list": [{ via: "agentRequest", method: methods.agent.session.list }],
  "session.delete": [{ via: "agentRequest", method: methods.agent.session.delete }],
  "session.close": [{ via: "agentRequest", method: methods.agent.session.close }],
  "session.title": [{ via: "agentRequest", method: methods.agent.session.setTitle }],
  // The pool puts the field on a lifecycle request only when the agent
  // advertises it (the spec's MUST), so a request that carried directories
  // and resolved is by construction a declaring agent honoring the field.
  "session.additionalDirectories": (
    [
      methods.agent.session.new,
      methods.agent.session.load,
      methods.agent.session.resume,
      methods.agent.session.fork,
    ] as const
  ).map((method) => ({
    via: "agentRequest" as const,
    method,
    when: carriesAdditionalDirectories,
  })),
  // Proof would be the agent connecting to an attached http/sse server —
  // not visible on the ACP wire.
  "mcp.http": [],
  "mcp.sse": [],
  usage: [{ via: "sessionUpdate", updateKind: "usage_update" }],
  concurrentSessions: [
    // A second session opening on a connection already serving one…
    {
      via: "agentRequest",
      method: methods.agent.session.new,
      when: (_params, prior) => prior.sessionCount > 0,
    },
    // …and a fork always proves it — the parent already rides the connection.
    { via: "agentRequest", method: methods.agent.session.fork },
  ],
  // The auth *path* firing is the proof — an authenticate round trip on an
  // agent that actually declares methods. session/new succeeding is
  // deliberately NOT a proof: lazy-auth agents pass it while logged out,
  // so it would mark a path that never fired. A lock cleared by an
  // affirmative auth action — an authenticate round trip, or a terminal
  // login exiting 0 — is auth demonstrably working too. Other clears (a
  // completed prompt, a same-method contradiction) honestly end the lock
  // but never exercised patchbay's auth path: a transient -32000 healing
  // itself must not mark the row used.
  auth: [
    {
      via: "agentRequest",
      method: methods.agent.authenticate,
      when: (_params, prior) => (prior.declared?.authMethods.length ?? 0) > 0,
    },
    { via: "lockCleared", by: "loginOk" },
    { via: "lockCleared", by: "rpcOk", method: methods.agent.authenticate },
  ],
  "auth.logout": [{ via: "agentRequest", method: methods.agent.logout }],
  "auth.status": [{ via: "agentRequest", method: methods.agent.auth.status }],
};

/** Rows whose used/suspect state may legitimately outrun the initialize
 * claim — no wire declaration exists (usage, concurrentSessions, the
 * MCP-side rows) or the proof can fire while the claim is absent (auth: a
 * lock clearing on an agent with empty authMethods — Auggie's shape). The
 * persisted-cache restore consults this: every other row's cached
 * used/suspect is honored only while the fresh connect still makes the
 * claim — a path proven on a connect that offered it says nothing of one
 * that doesn't, and the matrix would show it used beside a claim that's
 * gone. */
export const USED_MAY_OUTRUN_CLAIM: ReadonlySet<CapabilityRowId> = new Set<CapabilityRowId>([
  "resources.subscribe",
  "usage",
  "concurrentSessions",
  "auth",
]);

/** One wire fact, as observed by a pool.ts chokepoint — or a lock the auth
 * authority cleared, with the evidence it cleared it on. */
export type WireFact =
  | {
      via: "agentRequest";
      method: string;
      params: unknown;
      priorSessionCount: number;
      declared: DeclaredCapabilities | null;
    }
  | { via: "clientRequest"; method: string }
  | { via: "sessionUpdate"; updateKind: string }
  | { via: "lockCleared"; evidence: AuthEvidence };

/** The rows this fact proves used — pure, so it's testable without a pool. */
export function rowsProvenBy(fact: WireFact): CapabilityRowId[] {
  const rows: CapabilityRowId[] = [];
  for (const row of Object.keys(CAPABILITY_PROOFS) as CapabilityRowId[]) {
    const proven = CAPABILITY_PROOFS[row].some((proof) => {
      if (proof.via !== fact.via) return false;
      switch (proof.via) {
        case "agentRequest": {
          const f = fact as Extract<WireFact, { via: "agentRequest" }>;
          return (
            proof.method === f.method &&
            (proof.when?.(f.params, {
              sessionCount: f.priorSessionCount,
              declared: f.declared,
            }) ?? true)
          );
        }
        case "clientRequest":
          return proof.method === (fact as Extract<WireFact, { via: "clientRequest" }>).method;
        case "sessionUpdate":
          return (
            proof.updateKind === (fact as Extract<WireFact, { via: "sessionUpdate" }>).updateKind
          );
        case "lockCleared": {
          const { evidence } = fact as Extract<WireFact, { via: "lockCleared" }>;
          return (
            proof.by === evidence.kind &&
            (proof.method === undefined || ("method" in evidence && evidence.method === proof.method))
          );
        }
      }
    });
    if (proven) rows.push(row);
  }
  return rows;
}
