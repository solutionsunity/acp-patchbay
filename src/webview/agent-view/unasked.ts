// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The header's mark that something an agent does is allowed without anyone
// being asked — terminal commands, or the requests an agent makes itself:
// what it says, and what its click does.
import { ALWAYS_ALLOW_COMMANDS, WHEN_NO_RULE_DECIDES } from "../../shared/command-rules";
import { commandsRunUnasked, permissionsAllowedUnasked, type CommandPolicyView, type PermissionPolicyView } from "../../shared/protocol";
import { TOOL_KINDS } from "../../shared/tool-kinds";

export type UnaskedClick = "stopAlwaysAllow" | "openCommands" | "openPermissions";

const CLICK_DOES: Readonly<Record<UnaskedClick, string>> = {
  stopAlwaysAllow: `click to turn "${ALWAYS_ALLOW_COMMANDS}" off`,
  openCommands: "click to open Terminal commands",
  openPermissions: "click to open Permissions",
};

/** What the chip says, and what its click does — null while nothing is
 * allowed unasked. Every reason is said; the click takes the first: the
 * one switch that turns off, else the page that holds the choice. */
export function unaskedChip(commands: CommandPolicyView, permissions: PermissionPolicyView): { title: string; click: UnaskedClick } | null {
  const allowed = permissionsAllowedUnasked(permissions);
  const reasons = [
    ...(commands.alwaysAllow
      ? [`"${ALWAYS_ALLOW_COMMANDS}" is on: every terminal command runs without asking`]
      : commands.unruled === "allow"
        ? [`"${WHEN_NO_RULE_DECIDES}" is allow: terminal commands no rule decides run without asking`]
        : []),
    ...(allowed.length > 0 ? [`Permissions allow ${allowed.map((k) => TOOL_KINDS[k].label).join(", ")} requests without asking`] : []),
  ];
  if (reasons.length === 0) return null;
  const click: UnaskedClick = commands.alwaysAllow ? "stopAlwaysAllow" : commandsRunUnasked(commands) ? "openCommands" : "openPermissions";
  return { title: `${reasons.join("; ")} — ${CLICK_DOES[click]}`, click };
}
