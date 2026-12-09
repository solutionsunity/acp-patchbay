// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Settings shell — left nav + one section at a time.
// Render-only: the open section is host-owned state (state.section), so it
// survives webview disposal and openSettings can deep-link to it; each
// section module owns its markup and wiring. Empty states are honest, never
// placeholders pretending to be data.
import type { SettingsSectionId, SettingsState } from "../../shared/protocol";
import { useActions } from "../shared/actions";
import { ErrorsChip } from "../shared/errors-chip";
import { Icon } from "../shared/icon";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentsSection } from "./agents";
import { AuditSection } from "./audit";
import { DataSection } from "./data";
import { ImportExportSection } from "./import-export";
import { McpServersSection } from "./mcp-servers";
import { MatrixSection } from "./matrix";
import { CommandsSection } from "./commands";
import { EditsSection } from "./edits";
import { PermissionsSection } from "./permissions";
import { PreferencesSection } from "./preferences";
import { RootsSection } from "./roots";

/** Grouped by what the group *is*, not by theme: "This machine" is what's
 * global to this machine (the wiring — agents, MCP servers, the matrix
 * observing them — and behavior preferences; machine store/SecretStorage;
 * Saved roots also carries this workspace's list, beside the machine one),
 * "Trust" is the one trust surface. The nav teaches the placement contract
 * instead of captioning it. */
const NAV_GROUPS = [
  {
    label: "This machine",
    items: [
      { id: "agents", icon: "plug", label: "Agents" },
      { id: "matrix", icon: "table", label: "Capability matrix" },
      { id: "mcpServers", icon: "server", label: "MCP Servers" },
      { id: "preferences", icon: "settings-gear", label: "Preferences" },
      { id: "roots", icon: "root-folder", label: "Saved roots" },
      { id: "importExport", icon: "arrow-swap", label: "Import/Export" },
    ],
  },
  // Formerly two groups (Trust / Transparency) — merged, not deleted: all
  // are facets of the one trust surface (Edits, Terminal commands and
  // Permissions the contract, the one that answers every other request last;
  // Audit the evidence, Data what's held and the way out). The one-verb-per-
  // page discipline lives at page boundaries, where it always actually did.
  {
    label: "Trust",
    items: [
      { id: "edits", icon: "edit", label: "Edits" },
      { id: "commands", icon: "terminal", label: "Terminal commands" },
      { id: "permissions", icon: "shield", label: "Permissions" },
      { id: "audit", icon: "eye", label: "Audit" },
      { id: "data", icon: "database", label: "Data" },
    ],
  },
] as const satisfies ReadonlyArray<{
  label: string;
  items: ReadonlyArray<{ id: SettingsSectionId; icon: string; label: string }>;
}>;

// Every section is in the nav: one missing from it doesn't build.
void (true satisfies [Exclude<SettingsSectionId, (typeof NAV_GROUPS)[number]["items"][number]["id"]>] extends [never] ? true : never);

