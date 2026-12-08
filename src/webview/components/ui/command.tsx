// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// shadcn/ui Command (cmdk) — source-copied; Codicons, not Lucide.
import * as React from "react";
import { Command as CommandPrimitive } from "cmdk";

import { cn } from "@/lib/utils";
import { Icon } from "@/shared/icon";
import { listStep, pageOf } from "@/shared/list-keys";

/** A searchable list, keyed as every list is (the shared list-key rule):
 * cmdk's arrows go round with `loop`, and its Home and End go to the ends;
 * Page Up and Page Down — which cmdk doesn't take — move a page, stopping
 * at the ends. The highlighted entry is held here, so a page's move can set
 * it; it starts at `defaultValue`. */
function Command({ className, onKeyDown, defaultValue, ...props }: React.ComponentProps<typeof CommandPrimitive>) {
  const [highlighted, setHighlighted] = React.useState(defaultValue ?? "");
  return (
    <CommandPrimitive
      data-slot="command"
      loop
      value={highlighted}
      onValueChange={setHighlighted}
      className={cn("flex h-full w-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground", className)}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented || (e.key !== "PageDown" && e.key !== "PageUp")) return;
        e.preventDefault();
        const items = [...e.currentTarget.querySelectorAll('[cmdk-item]:not([aria-disabled="true"])')];
        const at = items.findIndex((item) => item.getAttribute("data-selected") === "true");
        const to = items[listStep(e.key, at, items.length, pageOf(e.currentTarget.querySelector("[cmdk-list]"), items[0]))];
        const value = to?.getAttribute("data-value");
        if (value != null) {
          setHighlighted(value);
          to?.scrollIntoView({ block: "nearest" });
        }
      }}
      {...props}
    />
  );
}

function CommandInput({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div data-slot="command-input-wrapper" className="flex items-center gap-1.5 border-b border-border px-2">
      <span className="text-muted-foreground">
        <Icon name="search" />
      </span>
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn(
          "flex h-7 w-full bg-transparent py-1 text-sm outline-none placeholder:text-input-placeholder disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      />
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn("max-h-64 overflow-y-auto overflow-x-hidden p-1", className)}
      {...props}
    />
  );
}

function CommandEmpty(props: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return <CommandPrimitive.Empty data-slot="command-empty" className="py-3 text-center text-sm text-muted-foreground" {...props} />;
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn("[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground", className)}
      {...props}
    />
  );
}

function CommandItem({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "relative flex cursor-default select-none items-center gap-1.5 rounded-sm px-2 py-1 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem };
