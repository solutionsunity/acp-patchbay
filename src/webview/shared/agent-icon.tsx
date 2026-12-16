// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

import type { CSSProperties } from "react";
import type { RegistryAgentView } from "../../shared/protocol";

/** The registry's own icon for an agent, by the entry it was added from —
 * null for a custom command, or an entry with none. */
export function agentIcon(registryAgents: readonly RegistryAgentView[], origin: string | null | undefined): string | null {
  return registryAgents.find((r) => r.id === origin)?.icon ?? null;
}

/** The registry's own icon for an agent (a host-fetched data URI riding
 * RegistryAgentView — CSP-safe by the authored `img-src data:`). Renders nothing
 * when there is none: absence over a generic placeholder that would make
 * every local/custom agent wear the same fake brand.
 *
 * Drawn as a CSS mask over currentColor, not an <img>: the registry ships
 * monochrome marks (fixed dark fills — invisible on dark themes as-is), so
 * the icon takes exactly the color its row's text has, in every theme —
 * the codicon technique. Deliberate trade: a genuinely multicolor logo
 * would flatten to a silhouette; theme-correct beats brand-exact here. */
export function AgentIcon({ icon, size = 16 }: { icon: string | null; size?: number }) {
  if (icon === null) return null;
  const mask: CSSProperties = {
    width: size,
    height: size,
    backgroundColor: "currentColor",
    maskImage: `url("${icon}")`,
    maskRepeat: "no-repeat",
    maskSize: "contain",
    maskPosition: "center",
  };
  return <span aria-hidden className="inline-block shrink-0" style={mask} />;
}
