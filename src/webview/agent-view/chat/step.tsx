// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// One step of a turn: what it shows, and beside it its dot on the turn's
// line. Drawing only — how the step stands and where it sits are derived.
import type { ReactNode } from "react";
import { MARK_TITLE } from "../../../shared/attention";
import type { StepLook } from "./step-state";
import type { LinePlace } from "./view-model";

/** The looks the dot alone tells; every other one is in the card's words. */
const LOOK_TITLE: Partial<Record<StepLook, string>> = { running: "Running", waiting: MARK_TITLE.waiting, ok: "Done" };

/** `look` null: no step of its own, the line passing by. `small`: the way to a
 * result, not a main entry of the turn. */
export function Step({ look, small = false, up, down, children }: { look: StepLook | null; small?: boolean; children: ReactNode } & LinePlace) {
  const title = look === null ? undefined : LOOK_TITLE[look];
  return (
    <div className="step">
      <span className={`step-mark${up ? " up" : ""}${down ? " down" : ""}`}>
        {look !== null && (
          <span
            className={`step-dot ${look}${small ? " small" : ""}`}
            {...(title === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": title, title })}
          />
        )}
      </span>
      <div className="step-body">{children}</div>
    </div>
  );
}
