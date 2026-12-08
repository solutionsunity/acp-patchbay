// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// model · mode · effort · speed — one control per agent-offered knob only; an
// unoffered knob renders nothing. The list
// arrives already normalized by the orchestrator's knob processor
// (knobs.ts) — this component never sees the wire's modes/configOptions
// split, it just renders knobs and sends setSessionKnob. Requested ≠
// confirmed: a just-changed pill shows a pending spinner until the agent's
// own state lands (a fresh sessionKnobsSet), never optimistically.
import { useEffect, useState } from "react";
import type { SessionKnobView } from "../../../shared/protocol";
import { useActions } from "../../shared/actions";
import { Icon } from "../../shared/icon";
import { knobIcon, knobNameIcon, knobSearchNoun } from "../../shared/knob-categories";
import { SearchSelect, type SearchEntry, type SearchGroup } from "../../shared/search-select";
import { optionText } from "../../shared/option-label";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { PatchbaySessionId } from "../../../shared/ids";

const KNOB_TRIGGER = "h-5 border-0 px-1 text-[10.5px] shadow-none";

function OptionItem({ value, text }: { value: string; text: { label: string; description?: string } }) {
  return (
    <SelectItem value={value} description={text.description}>
      {text.label}
    </SelectItem>
  );
}

/** A select knob's options as a searchable list shows them: labelled as
 * the select's are, in their groups. */
function searchItems(knob: Extract<SessionKnobView, { type: "select" }>): (SearchEntry | SearchGroup)[] {
  const entry = (v: { value: string; name: string; description?: string }): SearchEntry => ({ value: v.value, ...optionText(v, allOptions(knob)) });
  return knob.options.map((e) => ("group" in e ? { name: e.name, entries: e.options.map(entry) } : entry(e)));
}

/** A select knob's options, out of their groups. */
function allOptions(knob: Extract<SessionKnobView, { type: "select" }>): readonly { name: string }[] {
  return knob.options.flatMap((e) => ("group" in e ? e.options : [e]));
}

/** A yes/no option: a named on/off state — its name and a switch (a
 * state, not an act), never a bare glyph to decode. Where its category
 * says what it is (speed), the category's icon stands in for the name, and
 * the tooltip gives the name with its state. */
function BooleanKnob(props: { name: string; icon: string | null; on: boolean; onChange: (on: boolean) => void }) {
  const field = (
    <label className="flex cursor-pointer items-center gap-1 text-[10.5px]">
      {props.icon !== null ? <Icon name={props.icon} /> : props.name}
      <Switch
        className="h-3 w-5.5 [&_[data-slot=switch-thumb]]:h-2 [&_[data-slot=switch-thumb]]:w-2 [&_[data-slot=switch-thumb]]:data-[state=checked]:translate-x-3"
        aria-label={props.icon !== null ? props.name : undefined}
        checked={props.on}
        onCheckedChange={(v) => props.onChange(v === true)}
      />
    </label>
  );
  if (props.icon === null) return field;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>{field}</TooltipTrigger>
        <TooltipContent>{`${props.name}: ${props.on ? "on" : "off"}`}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function Knobs(props: {
  patchbaySessionId: PatchbaySessionId;
  knobs: readonly SessionKnobView[];
}) {
  const send = useActions();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  // Pending clears on *arrival* of authoritative state (new reference), not
  // on value change: a rejected set republishes unchanged state, and waiting
  // for a different value would spin forever on it.
  useEffect(() => {
    setPending((cur) => (Object.keys(cur).length === 0 ? cur : {}));
  }, [props.knobs]);

  const set = (knobId: string, value: string | boolean) => {
    setPending((cur) => ({ ...cur, [knobId]: true }));
    send({ kind: "setSessionKnob", patchbaySessionId: props.patchbaySessionId, knobId, value });
  };

  return (
    <>
      {props.knobs.map((k) => {
        const nameIcon = k.type === "boolean" ? knobNameIcon(k.category) : null;
        const searchNoun = k.type === "select" ? knobSearchNoun(k.category) : null;
        return (
          // a knob whose icon stands in for its name is named by its tooltip
          <span className="knob" key={k.id} title={nameIcon === null ? k.name : undefined}>
            {k.type === "boolean" ? (
              <BooleanKnob name={k.name} icon={nameIcon} on={k.currentValue} onChange={(v) => set(k.id, v)} />
            ) : (
              <>
                <Icon name={knobIcon(k.category)} />
                {searchNoun !== null ? (
                  <SearchSelect
                    items={searchItems(k)}
                    value={k.currentValue}
                    onPick={(value) => set(k.id, value)}
                    noun={searchNoun}
                    label={k.name}
                    className={KNOB_TRIGGER}
                  />
                ) : (
                  <Select value={k.currentValue} onValueChange={(value) => set(k.id, value)}>
                    <SelectTrigger className={KNOB_TRIGGER}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {k.options.map((entry) =>
                        "group" in entry ? (
                          <SelectGroup key={entry.group}>
                            <SelectLabel>{entry.name}</SelectLabel>
                            {entry.options.map((v) => (
                              <OptionItem key={v.value} value={v.value} text={optionText(v, allOptions(k))} />
                            ))}
                          </SelectGroup>
                        ) : (
                          <OptionItem key={entry.value} value={entry.value} text={optionText(entry, allOptions(k))} />
                        ),
                      )}
                    </SelectContent>
                  </Select>
                )}
              </>
            )}
            {pending[k.id] && <span className="knob-pending spin" />}
          </span>
        );
      })}
    </>
  );
}
