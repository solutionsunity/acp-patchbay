// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// What each of ACP's tool-call kinds is called where patchbay names one,
// and what it usually covers — the agent decides which kind a call is.
// Every surface that names a kind reads it here.
import type { ToolCallKind } from "./protocol";

export const TOOL_KINDS: Readonly<Record<ToolCallKind, { label: string; hint: string }>> = {
  read: { label: "Read", hint: "Calls the agent marks as read — reading a file or other data." },
  edit: { label: "Edit", hint: "Calls the agent marks as edit — changing a file." },
  delete: { label: "Delete", hint: "Calls the agent marks as delete — removing a file or other data." },
  move: { label: "Move", hint: "Calls the agent marks as move — moving or renaming a file." },
  search: { label: "Search", hint: "Calls the agent marks as search — searching files or other data." },
  execute: {
    label: "Execute",
    hint: "Calls the agent marks as execute — usually shell commands, but some agents also mark running code or browser actions this way.",
  },
  think: { label: "Think", hint: "Calls the agent marks as think — usually its own reasoning or planning steps." },
  fetch: { label: "Fetch", hint: "Calls the agent marks as fetch — usually reaching the network: a web page, an API." },
  switch_mode: {
    label: "Switch mode",
    hint: "Calls the agent marks as switch_mode — changing the session's mode, such as entering plan mode or leaving it with a plan approved.",
  },
  other: { label: "Other", hint: "Calls the agent marks as other, or doesn't mark — anything its own kinds don't name." },
};
