// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A request waiting on the user whose card is out of view, above the
// composer: what it asks, and the way to it. It answers here only where its
// line is all the card shows, the native notification's own rule.
import type { OpenAsk } from "../../shared/attention";
import { askNotice } from "../../shared/ask-notice";
import { AskFrame } from "../shared/ask-frame";
import { Icon } from "../shared/icon";
import { AskedByLine, ASK_ICON } from "./chat/blocks";
import { PermissionAnswers } from "./chat/cards";
import { Button } from "@/components/ui/button";

export function AskStrip({ ask, place, of, onGoTo }: { ask: OpenAsk; /** Its place among the session's open asks, from 1. */ place: number; of: number; onGoTo(): void }) {
  const { line, answers } = askNotice(ask);
  const whole = answers.length > 0;
  return (
    <AskFrame id={ask.id} open className="ask-strip mx-2 my-1 border border-warn/40 bg-[var(--pb-panel)] px-2 py-1 text-xs">
      {ask.subagent !== undefined && <AskedByLine asked={ask.subagent} />}
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 text-warn">
          <Icon name={ASK_ICON[ask.kind]} />
        </span>
        {/* what is answered here is read whole before it is answered */}
        <span className={`line min-w-0 flex-1 ${whole ? "max-h-[25vh] overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate"}`} title={line}>
          {line}
        </span>
        {of > 1 && (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {place} of {of}
          </span>
        )}
        <Button variant="outline" size="sm" className="h-6 shrink-0 px-2" title="Go to the request in the chat" onClick={onGoTo}>
          Go to
        </Button>
      </div>
      {whole && ask.kind === "permission" && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          <PermissionAnswers block={ask} />
        </div>
      )}
    </AskFrame>
  );
}
