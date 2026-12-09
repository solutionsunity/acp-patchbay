// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The read-out strip between chat and composer: what the agent has done this
// session, at the eye's resting point, deliberately OUTSIDE the composer — its
// binding rule ("above the input = what the agent will see") stays intact
// because nothing here is context. The plans have a row of their own: the
// checklist, its label carrying the current step, and the plan documents. Below it the sub-agents (subagents-chip.tsx) on
// the left, all of them and those at work, then the prompts (prompts-chip.tsx)
// and the edited files (files-chip.tsx) on the right. Absent when none has anything to show. Each opens a panel growing
// up from the strip over the chat (readout-panel.tsx); they are sibling
// overlays, so they share one open-state here. Expand is manual, never forced — a task completing
// mid-turn pulses the collapsed plan chip as a peripheral signal instead of
// yanking the view open.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { PatchbaySessionId } from "../../shared/ids";
import type { OpenEditorView, PlanEntry, PlanView, SubagentView, UserBlock } from "../../shared/protocol";
import { useActions } from "../shared/actions";
import { Icon } from "../shared/icon";
import { AgentMarkdown, LocalLinks } from "./chat/markdown";
import { FilesChip } from "./files-chip";
import { PromptsChip } from "./prompts-chip";
import { ReadoutPanel } from "./readout-panel";
import { atWorkRows, atWorkSummary, rosterLabel, rosterRows } from "./subagent-controls";
import { SubagentDot } from "./subagent-head";
import { SubagentsChip } from "./subagents-chip";

type PanelId = "plan" | "documents" | "subagents" | "atWork" | "prompts" | "files";

type Checklist = Extract<PlanView, { type: "items" }>;
type PlanDocument = Extract<PlanView, { type: "markdown" }>;

