// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// The active session's title row and the ellipsis actions menu (shared with
// the sessions drawer). Actions are sent per session id; only drawer-opening
// stays a shell callback. Fork, Rename, Delete and Close are offered as the
// agent declares them (session-offers.ts) — Fork disabled while the session
// can't be forked now, by the same reading; a rename is typed where the
// title shows, and the title shown is always the one the agent answers with.
import { useEffect, useRef, useState } from "react";
import type { PatchbaySessionId } from "../../shared/ids";
import type { AgentSummary, SessionSummary } from "../../shared/protocol";
import { forkRefusal, sessionOffers } from "../../shared/session-offers";
import { useActions } from "../shared/actions";
import { Icon } from "../shared/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** A session's actions, shared by the session row and sessions-drawer
 * rows: the two ways to open it apart from the sidebar — a tab, a window —
 * as icons beside the ellipsis menu while the row has the room (a narrow
 * row keeps its title, and the menu, which always holds both), then the
 * menu. `detach` mirrors the detachWindows preference — off hides the
 * window, never the tab: a tab is an editor like any other.
 * `open`/`onOpenChange` are optional: omitted, Radix manages its own state
 * (fine for the lone active-session row); a list of rows (SessionsDrawer)
 * must pass them, controlled from one shared "which id is open" state — two
 * independent uncontrolled menus race their pointerdown handlers when you
 * click straight from one row's trigger to another's, and the second row's
 * own open can lose to the first row's dismiss. One piece of state removes
 * the race instead of chasing it. */
