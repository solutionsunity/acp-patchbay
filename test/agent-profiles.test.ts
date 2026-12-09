// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Env profiles (#200): named sets of env values an agent can run with —
// one account beside another. A window picks one; the agent starts with its
// values over the card's own; switching restarts it there; the sign-in lock
// is the profile's; a profile removed under a window falls back to the
// default and says so; export and import carry them.
import { beforeEach, describe, expect, it } from "vitest";
import { methods } from "../src/orchestrator/acp";
import { readConfiguration } from "../src/orchestrator/config-import";
import { MemoryKV } from "../src/orchestrator/stores/kv";
import { MemorySecrets } from "../src/orchestrator/stores/mcp-server-tokens";
import type { PatchbayAgentId } from "../src/shared/ids";
import { fakeConfig } from "./support/fake-agent";
import { orchestratorHarness, type OrchestratorHarnessOptions } from "./support/orchestrator-harness";
import { tempDir } from "./support/teardown";

let cwd: string;
beforeEach(async () => {
  cwd = await tempDir("patchbay-profiles-");
});

const ID = "agent" as PatchbayAgentId;

/** A window with the fake agent saved, its card's env holding CARD=1. */
async function window(opts: OrchestratorHarnessOptions = {}) {
  const h = orchestratorHarness(cwd, opts);
  const config = fakeConfig(ID, {});
  await h.saveAgent({ ...config, env: { ...config.env, CARD: "1", SHARED: "card" } });
  const { agents, gates, pool } = h.orchestrator;
  const row = () => h.agentView.state().agents.find((a) => a.id === ID);
  const started = () => pool.get(ID)?.spec.env ?? {};
  return { h, agents, gates, pool, row, started };
}

describe("env profiles", () => {
  it("the agent starts with this window's profile over its card's env; the default adds nothing", async () => {
    const w = await window();
    await w.agents.saveProfiles(ID, [{ name: "work", env: { SHARED: "work", TOKEN: "w" } }]);
    const [work] = await w.agents.profilesWithEnv(ID);
    expect(work).toMatchObject({ name: "work", env: { SHARED: "work", TOKEN: "w" } });

    await w.gates.connect(ID);
    expect(w.started()).toMatchObject({ CARD: "1", SHARED: "card" });
    expect(w.started().TOKEN).toBeUndefined();
    expect(w.row()?.profile).toBeUndefined();

    // switching a running agent restarts it on the profile
    await w.gates.switchProfile(ID, work!.id);
    expect(w.pool.get(ID)?.status).toBe("running");
    expect(w.started()).toMatchObject({ CARD: "1", SHARED: "work", TOKEN: "w" });
    expect(w.row()?.profile).toEqual({ id: work!.id, name: "work" });

    await w.gates.switchProfile(ID, null);
    expect(w.started().TOKEN).toBeUndefined();
    await w.pool.stop(ID);
  });

  it("the choice is this workspace's: another window on the same machine runs the agent on its default", async () => {
    const machineKV = new MemoryKV();
    const secrets = new MemorySecrets();
    const one = await window({ machineKV, secrets });
    await one.agents.saveProfiles(ID, [{ name: "work", env: { TOKEN: "w" } }]);
    const [work] = await one.agents.profilesWithEnv(ID);
    await one.gates.switchProfile(ID, work!.id);

    const two = await window({ machineKV, secrets, workspaceKV: new MemoryKV() });
    expect(two.row()?.profile).toBeUndefined();
    await two.gates.connect(ID);
    expect(two.started().TOKEN).toBeUndefined();
    await two.pool.stop(ID);
  });

  it("a sign-in lock is its profile's: an expired token on one doesn't lock the agent on another", async () => {
    const w = await window();
    await w.agents.saveProfiles(ID, [{ name: "work", env: { TOKEN: "expired" } }]);
    const [work] = await w.agents.profilesWithEnv(ID);
    await w.gates.switchProfile(ID, work!.id);
    w.agents.noteAuthWireFact(ID, methods.agent.session.prompt, "auth_required", new Date().toISOString(), "token expired");
    expect(w.row()?.needsAuth).toBe(true);

    await w.gates.switchProfile(ID, null);
    expect(w.row()?.needsAuth).toBe(false);
    await w.gates.switchProfile(ID, work!.id);
    expect(w.row()?.needsAuth).toBe(true);
  });

  it("a profile removed under a window: the agent runs with its default, the card says so, and its values and lock go with it", async () => {
    const w = await window();
    await w.agents.saveProfiles(ID, [{ name: "work", env: { TOKEN: "w" } }]);
    const [work] = await w.agents.profilesWithEnv(ID);
    await w.gates.switchProfile(ID, work!.id);
    w.agents.noteAuthWireFact(ID, methods.agent.session.prompt, "auth_required", new Date().toISOString(), "token expired");

    await w.agents.saveProfiles(ID, []);
    expect(w.row()?.profile).toEqual({ gone: true });
    expect(w.row()?.needsAuth).toBe(false);
    expect(await w.agents.profilesWithEnv(ID)).toEqual([]);
    await w.gates.connect(ID);
    expect(w.started().TOKEN).toBeUndefined();
    await w.pool.stop(ID);
  });

  it("a profile keeps its id through a rename; a blank or repeated name is refused", async () => {
    const w = await window();
    await w.agents.saveProfiles(ID, [{ name: "work", env: { TOKEN: "w" } }]);
    const [work] = await w.agents.profilesWithEnv(ID);
    await w.agents.saveProfiles(ID, [{ id: work!.id, name: "job", env: { TOKEN: "w2" } }]);
    expect(await w.agents.profilesWithEnv(ID)).toEqual([{ id: work!.id, name: "job", env: { TOKEN: "w2" } }]);
    await expect(w.agents.saveProfiles(ID, [{ name: " ", env: {} }])).rejects.toThrow("a profile needs a name");
    await expect(w.agents.saveProfiles(ID, [{ name: "a", env: {} }, { name: "A", env: {} }])).rejects.toThrow('two profiles are named "A"');
  });

  it("export carries the profiles and their values; an import lands them, dropping one the file doesn't have", async () => {
    const w = await window();
    await w.agents.saveProfiles(ID, [{ name: "work", env: { TOKEN: "w" } }]);
    const [work] = await w.agents.profilesWithEnv(ID);
    const file = await w.h.orchestrator.exportConfiguration(["agents"]);
    expect(file.secrets.agents?.[ID]?.profiles).toEqual({ [work!.id]: { TOKEN: "w" } });

    const outcome = readConfiguration(JSON.stringify(file));
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.read.profiles[ID]).toEqual([{ id: work!.id, name: "work", env: { TOKEN: "w" } }]);

    await w.agents.saveProfiles(ID, [{ id: work!.id, name: "work", env: { TOKEN: "w" } }, { name: "extra", env: { X: "1" } }]);
    const record = w.h.orchestrator.agents.config(ID)!;
    await w.agents.landImported(record, { CARD: "1" }, undefined, outcome.read.profiles[ID]!);
    expect(await w.agents.profilesWithEnv(ID)).toEqual([{ id: work!.id, name: "work", env: { TOKEN: "w" } }]);
  });

  it("removing the agent, or erasing everything, takes its profiles and their values", async () => {
    const w = await window();
    await w.agents.saveProfiles(ID, [{ name: "work", env: { TOKEN: "w" } }]);
    await w.agents.eraseAll();
    expect(await w.agents.profilesWithEnv(ID)).toEqual([]);
  });
});
