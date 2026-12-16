// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The frame around a request waiting on the user, and the buttons that
// answer it: while the keyboard is in the frame, each answer shows its
// number and that key picks it.
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import type { PatchbayAskId } from "../../shared/ids";
import { askKey } from "./ask-key";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Where the keyboard goes when it leaves an ask: the composer. */
export const LeaveAsk = createContext<() => void>(() => {});

/** Where digits are typed, not picks. */
const FIELD = 'input, textarea, select, [role="combobox"], [contenteditable="true"]';

export function AskFrame({ id, open, className = "", children }: { id: PatchbayAskId; /** Still waiting: a settled one takes no keys. */ open: boolean; className?: string; children: ReactNode }) {
  const leave = useContext(LeaveAsk);
  return (
    <div
      data-ask={id}
      className={`group/ask rounded-lg -outline-offset-1 [counter-reset:answer] focus:outline-1 focus:outline-ring ${className}`}
      tabIndex={open ? -1 : undefined}
      onKeyDown={(e) => {
        const frame = e.currentTarget;
        const at = e.target as Element;
        // React sends keys from a menu this ask opened here too, though it
        // stands outside the frame: those are the menu's.
        if (!open || e.defaultPrevented || !frame.contains(at)) return;
        const meant = askKey({
          key: e.key,
          modified: e.ctrlKey || e.altKey || e.metaKey,
          repeat: e.repeat,
          composing: e.nativeEvent.isComposing,
          inField: at.matches(FIELD),
        });
        if (meant === null) return;
        if (meant !== "leave") {
          const answer = frame.querySelectorAll<HTMLButtonElement>("[data-answer]")[meant - 1];
          if (answer === undefined || answer.disabled) return;
          answer.click();
        }
        e.preventDefault();
        leave();
      }}
    >
      {children}
    </div>
  );
}

/** A button that answers an ask. Its number takes no room of its own, so
 * nothing moves under the pointer when focus comes. */
export function AnswerButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      size="sm"
      data-answer=""
      className={cn(
        "relative [counter-increment:answer] before:absolute before:top-0.5 before:left-1 before:hidden before:text-[9px] before:leading-none before:opacity-80 before:content-[counter(answer)]",
        "group-focus-within/ask:before:block group-has-[:is(input,textarea,[role=combobox]):focus]/ask:before:hidden",
        className,
      )}
      {...props}
    />
  );
}