export function ReadoutStrip(props: {
  patchbaySessionId: PatchbaySessionId;
  /** The plans of the conversation in view — the session's, or the
   * sub-agent's being read — the most recently changed first. */
  plans: readonly PlanView[];
  /** Whose plans they are: the session, or the sub-agent in view. */
  plansOf: PatchbaySessionId;
  /** The session's sub-agents, nested ones included. */
  subagents: readonly SubagentView[];
  /** Opens a sub-agent's transcript in the chat. */
  onOpenSubagent(subagent: PatchbaySessionId): void;
  /** The session's prompts, in order (view-model totals). */
  prompts: readonly UserBlock[];
  /** The durable draft is empty — the only state a reuse lands in. */
  composerEmpty: boolean;
  onGoTo(prompt: UserBlock): void;
  onReuse(prompt: UserBlock): void;
  /** Distinct paths the agent touched this session (view-model totals). */
  files: readonly string[];
  openEditors: readonly OpenEditorView[];
  workspaceRoots: readonly string[];
  /** The session's added roots. */
  contextRoots: readonly string[];
}) {
  const [openId, setOpenId] = useState<PanelId | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  // A close clears only the panel it belongs to: on a cross-chip click the
  // open panel's outside-dismiss can land after the other chip's open, and
  // must not stomp it.
  const openChange = (id: PanelId) => (open: boolean) =>
    setOpenId((current) => (open ? id : current === id ? null : current));

  // A checklist needs more than one task to be worth a chip; a document,
  // words.
  const checklists = props.plans.filter((p): p is Checklist => p.type === "items" && p.entries.length > 1);
  const documents = props.plans.filter((p): p is PlanDocument => p.type === "markdown" && p.content.trim() !== "");
  const hasPlan = checklists.length > 0;
  const hasDocuments = documents.length > 0;
  const atWork = atWorkRows(props.subagents, props.patchbaySessionId);
  const anyAtWork = atWork.length > 0;
  // A panel whose chip went away closes with it — left open, it would
  // spring back the moment its chip returns, unasked.
  useEffect(() => {
    setOpenId((current) =>
      (current === "plan" && !hasPlan) || (current === "documents" && !hasDocuments) || (current === "atWork" && !anyAtWork) ? null : current,
    );
  }, [hasPlan, hasDocuments, anyAtWork]);
  const hasRow = props.subagents.length > 0 || props.prompts.length > 0 || props.files.length > 0;
  if (!hasPlan && !hasDocuments && !hasRow) return null;
  const atWorkShown = atWorkSummary(atWork.map((row) => row.subagent));

  return (
    <div className="readout-strip" ref={stripRef}>
      {(hasPlan || hasDocuments) && (
        <div className="chips">
          {hasPlan && <PlanChip checklists={checklists} open={openId === "plan"} onOpenChange={openChange("plan")} anchor={stripRef} />}
          {hasDocuments && (
            <DocumentsChip
              documents={documents}
              session={props.patchbaySessionId}
              plansOf={props.plansOf}
              open={openId === "documents"}
              onOpenChange={openChange("documents")}
              anchor={stripRef}
            />
          )}
        </div>
      )}
      {hasRow && (
        <div className="chips">
          {props.subagents.length > 0 && (
            <SubagentsChip
              patchbaySessionId={props.patchbaySessionId}
              rows={rosterRows(props.subagents, props.patchbaySessionId)}
              label={rosterLabel(props.subagents)}
              mark={<Icon name="type-hierarchy-sub" />}
              className="roster"
              onOpen={props.onOpenSubagent}
              open={openId === "subagents"}
              onOpenChange={openChange("subagents")}
              anchor={stripRef}
            />
          )}
          {anyAtWork && (
            <SubagentsChip
              patchbaySessionId={props.patchbaySessionId}
              rows={atWork}
              label={atWorkShown.label}
              mark={<SubagentDot look={atWorkShown.look} />}
              className="at-work"
              onOpen={props.onOpenSubagent}
              open={openId === "atWork"}
              onOpenChange={openChange("atWork")}
              anchor={stripRef}
            />
          )}
          {props.prompts.length > 0 && (
            <PromptsChip
              prompts={props.prompts}
              composerEmpty={props.composerEmpty}
              onGoTo={props.onGoTo}
              onReuse={props.onReuse}
              open={openId === "prompts"}
              onOpenChange={openChange("prompts")}
              anchor={stripRef}
            />
          )}
          {props.files.length > 0 && (
            <FilesChip
              files={props.files}
              openEditors={props.openEditors}
              workspaceRoots={props.workspaceRoots}
              contextRoots={props.contextRoots}
              open={openId === "files"}
              onOpenChange={openChange("files")}
              anchor={stripRef}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** The statuses a plan entry's icon knows. Any other word the agent sends
 * is shown as said, beside the entry. */
const PLAN_STATUS_ICONS = new Map([
  ["pending", "circle-large"],
  ["in_progress", "circle-large-filled"],
  ["completed", "check"],
  ["cancelled", "circle-slash"],
]);

/** The checklists: the chip reads the most recently changed one; its panel
 * lists each, newest first. ACP gives a plan no title, and its id is the
 * agent's own, so they are told apart by order alone. */
function PlanChip({
  checklists,
  open,
  onOpenChange,
  anchor,
}: {
  checklists: readonly Checklist[];
  open: boolean;
  onOpenChange(open: boolean): void;
  anchor: RefObject<HTMLDivElement | null>;
}) {
  const plan = checklists[0]!.entries;
  const done = plan.filter((e) => e.status === "completed").length;
  const [pulse, setPulse] = useState(false);
  const prevDone = useRef(done);
  useEffect(() => {
    const ticked = done > prevDone.current;
    prevDone.current = done;
    if (!ticked) return undefined;
    setPulse(true);
    const t = window.setTimeout(() => setPulse(false), 900);
    return () => window.clearTimeout(t);
  }, [done]);

  const current = plan.find((e) => e.status === "in_progress")?.content ?? plan[plan.length - 1]?.content ?? "";
  const frac = (
    <span className="frac">
      {done}/{plan.length}
    </span>
  );

  return (
    <ReadoutPanel
      open={open}
      onOpenChange={onOpenChange}
      anchor={anchor}
      className="plan-panel"
      title={<>Plan {frac}</>}
      chip={
        <button type="button" className={`chip plan ${open ? "active" : ""} ${pulse ? "animate-pulse" : ""}`}>
          <Icon name={open ? "chevron-down" : "chevron-right"} /> Plan {frac}
          <span className="current"> — {current}</span>
        </button>
      }
    >
      {checklists.map((checklist) => (
        <section key={checklist.planId ?? ""} className="checklist">
          {checklist.entries.map((e, i) => (
            <PlanEntryRow key={i} entry={e} />
          ))}
        </section>
      ))}
    </ReadoutPanel>
  );
}

function PlanEntryRow({ entry: e }: { entry: PlanEntry }) {
  const icon = PLAN_STATUS_ICONS.get(e.status);
  return (
    <div className={icon !== undefined ? e.status : undefined}>
      <Icon name={icon ?? "circle-large"} /> {e.content}
      {icon === undefined && <span className="prio"> · {e.status}</span>}
      {e.priority !== undefined && <span className="prio"> · {e.priority}</span>}
    </div>
  );
}

/** The plans the agent wrote as documents — a plan it had approved, a design —
 * each rendered as its messages are, newest first. Its file opens where the
 * agent keeps one; any of them opens whole in an editor tab. */
function DocumentsChip({
  documents,
  session,
  plansOf,
  open,
  onOpenChange,
  anchor,
}: {
  documents: readonly PlanDocument[];
  session: PatchbaySessionId;
  plansOf: PatchbaySessionId;
  open: boolean;
  onOpenChange(open: boolean): void;
  anchor: RefObject<HTMLDivElement | null>;
}) {
  const send = useActions();
  // a local link in a plan opens against where its agent works, as one in
  // the conversation does
  const openLink = (href: string) =>
    send(plansOf === session ? { kind: "openLink", patchbaySessionId: session, href } : { kind: "openLink", patchbaySessionId: session, subagentId: plansOf, href });
  const count = documents.length > 1 ? <span className="frac">{documents.length}</span> : null;
  return (
    <ReadoutPanel
      open={open}
      onOpenChange={onOpenChange}
      anchor={anchor}
      className="plan-doc-panel"
      title={<>Plan document {count}</>}
      chip={
        <button type="button" className={`chip plan-doc ${open ? "active" : ""}`}>
          <Icon name={open ? "chevron-down" : "chevron-right"} /> Plan document {count}
        </button>
      }
    >
      {documents.map((doc) => (
        <section key={doc.planId} className="plan-doc">
          <div className="plan-doc-actions">
            {doc.path !== undefined ? (
              <button type="button" title={doc.path} onClick={() => send({ kind: "openFile", path: doc.path! })}>
                <Icon name="go-to-file" /> Open file
              </button>
            ) : (
              <button type="button" onClick={() => send({ kind: "openPlanDocument", patchbaySessionId: plansOf, planId: doc.planId })}>
                <Icon name="link-external" /> Open in editor
              </button>
            )}
          </div>
          <LocalLinks.Provider value={openLink}>
            <AgentMarkdown text={doc.content} live={false} />
          </LocalLinks.Provider>
        </section>
      ))}
    </ReadoutPanel>
  );
}
