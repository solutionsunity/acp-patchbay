// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// shadcn/ui Select — source-copied; Codicons, not Lucide.
import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";

import { cn } from "@/lib/utils";
import { Icon } from "@/shared/icon";
import { isListKey, listStep, pageOf } from "@/shared/list-keys";

const Select = SelectPrimitive.Root;
const SelectGroup = SelectPrimitive.Group;
/** Radix drops a className given to the value, so the trigger styles it by
 * this slot. */
function SelectValue(props: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

/** A select trigger's look — also worn by a searchable list's trigger, so
 * the two read as one control. Sized to its value, never past the box it
 * sits in: a value too long for it is cut short with an ellipsis — the open
 * list shows it whole. */
const SELECT_TRIGGER =
  "flex h-7 w-fit min-w-0 max-w-full items-center justify-between gap-1.5 whitespace-nowrap rounded-md border border-input bg-transparent px-2 py-1 text-sm text-foreground shadow-sm focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-input-placeholder *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate";

function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(SELECT_TRIGGER, className)}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <span className="shrink-0 text-muted-foreground">
          <Icon name="chevron-down" />
        </span>
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

/** A select's open list, keyed as every list is (the shared list-key
 * rule) — Radix's own keys stop at the ends and know no Page Up or Page
 * Down, so these keys move the focus here, ahead of Radix. */
function SelectContent({ className, children, position = "popper", onKeyDown, ...props }: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        onKeyDown={(e) => {
          onKeyDown?.(e);
          const key = e.key;
          if (e.defaultPrevented || !isListKey(key) || e.altKey || e.ctrlKey || e.metaKey) return;
          const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]:not([data-disabled])')];
          const at = items.findIndex((item) => item === document.activeElement);
          const to = items[listStep(key, at, items.length, pageOf(e.currentTarget.querySelector("[data-radix-select-viewport]"), items[0]))];
          if (to === undefined) return;
          e.preventDefault();
          to.focus();
          to.scrollIntoView({ block: "nearest" });
        }}
        className={cn(
          "relative z-50 max-h-[min(24rem,var(--radix-select-content-available-height))] min-w-[min(8rem,var(--radix-select-content-available-width))] max-w-[var(--radix-select-content-available-width)] overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-md",
          position === "popper" && "data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1",
          className,
        )}
        position={position}
        {...props}
      >
        <SelectPrimitive.Viewport
          className={cn("p-1", position === "popper" && "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)]")}
        >
          {children}
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("px-2 py-1 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

/** `description`: a line under the option, in the list only — the chosen
 * value shows its text alone. */
function SelectItem({
  className,
  children,
  description,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & { description?: string }) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default select-none flex-col items-start rounded-sm py-1 pl-2 pr-7 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
      {...props}
    >
      <span className="absolute right-2 top-1.5 flex h-3.5 w-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Icon name="check" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      {description !== undefined && <span className="select-item-description text-[11px] text-muted-foreground">{description}</span>}
    </SelectPrimitive.Item>
  );
}

export { Select, SelectGroup, SelectLabel, SelectValue, SelectTrigger, SelectContent, SelectItem, SELECT_TRIGGER };
