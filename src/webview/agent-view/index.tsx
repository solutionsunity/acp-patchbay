// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Agent View — render only. Ephemeral state; rehydrates from the orchestrator
// on every mount.
import {
  reduceAgentView,
  type AgentViewEvent,
  type AgentViewState,
} from "../../shared/protocol";
import { createViewChannel } from "../shared/channel";
import { mount } from "../shared/mount";
import { installErrorCollector } from "../shared/error-collector";
import { syncDarkClass } from "../shared/theme-dark-sync";
import { App } from "./app";
import { ChimeSurface } from "./chime";
import type { PatchbaySessionId } from "../../shared/ids";
import "../shared/theme.css";
import "streamdown/styles.css";
import "katex/dist/katex.min.css";
import "./style.css";
import "./chat/step.css";

const channel = createViewChannel<AgentViewState, AgentViewEvent>(reduceAgentView);

installErrorCollector((message) =>
  channel.sendAction({ kind: "reportWebviewError", view: "agent-view", message }),
);
syncDarkClass();

// Same bundle, two hostings: the sidebar/full panel, or a session's own
// panel; each surface also carries the id its host gave it
// (meta tags authored by webview-host.ts).
const meta = (name: string) => document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") ?? null;
const ownMeta = meta("patchbay-own-session");
const ownPatchbaySessionId = ownMeta !== null ? (decodeURIComponent(ownMeta) as PatchbaySessionId) : undefined;
const surface = meta("patchbay-surface");
const SurfaceApp = ({ state }: { state: AgentViewState }) => (
  <ChimeSurface surface={surface} chime={state.chime}>
    <App state={state} ownPatchbaySessionId={ownPatchbaySessionId} surface={surface} />
  </ChimeSurface>
);
mount(channel, SurfaceApp, document.getElementById("root")!);
