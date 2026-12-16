// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// One step of a turn: what it shows, and beside it its mark on the turn's
// line — a dot, or the agent's icon where it speaks. Drawing only — how the step stands and where it sits are derived.
import type { ReactNode } from "react";
import { MARK_TITLE } from "../../../shared/attention";
import { AgentIcon } from "../../shared/agent-icon";
import { Icon } from "../../shared/icon";
import type { StepLook } from "./step-state";
import type { LinePlace } from "./view-model";

/** The looks the dot alone tells; every other one is in the card's words. */
const LOOK_TITLE: Partial<Record<StepLook, string>> = { running: "Running", waiting: MARK_TITLE.waiting, ok: "Done" };

/** As wide as the line's column. */
const SPEAKER_PX = 14;

/** The dot on the line: by color how the step stands, by size whether it is a
 * main entry of the turn or the small way to one. `look` null: no step of its
 * own, the line passing by. */
export function StepDot({ look, small = false }: { look: StepLook | null; small?: boolean }) {
  if (look === null) return null;
  const title = LOOK_TITLE[look];
  return (
    <span
      className={`step-dot ${look}${small ? " small" : ""}`}
      {...(title === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": title, title })}
    />
  );
}

/** Who is speaking, where the agent's own words have no state for a dot to
 * show: its icon, or the one every agent without one shares. */
export function Speaker({ name, icon }: { name: string; icon: string | null }) {
  return (
    <span role="img" aria-label={name} title={name} className="inline-flex">
      {icon === null ? <Icon name="hubot" size={SPEAKER_PX} /> : <AgentIcon icon={icon} size={SPEAKER_PX} />}
    </span>
  );
}

/** `mark`: what stands for the step on the line. */
export function Step({ mark, up, down, children }: { mark: ReactNode; children: ReactNode } & LinePlace) {
  return (
    <div className="step">
      <span className={`step-mark${up ? " up" : ""}${down ? " down" : ""}`}>{mark}</span>
      <div className="step-body">{children}</div>
    </div>
  );
}
