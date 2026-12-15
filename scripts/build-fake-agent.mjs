// Bundles the scriptable fake ACP agent (test/fake-agent/main.ts) into a
// plain node module, at the path its consumer names: the electron suite's
// copy (out-test/fake-agent.mjs, written by `npm run build:test`) and each
// vitest run's own (written by its globalSetup). Single source, one writer
// per file — no run rebuilds a bundle another is spawning.
import esbuild from "esbuild";

const outfile = process.argv[2];
if (outfile === undefined) throw new Error("usage: node scripts/build-fake-agent.mjs <outfile>");

await esbuild.build({
  entryPoints: ["test/fake-agent/main.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: "inline",
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
