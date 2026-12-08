// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Shown in the header only while something is allowed without anyone being
// asked. With always-allow on, a click turns it off, at every layer it is
// on; otherwise there is no one switch to flip back — a click opens the
// page that holds the choice.
import type { CommandPolicyView, PermissionPolicyView } from "../../shared/protocol";
import { unaskedChip } from "./unasked";
import { Icon } from "../shared/icon";
import { Button } from "@/components/ui/button";

export function UnaskedChip(props: { commands: CommandPolicyView; permissions: PermissionPolicyView; onStop(): void; onOpen(section: "commands" | "permissions"): void }) {
  const chip = unaskedChip(props.commands, props.permissions);
  if (chip === null) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-6 gap-1 px-1.5 text-[11px] text-warn"
      title={chip.title}
      aria-label={chip.title}
      data-unasked={chip.click}
      onClick={() => (chip.click === "stopAlwaysAllow" ? props.onStop() : props.onOpen(chip.click === "openCommands" ? "commands" : "permissions"))}
    >
      <Icon name="unlock" /> unasked
    </Button>
  );
}
