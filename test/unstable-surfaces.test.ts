// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// Patchbay speaks the SDK's unstable entrypoint, so nothing in an import
// says which unstable surfaces it depends on. UNSTABLE_SURFACES says it, and
// this holds the list to the SDK's own two schemas, both ways: every entry
// is still unstable (one that reached the stable schema leaves the list),
// and every unstable surface the source names is on it — a method by its
// string or its `methods` constant, a session update kind by its string, a
// schema type by name. Blind to a field read from a raw object (a turn's
// usage is one: its entry is kept by hand).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { methods, UNSTABLE_SURFACES } from "../src/orchestrator/acp";
import { escapeRegExp } from "../src/shared/regexp";

const ROOT = join(__dirname, "..");
const SCHEMAS = join(ROOT, "node_modules/@agentclientprotocol/sdk/schema/v1");

type Schema = { $defs: Record<string, { oneOf?: { properties?: { sessionUpdate?: { const?: string } } }[] }> };

/** The surfaces a schema names: its methods, its session update kinds,
 * its types. */
function surfaces(file: string): Set<string> {
  const text = readFileSync(join(SCHEMAS, file), "utf8");
  const schema = JSON.parse(text) as Schema;
  const methods = [...text.matchAll(/"x-method":\s*"([^"]+)"/g)].map((m) => m[1]!);
  const kinds = (schema.$defs.SessionUpdate?.oneOf ?? []).flatMap((v) => v.properties?.sessionUpdate?.const ?? []);
  return new Set([...methods, ...kinds, ...Object.keys(schema.$defs)]);
}

const stable = surfaces("schema.json");
const unstable = surfaces("schema.unstable.json");
const unstableOnly = [...unstable].filter((s) => !stable.has(s));

/** Each `methods` constant's path (`agent.session.fork`) and the method it
 * spells. */
function methodPaths(tree: object, at: string[] = []): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]): [string, string][] =>
    typeof value === "string" ? [[[...at, key].join("."), value]] : methodPaths(value as object, [...at, key]),
  );
}
const pathOf = new Map(methodPaths(methods).map(([path, method]) => [method, path]));

const source = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => readFileSync(join(ROOT, file), "utf8"))
  .join("\n");

/** Whether the source names a surface: by its string, by its `methods`
 * constant, or (a type) as a name taken from the SDK. */
function named(surface: string): boolean {
  const path = pathOf.get(surface);
  const constant = path === undefined ? [] : [`methods\\.${escapeRegExp(path)}\\b`];
  const type = [`\\bacp\\.${surface}\\b`, `import[^;]*\\b${surface}\\b[^;]*from "(\\.\\./)*\\.?/?acp"`];
  return source.includes(`"${surface}"`) || new RegExp([...constant, ...type].join("|")).test(source);
}

describe("the unstable surfaces patchbay uses", () => {
  it("are each still unstable in the SDK", () => {
    for (const surface of Object.keys(UNSTABLE_SURFACES)) {
      expect(unstable.has(surface), `${surface} isn't in the SDK's unstable schema`).toBe(true);
      expect(stable.has(surface), `${surface} is stable now: it leaves the list`).toBe(false);
    }
  });

  it("are all on the list", () => {
    const unlisted = unstableOnly.filter((surface) => named(surface) && !(surface in UNSTABLE_SURFACES));
    expect(unlisted).toEqual([]);
  });

  it("each names its RFD as a slug — or none, where no RFD carries it", () => {
    for (const { rfd } of Object.values(UNSTABLE_SURFACES).filter((s) => s.rfd !== null)) expect(rfd).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});
