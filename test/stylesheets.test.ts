// Styling is written as utility classes on the theme's tokens. The views'
// stylesheets hold what was written before that, and only shrink: what each
// rule declares is recorded (stylesheets.json), and this holds the files to
// the record both ways — nothing enters a file unrecorded, and what leaves
// it leaves the record. A stylesheet may also be a component's own, where it
// draws what class names say badly; it styles that component's classes and
// nothing else. A value may change: the record names properties, so a rule
// edited in place passes.
import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import postcss, { type AtRule, type Container, type Declaration } from "postcss";
import { describe, expect, it } from "vitest";
import { filesUnder } from "./support/source-files";

const TEST_ROOT = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = join(TEST_ROOT, "..", "src");

/** What each stylesheet is. `recorded`: held to the record. A class pattern:
 * a component's own, every selector about a class it matches. */
const STYLESHEETS: Record<string, { role: string; holds: "recorded" | RegExp }> = {
  "webview/shared/theme.css": {
    role: "the theme contract, and rules for markup that isn't ours or that only an unlayered rule can win",
    holds: "recorded",
  },
  "webview/agent-view/style.css": { role: "the chat's rules from before utilities — only shrinks", holds: "recorded" },
  "webview/settings/style.css": { role: "Settings' rules from before utilities — only shrinks", holds: "recorded" },
  "webview/agent-view/chat/step.css": { role: "the line down a turn and the dots on it", holds: /\.(step|step-[a-z]+|joined)(?![\w-])/ },
};

type Rules = Record<string, string[]>;

const read = (file: string) => readFileSync(join(SRC_ROOT, file), "utf8");
const record = JSON.parse(readFileSync(join(TEST_ROOT, "stylesheets.json"), "utf8")) as Record<string, Rules>;

/** Where a declaration sits: the rules and conditions around it, outermost
 * first — one path per selector of a list, so joining a list is seen. Layers
 * say only who wins, and are left out. */
function paths(node: Container | undefined): string[] {
  if (node === undefined || node.type === "root") return [""];
  const outer = paths(node.parent as Container | undefined);
  if (node.type === "atrule") {
    const { name, params } = node as AtRule;
    return name === "layer" ? outer : outer.map((o) => `${o} @${name} ${params}`.trim());
  }
  const selectors = (node as postcss.Rule).selectors.map((s) => s.replace(/\s+/g, " "));
  return outer.flatMap((o) => selectors.map((s) => `${o} ${s}`.trim()));
}

/** A token — a custom property on the root, or in the theme's table — is no
 * styling: adding one is how the contract grows. */
const TOKEN_HOMES = new Set([":root", ":root.dark", "@theme inline"]);
const isToken = (path: string, prop: string) => prop.startsWith("--") && TOKEN_HOMES.has(path);

/** Every rule of a stylesheet with the properties it declares. */
function rulesOf(css: string): Rules {
  const rules = new Map<string, Set<string>>();
  const add = (path: string, prop: string) => rules.set(path, (rules.get(path) ?? new Set()).add(prop));
  const root = postcss.parse(css);
  root.walkDecls((d: Declaration) => {
    for (const path of paths(d.parent as Container)) if (!isToken(path, d.prop)) add(path, d.prop);
  });
  // utilities pulled into a rule are styling as much as a property is
  root.walkAtRules("apply", (a) => paths(a.parent as Container).forEach((path) => add(path, "@apply")));
  return Object.fromEntries([...rules].map(([path, props]) => [path, [...props].sort()]));
}

/** What `a` declares that `b` doesn't, one line each. */
const beyond = (a: Rules, b: Rules): string[] =>
  Object.entries(a).flatMap(([path, props]) => props.filter((p) => !(b[path] ?? []).includes(p)).map((p) => `${path} { ${p} }`));

const recorded = Object.keys(STYLESHEETS).filter((file) => STYLESHEETS[file]!.holds === "recorded");

describe("stylesheets", () => {
  it("are these, each with its role", () => {
    const found = filesUnder(SRC_ROOT, /\.(css|scss|less)$/).map((path) => relative(SRC_ROOT, path).split(sep).join("/"));
    expect(found.sort(), "styling goes in utility classes; another stylesheet is a decision, with its role here").toEqual(Object.keys(STYLESHEETS).sort());
    expect(Object.keys(record).sort()).toEqual([...recorded].sort());
  });

  it.each(recorded)("%s declares nothing beyond its record", (file) => {
    expect(beyond(rulesOf(read(file)), record[file]!), "write it as utility classes where the element is").toEqual([]);
  });

  it.each(recorded)("the record keeps nothing %s no longer declares", (file) => {
    expect(beyond(record[file]!, rulesOf(read(file))), "retired: take it out of stylesheets.json, so it can't come back").toEqual([]);
  });

  it("a component's own styles its classes alone", () => {
    const stray = Object.entries(STYLESHEETS).flatMap(([file, { holds }]) =>
      holds === "recorded" ? [] : Object.keys(rulesOf(read(file))).filter((path) => !holds.test(path)).map((path) => `${file}: ${path}`),
    );
    expect(stray).toEqual([]);
  });

  it("every class a rule names is one the source writes", () => {
    const source = filesUnder(SRC_ROOT, /\.tsx?$/)
      .map((path) => readFileSync(path, "utf8"))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/(^|\s)\/\/.*$/gm, " ");
    const written = new Set(source.match(/[\w-]+/g));
    const unused = Object.keys(STYLESHEETS).flatMap((file) =>
      Object.keys(rulesOf(read(file))).flatMap((path) =>
        [...path.replace(/\[[^\]]*\]/g, "").matchAll(/\.([a-zA-Z_][\w-]*)/g)].filter(([, name]) => !written.has(name!)).map(([, name]) => `${file}: .${name} in ${path}`),
      ),
    );
    expect(unused, "its last user is gone: so is the rule").toEqual([]);
  });

  it("reads a rule however it is written", () => {
    expect(rulesOf("@layer components { .a, .b > .c { color: red; @media (hover: hover) { &:hover { top: 0 } } } } :root { --t: 1px } .d { @apply flex; --t: 2px }")).toEqual({
      ".a": ["color"],
      ".b > .c": ["color"],
      ".a @media (hover: hover) &:hover": ["top"],
      ".b > .c @media (hover: hover) &:hover": ["top"],
      ".d": ["--t", "@apply"],
    });
  });
});
