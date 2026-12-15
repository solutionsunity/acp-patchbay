// THE gate: every suite, one command, loud about
// anything it cannot run. "Tests clean" means this exits 0 — never a
// judgment call over which suites happened to run.
//
// Stages that don't depend on each other run at once, each one's output
// held and printed whole when it ends, with how long it took: first the
// static checks and the build, then — on the build — the unit tests, the
// ui-gate in shards and the electron suite. A failure fails the gate once
// every stage of its round has ended, so its output is never cut short.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";

/** The ui-gate's shares of the run, one browser each: the per-theme parts'
 * themes spread across them, and the other parts with them. Half the
 * machine's cores, the rest left to the suites beside them, and no more
 * than the four themes a per-theme part splits into. */
const UI_SHARDS = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2)));

function stage(label, cmd) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      const took = Math.round((Date.now() - started) / 1000);
      console.log(`\n── ${label} — ${code === 0 ? "ok" : `FAILED (exit ${code})`}, ${took}s ─────────────────────────────`);
      process.stdout.write(out);
      resolve({ label, code, took });
    });
  });
}

async function round(stages) {
  const results = await Promise.all(stages.map(([label, cmd]) => stage(label, cmd)));
  const failed = results.filter((r) => r.code !== 0);
  return { results, failed };
}

const started = Date.now();
const times = [];
const fail = (failed) => {
  console.error(`\ncheck: FAILED — ${failed.map((r) => r.label).join(", ")}`);
  process.exit(1);
};

const first = await round([
  ["typecheck", "tsc --noEmit"],
  ["lint (correctness classes)", "eslint src test scripts"],
  // What the compiler can't see: exports, files and dependencies nothing
  // uses — and imports the manifest doesn't name (knip.jsonc).
  ["unused code", "knip"],
  // Built before the unit tests, which spawn the bundles — the local MCP
  // server, the bridge: a test runs what the source says, never a build
  // left over from an earlier run. The electron suite's own preparation
  // (its packaged copies, whose packaging leaves a production build in
  // out/, then the debug build, its fake agent and its compiled tests) is
  // this build: done here, before anything below reads out/ — and only
  // here, so nothing rewrites a bundle while the round below spawns it.
  // (Each vitest run bundles its own fake agent, in a folder of its own.)
  ["build", "npm run build:test --silent"],
]);
times.push(...first.results);
if (first.failed.length > 0) fail(first.failed);

const second = await round([
  ["vitest", "vitest run"],
  ...Array.from({ length: UI_SHARDS }, (_, i) => [`ui-gate ${i + 1}/${UI_SHARDS}`, `node scripts/ui-gate/shots.mjs --shard ${i + 1}/${UI_SHARDS}`]),
  // The suite alone: `npm run test:vscode` would build again, under the
  // unit tests and the UI gate as they read out/.
  ["electron suite", "vscode-test"],
]);
times.push(...second.results);
// the electron suite needs a VS Code download + display; skip LOUDLY when
// the environment can't run it — a silent gap hid for weeks once. Where it
// can (a test host on disk), a failure is a failure.
const electronUnrun = second.failed.some((r) => r.label === "electron suite") && !existsSync(".vscode-test");
const failed = second.failed.filter((r) => !(electronUnrun && r.label === "electron suite"));

console.log("\n── how long each stage took ─────────────────────────────");
for (const r of times) console.log(`  ${String(r.took).padStart(4)}s  ${r.label}`);
console.log(`  ${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s  the whole gate`);
if (failed.length > 0) fail(failed);

if (electronUnrun) {
  console.error("\n⚠⚠⚠ ELECTRON SUITE SKIPPED — no VS Code test host in this environment.");
  console.error("⚠⚠⚠ Run `npm run test:vscode` where it can download one. NOT green, just unrun.");
}
console.log("\ncheck: all runnable suites green");
