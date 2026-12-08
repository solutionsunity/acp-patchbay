// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Top bar: current-session agent indicator, the other sessions' attention
// read-out (passed in as children), the mark that commands run unasked,
// errors chip, session/new buttons. The
// agent chip is a read-out, not a picker — agent choice happens where it
// matters, in the new-chat flow; beside its name, the version chip — the
// upgrade itself while the agent has a newer version; and the layout
// switch — the chat here, or the sessions list here with each chat in a
// tab. Settings lives in the
// native view title bar (package.json view/title), not here. The usage
// gauge lives in the composer's stats strip (composer/stats.tsx).
import type { ReactNode } from "react";
import type { AgentSummary, CommandPolicyView, PermissionPolicyView, SessionsLayout } from "../../shared/protocol";
import { UnaskedChip } from "./unasked-chip";
import { versionChip } from "../shared/agent-work";
import { Dot } from "../shared/dot";
import { ErrorsChip } from "../shared/errors-chip";
import { Icon } from "../shared/icon";
import { VersionChip } from "../shared/version-chip";
import { Button } from "@/components/ui/button";

export function Header(props: {
  agent: AgentSummary | null;
  onUpgrade(): void;
  /** The view's layout, and its switch. In the list the Sessions button
   * is left out: the list it opens is the view. */
  layout: SessionsLayout;
  onLayout(layout: SessionsLayout): void;
  onSessions(): void;
  onNew(): void;
  /** What stands around the command rules here, and what the agent's own
   * requests get — the header says so while either lets something through
   * without asking. */
  commandPolicy: CommandPolicyView;
  permissionPolicy: PermissionPolicyView;
  onStopAlwaysAllow(): void;
  onOpenTrust(section: "commands" | "permissions"): void;
  children?: ReactNode;
}) {
  const list = props.layout === "list";
  const switchTitle = list ? "Show the chat here" : "Show the sessions list here, each chat in a tab";
  const chip = versionChip(props.agent ?? undefined);
  return (
    <div className="hdr">
      {props.agent !== null && (
        <div className="agent-chip" title="Current session's agent">
          <Dot status={props.agent.status} />
          <span className="name">{props.agent.name}</span>
          {chip !== null && <VersionChip agentName={props.agent.name} chip={chip} onUpgrade={props.onUpgrade} />}
        </div>
      )}
      {/* two spacers center the read-out in the free space — where the eye
          finds it when it appears, not tucked among the buttons */}
      <div className="spacer" />
      {props.children}
      <div className="spacer" />
      <UnaskedChip commands={props.commandPolicy} permissions={props.permissionPolicy} onStop={props.onStopAlwaysAllow} onOpen={props.onOpenTrust} />
      <ErrorsChip />
      <Button variant="ghost" size="icon" className="h-6 w-6" title="New session" aria-label="New session" onClick={props.onNew}>
        <Icon name="add" />
      </Button>
      {!list && (
        <Button variant="ghost" size="icon" className="h-6 w-6" title="Sessions" aria-label="Sessions" onClick={props.onSessions}>
          <Icon name="history" />
        </Button>
      )}
      {/* last, so it sits in one place in both layouts: a click there and
          back never moves the pointer */}
      <Button
        variant="ghost"
        size="icon"
        className="h-6 w-6"
        title={switchTitle}
        aria-label={switchTitle}
        aria-pressed={list}
        onClick={() => props.onLayout(list ? "chat" : "list")}
      >
        <Icon name={list ? "comment-discussion" : "list-unordered"} />
      </Button>
    </div>
  );
}