export function App({ state }: { state: SettingsState }) {
  const send = useActions();
  const section = state.section;

  return (
    <div className="layout">
      <nav className="nav">
        {/* In a narrow editor the nav is a rail of icons; each item's
            tooltip names it there, and only there. */}
        <TooltipProvider delayDuration={150}>
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <div className="grp">{group.label}</div>
              {group.items.map((s) => (
                <Tooltip key={s.id}>
                  <TooltipTrigger asChild>
                    <div
                      className={`it ${section === s.id ? "on" : ""}`}
                      onClick={() => send({ kind: "setSettingsSection", section: s.id })}
                    >
                      <Icon name={s.icon} /> <span className="name">{s.label}</span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="right" className="nav-tip">
                    {s.label}
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          ))}
        </TooltipProvider>
        <ErrorsChip />
        <div className="foot">
          agents &amp; MCP servers: global (this machine)
          <br />
          never repo-committed
          <br />
          credentials: SecretStorage only
        </div>
      </nav>
      <main className="main">
        {section === "agents" && (
          <AgentsSection
            state={state}
            onConnectConfigured={(patchbayAgentId) =>
              send({ kind: "connectAgent", source: { patchbayAgentId } })
            }
            onAddAgent={(source) => send({ kind: "connectAgent", source })}
            onSave={(config, commandLine) => send({ kind: "addOrUpdateAgentConfig", config, commandLine })}
            onRemove={(patchbayAgentId) => send({ kind: "removeAgentConfig", patchbayAgentId })}
            onStop={(patchbayAgentId) => send({ kind: "stopAgent", patchbayAgentId })}
            onRestart={(patchbayAgentId) => send({ kind: "restartAgent", patchbayAgentId })}
            onAuthenticate={(patchbayAgentId, methodId) =>
              send({ kind: "authenticateAgent", patchbayAgentId, methodId })
            }
            onLogout={(patchbayAgentId) => send({ kind: "logoutAgent", patchbayAgentId })}
            onSetProfile={(patchbayAgentId, profileId) => send({ kind: "setAgentProfile", patchbayAgentId, profileId })}
            onSaveProfiles={(patchbayAgentId, profiles) => send({ kind: "saveAgentProfiles", patchbayAgentId, profiles })}
            onUpgrade={(patchbayAgentId) => send({ kind: "upgradeAgent", patchbayAgentId })}
            onReset={(patchbayAgentId) => send({ kind: "resetAgent", patchbayAgentId })}
            onGoBack={(patchbayAgentId) => send({ kind: "goBackAgent", patchbayAgentId })}
            onRefreshRegistry={() => send({ kind: "refreshRegistry" })}
            onBrowseRegistry={() => send({ kind: "browseRegistry" })}
            onReorder={(patchbayAgentIds) => send({ kind: "reorderAgentConfigs", patchbayAgentIds })}
            onEditDefaults={(patchbayAgentId, open) => send({ kind: "editAgentDefaults", patchbayAgentId, open })}
          />
        )}
        {section === "matrix" && <MatrixSection state={state} />}
        {section === "preferences" && (
          <PreferencesSection
            state={state}
            onSet={(patch) => send({ kind: "setPreferences", patch })}
          />
        )}
        {section === "roots" && (
          <RootsSection
            state={state}
            onAdd={(scope) => send({ kind: "pickSavedRoot", scope })}
            onEdit={(path) => send({ kind: "replaceSavedRoot", path })}
            onRemove={(path) => send({ kind: "unsaveRoot", path })}
            onSetWorkspaces={(path, workspaces) => send({ kind: "setSavedRootWorkspaces", path, workspaces })}
          />
        )}
        {section === "importExport" && (
          <ImportExportSection
            state={state}
            onExport={(parts) => send({ kind: "exportConfiguration", parts })}
            onReadImport={(fileName, text) => send({ kind: "readConfigImport", fileName, text })}
            onApplyImport={(importId, take) => send({ kind: "applyConfigImport", importId, take })}
            onDismissImport={(importId) => send({ kind: "dismissConfigImport", importId })}
          />
        )}
        {section === "mcpServers" && (
          <McpServersSection
            state={state}
            onConnectKey={(catalogId, name, token, url, reach) =>
              send({ kind: "connectCatalogKey", catalogId, name, token, url, ...reach })
            }
            onConnectOAuth={(catalogId, name, url, reach) => send({ kind: "connectCatalogOAuth", catalogId, name, url, ...reach })}
            onAddCustom={(card, name, draft, reach, signIn) => send({ kind: "addCustomMcpServer", card, name, draft, ...reach, signIn })}
            onUpdate={(patchbayMcpServerId, draft, signIn) => send({ kind: "updateMcpServer", patchbayMcpServerId, draft, signIn })}
            onCancelConnect={(key) =>
              send({ kind: "cancelMcpServerConnect", key })
            }
            onPasteSignInLink={(key, link) => send({ kind: "pasteSignInLink", key, link })}
            onSetWorkspaces={(patchbayMcpServerId, workspaces) =>
              send({ kind: "setMcpServerWorkspaces", patchbayMcpServerId, workspaces })
            }
            onRemove={(patchbayMcpServerId) => send({ kind: "removeMcpServer", patchbayMcpServerId })}
            onSetRouting={(patchbayMcpServerId, routing) =>
              send({ kind: "setMcpServerRouting", patchbayMcpServerId, routing })
            }
            onSetTransport={(patchbayMcpServerId, transport) =>
              send({ kind: "setMcpServerTransport", patchbayMcpServerId, transport })
            }
            onProbe={(patchbayMcpServerId) => send({ kind: "probeMcpServer", patchbayMcpServerId })}
            onCopy={(patchbayMcpServerId) => send({ kind: "copyMcpServerJson", patchbayMcpServerId })}
            onReorder={(patchbayMcpServerIds) => send({ kind: "reorderMcpServers", patchbayMcpServerIds })}
          />
        )}
        {section === "edits" && (
          <EditsSection
            state={state}
            onSetWriteLocation={(location, layer, on) => send({ kind: "setWriteLocation", location, layer, on })}
            onSetWriteLocationScope={(location, layer, agents) => send({ kind: "setWriteLocationScope", location, layer, agents })}
            onAddWriteFolder={(layer) => send({ kind: "pickWriteFolder", layer })}
          />
        )}
        {section === "commands" && (
          <CommandsSection
            state={state}
            onAddRule={(rule, layer) => send({ kind: "addCommandRule", rule, layer })}
            onRemoveRule={(rule, layer) => send({ kind: "removeCommandRule", rule, layer })}
            onScopeRules={(rules, layer, agents) =>
              send({ kind: "setCommandRulesScope", rules: rules.map(({ kind, pattern }) => ({ kind, pattern })), layer, agents })
            }
            onTest={(line, shell, agent, draft) => send({ kind: "testCommand", line, shell, agent, draft })}
            onAlwaysAllow={(layer, on) => send({ kind: "setAlwaysAllowCommands", layer, on })}
            onUnruled={(layer, verdict) => send({ kind: "setUnruledCommands", layer, verdict })}
          />
        )}
        {section === "permissions" && (
          <PermissionsSection state={state} onSet={(layer, toolKind, verdict) => send({ kind: "setPermissionAnswer", layer, toolKind, verdict })} />
        )}
        {section === "audit" && (
          <AuditSection
            state={state}
            onSetWireLog={(active) => send({ kind: "setWireLog", active })}
          />
        )}
        {section === "data" && (
          <DataSection
            state={state}
            onRefresh={() => send({ kind: "refreshDataInventory" })}
            onEraseAll={() => send({ kind: "eraseAllData" })}
          />
        )}
      </main>
    </div>
  );
}
