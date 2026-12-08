// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// A choice from a list long enough to search: a select's trigger opening a
// list with a search field, always shown. The field narrows the list as it
// is typed, by words (searchMatches): an entry's label, its description, its
// value and its group's name are searched — and says so when nothing
// matches. It only changes what is shown: nothing is picked until an entry
// is, and closing the list leaves the value as it was. Every open starts
// from the whole list.
import { useState } from "react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SELECT_TRIGGER } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Icon } from "./icon";
import { searchMatches } from "./search-match";

export type SearchEntry = { value: string; label: string; description?: string };
/** Entries the list shows under a heading — a provider's models. */
export type SearchGroup = { name: string; entries: readonly SearchEntry[] };

export function SearchSelect(props: {
  /** In the order they're offered: loose entries and named groups. */
  items: readonly (SearchEntry | SearchGroup)[];
  value: string;
  onPick(value: string): void;
  /** What the entries are, as the field and its empty state name them. */
  noun: string;
  /** The trigger's accessible name. */
  label: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const current = props.items.flatMap((i) => ("entries" in i ? i.entries : [i])).find((e) => e.value === props.value);

  const entry = (e: SearchEntry, group?: string) => (
    <CommandItem
      key={e.value}
      value={e.value}
      keywords={[e.label, ...(e.description !== undefined ? [e.description] : []), ...(group !== undefined ? [group] : [])]}
      className="flex-col items-start pr-7"
      onSelect={() => {
        setOpen(false);
        if (e.value !== props.value) props.onPick(e.value);
      }}
    >
      <span className="absolute right-2 top-1.5 flex h-3.5 w-3.5 items-center justify-center">
        {e.value === props.value && <Icon name="check" />}
      </span>
      <span>{e.label}</span>
      {e.description !== undefined && <span className="select-item-description text-[11px] text-muted-foreground">{e.description}</span>}
    </CommandItem>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" role="combobox" aria-expanded={open} aria-label={props.label} data-slot="select-trigger" className={cn(SELECT_TRIGGER, props.className)}>
          <span className="min-w-0 truncate">{current?.label ?? props.value}</span>
          <span className="shrink-0 text-muted-foreground">
            <Icon name="chevron-down" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="p-0" align="start">
        <Command defaultValue={props.value} filter={(value, search, keywords) => (searchMatches(search, [value, ...(keywords ?? [])]) ? 1 : 0)}>
          <CommandInput placeholder={`Search ${props.noun}s`} value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>{`No ${props.noun} matches “${query}”`}</CommandEmpty>
            {props.items.map((i) =>
              "entries" in i ? (
                <CommandGroup key={`group:${i.name}`} heading={i.name}>
                  {i.entries.map((e) => entry(e, i.name))}
                </CommandGroup>
              ) : (
                entry(i)
              ),
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
