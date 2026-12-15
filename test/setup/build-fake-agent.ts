// vitest globalSetup — bundles the fake agent for this run alone, through
// the one bundling path (scripts/build-fake-agent.mjs), into a folder named
// for this run's process: a second vitest run, or the electron suite, never
// spawns a bundle this run is writing, nor this run one of theirs. The path
// reaches the tests by vitest's own provide/inject.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** This run's fake agent bundle (test/support/fake-agent.ts reads it). */
    fakeAgent: string;
  }
}

export default function buildFakeAgent(project: TestProject): () => void {
  const dir = join(process.cwd(), "out-test", "vitest", String(process.pid));
  const bundle = join(dir, "fake-agent.mjs");
  execFileSync(process.execPath, ["scripts/build-fake-agent.mjs", bundle], { stdio: "inherit" });
  project.provide("fakeAgent", bundle);
  return () => rmSync(dir, { recursive: true, force: true });
}
