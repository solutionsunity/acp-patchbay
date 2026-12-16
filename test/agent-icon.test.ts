// Which icon an agent has (#224): its registry entry's, by the entry it was
// added from.
import { describe, expect, it } from "vitest";
import type { RegistryAgentView } from "../src/shared/protocol";
import { agentIcon } from "../src/webview/shared/agent-icon";

const entry = (id: string, icon: string | null): RegistryAgentView => ({ id, name: id, description: "", icon, version: "1.0.0", unavailableReason: null });
const registry = [entry("claude-acp", "data:image/svg+xml;base64,AA"), entry("bare", null)];

describe("agentIcon", () => {
  it("is the registry entry's", () => expect(agentIcon(registry, "claude-acp")).toBe("data:image/svg+xml;base64,AA"));

  it("is none for a custom command, an entry without one, one the registry dropped, and an unread registry", () => {
    expect(agentIcon(registry, null)).toBeNull();
    expect(agentIcon(registry, undefined)).toBeNull();
    expect(agentIcon(registry, "bare")).toBeNull();
    expect(agentIcon(registry, "gone")).toBeNull();
    expect(agentIcon([], "claude-acp")).toBeNull();
  });
});