export function SessionActions({
  session,
  agent,
  loaded,
  detach,
  inTabs = false,
  reloading = false,
  onRename,
  open,
  onOpenChange,
}: {
  session: SessionSummary;
  /** The session's agent — what it declares decides what the menu offers. */
  agent: AgentSummary | undefined;
  /** The session's conversation is loaded in this window — what a fork
   * takes. */
  loaded: boolean;
  detach: boolean;
  /** The row's own pick opens the session's tab (the list layout): the
   * row offers the window alone. */
  inTabs?: boolean;
  /** The session is being attached (an open or a reload on its attachment
   * line) — Reload disables rather than queueing a second read behind the
   * first. */
  reloading?: boolean;
  /** Rename picked: the row turns its title into the field it is typed in. */
  onRename(): void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const send = useActions();
  const offers = sessionOffers(agent?.capabilities);
  // Rename hands focus to the title's field. The open menu holds focus
  // within itself, so the field appears once the menu has closed — and the
  // menu, closing, doesn't take focus back to its trigger.
  const renaming = useRef(false);
  const openApart = (into: "tab" | "window") => send({ kind: "detachSession", patchbaySessionId: session.id, into });
  return (
    <>
      <span className="open-apart">
        {!inTabs && (
          <Button variant="ghost" size="icon" className="h-6 w-6" title="Open in tab" aria-label="Open in tab" onClick={() => openApart("tab")}>
            <Icon name="window" size={14} />
          </Button>
        )}
        {detach && (
          <Button variant="ghost" size="icon" className="h-6 w-6" title="Open in new window" aria-label="Open in new window" onClick={() => openApart("window")}>
            <Icon name="multiple-windows" size={14} />
          </Button>
        )}
      </span>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-6 w-6" title="Session actions" aria-label="Session actions">
            <Icon name="ellipsis" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (!renaming.current) return;
            renaming.current = false;
            event.preventDefault();
            onRename();
          }}
        >
          {!inTabs && <DropdownMenuItem onSelect={() => openApart("tab")}>Open in tab</DropdownMenuItem>}
          {detach && <DropdownMenuItem onSelect={() => openApart("window")}>Open in new window</DropdownMenuItem>}
          <DropdownMenuItem
            disabled={reloading}
            onSelect={() => send({ kind: "reloadSession", patchbaySessionId: session.id })}
          >
            {reloading ? "Reloading…" : "Reload from agent"}
          </DropdownMenuItem>
          {/* The agent's own id for the session — the host holds it and
              writes it; the view knows the session only by patchbay's id. */}
          <DropdownMenuItem onSelect={() => send({ kind: "copySessionId", patchbaySessionId: session.id })}>
            Copy session ID
          </DropdownMenuItem>
          {offers.fork && (
            <DropdownMenuItem
              disabled={forkRefusal(offers, { busy: session.busy, loaded }) !== null}
              onSelect={() => send({ kind: "forkSession", patchbaySessionId: session.id })}
            >
              Fork
            </DropdownMenuItem>
          )}
          {offers.setTitle && (
            <DropdownMenuItem
              onSelect={() => {
                renaming.current = true;
              }}
            >
              Rename
            </DropdownMenuItem>
          )}
          {/* The host asks before the agent deletes — nothing brings it back. */}
          {offers.delete && (
            <DropdownMenuItem onSelect={() => send({ kind: "deleteSession", patchbaySessionId: session.id })}>
              Delete…
            </DropdownMenuItem>
          )}
          {offers.close && (
            <DropdownMenuItem onSelect={() => send({ kind: "closeSession", patchbaySessionId: session.id })}>
              Close
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** Whether a key arrived in a title being typed — whose Escape is the
 * edit's, not that of the drawer it may sit in. */
export function inTitleEdit(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-title-edit]") !== null;
}

/** A session's title, typed where it shows. Enter, or leaving the field,
 * renames; Escape keeps the title. A blank or unchanged title renames
 * nothing. What is typed lives here only until then: the title shown
 * after is the one the agent stored. */
export function TitleEdit({ session, className, onDone }: { session: SessionSummary; className?: string; onDone(): void }) {
  const send = useActions();
  const field = useRef<HTMLInputElement>(null);
  const ended = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const end = (rename: boolean) => {
    if (ended.current) return;
    ended.current = true;
    const title = field.current?.value ?? "";
    if (rename && title.trim() !== "" && title !== session.title) {
      send({ kind: "renameSession", patchbaySessionId: session.id, title });
    }
    onDone();
  };
  return (
    <Input
      ref={field}
      data-title-edit=""
      className={className}
      defaultValue={session.title}
      aria-label="Session title"
      onKeyDown={(event) => {
        // An Enter that ends an input method's composition is the method's.
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") end(true);
        else if (event.key === "Escape") end(false);
      }}
      onBlur={() => end(true)}
    />
  );
}

export function SessionRow(props: {
  session: SessionSummary;
  agent: AgentSummary | undefined;
  /** The row this session was forked from, when it is a fork whose
   * original the list still names. */
  original: SessionSummary | undefined;
  onTitle(): void;
  loaded: boolean;
  detach: boolean;
  reloading: boolean;
}) {
  const send = useActions();
  const { original } = props;
  // Kept by session: the row shows whichever session is active, and an edit
  // begun on one never carries over to the next.
  const [renamingId, setRenamingId] = useState<PatchbaySessionId | null>(null);
  const renaming = renamingId === props.session.id;
  return (
    <>
      <div className="sess-row">
        {renaming ? (
          <TitleEdit session={props.session} className="h-6 min-w-0 flex-1" onDone={() => setRenamingId(null)} />
        ) : (
          <span className="sess-title" onClick={props.onTitle}>
            {props.session.title}
          </span>
        )}
        {/* Replay in flight (reload or re-attach) — mirrors the rendering
            area's loading page so the title row says busy too. */}
        {props.reloading && <Icon name="loading" spin />}
        {!renaming && <div className="spacer flex-1" />}
        <SessionActions
          session={props.session}
          agent={props.agent}
          loaded={props.loaded}
          detach={props.detach}
          reloading={props.reloading}
          onRename={() => setRenamingId(props.session.id)}
        />
      </div>
      {props.session.forkedFrom !== undefined && (
        <div className="sess-fork">
          {original !== undefined ? (
            <>
              Forked from{" "}
              <button type="button" onClick={() => send({ kind: "switchSession", patchbaySessionId: original.id })}>
                {original.title}
              </button>
            </>
          ) : (
            "Forked from a session no longer listed"
          )}
        </div>
      )}
    </>
  );
}
