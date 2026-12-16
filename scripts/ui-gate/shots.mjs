// The UI gate: renders the BUILT webview bundles (out/) against the fixture
// states under every theme set, screenshots each surface, and asserts the
// invariants that have actually regressed before. Non-zero exit on any
// failure — run it after `npm run build`, before shipping UI changes.
//
//   npm run ui:shots        → out/ui-gate/*.png + assertions
//
// Chromium: set CHROMIUM=/path/to/chrome, or a playwright browser cache is
// auto-detected. No browser is downloaded by this script.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { webviewCsp } from "../../src/orchestrator/webview-csp.ts";
import { agentViewState, CAPABILITY_ROWS, crowdedRun, longSelectionChip, longTranscript, permissionPolicy, preferences, settingsState, timelineRoster, timelineTranscript, toolBodiesTranscript } from "./fixtures.mjs";
import { bodyClass, THEMES } from "./themes.mjs";

const OUT = "out/ui-gate";
mkdirSync(OUT, { recursive: true });

/** Where a fixture page and its files are served from — the webview's
 * resource origin, stood in for. */
const ORIGIN = "https://patchbay.ui-gate";
/** The nonce a page's one starting script carries, as in the webview. */
const NONCE = "ui-gate";
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf", ".woff2": "font/woff2", ".woff": "font/woff", ".html": "text/html" };

function findChromium() {
  if (process.env.CHROMIUM) return process.env.CHROMIUM;
  try {
    return execSync(
      'find "$HOME/.cache/ms-playwright" -type f \\( -name chrome -o -name headless_shell \\) 2>/dev/null | head -1',
      { shell: "/bin/bash" },
    )
      .toString()
      .trim();
  } catch {
    return "";
  }
}

let failures = 0;
function check(label, ok) {
  console.log(`${ok ? "  ok " : "FAIL "} ${label}`);
  if (!ok) failures++;
}

// ── running a part of the gate ──
// The gate is its parts, in order; with no flag every part runs, and that
// alone is the gate. While working on one surface a part can be run by
// itself — and says at the end that it was a part, so a partial run is
// never read as the gate (`npm run check` passes no flag):
//
//   node scripts/ui-gate/shots.mjs --list            the parts, by name
//   node scripts/ui-gate/shots.mjs --only layout     the parts whose name holds "layout"
//   node scripts/ui-gate/shots.mjs --only themed --theme dark
//
// `--only` may be given more than once; `--theme` keeps the per-theme parts
// to the themes named.
//
//   node scripts/ui-gate/shots.mjs --shard 2/4       one share of the whole run
//
// The run's units are each plain part and each theme of a per-theme part;
// `--shard k/n` runs every n-th unit from the k-th, so the n shards run in
// parallel cover the whole run once — the gate runs it so.
const flag = (name) => process.argv.flatMap((arg, i, all) => (arg === name && all[i + 1] !== undefined ? [all[i + 1]] : []));
const ONLY = flag("--only");
const ONLY_THEMES = flag("--theme");
const LISTING = process.argv.includes("--list");
const SHARD = (() => {
  const [given] = flag("--shard");
  if (given === undefined) return null;
  const [k, n] = given.split("/").map(Number);
  if (!(Number.isInteger(k) && Number.isInteger(n) && k >= 1 && k <= n)) {
    console.error(`ui-gate: --shard takes k/n with 1 ≤ k ≤ n, not "${given}"`);
    process.exit(2);
  }
  return { k, n };
})();
const PARTIAL = ONLY.length > 0 || ONLY_THEMES.length > 0;
const unknownThemes = ONLY_THEMES.filter((theme) => !Object.keys(THEMES).includes(theme));
if (unknownThemes.length > 0) {
  console.error(`ui-gate: no theme named ${unknownThemes.join(", ")} — the themes: ${Object.keys(THEMES).join(", ")}`);
  process.exit(2);
}
/** Every part met, in order: whether it ran, and when it started. */
const parts = [];
/** Units met so far — the shard a unit falls to is its count. */
let units = 0;
const mine = () => SHARD === null || units++ % SHARD.n === SHARD.k - 1;

const named = (name) => !LISTING && (ONLY.length === 0 || ONLY.some((wanted) => name.includes(wanted)));

/** Whether the part named runs — met once, where the part begins. */
function runs(name) {
  const run = named(name) && mine();
  parts.push({ name, run, at: Date.now() });
  return run;
}

/** The themes a per-theme part runs under — none where the part doesn't;
 * each theme is a unit of its own, for the shards to share. */
function themesOf(name) {
  const themes = named(name) ? Object.keys(THEMES).filter((theme) => (ONLY_THEMES.length === 0 || ONLY_THEMES.includes(theme)) && mine()) : [];
  parts.push({ name, run: themes.length > 0, at: Date.now() });
  return themes;
}

/** Waits until the page's finite animations have run out — an entry rise,
 * a drawer's drop, a closing sheet's exit — before a shot, a geometry read,
 * or a check that something stayed put once a move ended. An endless one
 * (a spinner) never ends and isn't waited on. */
const settled = (p) =>
  p.waitForFunction(
    () => document.getAnimations().every((a) => a.effect?.getTiming().iterations === Infinity || a.playState !== "running"),
    null,
    { timeout: 3000 },
  );

/** Drag-selects across `locator` with the mouse, then copies the way VS
 * Code's desktop webview host does — the keystroke never copies natively:
 * the host gets a Copy back and, when the page's focused element is the
 * body, first refocuses the element that last held focus, then runs
 * execCommand('copy'). Returns the text the copy carried. */
async function hostCopy(p, locator) {
  // The drag needs the box where it will be: offscreen rows lay out as
  // they scroll in, and a late mermaid render moves what follows it — so
  // measure until two frames agree.
  await locator.scrollIntoViewIfNeeded();
  await settled(p);
  let box = await locator.boundingBox();
  for (let i = 0; i < 20; i++) {
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const again = await locator.boundingBox();
    if (again.x === box.x && again.y === box.y && again.width === box.width) break;
    box = again;
  }
  await p.mouse.move(box.x + 2, box.y + box.height / 2);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
  await p.mouse.up();
  return p.evaluate(() => {
    let text = null;
    const grab = (e) => {
      text = window.getSelection().toString();
      e.preventDefault();
    };
    document.addEventListener("copy", grab, { once: true });
    const active = document.activeElement;
    if ((active === document.body || active === document.documentElement) && window.__lastFocused?.isConnected) {
      window.__lastFocused.focus({ preventScroll: true });
    }
    document.execCommand("copy");
    document.removeEventListener("copy", grab);
    window.getSelection().removeAllRanges();
    return text;
  });
}

async function page(browser, themeName, { width, height }) {
  // The gate's literal expectations — a cost of "$0.42", "50K" tokens — are
  // what en-US renders, so the page's locale is pinned rather than left to
  // whatever locale the machine running the gate resolves (en-CA says
  // "US$0.42", which would fail checks no code changed). A date read-out is
  // never pinned this way: a scenario asks the page itself what it says.
  const p = await browser.newPage({ locale: "en-US", viewport: { width, height } });
  p.on("pageerror", (e) => {
    // fixture pages must render clean — a page error is itself a failure
    console.log(`FAIL  [${themeName}] pageerror: ${String(e).slice(0, 200)}`);
    failures++;
  });
  // so is a resource the page couldn't load — a font, a script — which
  // renders as a blank and nothing else would notice
  p.on("console", (m) => {
    if (m.type() !== "error" || !/Failed to load resource|Not allowed to load local resource/.test(m.text())) return;
    console.log(`FAIL  [${themeName}] resource: ${m.text().slice(0, 200)}`);
    failures++;
  });
  // and so is anything the page's policy refused — a load, an eval — told
  // by the browser's own event, whatever words its console puts it in
  await p.exposeFunction("__refused", (what) => {
    console.log(`FAIL  [${themeName}] policy refused: ${what}`);
    failures++;
  });
  await p.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) => window.__refused(`${e.effectiveDirective} ${e.blockedURI}`)),
  );
  // The page runs under the webviews' own policy, its files served from the
  // fake origin as a webview's are from its resource origin: the bundle,
  // the Codicon stylesheet and its font, and lazy sibling bundles
  // (mermaid.js), which load exactly as in the real webview — through the
  // patchbay-out-base meta + a script tag (lazy-script.ts). No pre-seeding,
  // so a broken loader path or a refused load fails the gate instead of
  // being masked.
  const html = `<!DOCTYPE html><html><head>
    <meta http-equiv="Content-Security-Policy" content="${webviewCsp(ORIGIN, NONCE)}">
    <meta name="patchbay-out-base" content="${ORIGIN}/out/">
    <meta name="patchbay-attachments-base" content="${ORIGIN}/attachments/">
    <meta name="patchbay-surface" content="gate-surface">
    <style>:root{${THEMES[themeName]}}</style>
    <link rel="stylesheet" href="${ORIGIN}/out/codicons/codicon.css">
  </head><body class="${bodyClass(themeName)}"><div id="root"></div></body></html>`;
  await p.route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") return route.fulfill({ contentType: TYPES[".html"], body: html });
    // the attachments stash holds one picture, the one the transcript's
    // first prompt sent — any picture will do: the extension's icon
    if (pathname === "/attachments/shot.png") return route.fulfill({ contentType: "image/png", body: readFileSync("media/icon.png") });
    const file = pathname.startsWith("/out/") ? `out/${pathname.slice("/out/".length)}` : null;
    // a file the build didn't make is a 404, which the page reports as a
    // resource it couldn't load — a failure, like anything refused
    if (file === null || !existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: TYPES[pathname.slice(pathname.lastIndexOf("."))] ?? "application/octet-stream", body: readFileSync(file) });
  });
  await p.goto(`${ORIGIN}/`);
  // The fake host answers the ONE action a fixture page can't render
  // without: the settings nav's setSettingsSection (section state is
  // host-owned since the deep-link work — the view correctly refuses to
  // move on its own). Every other action is recorded (window.__actions) so
  // a scenario can assert what the view asked for; window.__patch lets a
  // scenario play host-side events into the mounted view.
  await p.evaluate(`
    let rev = 1;
    window.__actions = [];
    // VS Code's desktop host remembers the page's last focused element
    // (anything but the body) — hostCopy below refocuses it.
    window.__lastFocused = null;
    window.addEventListener("focusin", () => {
      const el = document.activeElement;
      if (el && el !== document.body && el !== document.documentElement) window.__lastFocused = el;
    });
    window.__patch = (events) => window.postMessage({ kind: "patch", rev: ++rev, events }, "*");
    window.acquireVsCodeApi = () => ({
      postMessage: (msg) => {
        if (msg?.kind !== "action") return;
        window.__actions.push(msg.action);
        if (msg.action?.kind === "setSettingsSection") {
          window.__patch([{ kind: "sectionChanged", section: msg.action.section }]);
        }
      },
    });
    undefined
  `);
  return p;
}

async function renderView(p, bundle, state) {
  // the bundle's stylesheet from out/, as the webview links it, so what it
  // loads relative to itself (KaTeX's fonts) resolves where it would there
  await p.evaluate(
    (href) =>
      new Promise((resolve, reject) => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        link.onload = resolve;
        link.onerror = () => reject(new Error(`${href} did not load`));
        document.head.append(link);
      }),
    `${ORIGIN}/out/${bundle}.css`,
  );
  // the one starting script, by its nonce, as the webview host writes it
  await p.evaluate(
    ({ src, nonce }) =>
      new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.nonce = nonce;
        script.src = src;
        script.onload = resolve;
        script.onerror = () => reject(new Error(`${src} did not load`));
        document.body.append(script);
      }),
    { src: `${ORIGIN}/out/${bundle}.js`, nonce: NONCE },
  );
  await p.evaluate((s) => window.postMessage({ kind: "snapshot", rev: 1, state: s }, "*"), state);
}

const browser = await chromium.launch({ executablePath: findChromium(), args: ["--no-sandbox"] });

for (const theme of themesOf("themed")) {
  // ── chat, completed turn (RTL-after-completion, mermaid ok+broken, math) ──
  let p = await page(browser, theme, { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".chat .msg-user");
  await p.waitForSelector('[data-streamdown="mermaid-block"] svg', { timeout: 8000 });
  // shiki highlights after the block renders: wait for its tokens
  await p.waitForFunction(() =>
    [...document.querySelectorAll('[data-streamdown="code-block-body"] code')].every((c) => c.querySelector("span[style]") !== null),
  );
  await p.screenshot({ path: `${OUT}/chat-${theme}.png`, fullPage: true });

  const dirs = await p.$$eval(".msg-agent [dir]", (els) =>
    els.map((el) => ({ dir: el.getAttribute("dir"), rtl: /[؀-ۿ]/.test(el.textContent) })),
  );
  check(`[${theme}] arabic block stays rtl after completion`, dirs.some((d) => d.rtl && d.dir === "rtl"));
  check(`[${theme}] no latin block rendered rtl`, !dirs.some((d) => !d.rtl && d.dir === "rtl"));
  check(`[${theme}] valid mermaid rendered as svg`, (await p.$('[data-streamdown="mermaid-block"] svg')) !== null);
  check(`[${theme}] mermaid pan/zoom controls present`, (await p.$('[data-streamdown="mermaid-block"] button[title="Zoom in"]')) !== null);
  check(`[${theme}] mermaid open-in-editor action present`, (await p.$('[data-streamdown="mermaid-block-actions"] button[title="Open in editor — full size"]')) !== null);
  check(`[${theme}] broken mermaid shows honest fallback`, (await p.$("text=diagram didn't parse")) !== null);

  // ── #210: a settled decision card folds to one line — its subject and
  // how it ended, the rule named — and opens to the whole card ──
  const settledLines = p.locator(".card.settled .settled-line");
  check(`[${theme}] settled cards fold, pending ones don't (${await settledLines.count()})`, (await settledLines.count()) === 2);
  const ruled = settledLines.filter({ hasText: "git status --short" });
  const ruledText = ((await ruled.textContent()) ?? "").replace(/\s+/g, " ");
  check(
    `[${theme}] a rule-settled command's line names the command and the rule, and hides its cwd and env (${ruledText})`,
    ruledText.includes('Allow once — by rule: "Always allow terminal commands" is on') && !ruledText.includes("PI_TOOL_CALL_ID"),
  );
  const ruledBox = await ruled.boundingBox();
  check(`[${theme}] a folded card is one line`, ruledBox !== null && ruledBox.height < 34);
  await ruled.locator("xpath=..").screenshot({ path: `${OUT}/decision-settled-${theme}.png` });
  const written = settledLines.filter({ hasText: "/ws/src/api.ts" });
  check(`[${theme}] a settled write's line says who decided it`, ((await written.textContent()) ?? "").includes("Accepted — by you"));
  await written.click();
  check(`[${theme}] a click opens the whole card, which folds again from its chevron`, (await p.$$('.card button[title="Fold the card"]')).length === 1);
  await p.click('.card button[title="Fold the card"]');
  check(`[${theme}] folded again, it is one line once more`, (await settledLines.count()) === 2);
  await settledLines.filter({ hasText: "/ws/src/api.ts" }).click();
  await p.mouse.move(0, 0);

  // ── decision cards: the whole change or none of it on the card, Open diff
  // beside the answers while pending — write gate and agent request alike ──
  const tooLarge = await p.$(".card .diff-body.too-large");
  check(`[${theme}] oversize proposal shows none of itself, and says why`, tooLarge !== null && (await p.$$(".card .diff-body.too-large .add")).length === 0);
  const openDiffs = await p.$$('.card .acts button:has-text("Open diff")');
  check(`[${theme}] each pending decision with a change offers Open diff beside its answers (${openDiffs.length})`, openDiffs.length === 2);
  check(`[${theme}] Open diff left the file header`, (await p.$('.card .diff-file button:has-text("Open diff")')) === null);
  check(`[${theme}] small changes show every row (write + request)`, (await p.$$(".card .diff-body:not(.too-large)")).length === 2);
  check(`[${theme}] a request showing its change keeps its raw input closed`, (await p.$('.perm button[title="Show the raw wire payload"][aria-expanded="false"]')) !== null);
  // #170: every permission card's raw input starts folded, its first line
  // showing — and stays one line inside the card
  const rawRows = await p.$$eval(".perm", (cards) =>
    cards.flatMap((card) => {
      const toggle = card.querySelector('button[title$="raw wire payload"]');
      if (toggle === null) return [];
      const line = toggle.querySelector(".raw-preview");
      return [{ open: toggle.getAttribute("aria-expanded"), line: line !== null && line.textContent.length > 0, inside: toggle.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1, oneLine: line === null || line.getClientRects().length === 1 }];
    }),
  );
  check(`[${theme}] every permission card's raw input starts folded, its first line showing on one line (${JSON.stringify(rawRows)})`, rawRows.length > 0 && rawRows.every((r) => r.open === "false" && r.line && r.inside && r.oneLine));
  // one rendering of a count everywhere: only the sides that moved
  const proposalCounts = await p.$$eval(".card .diff-file .diff-stat", (els) => els.map((el) => el.textContent.replace(/\s+/g, " ").trim()));
  check(`[${theme}] decision cards count like tool cards (${JSON.stringify(proposalCounts)})`, JSON.stringify(proposalCounts) === JSON.stringify(["+60", "+2 −1", "+1 −1"]));
  const decisions = p.locator(".card", { has: p.locator(".diff-file") });
  for (const [i, name] of ["write-large", "write-small", "request"].entries()) {
    await decisions.nth(i).screenshot({ path: `${OUT}/decision-${name}-${theme}.png` });
  }
  check(`[${theme}] katex rendered`, (await p.$(".katex")) !== null);
  check(`[${theme}] currency $ not eaten by math`, (await p.$("text=$5 and $10 stay currency")) !== null);
  check(`[${theme}] stop-reason chip shown for max_tokens`, (await p.$("text=max_tokens")) !== null);
  // path= fence: caption row renders, and the block keeps its lines (each
  // code line must start at the same x — one-lined code puts line 2 to the
  // right of line 1 instead of below it)
  check(`[${theme}] excerpt fence renders path caption + badge`, (await p.$('text=src/deep/thing.ts')) !== null && (await p.$("text=EXCERPT")) !== null);
  const codeLines = await p.$$eval(
    '[data-language="ts"][data-streamdown="code-block-body"] > pre > code',
    (els) =>
      els.some((el) => {
        if (!el.textContent.includes("const two")) return false; // the excerpt fixture
        const xs = [...el.children].map((s) => s.getBoundingClientRect());
        return xs.length === 2 && xs[0].left === xs[1].left && xs[1].top > xs[0].top;
      }),
  );
  check(`[${theme}] multi-line fence keeps its lines`, codeLines);
  check(`[${theme}] tool run grouped`, (await p.$("text=5 tool calls")) !== null);
  // a call's reported file: a header link on the collapsed card (name:line,
  // "+N" for the rest) that never toggles the card; "+N" opens the details
  // where every file is listed (expanded, checked, collapsed again so later
  // shots see the default)
  await p.click("text=5 tool calls");
  check(`[${theme}] collapsed tool card links its first file at the reported line`, (await p.$('.tool-loc:has-text("a.ts:12")')) !== null);
  check(`[${theme}] the rest of the reported files count as +N`, (await p.$('.tool-loc-more:has-text("+2")')) !== null);
  const toolCard = p.locator(".tool-call:has(.tool-loc)", { hasText: "Grep pattern" });
  await p.mouse.move(0, 0);
  await toolCard.screenshot({ path: `${OUT}/tool-card-${theme}.png` });
  check(`[${theme}] the details toggle is a keyboard-reachable button`, (await toolCard.getByRole("button", { name: "Show details" }).count()) === 1);
  await toolCard.locator(".tool-loc").click();
  check(`[${theme}] the file link opens, never toggles the card`, (await toolCard.locator(".tool-files").count()) === 0);
  // the edit's own ± — the one place a change is counted — opens its diff
  const headerCount = (await toolCard.locator(".tool-hd .diff-count").innerText()).replace(/\s+/g, " ");
  check(`[${theme}] the card header counts the call's own diff ("${headerCount}")`, headerCount === "+3 −1");
  await toolCard.locator(".tool-hd .diff-count").click();
  const opened = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] the header ± opens that edit's diff`, JSON.stringify(opened) === JSON.stringify({ kind: "openToolCallDiff", patchbaySessionId: "s1", toolCallId: "t0", path: "/ws/src/a.ts" }));
  check(`[${theme}] the ± opens, never toggles the card`, (await toolCard.locator(".tool-files").count()) === 0);
  await toolCard.locator(".tool-loc-more").click();
  const fileRows = toolCard.locator(".tool-files > div");
  check(`[${theme}] +N opens the details: one row per file`, (await fileRows.count()) === 3);
  const firstRow = (await fileRows.first().innerText()).replace(/\s+/g, " ");
  check(`[${theme}] a file's lines and its diff share its row, path relative to the root ("${firstRow}")`, /a\.ts:12 :30 src .*\+3 −1/.test(firstRow));
  check(`[${theme}] details render the agent's content as markdown`, (await toolCard.locator('.msg-agent [data-streamdown="strong"]', { hasText: "3 matches" }).count()) === 1);
  check(`[${theme}] raw input/output sit behind a collapsed raw toggle`, (await toolCard.locator("pre", { hasText: '"pattern"' }).count()) === 0);
  await p.mouse.move(0, 0);
  await toolCard.screenshot({ path: `${OUT}/tool-card-open-${theme}.png` });
  await toolCard.getByRole("button", { name: "raw" }).click();
  check(`[${theme}] raw toggle shows the wire input`, (await toolCard.locator("pre", { hasText: '"pattern"' }).count()) === 1);
  await p.mouse.move(0, 0);
  await toolCard.screenshot({ path: `${OUT}/tool-card-raw-${theme}.png` });
  await toolCard.getByRole("button", { name: "raw" }).click();
  await p.click("text=Grep pattern");
  await p.click("text=5 tool calls");
  // every show/hide in the chat is one control — a real button the
  // keyboard reaches, stating its state
  for (const [what, where] of [
    ["thought", ".thought"],
    ["injected envelope", ".injected"],
    ["update shown as sent", ".carried"],
    ["embedded-file snapshot", ".user-context"],
  ]) {
    check(`[${theme}] ${what} toggles with a keyboard-reachable button`, (await p.locator(`${where} button[aria-expanded]`).count()) > 0);
  }
  check(`[${theme}] turn line toggles with a keyboard-reachable button`, (await p.locator('button[aria-expanded][title="Show the turn\'s breakdown"]').count()) > 0);
  check(`[${theme}] a user's @file mention is a button that opens it`, (await p.locator('.msg-user button.mention-token[title="Open /ws/src/api.ts"]').count()) === 1);
  // the show/hide controls as the eye meets them (element shots scroll
  // themselves into view): the turn line and the injected envelope
  await p.locator('button[title="Show the turn\'s breakdown"]').first().screenshot({ path: `${OUT}/toggle-turn-${theme}.png` });
  await p.locator(".injected").screenshot({ path: `${OUT}/toggle-injected-${theme}.png` });
  // an agent's non-text content: part renderers, never placeholder prose
  const agentFile = p.locator(".msg-agent .user-context", { hasText: "file:///ws/notes.md" });
  check(`[${theme}] an agent's embedded file renders as an expandable snapshot`, (await agentFile.count()) === 1);
  check(`[${theme}] audio keeps its labeled placeholder — the recorded floor`, (await p.locator(".msg-agent", { hasText: "[audio · not playable here]" }).count()) === 1);
  await agentFile.locator(".prompt-token").click();
  await p.mouse.move(0, 0);
  const partsIntro = p.locator(".msg-agent", { hasText: "Attached the notes I used" });
  await partsIntro.scrollIntoViewIfNeeded();
  const partBoxes = await Promise.all(
    [partsIntro, agentFile, p.locator(".msg-agent", { hasText: "[audio ·" })].map((l) => l.boundingBox()),
  );
  if (partBoxes.every((b) => b !== null)) {
    const top = Math.min(...partBoxes.map((b) => b.y));
    const bottom = Math.max(...partBoxes.map((b) => b.y + b.height));
    await p.screenshot({ path: `${OUT}/agent-parts-${theme}.png`, clip: { x: 0, y: top - 6, width: 420, height: bottom - top + 12 } });
  }
  await agentFile.locator(".prompt-token").click();
  // an embedded terminal: beneath its tool call once opened, and gone from the stream as a card of its own
  const termCard = p.locator(".tool-call", { hasText: "Run tests" });
  await termCard.locator(".tool-hd .codicon").first().click();
  check(`[${theme}] embedded terminal renders beneath its tool call`, (await termCard.locator(".shell .out", { hasText: "12 passed" }).count()) === 1);
  // read by transcript item, not by where cards sit: the one item showing
  // the terminal's output is its tool call
  const termItems = await p.locator(".chat-body > [data-item]", { hasText: "12 passed" }).allTextContents();
  check(`[${theme}] embedded terminal is not also a card of its own`, termItems.length === 1 && termItems[0].includes("Run tests"));
  await p.mouse.move(0, 0);
  await termCard.screenshot({ path: `${OUT}/tool-card-terminal-${theme}.png` });
  await termCard.locator(".tool-hd .codicon").first().click();

  // ── injected user-role envelope: dim collapsed line, never a bubble,
  // and it must not tick the prompt count (the prompts chip stays "2 prompts") ──
  check(`[${theme}] injected envelope renders collapsed, labeled by tag`, (await p.$('.injected:has-text("task-notification")')) !== null);
  // ── an update kind with no surface: a dim line naming it, what the agent
  // sent one click away — shown, never dropped ──
  const carried = p.locator(".carried");
  check(`[${theme}] an update with no surface is a line naming its kind`, (await carried.filter({ hasText: "subagent_update · not shown here" }).count()) === 1);
  await carried.locator("button").click();
  check(`[${theme}] the line opens to what the agent sent`, (await carried.locator("pre", { hasText: "child-1" }).count()) === 1);
  await p.mouse.move(0, 0);
  await carried.screenshot({ path: `${OUT}/carried-open-${theme}.png` });
  await carried.locator("button").click();
  // ── a context compaction: a rule naming it, the summary one click away;
  // a failed one says why beneath its rule ──
  const compacted = p.locator(".compaction", { hasText: "Context compacted" });
  check(`[${theme}] a compaction is a rule naming it`, (await compacted.count()) === 1);
  await compacted.locator("button").click();
  check(`[${theme}] the rule opens to the summary, rendered as agent text`, (await compacted.locator(".msg-agent", { hasText: "failing test list" }).count()) === 1);
  await p.mouse.move(0, 0);
  await compacted.screenshot({ path: `${OUT}/compaction-open-${theme}.png` });
  await compacted.locator("button").click();
  const failedCompaction = p.locator(".compaction", { hasText: "Context compaction failed" });
  check(`[${theme}] a failed compaction says why`, (await failedCompaction.locator(".text-err", { hasText: "too large" }).count()) === 1);
  await failedCompaction.screenshot({ path: `${OUT}/compaction-failed-${theme}.png` });
  // ── notices: a line each, named as the agent's, outside its answer —
  // a warning and an error in their colors, the description beneath ──
  const notices = p.locator(".notice");
  check(`[${theme}] each notice is its own line`, (await notices.count()) === 3);
  const fallback = notices.filter({ hasText: "Model fallback" });
  check(`[${theme}] a notice names the agent it came from`, (await fallback.filter({ hasText: "Claude Code:" }).count()) === 1);
  check(`[${theme}] a warning reads as a warning, its description beneath`, (await p.locator(".notice.text-warn", { hasText: "Sonnet" }).count()) === 1);
  check(`[${theme}] an error reads as an error`, (await p.locator(".notice.text-err", { hasText: "Hook failed" }).count()) === 1);
  check(`[${theme}] a notice is never inside the agent's prose`, (await p.locator(".msg-agent .notice").count()) === 0);
  await p.mouse.move(0, 0);
  await fallback.screenshot({ path: `${OUT}/notice-warning-${theme}.png` });
  const bubbles = await p.$$eval(".msg-user", (els) => els.map((el) => el.textContent.trim()));
  check(`[${theme}] no user bubble contains the envelope`, !bubbles.some((t) => t.includes("task-notification")));
  // user-message part model: the sent bubble renders its mention and
  // attachment as tokens, not flattened text
  const userTokens = await p.$$eval(".msg-user .prompt-token", (els) => els.map((el) => el.textContent.trim()));
  check(`[${theme}] user bubble renders the mention part as a token`, userTokens.includes("@api.ts"));
  check(`[${theme}] user bubble renders the attachment part as a chip`, userTokens.some((t) => t.includes("notes.md")));
  // an image is a word too, its picture the token's preview — by the
  // pointer or by the keyboard
  check(`[${theme}] user bubble renders the image part as a token, not the picture`, userTokens.includes("image") && (await p.locator(".msg-user img").count()) === 0);
  const image = p.locator(".msg-user .prompt-token", { hasText: "image" }).first();
  await image.hover();
  const hovered = await p.waitForSelector('[data-slot="tooltip-content"] img.image-preview', { timeout: 3000 }).then(() => true, () => false);
  await settled(p);
  await p.screenshot({ path: `${OUT}/user-image-preview-${theme}.png`, clip: await p.locator(".msg-user", { hasText: "find foo" }).boundingBox().then((b) => ({ x: 0, y: Math.max(0, b.y - 120), width: 420, height: b.height + 340 })) });
  // the way a pointer leaves, in steps: the tooltip lets it cross to the
  // preview, and closes on a move outside both
  await p.mouse.move(0, 0, { steps: 10 });
  const left = await p.waitForSelector('[data-slot="tooltip-content"]', { state: "detached", timeout: 3000 }).then(() => true, () => false);
  await image.focus();
  const byFocus = await p.waitForSelector('[data-slot="tooltip-content"] img.image-preview', { timeout: 3000 }).then(() => true, () => false);
  await image.blur();
  check(`[${theme}] a sent image token's hover and focus show the picture, and leaving closes it (${hovered}, ${left}, ${byFocus})`, hovered && left && byFocus);
  // and a click, or Enter, asks for it whole in the editor — by its name in
  // the stash
  const opens = () => p.evaluate(() => window.__actions.filter((a) => a.kind === "openAttachment").map((a) => a.file));
  await image.click();
  await image.focus();
  await p.keyboard.press("Enter");
  await image.blur();
  check(`[${theme}] a sent image token's click and Enter open the picture in the editor (${JSON.stringify(await opens())})`, JSON.stringify(await opens()) === JSON.stringify(["shot.png", "shot.png"]));
  // Copy from the transcript once the composer has held focus, and the
  // keyboard the transcript had while the body held focus: a press focuses
  // the scroller under it — the code block pressed, else the transcript.
  await p.locator(".composer [contenteditable=true]").click();
  const copied = await hostCopy(p, p.locator(".msg-agent p", { hasText: "stay currency" }).first());
  check(`[${theme}] a transcript selection survives the host's copy (${JSON.stringify(copied?.slice(0, 24))})`, copied?.includes("stay currency") === true);
  const focused = await p.evaluate(() => {
    const el = document.activeElement;
    return { chat: el?.classList.contains("chat") === true, ring: el === null ? "" : getComputedStyle(el).outlineStyle };
  });
  check(`[${theme}] a press in the transcript focuses it, with no ring (${focused.ring})`, focused.chat && focused.ring === "none");
  const pageDown = await p.evaluate(() => {
    const chat = document.querySelector(".chat");
    chat.scrollTop = 0;
    return chat.scrollHeight > chat.clientHeight;
  });
  await p.keyboard.press("PageDown");
  await p.waitForFunction(() => document.querySelector(".chat").scrollTop > 0, null, { timeout: 2000 }).catch(() => {});
  check(`[${theme}] the transcript keeps its Page keys`, pageDown && (await p.evaluate(() => document.querySelector(".chat").scrollTop > 0)));
  const fence = p.locator('.msg-agent pre:has-text("const pattern")').first();
  await fence.scrollIntoViewIfNeeded();
  await fence.click();
  check(`[${theme}] a press in a code block focuses the code block, so its arrow keys scroll it`, await fence.evaluate((el) => el === document.activeElement));
  // the sent bubble wears the theme's badge pair: every text in it — the
  // snapshot body opened under a sent selection included — reads on that
  // background, at the 4.5:1 normal text needs. Colors resolve through a
  // canvas, so any CSS color syntax compares as the sRGB painted.
  await p.locator(".msg-user .user-context button[aria-expanded]").first().click();
  await p.waitForSelector(".msg-user .user-context-body");
  const unreadable = await p.$$eval(".msg-user", (bubbles) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const rgba = (css) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const lum = (c) =>
      [0, 1, 2]
        .map((i) => c[i] / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    // what is painted behind `el`: its own and its ancestors' backgrounds,
    // stacked from the first opaque one down
    const backdrop = (el) => {
      const layers = [];
      for (let n = el; n !== null; n = n.parentElement) {
        const bg = rgba(getComputedStyle(n).backgroundColor);
        if (bg[3] > 0) layers.push(bg);
        if (bg[3] === 1) break;
      }
      return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255, 1]);
    };
    const found = [];
    for (const bubble of bubbles) {
      for (const el of [bubble, ...bubble.querySelectorAll("*")]) {
        const text = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent.trim()).join("");
        if (text === "" || el.getClientRects().length === 0) continue;
        let opacity = 1;
        for (let n = el; n !== bubble.parentElement; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
        const fg = rgba(getComputedStyle(el).color);
        const bg = backdrop(el);
        const shown = over([fg[0], fg[1], fg[2], fg[3] * opacity], bg);
        const [hi, lo] = [lum(shown), lum(bg)].sort((a, b) => b - a);
        const ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < 4.5) found.push(`${el.className || el.tagName} "${text.slice(0, 16)}" ${ratio.toFixed(2)}:1`);
      }
    }
    return found;
  });
  check(`[${theme}] every text in a sent bubble reads on it (${unreadable.join("; ") || "all at 4.5:1 or more"})`, unreadable.length === 0);
  await p.mouse.move(0, 0);
  await p.locator(".msg-user", { hasText: "keep going" }).screenshot({ path: `${OUT}/user-snapshot-${theme}.png` });
  await p.locator(".msg-user", { hasText: "find foo" }).screenshot({ path: `${OUT}/user-tokens-${theme}.png` });

  // ── composer stats strip: whole-session counts (6 tool calls in the
  // fixture) — read-outs only; the prompt count and the files chip live in
  // the read-out strip; no usage reported → no gauge ──
  const stats = await p.$eval(".composer-stats", (el) => el.textContent.replace(/\s+/g, " ").trim());
  check(`[${theme}] composer stats counts tool calls, and no prompts ("${stats}")`, stats === "6" && (await p.$(".composer-stats .codicon-comment")) === null);
  check(`[${theme}] no files chip in the composer`, (await p.$(".composer .chip.files")) === null);
  check(`[${theme}] no gauge without usage reported`, (await p.$(".composer-stats .gauge")) === null);

  // ── read-out strip: plan chip (left) and files chip (right), one open
  // panel at a time — both Radix popovers anchored to the strip ──
  check(`[${theme}] plan chip shows fraction`, (await p.$(".readout-strip .chip.plan .frac")) !== null);
  check(`[${theme}] plan chip states whether its panel is open`, (await p.locator('.readout-strip .chip.plan[aria-expanded="false"]').count()) === 1);
  await p.click(".readout-strip .chip.plan");
  check(`[${theme}] plan chip reads open once clicked`, (await p.locator('.readout-strip .chip.plan[aria-expanded="true"]').count()) === 1);
  check(`[${theme}] plan panel opens with checklist`, (await p.waitForSelector(".plan-panel .items .in_progress", { timeout: 3000 })) !== null);
  check(`[${theme}] a cancelled task carries its own mark`, (await p.$(".plan-panel .items .cancelled .codicon-circle-slash")) !== null);
  await settled(p); // the panel's entry animation (rise)
  const [strip, panel] = await Promise.all([
    p.$eval(".readout-strip", (el) => el.getBoundingClientRect().toJSON()),
    p.$eval(".plan-panel", (el) => el.getBoundingClientRect().toJSON()),
  ]);
  check(`[${theme}] plan panel grows up from the strip at its width`, Math.abs(panel.bottom - strip.top) <= 1 && Math.abs(panel.width - strip.width) <= 1);
  await p.locator(".plan-panel").screenshot({ path: `${OUT}/plan-panel-${theme}.png` });
  await p.click(".plan-panel .head .close");
  check(`[${theme}] X closes the plan panel`, (await p.$(".plan-panel")) === null);

  // a plan that goes away takes its open panel with it — the next plan
  // arrives collapsed, never springing back open unasked
  const planOf = (n) => Array.from({ length: n }, (_, i) => ({ content: `step ${i + 1}`, status: i === 0 ? "in_progress" : "pending", priority: "medium" }));
  await p.click(".readout-strip .chip.plan");
  await p.waitForSelector(".plan-panel", { timeout: 3000 });
  await p.evaluate((entries) => window.__patch([{ kind: "planUpdated", patchbaySessionId: "s1", plan: { planId: null, type: "items", entries } }]), planOf(1));
  await p.waitForSelector(".readout-strip .chip.plan", { state: "detached", timeout: 3000 });
  await p.evaluate((entries) => window.__patch([{ kind: "planUpdated", patchbaySessionId: "s1", plan: { planId: null, type: "items", entries } }]), planOf(3));
  await p.waitForSelector(".readout-strip .chip.plan", { timeout: 3000 });
  await settled(p);
  check(`[${theme}] a returning plan arrives collapsed`, (await p.$(".plan-panel")) === null);

  const filesChip = await p.$eval(".readout-strip .chip.files", (el) => el.textContent.trim());
  check(`[${theme}] files chip counts distinct touched files ("${filesChip}")`, filesChip === "1 file edited");
  await p.click(".readout-strip .chip.plan");
  await p.waitForSelector(".plan-panel", { timeout: 3000 });
  await p.click(".readout-strip .chip.files");
  check(`[${theme}] files panel opens from the strip`, (await p.waitForSelector(".files-panel .file-row", { timeout: 3000 })) !== null);
  check(`[${theme}] the other chip's panel closes — one open at a time`, (await p.$(".plan-panel")) === null);
  // the closing sibling must not pull focus back to its own chip — that
  // reads as focus-outside to the fresh panel and closed it, at its exit
  await settled(p);
  check(`[${theme}] the switched-to panel stays open once the switch settles`, (await p.$(".files-panel")) !== null);
  check(`[${theme}] dirty editor dot on the touched file`, (await p.$(".files-panel .file-row .dirty")) !== null);
  check(`[${theme}] a list wholly inside the one workspace carries no group heads`, (await p.$(".files-panel .group-head")) === null);
  // files, never counts: a change is counted only on the edit that
  // reported it — the panel has no trustworthy "before" for a session
  check(`[${theme}] the files panel counts no lines`, !/\+\d|−\d|-\d/.test(await p.$eval(".files-panel", (el) => el.textContent)));
  await p.click(".files-panel .file-row");
  const openedFile = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] a files-panel row opens the file`, JSON.stringify(openedFile) === JSON.stringify({ kind: "openFile", path: "/ws/src/api.ts" }));
  await p.screenshot({ path: `${OUT}/readout-files-${theme}.png` });
  await p.keyboard.press("Escape");
  check(`[${theme}] Escape closes the files panel`, await p.waitForSelector(".files-panel", { state: "detached", timeout: 3000 }).then(() => true, () => false));
  check(`[${theme}] focus returns to the chip that opened it`, await p.waitForFunction(() => document.activeElement?.classList.contains("files") === true, null, { timeout: 3000 }).then(() => true, () => false));

  // ── files by root: an edit in an added root and one outside every root
  // group apart from the workspace's, never interleaved in first-touch order ──
  await p.evaluate(() =>
    window.__patch([
      { kind: "contextRootsChanged", patchbaySessionId: "s1", roots: ["/ext"] },
      { kind: "toolCallUpserted", patchbaySessionId: "s1", blockId: "out1", title: "Write scratch", status: "completed", toolKind: "edit", locations: [{ path: "/tmp/scratch.txt", line: null }] },
      { kind: "toolCallUpserted", patchbaySessionId: "s1", blockId: "ext1", title: "Edit lib", status: "completed", toolKind: "edit", locations: [{ path: "/ext/lib/b.ts", line: null }] },
      // closes the run, so later steps' calls start their own
      { kind: "agentTextDelta", patchbaySessionId: "s1", blockId: "sep0", text: "and elsewhere" },
    ]),
  );
  await p.waitForFunction(() => document.querySelector(".readout-strip .chip.files")?.textContent.trim() === "3 files edited", null, { timeout: 3000 });
  await p.click(".readout-strip .chip.files");
  await p.waitForSelector(".files-panel .group-head", { timeout: 3000 });
  const grouped = await p.$$eval(".files-panel .group-head, .files-panel .file-row", (els) =>
    els.map((el) => (el.classList.contains("group-head") ? `# ${el.textContent.trim()}` : el.title)),
  );
  check(
    `[${theme}] files group by root: workspace, added root, then outside (${JSON.stringify(grouped)})`,
    JSON.stringify(grouped) === JSON.stringify(["# ws", "/ws/src/api.ts", "# ext", "/ext/lib/b.ts", "# Outside the roots", "/tmp/scratch.txt"]),
  );
  const extDir = await p.$eval('.files-panel .file-row[title="/ext/lib/b.ts"] .dir', (el) => el.textContent);
  check(`[${theme}] an added root's file reads by its full path, as outside the workspace ("${extDir}")`, extDir === "/ext/lib");
  await p.locator(".files-panel").screenshot({ path: `${OUT}/readout-files-grouped-${theme}.png` });
  await p.keyboard.press("Escape");
  await p.waitForSelector(".files-panel", { state: "detached", timeout: 3000 });
  await p.evaluate(() => window.__patch([{ kind: "contextRootsChanged", patchbaySessionId: "s1", roots: [] }]));

  // ── links in agent text (#159): a local one goes to the host as written —
  // a sibling project's, a bare name, a Windows drive path (as its file:
  // URI) — for the host to resolve against where the agent works; a web
  // link is VS Code's own, left alone ──
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "agentTextDelta",
        patchbaySessionId: "s1",
        blockId: "sep0",
        text: " — see [the plan](../ui/my%20plan.md#L3), [notes](notes.md), [the log](C:\\Users\\me\\my%20log.md:12) and [the site](https://example.com).",
      },
    ]),
  );
  await p.waitForSelector('a:text-is("the site")', { timeout: 3000 });
  const clickLink = (selector) =>
    p.$eval(selector, (a) => {
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      a.dispatchEvent(click);
      return click.defaultPrevented;
    }).catch(() => null);
  const linksSent = () => p.evaluate(() => window.__actions.filter((a) => a.kind === "openLink").map((a) => a.href));
  const localHrefs = ["../ui/my%20plan.md#L3", "notes.md", "file:///C:/Users/me/my%20log.md:12"];
  for (const href of localHrefs) check(`[${theme}] the local link ${href} is on the page, its click taken from it`, (await clickLink(`a[href="${href}"]`)) === true);
  check(
    `[${theme}] each local link goes to the host as written, with its session (${JSON.stringify(await linksSent())})`,
    JSON.stringify(await linksSent()) === JSON.stringify(localHrefs) &&
      (await p.evaluate(() => window.__actions.filter((a) => a.kind === "openLink").every((a) => a.patchbaySessionId === "s1"))),
  );
  check(`[${theme}] a web link's click is VS Code's, untouched`, (await clickLink('a:text-is("the site")')) === false && (await linksSent()).length === localHrefs.length);

  // ── prompts chip (#59): the human's prompts, newest first — the words go
  // to the prompt in the transcript, Copy takes them, Reuse puts them back
  // in an empty composer; each bubble steps to its neighbours ──
  const promptsChip = await p.$eval(".readout-strip .chip.prompts", (el) => el.textContent.trim());
  check(`[${theme}] prompts chip counts the human's prompts, never an injected one ("${promptsChip}")`, promptsChip === "2 prompts");
  const chipOrder = await p.$$eval(".readout-strip .chip", (els) => els.map((el) => ["plan", "prompts", "files"].find((c) => el.classList.contains(c))));
  check(`[${theme}] prompts chip sits beside the files chip (${chipOrder})`, JSON.stringify(chipOrder) === JSON.stringify(["plan", "prompts", "files"]));
  await p.click(".readout-strip .chip.prompts");
  await p.waitForSelector(".prompts-panel .prompt-row", { timeout: 3000 });
  const promptRows = await p.$$eval(".prompts-panel .prompt-row", (els) =>
    els.map((el) => [el.querySelector(".n").textContent, el.querySelector(".words").textContent]),
  );
  check(
    `[${theme}] prompts list newest first, numbered as asked (${JSON.stringify(promptRows)})`,
    JSON.stringify(promptRows) === JSON.stringify([["2", "keep going[api.ts:12-14]"], ["1", "find foo in @api.ts and fix it@notes.md[image image/png]"]]),
  );
  check(`[${theme}] a prompt shows a few lines at most`, (await p.$eval(".prompts-panel .prompt-row .words", (el) => getComputedStyle(el).webkitLineClamp)) === "3");
  await settled(p);
  await p.locator(".prompts-panel").screenshot({ path: `${OUT}/readout-prompts-${theme}.png` });
  const landedAtTop = (id) =>
    p.waitForFunction(
      (prompt) => {
        const top = document.querySelector(`[data-item="${prompt}"]`)?.getBoundingClientRect().top;
        return top !== undefined && Math.abs(top - document.querySelector(".chat").getBoundingClientRect().top) <= 2;
      },
      id,
      { timeout: 3000 },
    ).then(() => true, () => false);
  await p.click('.prompts-panel .prompt-row[data-prompt-row="u1"] .words');
  check(`[${theme}] going to a prompt closes the panel`, await p.waitForSelector(".prompts-panel", { state: "detached", timeout: 3000 }).then(() => true, () => false));
  check(`[${theme}] the words go to the prompt — it lands at the top of the chat`, await landedAtTop("u1"));
  check(`[${theme}] reading back unpins the view`, (await p.$(".chat-jump")) !== null);
  const first = p.locator('[data-item="u1"] > *');
  await first.hover();
  check(
    `[${theme}] the first prompt has no previous, its place kept`,
    await first.locator('button[aria-label="Previous prompt"]').evaluate((el) => getComputedStyle(el).visibility === "hidden"),
  );
  await p.mouse.move(0, 0);
  await first.screenshot({ path: `${OUT}/prompt-steps-${theme}.png` });
  await first.hover();
  await first.locator('button[aria-label="Next prompt"]').click();
  check(
    `[${theme}] Next brings the next prompt into view`,
    await p.waitForFunction(() => {
      const chat = document.querySelector(".chat").getBoundingClientRect();
      const el = document.querySelector('[data-item="u2"]').getBoundingClientRect();
      return el.top >= chat.top - 2 && el.bottom <= chat.bottom + 2;
    }, null, { timeout: 3000 }).then(() => true, () => false),
  );
  const last = p.locator('[data-item="u2"] > *');
  await last.hover();
  check(`[${theme}] the last prompt has no next`, await last.locator('button[aria-label="Next prompt"]').evaluate((el) => getComputedStyle(el).visibility === "hidden"));
  await last.locator('button[aria-label="Previous prompt"]').click();
  check(`[${theme}] Previous steps back to the first prompt`, await landedAtTop("u1"));

  // Reuse refuses a composer with words in it, and says why — Copy is the
  // way to merge two messages
  await p.evaluate(() => window.__patch([{ kind: "sessionDraftChanged", patchbaySessionId: "s1", draft: "x" }]));
  await p.click(".readout-strip .chip.prompts");
  const reuseFirst = p.locator('.prompts-panel .prompt-row[data-prompt-row="u1"] button[aria-label="Reuse"]');
  await p.waitForFunction(() => document.querySelector('.prompts-panel .prompt-row[data-prompt-row="u1"] button[aria-label="Reuse"]')?.getAttribute("aria-disabled") === "true", null, { timeout: 3000 });
  check(`[${theme}] Reuse into a composer with text is refused, saying why`, (await reuseFirst.getAttribute("title")).startsWith("Composer has text"));
  const sentBeforeReuse = await p.evaluate(() => window.__actions.length);
  await reuseFirst.click({ force: true });
  check(`[${theme}] a refused Reuse sends nothing`, (await p.evaluate(() => window.__actions.length)) === sentBeforeReuse);
  await p.evaluate(() => window.__patch([{ kind: "sessionDraftChanged", patchbaySessionId: "s1", draft: "" }]));
  await p.waitForFunction(() => document.querySelector('.prompts-panel .prompt-row[data-prompt-row="u1"] button[aria-label="Reuse"]')?.getAttribute("aria-disabled") === "false", null, { timeout: 3000 });
  await reuseFirst.click();
  await p.waitForSelector(".prompts-panel", { state: "detached", timeout: 3000 });
  await p.waitForSelector(".prompt-editor .mention-token", { timeout: 3000 });
  const reused = await p.$eval(".prompt-editor", (el) => el.textContent);
  check(`[${theme}] Reuse puts the words back, the mention a token again, the attached file's and the image's tokens at their places ("${reused}")`, reused === "find foo in @api.ts and fix it@notes.md@image");
  check(
    `[${theme}] Reuse asks the host to stage the prompt's files again, under the ids their tokens were placed with`,
    await p
      .waitForFunction(() => {
        const tokens = [...document.querySelectorAll(".prompt-editor .chip-token")].map((el) => el.dataset.chipId);
        return window.__actions.some((a) => a.kind === "restagePromptFiles" && a.blockId === "u1" && a.patchbaySessionId === "s1" && JSON.stringify(a.chipIds) === JSON.stringify(tokens) && tokens.length === 2);
      }, null, { timeout: 3000 })
      .then(() => true, () => false),
  );
  check(`[${theme}] Reuse hands the composer the keyboard`, await p.waitForFunction(() => document.activeElement?.closest(".prompt-editor") !== null, null, { timeout: 3000 }).then(() => true, () => false));
  await p.screenshot({ path: `${OUT}/prompt-reused-${theme}.png` });
  await p.keyboard.press("Control+z");
  check(`[${theme}] Undo takes a reuse back out`, await p.waitForFunction(() => document.querySelector(".prompt-editor").textContent === "", null, { timeout: 3000 }).then(() => true, () => false));

  // ── one preference per read-out: each hides on its own, a gauge's
  // details on their own; the files chip is a control and no switch
  // reaches it ──
  const resetsAt = "2026-11-05T14:00:00.000Z";
  await p.evaluate((resetsAt) =>
    window.__patch([
      { kind: "usageReported", patchbaySessionId: "s1", used: 50000, size: 200000, cost: { amount: 0.42, currency: "USD" }, plan: { seven_day: { status: "ok", window: "seven_day", utilization: 0.57, resetsAt } } },
    ]), resetsAt,
  );
  // patches land asynchronously (postMessage) — wait for the wanted shape
  const readoutsAre = (want) =>
    p.waitForFunction(
      (w) => {
        const one = (sel) => document.querySelector(`.composer-stats ${sel}`)?.textContent.replace(/\s+/g, " ").trim() ?? null;
        return JSON.stringify({ tools: one(".codicon-tools") !== null, context: one(".gauge"), cost: one(".cost"), plan: one(".plan-gauge") }) === w;
      },
      JSON.stringify(want),
      { timeout: 3000 },
    ).then(() => true, () => false);
  const resetsInline = await p.evaluate((iso) => `resets ${new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`, resetsAt);
  const prefsWith = (patch) => p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: prefs }]), { ...preferences, ...patch });
  check(
    `[${theme}] every read-out shows by default, the gauges with details`,
    await readoutsAre({ tools: true, context: "50K / 200K", cost: "$0.42", plan: `7d 57% · ${resetsInline}` }),
  );
  await p.locator(".composer-stats").screenshot({ path: `${OUT}/composer-stats-details-${theme}.png` });
  await prefsWith({ statsContextGauge: "on", statsPlanGauge: "on" });
  check(`[${theme}] without details a gauge is the ring, the plan chip its window and percentage`, await readoutsAre({ tools: true, context: "", cost: "$0.42", plan: "7d 57%" }));
  await prefsWith({ statsContextGauge: "off" });
  check(`[${theme}] hiding context leaves the cost — its own read-out now`, await readoutsAre({ tools: true, context: null, cost: "$0.42", plan: `7d 57% · ${resetsInline}` }));
  await prefsWith({ statsCost: false });
  check(`[${theme}] hiding the cost leaves the context gauge`, await readoutsAre({ tools: true, context: "50K / 200K", cost: null, plan: `7d 57% · ${resetsInline}` }));
  await prefsWith({ statsToolCalls: false, statsContextGauge: "off", statsPlanGauge: "off", statsCost: false });
  check(`[${theme}] all read-outs hidden`, await readoutsAre({ tools: false, context: null, cost: null, plan: null }));
  check(`[${theme}] nothing to read out renders no strip at all`, (await p.$(".composer-stats")) === null);
  check(`[${theme}] the prompts and files chips survive every read-out hidden`, (await p.$(".readout-strip .chip.prompts")) !== null && (await p.$(".readout-strip .chip.files")) !== null);
  await prefsWith({});

  // ── composer typed triggers (Lexical): keyboard-driven, tokens inline ──
  await p.click(".prompt-editor");
  await p.keyboard.type("/");
  check(`[${theme}] slash menu opens with keyboard selection`, (await p.waitForSelector(".pop .it.sel", { timeout: 3000 })) !== null);
  await p.keyboard.press("ArrowDown"); // create-plan → review
  await p.keyboard.press("Enter");
  const commandToken = await p.waitForSelector(".command-token", { timeout: 3000 });
  check(`[${theme}] picked command lands as inline token`, (await commandToken.textContent()) === "/review");
  await p.keyboard.type("then look at @ap");
  check(`[${theme}] mention menu lists open editors`, (await p.waitForSelector('.pop .it:has-text("app.ts")', { timeout: 3000 })) !== null);
  await p.screenshot({ path: `${OUT}/composer-mention-${theme}.png` });
  await p.keyboard.press("Enter");
  // scoped to the composer: the transcript fixture renders its own mention
  // tokens in the sent bubble now
  const mentionToken = await p.waitForSelector(".input-shell .mention-token", { timeout: 3000 });
  check(`[${theme}] picked file lands as inline mention token`, (await mentionToken.textContent()) === "@app.ts");
  check(`[${theme}] menu closed after pick`, (await p.$(".pop .it.sel")) === null);
  await p.screenshot({ path: `${OUT}/composer-tokens-${theme}.png` });
  // slash triggers mid-text too, not just at the prompt start
  await p.keyboard.type(" and /cre");
  check(`[${theme}] slash menu opens mid-text`, (await p.waitForSelector('.pop .it:has-text("create-plan")', { timeout: 3000 })) !== null);
  // a click on a row picks it as Enter does: the token is built inside the
  // editor's update, never before it
  await p.click('.pop .it:has-text("create-plan")');
  check(`[${theme}] a clicked command row lands as inline token`, await p.waitForSelector('.input-shell .command-token:has-text("/create-plan")', { timeout: 3000 }).then(() => true, () => false));
  await p.keyboard.type("@ap");
  await p.click('.pop .it:has-text("app.ts")');
  check(`[${theme}] a clicked file row lands as inline mention token`, await p.waitForFunction(() => document.querySelectorAll(".input-shell .mention-token").length === 2, null, { timeout: 3000 }).then(() => true, () => false));
  await p.evaluate(() => window.__patch([{ kind: "workspaceFilesListed", query: "lib", files: [], dirs: ["/ws/lib"] }]));
  await p.keyboard.type("@lib");
  await p.click('.pop .it:has-text("lib")');
  check(`[${theme}] a clicked folder row lands as inline mention token`, await p.waitForSelector('.input-shell .mention-token:has-text("@lib/")', { timeout: 3000 }).then(() => true, () => false));
  await p.evaluate(() => window.__patch([{ kind: "workspaceFilesListed", query: "", files: [], dirs: [] }]));

  // ── context adder: a real popover — opens, and closes on outside click ──
  await p.click(".ctx-add");
  check(`[${theme}] adder popover opens`, (await p.waitForSelector('[data-slot="popover-content"] .it:has-text("Problems")', { timeout: 3000 })) !== null);
  await p.screenshot({ path: `${OUT}/composer-adder-${theme}.png` });
  await p.mouse.click(210, 300); // anywhere outside
  await p.waitForSelector('[data-slot="popover-content"]', { state: "detached", timeout: 3000 }).catch(() => {});
  check(`[${theme}] adder closes on outside click`, (await p.$('[data-slot="popover-content"]')) === null);
  // a click on a control elsewhere in the chat — a chevron, a tool card's
  // ± — closes it too: no control keeps its click to itself (the tool
  // group opened for it, and closed again after, so later shots see the
  // default)
  await p.click("text=5 tool calls");
  for (const [what, control] of [
    ["a message's chevron", ".injected > button"],
    ["a tool card's ±", ".tool-hd .diff-count"],
  ]) {
    await p.locator(control).first().scrollIntoViewIfNeeded();
    await p.click(".ctx-add");
    await p.waitForSelector('[data-slot="popover-content"]', { timeout: 3000 });
    await p.locator(control).first().click();
    check(`[${theme}] adder closes on a click on ${what}`, await p.waitForSelector('[data-slot="popover-content"]', { state: "detached", timeout: 3000 }).then(() => true, () => false));
    await p.keyboard.press("Escape");
  }
  await p.click("text=5 tool calls");

  // ── the other sessions (#38): one trigger — waiting, finished unseen,
  // running — counts the sessions not on screen and opens their list ──
  const attention = p.locator('button[aria-label^="Other sessions"]');
  check(
    `[${theme}] the header counts the other sessions by mark`,
    (await attention.innerText()).replace(/\s+/g, " ").trim() === "1 1 1",
  );
  const headerUpgrade = p.locator('.agent-chip button[aria-label="Upgrade Claude Code to 1.2.0"]');
  check(
    `[${theme}] the agent chip's version chip is the upgrade while there is one — pinned → latest, both versions in its tooltip`,
    (await headerUpgrade.count()) === 1 &&
      (await headerUpgrade.innerText()).trim() === "1.0.0 → 1.2.0" &&
      (await headerUpgrade.getAttribute("title")) === "Upgrade Claude Code to 1.2.0 — pinned 1.0.0 (ACP registry) · reports 1.0.0",
  );
  await p.locator(".hdr").screenshot({ path: `${OUT}/header-attention-${theme}.png` });
  await attention.click();
  await p.waitForSelector('[role="group"][aria-label="Waiting on you"]');
  check(
    `[${theme}] the list names what a waiting session is blocked on`,
    (await p.locator('[role="group"][aria-label="Waiting on you"]').innerText()).includes("Question"),
  );
  await p.screenshot({ path: `${OUT}/header-attention-open-${theme}.png` });
  await p.keyboard.press("Escape");

  // ── a call whose diffs span several files: the header ± sums them and
  // opens the details, where each file's own ± opens its diff; a diff that
  // changes nothing reads ±0 (appended last so earlier counts hold) ──
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "toolCallUpserted", patchbaySessionId: "s1", blockId: "m2", title: "Edit two files", status: "completed", toolKind: "edit",
        locations: [{ path: "/ws/src/x.ts", line: 3 }],
        diffs: { "/ws/src/x.ts": { additions: 2, deletions: 1, preview: null }, "/ws/src/y.ts": { additions: 0, deletions: 4, preview: null } },
      },
      { kind: "agentTextDelta", patchbaySessionId: "s1", blockId: "sep1", text: "and one more" },
      {
        kind: "toolCallUpserted", patchbaySessionId: "s1", blockId: "z0", title: "Touch z", status: "completed", toolKind: "edit",
        locations: [{ path: "/ws/src/z.ts", line: 1 }], diffs: { "/ws/src/z.ts": { additions: 0, deletions: 0, preview: [] } },
      },
    ]),
  );
  const multi = p.locator(".tool-call", { hasText: "Edit two files" });
  await multi.waitFor({ timeout: 3000 });
  const multiCount = (await multi.locator(".tool-hd .diff-count").textContent()).replace(/\s+/g, " ").trim();
  check(`[${theme}] a several-file call sums its diffs in the header ("${multiCount}")`, multiCount === "+2 −5");
  const actionsBefore = await p.evaluate(() => window.__actions.length);
  await multi.locator(".tool-hd .diff-count").click();
  check(`[${theme}] the several-file ± opens the details, not one file's diff`, (await multi.locator(".tool-files > div").count()) === 2 && (await p.evaluate(() => window.__actions.length)) === actionsBefore);
  const rowCounts = await multi.locator(".tool-files .diff-count").allInnerTexts();
  check(`[${theme}] each file row carries its own ± (${JSON.stringify(rowCounts)})`, JSON.stringify(rowCounts.map((t) => t.replace(/\s+/g, " "))) === JSON.stringify(["+2 −1", "−4"]));
  await multi.locator(".tool-files .diff-count").nth(1).click();
  const rowOpened = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] a row's ± opens that file's diff`, JSON.stringify(rowOpened) === JSON.stringify({ kind: "openToolCallDiff", patchbaySessionId: "s1", toolCallId: "m2", path: "/ws/src/y.ts" }));
  await p.mouse.move(0, 0);
  await multi.screenshot({ path: `${OUT}/tool-card-multi-diff-${theme}.png` });
  const zero = p.locator(".tool-call", { hasText: "Touch z" });
  check(`[${theme}] a diff that changes nothing reads ±0`, (await zero.locator(".tool-hd .diff-count").textContent()).trim() === "±0");

  // ── sessions drawer: latest activity on top, blue dot on unseen ──
  await p.click('button[aria-label="Sessions"]');
  await p.waitForSelector(".drawer .s-row");
  await settled(p); // the drawer's drop, before shooting
  const firstTitle = await p.$eval(".drawer .s-row .nm", (el) => el.textContent);
  check(`[${theme}] drawer sorts latest activity on top`, firstTitle === "refactor bar");
  check(`[${theme}] unseen completion shows the blue dot`, (await p.$(".drawer .unseen-dot")) !== null);
  check(`[${theme}] a session waiting on you shows the amber dot`, (await p.$('.drawer [title="Waiting on you"]')) !== null);
  const unlisted = await p.$$eval(".drawer .unlisted", (els) => els.map((el) => el.textContent));
  check(
    `[${theme}] an agent without session/list is named in the drawer`,
    unlisted.length === 1 && unlisted[0].startsWith("Augment doesn't report its sessions"),
  );
  await p.screenshot({ path: `${OUT}/sessions-drawer-${theme}.png` });
  await p.close();

  // ── new chat in flight (#6): while the pane is up the box is locked and
  // names the starting agent, the previous session's row is gone, and
  // keystrokes cannot land in that session's draft; the pane says what the
  // agent is busy with, then that the chat is opening; the landed session
  // starts empty ──
  p = await page(browser, theme, { width: 420, height: 600 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".chat .msg-user");
  await p.click(".prompt-editor");
  await p.keyboard.type("old words");
  // The row as the host sends it while the connect runs, then once it's done.
  const fakeRow = (over) => ({
    id: "fake", name: "Claude Code", origin: "claude", status: "running", needsAuth: false, authMethods: [], version: { pinned: "1.0.0", reported: "1.0.0" }, busy: [],
    update: { from: "1.0.0", to: "1.2.0" }, ...over,
  });
  await p.evaluate(
    (row) => window.__patch([{ kind: "chatConnectStarted", patchbayAgentId: "fake" }, { kind: "agentUpserted", agent: row }]),
    fakeRow({ status: "reconnecting", busy: [{ kind: "connect" }] }),
  );
  await p.waitForSelector("text=Connecting Claude Code");
  const inFlight = await p.$eval(".prompt-editor", (el) => ({
    text: el.textContent.trim(),
    editable: el.getAttribute("contenteditable"),
    hint: el.getAttribute("aria-placeholder"),
  }));
  check(`[${theme}] in flight: box empty and locked, says it's starting ("${inFlight.hint}")`, inFlight.text === "" && inFlight.editable === "false" && inFlight.hint === "Starting Claude Code…");
  check(`[${theme}] in flight: no session row for the previous session`, (await p.$(".sess-row")) === null);
  await p.click(".prompt-editor");
  await p.keyboard.type("new words"); // must bounce off the locked box
  await p.evaluate((row) => window.__patch([{ kind: "agentUpserted", agent: row }]), fakeRow());
  await p.waitForSelector("text=Starting a chat with Claude Code");
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "sessionCreated",
        session: { id: "s3", patchbayAgentId: "fake", title: "fresh", busy: [], updatedAt: "2026-09-18T00:00:00Z", hasTurns: false },
      },
    ]),
  );
  await p.waitForFunction(() => document.querySelector(".prompt-editor")?.getAttribute("aria-placeholder")?.startsWith("Message"));
  check(`[${theme}] landed session starts with an empty box`, (await p.$eval(".prompt-editor", (el) => el.textContent.trim())) === "");
  // Every save waits out the same debounce: one for the landed session,
  // typed after the locked box's keystrokes, fires after any save those
  // could have started — so once it is in, every earlier save is too.
  await p.click(".prompt-editor");
  await p.keyboard.type("x");
  await p.waitForFunction(() => window.__actions.some((a) => a.kind === "setSessionDraft" && a.patchbaySessionId === "s3"));
  const drafts = await p.evaluate(() =>
    window.__actions
      .filter((a) => a.kind === "setSessionDraft" && a.patchbaySessionId !== "s3")
      .map((a) => ({ id: a.patchbaySessionId, newWords: a.draft.includes("new words"), oldWords: a.draft.includes("old words") })),
  );
  check(`[${theme}] previous session's draft keeps only its own words`, drafts.some((d) => d.id === "s1") && drafts.every((d) => d.id === "s1" && d.oldWords && !d.newWords));

  // ── file drop on the composer: the bytes lane — a dropped file leaves as
  // an attachment action with its bytes (the same lane paste feeds) ──
  const drop = await p.evaluate(async () => {
    const composer = document.querySelector(".composer");
    const dt = new DataTransfer();
    dt.items.add(new File(["hello"], "note.txt", { type: "text/plain" }));
    const fire = (type) => !composer.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    const over = fire("dragover");
    const dropped = fire("drop");
    await new Promise((r) => setTimeout(r, 300)); // the ingress reads the file async
    const action = window.__actions.find((a) => a.kind === "addDroppedFileContext");
    return { over, dropped, name: action?.name, base64: action?.base64 };
  });
  check(`[${theme}] dropped file leaves as an attachment action with its bytes`, drop.over && drop.dropped && drop.name === "note.txt" && drop.base64 === "aGVsbG8=");
  // #172: a pasted item that can't be read — a folder copied in the file
  // manager reads as a failure — is named in a notice, and the rest of the
  // same paste is attached. The read failure is the platform's, stood in
  // for here by a FileReader that fails on that one name.
  const pastedFolder = await p.evaluate(async () => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (blob) {
      if (blob.name === "research") {
        queueMicrotask(() => this.onerror?.(new ProgressEvent("error")));
        return;
      }
      read.call(this, blob);
    };
    const dt = new DataTransfer();
    dt.items.add(new File([""], "research"));
    dt.items.add(new File(["hi"], "kept.txt", { type: "text/plain" }));
    document.querySelector(".prompt-editor").focus();
    document.querySelector(".prompt-editor").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 300));
    FileReader.prototype.readAsDataURL = read;
    return {
      notice: document.querySelector(".toast")?.textContent ?? "",
      kept: window.__actions.some((a) => a.kind === "addDroppedFileContext" && a.name === "kept.txt"),
    };
  });
  check(`[${theme}] a pasted folder is named in a notice, and the rest of the paste is attached (${JSON.stringify(pastedFolder)})`, pastedFolder.notice.includes("research wasn't attached") && pastedFolder.notice.includes("Attach folder") && pastedFolder.kept);
  await p.close();

  // ── chat at the narrowest side-panel width: unbreakable tokens (a URL as
  // autolink, plain text, and inline code; a queued prompt; a staged
  // selection's token in the prompt box) wrap or truncate — never push past
  // the panel edge. The selection was staged with no box to take it: its
  // token is there when the box is ──
  p = await page(browser, theme, { width: 280, height: 900 });
  await renderView(p, "agent-view", { ...agentViewState({ live: false }), contextChips: { s1: [longSelectionChip] } });
  await p.waitForSelector(".chat .msg-user");
  await p.waitForSelector(".queue-row .x");
  await p.waitForSelector(".input-shell .chip-token");
  // Measured on the rendered text itself (Range rects), not on boxes or
  // scrollWidth: an ancestor's overflow:hidden clips the symptom out of
  // every box metric, which is exactly why it shipped unseen. Fences,
  // diagrams, and tables scroll on purpose and are excluded, and a raw
  // input's one-line preview and a settled card's folded line are cut with
  // an ellipsis on purpose (each has its own check holding it inside).
  const narrow = await p.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector(".chat"), NodeFilter.SHOW_TEXT);
    let textRight = 0;
    for (let n; (n = walker.nextNode()); ) {
      if (n.parentElement.closest('pre, svg, [data-streamdown="table-wrapper"], .raw-preview, .settled-line')) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const box = range.getBoundingClientRect();
      if (box.width > 0) textRight = Math.max(textRight, Math.round(box.right));
    }
    const removers = [...document.querySelectorAll(".queue-row .x, .input-shell .chip-token")];
    return {
      textRight,
      settledRight: Math.max(0, ...[...document.querySelectorAll(".settled-line")].map((el) => Math.round(el.getBoundingClientRect().right))),
      removers: removers.length,
      xRight: Math.max(...removers.map((el) => Math.round(el.getBoundingClientRect().right))),
      width: window.innerWidth,
    };
  });
  check(`[${theme}] narrow: prose text stays inside the panel (${narrow.textRight} ≤ ${narrow.width})`, narrow.textRight <= narrow.width);
  check(`[${theme}] narrow: a settled card's folded line stays inside the panel (${narrow.settledRight} ≤ ${narrow.width})`, narrow.settledRight > 0 && narrow.settledRight <= narrow.width);
  check(`[${theme}] narrow: the queue row's × and a staged selection's token stay inside the panel (${narrow.removers} found, ${narrow.xRight} ≤ ${narrow.width})`, narrow.removers === 2 && narrow.xRight <= narrow.width);
  const rawRow = await p.locator(".perm button[title='Show the raw wire payload']").boundingBox();
  check(`[${theme}] narrow: a request's raw input stays one row (${rawRow?.height}px)`, rawRow !== null && rawRow.height < 24);
  check(`[${theme}] narrow: the token reads as the file's name and lines`, (await p.textContent(".input-shell .chip-token")) === "@form_controller.scss:12-40");
  await p.screenshot({ path: `${OUT}/chat-narrow-${theme}.png`, fullPage: true });
  await p.close();

  // ── chat, live turn (caret + ticker) ──
  p = await page(browser, theme, { width: 420, height: 600 });
  await renderView(p, "agent-view", agentViewState({ live: true }));
  await p.waitForSelector(".chat .msg-user");
  // The ticker is the live turn line's own spinner — not any spinner in the
  // chat: a code fence shows one too, only until its highlighting lands.
  check(
    `[${theme}] live ticker spins`,
    await p
      .waitForFunction(() =>
        document.querySelector(`.chat button[title="Show the turn's breakdown"] .spin`)?.getAnimations().some((a) => a.playState === "running"),
      )
      .then(() => true, () => false),
  );
  await p.screenshot({ path: `${OUT}/chat-live-${theme}.png` });
  // A thought streaming in stays one row by default (#92): "Thinking…" and
  // its newest line, end in view however long the line runs; the
  // preference opens it, and the answer starting folds it either way.
  const thinking = "First, find the callers.\n**Checking every call site of foo across the workspace before touching its signature, since b.ts returns it**\n";
  await p.evaluate((text) => window.__patch([{ kind: "agentThoughtDelta", patchbaySessionId: "s1", blockId: "th-live", text }]), thinking);
  const liveThought = p.locator(".thought", { hasText: "Thinking…" });
  const tail = liveThought.locator(".tail");
  await liveThought.waitFor({ timeout: 3000 });
  check(`[${theme}] a streaming thought stays collapsed by default`, (await liveThought.locator(".body").count()) === 0);
  check(
    `[${theme}] its header carries the newest line, plain`,
    (await tail.count()) === 1 && (await tail.textContent()) === "Checking every call site of foo across the workspace before touching its signature, since b.ts returns it",
  );
  // A line spilling out the start side isn't scrollable overflow, so its
  // width is read off the text itself; its end must sit inside the row.
  const tailBox = await liveThought.evaluate((root) => {
    const el = root.querySelector(".tail");
    if (el === null) return { right: 0, textRight: 0, clipped: false, rowHeight: 0, width: 0 };
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const label = root.querySelector("button").getBoundingClientRect();
    return { right: box.right, textRight: text.right, clipped: text.width > box.width, rowHeight: label.height, width: document.documentElement.clientWidth };
  });
  check(
    `[${theme}] the newest line is one row, its end in view (${tailBox.textRight} ≤ ${tailBox.right} ≤ ${tailBox.width}, ${tailBox.rowHeight}px)`,
    tailBox.clipped && tailBox.textRight <= tailBox.right + 0.5 && tailBox.right <= tailBox.width && tailBox.rowHeight < 24,
  );
  await p.mouse.move(0, 0);
  await liveThought.screenshot({ path: `${OUT}/thought-live-${theme}.png` });
  await p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: { ...prefs, openThinking: true } }]), preferences);
  await liveThought.locator(".body").waitFor({ timeout: 3000 });
  check(`[${theme}] the preference opens a streaming thought, no tail`, (await tail.count()) === 0);
  await p.evaluate(() => window.__patch([{ kind: "agentTextDelta", patchbaySessionId: "s1", blockId: "x-live", text: "Found it." }]));
  const folded = p.locator(".thought").last();
  check(
    `[${theme}] the answer starting folds the thought`,
    await liveThought.waitFor({ state: "detached", timeout: 3000 }).then(
      async () => (await folded.textContent()).includes("Thought") && (await folded.locator(".body, .tail").count()) === 0,
      () => false,
    ),
  );
  await p.close();

  // ── tool-call display (#96): hover shows a title whole; the commands
  // preference walks its ladder — one line, whole title on a closed card,
  // then the card open — and an open card always shows its title whole ──
  p = await page(browser, theme, { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".chat .msg-user");
  const runTitle = await p.locator(".tool-hd", { hasText: "5 tool calls" }).locator("span[title]").first().getAttribute("title");
  check(`[${theme}] a grouped run's hover lists each call's title`, runTitle !== null && runTitle.split("\n").length === 5);
  const command = "docker exec -it patchbay-dev bash -lc 'cd /workspace && npm ci && npm run build && npm test -- --reporter=verbose --coverage'";
  await p.evaluate((title) =>
    window.__patch([
      { kind: "agentTextDelta", patchbaySessionId: "s1", blockId: "x-before-cmd", text: "Running the suite." },
      { kind: "toolCallUpserted", patchbaySessionId: "s1", blockId: "cmd-long", title, status: "completed", toolKind: "execute", content: [{ kind: "text", text: "1135 passed" }] },
    ]), command);
  const cmdTitle = p.locator(`.tool-hd span[title="${command}"]`);
  const cmdCard = p.locator(".tool-call", { has: cmdTitle });
  const titleHeight = () => cmdTitle.evaluate((el) => el.getBoundingClientRect().height);
  await cmdCard.waitFor({ timeout: 3000 });
  const oneLine = await titleHeight();
  check(`[${theme}] a long command is one clipped line by default, whole on hover (${oneLine}px)`, oneLine < 24 && (await cmdTitle.evaluate((el) => el.scrollWidth > el.clientWidth)));
  const setDisplay = (executeCalls) => p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: prefs }]), { ...preferences, executeCalls });
  await setDisplay("ungrouped-untruncated");
  check(`[${theme}] ungrouped, whole title: the command wraps whole, the card stays closed`, (await titleHeight()) > oneLine * 1.5 && (await cmdCard.locator(".msg-agent").count()) === 0);
  await p.mouse.move(0, 0);
  await cmdCard.screenshot({ path: `${OUT}/tool-whole-title-${theme}.png` });
  await setDisplay("uncollapsed");
  check(`[${theme}] uncollapsed: the card opens on what the agent showed`, await cmdCard.locator(".msg-agent", { hasText: "1135 passed" }).waitFor({ timeout: 3000 }).then(() => true, () => false));
  await setDisplay("grouped");
  await cmdCard.getByRole("button", { name: "Show details" }).click();
  check(`[${theme}] a card opened by hand shows its title whole`, (await titleHeight()) > oneLine * 1.5);
  await p.close();

  // ── settings: agents, dialog, combobox, matrix tooltip ──
  p = await page(browser, theme, { width: 900, height: 500 });
  await renderView(p, "settings", settingsState());
  await p.waitForSelector(".section h1");
  check(
    `[${theme}] a card with an update: its version chip is the upgrade — the indicator is the action`,
    (await p.locator('button[aria-label="Upgrade Claude Code to 1.0.0"]').count()) === 1,
  );
  // #129: an edited agent shows what it reported — cut to the chip, whole
  // in its tooltip — and its menu offers the way back to the registry
  const reported = p.locator('span[title="Augment: reports 0.36.0 (commit 7c61e5bb)"]');
  check(
    `[${theme}] a version without a pin shows what the agent reported, cut to the chip, whole in its tooltip`,
    (await reported.count()) === 1 && (await reported.evaluate((el) => el.scrollWidth > el.clientWidth || el.clientWidth <= 160)),
  );
  await p.screenshot({ path: `${OUT}/settings-${theme}.png` });
  const cardOf = (name) => p.locator(".card", { has: p.locator(".nm", { hasText: name }) });
  await cardOf("Augment").getByRole("button", { name: "More" }).click();
  const resetItem = p.getByRole("menuitem", { name: "Reset to ACP registry" });
  await resetItem.waitFor({ timeout: 3000 });
  check(`[${theme}] an edited agent's menu offers Reset to ACP registry, and only that`, (await p.getByRole("menuitem").count()) === 1);
  await p.screenshot({ path: `${OUT}/settings-card-menu-${theme}.png` });
  await resetItem.click();
  check(`[${theme}] Reset sends its action`, await p.evaluate(() => window.__actions.some((a) => a.kind === "resetAgent" && a.patchbayAgentId === "aug")));
  await cardOf("Claude Code").getByRole("button", { name: "More" }).click();
  const backItem = p.getByRole("menuitem", { name: "Back to previous (0.8.0)" });
  check(`[${theme}] an upgraded agent's menu offers Back to previous, naming the version`, await backItem.waitFor({ timeout: 3000 }).then(() => true, () => false));
  await backItem.click();
  check(`[${theme}] Back to previous sends its action`, await p.evaluate(() => window.__actions.some((a) => a.kind === "goBackAgent" && a.patchbayAgentId === "claude")));
  // While the agent's queue holds an upgrade the chip says so and takes no
  // click (#68) — then the row goes back to idle for the steps below.
  const claudeRow = settingsState().agents.find((a) => a.id === "claude");
  const upsert = (row) => p.evaluate((r) => window.__patch([{ kind: "agentUpserted", agent: r }]), row);
  await upsert({ ...claudeRow, busy: [{ kind: "upgrade", to: "1.0.0" }] });
  const upgrading = p.locator('button[aria-label="Claude Code upgrading to 1.0.0…"]');
  await upgrading.waitFor({ timeout: 3000 });
  check(`[${theme}] an upgrade under way: the chip says so and takes no click`, await upgrading.isDisabled());
  // A Stop or a Remove under way spins its own control — Stop still takes
  // a click, the escape hatch never dims.
  await upsert({ ...claudeRow, busy: [{ kind: "stop" }] });
  const stopping = p.locator('button[aria-label="Stop"][title="Stopping…"]');
  await stopping.waitFor({ timeout: 3000 });
  check(
    `[${theme}] a Stop under way: Stop spins and stays enabled`,
    (await stopping.isEnabled()) && (await stopping.locator(".codicon-modifier-spin").count()) === 1,
  );
  await upsert({ ...claudeRow, status: "stopped", busy: [{ kind: "remove" }] });
  const claudeRemove = cardOf("Claude Code").locator('button[aria-label="Remove"]');
  await claudeRemove.locator(".codicon-modifier-spin").waitFor({ timeout: 3000 });
  check(`[${theme}] a Remove under way: Remove spins and takes no click`, await claudeRemove.isDisabled());
  await upsert(claudeRow);
  // A question no session owns — a login's page to open (#81) — shows on
  // its agent's card, answers through the same action as in chat, and
  // leaves once its page is done.
  const question = (event) => p.evaluate((e) => window.__patch([{ kind: "agentQuestion", patchbayAgentId: "claude", event: e }]), event);
  await question({
    kind: "elicitationRequested", patchbayAskId: "elicit-login", message: "Sign in and enter this code: ABCD-1234",
    mode: "url", link: { href: "https://auth.example.com/device", host: "auth.example.com", warnings: [] },
  });
  const ask = p.locator(".card", { hasText: "Claude Code asks you to open a page: Sign in and enter this code: ABCD-1234" });
  await ask.locator('button:has-text("Open in browser")').waitFor({ timeout: 3000 });
  check(`[${theme}] a login's page shows on its agent's card, its address before consent`, (await ask.locator("text=auth.example.com/device").count()) === 1);
  await p.screenshot({ path: `${OUT}/settings-login-question-${theme}.png` });
  await ask.locator('button:has-text("Open in browser")').click();
  const consent = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] opening it answers the ask by its id`, consent?.kind === "resolveElicitation" && consent.patchbayAskId === "elicit-login" && consent.answer.action === "accept");
  await question({ kind: "elicitationResolved", patchbayAskId: "elicit-login", outcome: "accepted" });
  await p.locator('button:has-text("Open again")').waitFor({ timeout: 3000 });
  check(`[${theme}] an opened page stays while the agent waits on it`, true);
  await question({ kind: "elicitationLinkSettled", patchbayAskId: "elicit-login", state: "completed" });
  await p.locator('button:has-text("Open again")').waitFor({ state: "detached", timeout: 3000 });
  check(`[${theme}] the card leaves once the page is done`, (await p.locator("text=ABCD-1234").count()) === 0);
  const [btnColor, bodyColor] = await p.evaluate(() => {
    // Row actions are icon-only buttons (aria-label carries the semantics).
    const btn = document.querySelector('button[aria-label="Stop"]');
    return [getComputedStyle(btn).color, getComputedStyle(document.body).color];
  });
  // outline buttons set no text color of their own — they must inherit the
  // theme foreground exactly (UA ButtonText broke this before preflight)
  check(`[${theme}] outline button text = theme foreground (${btnColor})`, btnColor === bodyColor);
  // the one wrapping policy (theme.css) must reach this bundle too — the
  // download-confirm dialog's URL box and every .mono rely on inheriting it
  check(`[${theme}] settings inherits the wrapping policy`, (await p.evaluate(() => getComputedStyle(document.body).overflowWrap)) === "anywhere");

  // Remove asks nothing in the view: the host puts the one question
  // before a connection ends, whichever door the operation came by.
  await p.click('button[aria-label="Remove"]');
  const removal = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] Remove goes to the host, opening no dialog of its own`, removal?.kind === "removeAgentConfig" && (await p.$('[role="alertdialog"]')) === null);

  await p.click('button[aria-expanded]'); // add-agent tile
  await p.click('button[role="combobox"]');
  check(`[${theme}] roster combobox lists + disables with reason`, (await p.waitForSelector("text=requires login", { timeout: 3000 })) !== null);
  check(`[${theme}] opening the registry search asks for a fresh read`, (await p.evaluate(() => window.__actions.some((a) => a.kind === "browseRegistry"))));
  await p.screenshot({ path: `${OUT}/settings-combobox-${theme}.png` });
  await p.keyboard.press("Escape");
  // #156: a failed registry read says so under the card's freshness line,
  // with its reason, until a read confirms the registry current
  const registryAgents = settingsState().registryAgents;
  const registryRead = (fetchedAt, failure, reading = false) =>
    p.evaluate(([agents, f, at, r]) => window.__patch([{ kind: "registryChanged", agents, fetchedAt: at, reading: r, failure: f }]), [registryAgents, failure, fetchedAt, reading]);
  // while a read is on its way, Refresh spins and takes no click
  await registryRead("", null, true);
  const refresh = p.getByRole("button", { name: "Refresh registry" });
  check(
    `[${theme}] a read on its way: Refresh spins, disabled`,
    (await refresh.locator(".codicon-modifier-spin").waitFor({ timeout: 3000 }).then(() => true, () => false)) && (await refresh.isDisabled()),
  );
  await refresh.screenshot({ path: `${OUT}/settings-registry-reading-${theme}.png` });
  await registryRead("", { at: "2026-11-11T07:00:00.000Z", reason: "network error — read ECONNRESET" });
  check(`[${theme}] the read ended: Refresh takes a click again`, (await refresh.locator(".codicon-modifier-spin").waitFor({ state: "detached", timeout: 3000 }).then(() => true, () => false)) && (await refresh.isEnabled()));
  check(
    `[${theme}] a failed registry read says so, with its reason, even before any read landed`,
    await p.waitForSelector("[data-registry-failure]:has-text('network error — read ECONNRESET')", { timeout: 3000 }).then(() => true, () => false),
  );
  // the check above already failed when there is no line to shoot
  await p.locator("[data-registry-failure]").screenshot({ path: `${OUT}/settings-registry-failure-${theme}.png`, timeout: 3000 }).catch(() => {});
  await registryRead("2026-11-11T08:00:00.000Z", null);
  check(`[${theme}] a read that lands clears the failure`, await p.waitForSelector("[data-registry-failure]", { state: "detached", timeout: 3000 }).then(() => true, () => false));

  await p.click("text=Capability matrix");
  const cell = await p.waitForSelector('[data-slot="table"] .st-v');
  await cell.hover();
  check(`[${theme}] matrix tooltip explains used`, (await p.waitForSelector("text=fired successfully", { timeout: 3000 })) !== null);
  await p.screenshot({ path: `${OUT}/settings-matrix-${theme}.png` });

  // ── settings: MCP Servers — one add card at the top, as on the Agents page (#130) ──
  await p.click("text=MCP Servers");
  // no servers yet: the add card is open
  const firstCard = p.locator("[data-add-card]");
  await firstCard.waitFor();

  // ── settings: patchbay's own server shows above the user's, read-only (#43) ──
  const builtin = p.locator(".card", { has: p.locator('.nm:text-is("patchbay")') });
  check(`[${theme}] the built-in server has its card, marked built-in`, (await builtin.locator("text=built-in").count()) === 1);
  check(
    `[${theme}] the built-in card offers nothing to switch, copy, remove, or configure`,
    (await builtin.locator('[role="switch"], button[aria-label="Copy config"], button:has-text("Remove"), button[aria-label="Settings"]').count()) === 0,
  );
  await builtin.locator('button[aria-expanded="false"]:has-text("2 tools")').click();
  check(`[${theme}] the built-in card lists what the server serves`, (await builtin.locator(".font-mono", { hasText: "get_roots" }).count()) === 1);
  await builtin.screenshot({ path: `${OUT}/settings-mcp-builtin-${theme}.png` });

  // the catalog is a search, not a list: every entry, its tags, matched by
  // name or what it is for — never the caveat note
  await firstCard.locator('[role="combobox"]').click();
  const items = () => p.locator('[data-slot="popover-content"] [cmdk-item]');
  check(`[${theme}] the catalog search offers every entry, tagged with its mechanisms`, (await items().count()) === 4 && (await items().first().locator("text=key").count()) === 1);
  await p.locator('[data-slot="popover-content"] input').fill("design");
  check(`[${theme}] the catalog search matches what an entry is for, never its note`, (await items().count()) === 1);
  await p.screenshot({ path: `${OUT}/settings-catalog-${theme}.png` });
  await p.locator('[data-slot="popover-content"] input').fill("GitHub");
  await items().first().click();

  // ── an MCP server is named once, at its add (#88); who gets it ends every add ──
  await firstCard.locator('input[placeholder="my-server"]').fill("GitHub work");
  check(`[${theme}] a curated connect shows the name agents will get`, (await firstCard.locator(".note .font-mono").textContent()) === "GitHub_work");
  check(
    `[${theme}] who gets it: this workspace and every agent, preselected`,
    (await firstCard.locator('[role="radio"][value="only"][data-state="checked"]').count()) === 1 &&
      (await firstCard.locator('[role="radio"][value="every"][data-state="checked"]').count()) === 1,
  );
  await firstCard.locator('input[type="password"]').fill("k");
  await firstCard.locator('button:has-text("Connect with key")').click();
  const connect = await p.evaluate(() => window.__actions.at(-1));
  check(
    `[${theme}] the connect carries the name and who gets it`,
    connect?.kind === "connectCatalogKey" && connect.name === "GitHub work" && JSON.stringify(connect.workspaces) === '["file:///ws"]' && connect.routing === "auto",
  );
  await p.screenshot({ path: `${OUT}/settings-mcp-add-curated-${theme}.png`, fullPage: true });

  // your own server: JSON is another view of it, and pasting several opens a card for each
  await firstCard.locator('button:has-text("Your own server")').click();
  await firstCard.locator('[role="radio"]:has-text("JSON")').click();
  await firstCard.locator('textarea[aria-label="server JSON"]').fill(
    JSON.stringify({ mcpServers: { files: { command: "npx", args: ["-y", "files-server"] }, remote: { url: "https://example.test/mcp", headers: { "X-Key": "${MY_KEY}" } } } }),
  );
  const cards = p.locator("[data-add-card]");
  check(`[${theme}] pasting two servers opens a card for each`, (await cards.count()) === 2);
  check(
    `[${theme}] each pasted server shows as its type, fields filled`,
    (await cards.nth(0).locator('input[placeholder="npx"]').inputValue()) === "npx" &&
      (await cards.nth(1).locator('input[placeholder="https://…"]').inputValue()) === "https://example.test/mcp",
  );
  await p.screenshot({ path: `${OUT}/settings-mcp-add-pasted-${theme}.png`, fullPage: true });
  await cards.nth(1).locator('button:has-text("Add")').click();
  const added = await p.evaluate(() => window.__actions.at(-1));
  check(
    `[${theme}] an add carries its card, the server as typed, and who gets it`,
    added?.kind === "addCustomMcpServer" && added.name === "remote" && added.signIn === false &&
      JSON.stringify(added.draft) === JSON.stringify({ type: "http", url: "https://example.test/mcp", headers: { "X-Key": "${MY_KEY}" } }),
  );
  // the server asked for a sign-in: the card says so and offers it
  const remoteCard = await cards.nth(1).getAttribute("data-add-card");
  const outcome = (connects) => window.__patch([{ kind: "mcpServersChanged", servers: [], builtin: [], connects }]);
  await p.evaluate(outcome, [{ key: `custom:${remoteCard}`, kind: "custom", subject: remoteCard, status: "failed", reason: "the server asks you to sign in", signIn: true }]);
  await cards.nth(1).locator('button:has-text("Sign in")').click();
  const signIn = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] Sign in adds again, signing in first`, signIn?.kind === "addCustomMcpServer" && signIn.card === remoteCard && signIn.signIn === true);
  // the sign-in waits on the browser: the card takes the link another
  // window offered to copy — on Enter, or as it is pasted
  const waiting = { key: `custom:${remoteCard}`, kind: "custom", subject: remoteCard, status: "running", awaitingSignIn: true };
  await p.evaluate(outcome, [waiting]);
  const pasteLink = cards.nth(1).locator('input[placeholder="Paste link"]');
  const link = "vscode://solutionsunity.acp-patchbay/oauth-callback?code=c1&state=s1";
  await pasteLink.fill(link);
  await pasteLink.press("Enter");
  const entered = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] a sign-in link entered goes to the connect waiting on it`, entered?.kind === "pasteSignInLink" && entered.key === waiting.key && entered.link === link);
  await pasteLink.evaluate((el, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
  }, `${link}&again`);
  const pasted = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] a sign-in link pasted goes as it lands`, pasted?.kind === "pasteSignInLink" && pasted.link === `${link}&again`);
  await p.evaluate(outcome, [{ ...waiting, linkRefused: "this link belongs to a different sign-in" }]);
  const refusal = cards.nth(1).locator("text=this link belongs to a different sign-in");
  check(`[${theme}] a refused link says why`, await refusal.waitFor().then(() => true, () => false));
  await cards.nth(1).screenshot({ path: `${OUT}/settings-mcp-add-paste-link-${theme}.png` });
  // added: the card closes, the outcome is cleared, the rest stay
  await p.evaluate(outcome, [{ key: `custom:${remoteCard}`, kind: "custom", subject: remoteCard, status: "added", server: "srv-new" }]);
  await p.waitForFunction(() => document.querySelectorAll("[data-add-card]").length === 1);
  const dismissed = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] an added server's card closes, its outcome cleared`, (await cards.count()) === 1 && dismissed?.kind === "cancelMcpServerConnect" && dismissed.key === `custom:${remoteCard}`);
  await p.evaluate(outcome, []);
  await cards.first().locator('button[aria-label="Close this card"]').click();

  // A server with no remote (#63) is still offered: picked, it opens to its
  // local server alone, and that prefills your own server with the values
  // the user fills in — nothing runs until they add it.
  await p.locator('button[aria-expanded="false"]:has-text("add server")').click();
  const localCard = p.locator("[data-add-card]");
  await localCard.locator('[role="combobox"]').click();
  await p.locator('[data-slot="popover-content"] input').fill("Odoo");
  await items().first().click();
  check(
    `[${theme}] a local-only entry opens to its local server alone — no name, key or OAuth form`,
    (await localCard.locator("text=run it locally:").count()) === 1 && (await localCard.locator('input[placeholder="my-server"], input[type="password"]').count()) === 0,
  );
  await localCard.locator('button:has-text("Use local server")').click();
  const envBox = localCard.locator('textarea[placeholder="MY_API_KEY=…"]');
  await envBox.waitFor({ timeout: 3000 });
  check(
    `[${theme}] its local server prefills your own server, command and the four values to fill`,
    (await localCard.locator('input[placeholder="npx"]').inputValue()) === "npx" && (await envBox.inputValue()) === "ODOO_URL=\nODOO_DB=\nODOO_USER=\nODOO_PASSWORD=",
  );
  await p.screenshot({ path: `${OUT}/settings-catalog-local-only-${theme}.png` });

  // ── settings: the destructive dialog (Data › Erase all data) ──
  await p.click('.nav .it:has-text("Data")');
  await p.click('button:has-text("Erase all data")');
  check(`[${theme}] destructive AlertDialog opens`, (await p.waitForSelector("text=Erase everything patchbay stored?", { timeout: 3000 })) !== null);
  await p.screenshot({ path: `${OUT}/settings-dialog-${theme}.png` });
  await p.keyboard.press("Escape");

  // ── settings: composer stats, one preference per read-out ──
  await p.click('.nav .it:has-text("Preferences")');
  await p.waitForSelector('h2:text-is("Composer stats")');
  const statsCard = p.locator(".card", { has: p.locator('h2:text-is("Composer stats")') });
  check(
    `[${theme}] composer stats card carries a switch per read-out and details for each gauge`,
    (await statsCard.locator('[role="switch"]').count()) === 4 && (await statsCard.locator('[role="checkbox"]').count()) === 2,
  );
  const patched = () => p.evaluate(() => window.__actions.at(-1));
  await statsCard.locator("label", { hasText: "context window" }).locator('[role="switch"]').click();
  check(`[${theme}] hiding a gauge patches only its own key`, JSON.stringify(await patched()) === JSON.stringify({ kind: "setPreferences", patch: { statsContextGauge: "off" } }));
  const contextDetails = statsCard.locator('[role="checkbox"]').first();
  await contextDetails.click();
  check(`[${theme}] details on a shown gauge drop to the gauge alone`, JSON.stringify(await patched()) === JSON.stringify({ kind: "setPreferences", patch: { statsContextGauge: "on" } }));
  await statsCard.locator("label", { hasText: "cost" }).locator('[role="switch"]').click();
  check(`[${theme}] the cost has its own switch`, JSON.stringify(await patched()) === JSON.stringify({ kind: "setPreferences", patch: { statsCost: false } }));
  await p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: prefs }]), { ...preferences, statsContextGauge: "off" });
  check(
    `[${theme}] a hidden gauge's details are greyed out and unticked`,
    await p.waitForFunction(() => {
      const box = [...document.querySelectorAll(".card")].find((c) => c.querySelector("h2")?.textContent === "Composer stats")?.querySelector('[role="checkbox"]');
      return box?.hasAttribute("disabled") && box.getAttribute("data-state") === "unchecked";
    }, null, { timeout: 3000 }).then(() => true, () => false),
  );
  await statsCard.screenshot({ path: `${OUT}/settings-composer-stats-${theme}.png` });

  // ── settings: the network switches, and what they don't cover ──
  const networkCard = p.locator(".card", { has: p.locator('h2:text-is("Network")') });
  await networkCard.locator("label", { hasText: "check for agent updates automatically" }).locator('[role="switch"]').click();
  const switched = await p.evaluate(() => window.__actions.at(-1));
  check(`[${theme}] the agent-update switch patches only its own key`, JSON.stringify(switched) === JSON.stringify({ kind: "setPreferences", patch: { checkAgentUpdates: false } }));
  check(`[${theme}] the network card says what its switches don't cover`, (await networkCard.textContent()).replace(/\s+/g, " ").includes("what an agent sends is up to the agent's own settings"));
  await networkCard.screenshot({ path: `${OUT}/settings-network-${theme}.png` });
  await p.close();

  // ── the diagram opened in the editor area: a page like every other, the
  // SVG it was given under the shared pan and zoom ──
  p = await page(browser, theme, { width: 800, height: 600 });
  await renderView(p, "diagram", { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect id="drawn" width="200" height="100" fill="currentColor"/></svg>' });
  check(`[${theme}] the diagram page shows the SVG it was given`, await p.waitForSelector("svg #drawn", { timeout: 3000 }).then(() => true, () => false));
  check(`[${theme}] the diagram page has the zoom rail`, (await p.locator('button[title="Reset zoom and pan"]').count()) === 1);
  await p.screenshot({ path: `${OUT}/diagram-${theme}.png` });
  await p.close();

  // the page is there to read a large diagram: a tall one opens whole,
  // the wheel zooms well past the chat's 3× about the pointer, and a
  // double-click goes back to the start
  p = await page(browser, theme, { width: 800, height: 600 });
  await renderView(p, "diagram", { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 2000" width="100%"><rect id="tall" width="100" height="2000" fill="currentColor"/></svg>' });
  await p.waitForSelector("svg #tall", { timeout: 3000 });
  const tall = await p.locator("svg:has(#tall)").boundingBox();
  check(`[${theme}] a tall diagram opens fitted to the page`, tall !== null && tall.y >= 0 && tall.y + tall.height <= 600);
  const stage = p.locator('[role="application"]');
  const at = { x: 600, y: 150 };
  await p.mouse.move(at.x, at.y);
  for (let i = 0; i < 20; i++) await p.mouse.wheel(0, -100);
  const scaleOf = () => stage.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  check(`[${theme}] the page zooms past the chat's 3×`, (await scaleOf()) > 6);
  const after = await p.locator("svg:has(#tall)").boundingBox();
  // the point under the pointer stayed put: its share of the drawing is the same
  const share = (box) => (at.y - box.y) / box.height;
  check(`[${theme}] the page zooms about the pointer`, tall !== null && after !== null && Math.abs(share(after) - share(tall)) < 0.01);
  await p.mouse.dblclick(at.x, at.y);
  check(`[${theme}] a double-click takes the page back to the start`, (await scaleOf()) === 1);
  await p.close();
}

// ── the composer takes the keyboard (#55): when a chat opens for typing,
// and on a session switch in the view the user is in — never pulling focus
// into a view that doesn't have it. Theme-independent: run once. ──
for (const theme of themesOf("timeline")) {
  // ── #213: a turn's steps on one line — a dot for each saying how it
  // stands, the cards keeping only their words ──
  const p = await page(browser, theme, { width: 420, height: 2000 });
  const state = agentViewState({ live: true });
  await renderView(p, "agent-view", { ...state, subagents: { s1: timelineRoster }, transcripts: { ...state.transcripts, s1: timelineTranscript } });
  await p.waitForSelector(".chat .step");
  await settled(p);
  await p.screenshot({ path: `${OUT}/timeline-${theme}.png`, fullPage: true });
  // a small dot, for a call, a command or a thought, reads with a "." before
  // it, and the agent's own words, marked with its icon, as "said"
  const dots = () => p.$$eval(".chat .step-mark", (marks) => marks.map((m) => (m.firstElementChild === null ? "-" : m.firstElementChild.matches('[role="img"][title="Claude Code"]') ? "said" : m.firstElementChild.className.replace(/^step-dot (\w+)( small)?$/, (_, look, small) => (small ? `.${look}` : look)))).join(" "));
  const folded = ".quiet said .err ok .ok .err .warn warn ok warn ok ok .quiet quiet quiet - err void .void said .running waiting";
  check(`[${theme}] each step's dot says how it stands (${await dots()})`, (await dots()) === folded);
  const went = await p.locator(".tool-hd", { hasText: "4 tool calls" }).locator(".st").evaluateAll((els) => els.map((el) => [el.textContent, getComputedStyle(el).color]));
  check(`[${theme}] a run says all that went wrong in it, each in its color: one failed, and one blocked though the agent still calls it open (${JSON.stringify(went)})`, went.map(([words]) => words).join("|") === "1 failed|1 blocked" && went[0][1] !== went[1][1]);
  const sizes = await p.evaluate(() => [".small", ":not(.small)"].map((of) => [...new Set([...document.querySelectorAll(`.step-dot${of}`)].map((el) => el.getBoundingClientRect().width))]));
  check(`[${theme}] the way to a result has the small dot, a main entry the big one (${JSON.stringify(sizes)})`, sizes.every((s) => s.length === 1) && sizes[0][0] < sizes[1][0]);
  const speakers = await p.$$eval('.chat .step-mark [role="img"][title="Claude Code"]', (els) =>
    els.map((el) => {
      const row = el.closest(".chat-row");
      const [icon, cut] = [el.firstElementChild.getBoundingClientRect(), row.getBoundingClientRect()];
      const s = getComputedStyle(el.firstElementChild);
      return { masked: s.maskImage.startsWith('url("data:image/svg+xml'), color: s.backgroundColor === getComputedStyle(row.querySelector(".msg-agent")).color, whole: icon.left >= cut.left && icon.width === 14 && icon.height === 14 };
    }),
  );
  check(`[${theme}] the agent's words carry its own icon, whole, in the words' color (${JSON.stringify(speakers)})`, speakers.length === 2 && speakers.every((s) => s.masked && s.color && s.whole));
  check(`[${theme}] a question no one answered doesn't say the user cancelled`, (await p.locator(".chat-row", { hasText: "Tag the release?" }).locator(".text-muted-foreground").textContent()) === "stopped before anyone answered");
  // The pieces two neighbors draw meet at their shared edge, so a gap between
  // the boxes is a gap in the line; a dot sits on the first line of its
  // step's words; a prompt and a turn's end break the line.
  const drawn = () =>
    p.evaluate(() => {
      const read = (el) => {
        const mark = el.querySelector(".step-mark");
        const walker = document.createTreeWalker(el.querySelector(".step-body"), NodeFilter.SHOW_TEXT, (n) => (n.data.trim() === "" ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT));
        const range = document.createRange();
        range.selectNodeContents(walker.nextNode());
        const words = range.getClientRects()[0];
        const dot = mark.firstElementChild?.getBoundingClientRect();
        return { top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, up: mark.classList.contains("up"), down: mark.classList.contains("down"), off: dot === undefined ? 0 : Math.abs((dot.top + dot.bottom) / 2 - (words.top + words.bottom) / 2) };
      };
      // the turns' own steps, and each opened run's on its line
      const lines = [[...document.querySelectorAll(".chat-row > .step")], ...[...document.querySelectorAll(".run-calls")].map((el) => [...el.children])].map((els) => els.map(read));
      return {
        broken: lines.flatMap((steps) => steps.filter((s, i) => (s.down && (steps[i + 1]?.up !== true || Math.abs(steps[i + 1].top - s.bottom) > 0.5)) || (s.up && steps[i - 1]?.down !== true))).length,
        ends: lines.flat().filter((s) => !s.up).length,
        off: Math.max(...lines.flat().map((s) => s.off)),
      };
    });
  const whole = await drawn();
  check(`[${theme}] one unbroken line per turn (${whole.broken} broken, ${whole.ends} lines)`, whole.broken === 0 && whole.ends === 2);
  check(`[${theme}] each dot sits on its step's first line (off by ${whole.off.toFixed(1)}px at most)`, whole.off <= 1.5);
  // color is kept for a step to look at: one that went through takes none
  const shades = await p.evaluate(() => Object.fromEntries(["ok", "quiet", "running", "waiting", "err", "warn"].map((look) => [look, getComputedStyle(document.querySelector(`.step-dot.${look}`)).backgroundColor])));
  check(`[${theme}] done is plain, and running, failed and held back each have a color of their own (${JSON.stringify(shades)})`, new Set([shades.ok, shades.running, shades.err, shades.warn]).size === 4 && shades.waiting === shades.warn && shades.quiet === shades.ok);
  const moving = await p.$$eval(".step-dot", (els) => [...new Set(els.filter((el) => el.getAnimations().length > 0).map((el) => el.classList.item(1)))].sort().join(" "));
  check(`[${theme}] only a step at work or waiting moves (${moving})`, moving === "running waiting");
  const left = await p.$$eval(".chat .card :is(.codicon-check, .codicon-close, .codicon-circle-slash, .spin)", (els) => els.length);
  check(`[${theme}] no card repeats its dot's mark (${left})`, left === 0);
  const inset = await p.$eval(".settled-line .subject", (el) => el.getBoundingClientRect().left - el.closest(".card").getBoundingClientRect().left);
  check(`[${theme}] a folded card's words stand in from its edge like any card's (${inset}px)`, inset === 11);
  await p.click('.tool-hd button[aria-label="Show each tool call"]');
  const opened = folded.replace(".err", ".err .ok .ok .warn .err");
  check(`[${theme}] an opened run keeps its dot and gives each call its own (${await dots()})`, (await dots()) === opened);
  const openedLine = await drawn();
  check(`[${theme}] the turn's line runs on past it, its calls on one of their own (${openedLine.broken} broken, ${openedLine.ends} lines)`, openedLine.broken === 0 && openedLine.ends === 3 && openedLine.off <= 1.5);
  const stands = await p.evaluate(() => [...document.querySelectorAll(".run-calls .step-dot")].map((el) => el.getBoundingClientRect().left - document.querySelector(".chat-row > .step .step-dot").getBoundingClientRect().left));
  check(`[${theme}] and stand in from the turn's (${[...new Set(stands.map(Math.round))]}px)`, stands.every((x) => x > 12));
  await p.mouse.move(0, 0);
  await p.screenshot({ path: `${OUT}/timeline-opened-${theme}.png`, fullPage: true });
  await p.close();

  // every kind of wrong at once, in a narrow panel, while a call still runs
  const n = await page(browser, theme, { width: 280, height: 600 });
  await renderView(n, "agent-view", { ...state, transcripts: { ...state.transcripts, s1: crowdedRun } });
  await n.waitForSelector(".chat .tool-hd");
  await settled(n);
  await n.screenshot({ path: `${OUT}/timeline-narrow-${theme}.png`, fullPage: true });
  const line = await n.locator(".tool-hd", { hasText: "tool calls" }).evaluate((el) => {
    const title = el.querySelector(".title");
    const count = document.createRange();
    count.selectNodeContents(title.firstChild); // "19", the words after it their own
    return {
      said: [...el.querySelectorAll(".st")].map((st) => st.textContent).join("|"),
      height: el.getBoundingClientRect().height,
      over: el.scrollWidth - el.clientWidth,
      count: title.firstChild.data,
      whole: count.getBoundingClientRect().right <= title.getBoundingClientRect().right,
    };
  });
  check(`[${theme}] a narrow panel keeps a run on one line: how many calls, and all that went wrong (${JSON.stringify(line)})`, line.said === "12 failed|2 blocked|1 interrupted" && line.height < 24 && line.over <= 0 && line.count === "19" && line.whole);
  await renderView(n, "agent-view", { ...state, transcripts: { ...state.transcripts, s1: timelineTranscript } });
  const title = n.locator(".tool-hd .title", { hasText: "4 tool calls" });
  await title.waitFor();
  // a turn that ends in the agent's words, and one that ends in a call
  const lastWords = { kind: "text", id: "last", text: ["Fixed.", "The date was read in the wrong timezone.", "All 42 tests pass now."].join("\n\n") };
  const turn = (id, ...steps) => [{ kind: "user", id: `u-${id}`, parts: [{ kind: "text", text: "go" }] }, ...steps, { kind: "turnEnd", id: `end-${id}`, startedAt: "2026-07-09T10:00:00Z", endedAt: "2026-07-09T10:01:00Z", stopReason: "end_turn", usage: null }];
  const read = timelineTranscript.find((b) => b.id === "r1");
  await renderView(n, "agent-view", { ...state, activeTurn: {}, transcripts: { ...state.transcripts, s1: [...turn("a", { ...read, id: "only" }), ...turn("b", { ...read, id: "before" }, lastWords)] } });
  await n.waitForSelector('.chat [data-item="last"] .step-mark');
  const tails = await n.evaluate(() =>
    Object.fromEntries(["only", "last"].map((id) => {
      const step = document.querySelector(`[data-item="${id}"] > .step`);
      const mark = step.querySelector(".step-mark");
      // the line below the mark, as tall as the step lets it show
      const line = getComputedStyle(mark, "::after");
      return [id, line.content === "none" ? 0 : Math.round(step.getBoundingClientRect().bottom - mark.getBoundingClientRect().bottom - parseFloat(line.top) + mark.getBoundingClientRect().height)];
    })),
  );
  check(`[${theme}] the line runs beside the turn's last words to their end, and stops at a last call (${JSON.stringify(tails)})`, tails.last > 30 && tails.only === 0);
  await n.screenshot({ path: `${OUT}/last-words-${theme}.png`, fullPage: true });

  // an agent added by its command has no icon of its own
  await renderView(n, "agent-view", { ...state, agents: state.agents.map((a) => ({ ...a, origin: null })), transcripts: { ...state.transcripts, s1: timelineTranscript } });
  await n.waitForSelector(".chat .step-mark .codicon-hubot", { timeout: 3000 }).catch(() => {});
  check(`[${theme}] an agent with no icon speaks under the one agents share`, (await n.locator('.chat .step-mark [title="Claude Code"] > .codicon-hubot').count()) === 2);
  await n.screenshot({ path: `${OUT}/speaker-none-${theme}.png`, fullPage: true });
  check(`[${theme}] two kinds of wrong leave room for its whole title`, await title.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await n.close();
}

for (const theme of themesOf("live-run")) {
  // ── #218: the run a live turn is at keeps its latest calls in view ──
  const p = await page(browser, theme, { width: 420, height: 900 });
  const state = agentViewState({ live: true });
  const prompt = { kind: "user", id: "u1", parts: [{ kind: "text", text: "find the flaky test" }] };
  await renderView(p, "agent-view", { ...state, transcripts: { ...state.transcripts, s1: [prompt] } });
  await p.waitForSelector(".chat .msg-user");
  const patch = (...events) => p.evaluate((evs) => window.__patch(evs), events.map((e) => ({ patchbaySessionId: "s1", ...e })));
  const call = (n, status = "completed", over = {}) => ({
    kind: "toolCallUpserted", blockId: `c${n}`, title: `Step ${n}`, status, toolKind: "read",
    content: [{ kind: "text", text: `what step ${n} found` }], ...over,
  });
  const rows = () => p.$$eval(".chat [data-item] .tool-hd", (els) => els.map((el) => el.querySelector(".title")?.textContent ?? el.textContent.trim()).join(" | "));
  const reads = async (want, what) => {
    await p.waitForFunction((w) => [...document.querySelectorAll(".chat [data-item] .tool-hd")].map((el) => el.querySelector(".title")?.textContent ?? el.textContent.trim()).join(" | ") === w, want, { timeout: 3000 }).catch(() => {});
    const got = await rows();
    check(`[${theme}] ${what} (${got})`, got === want);
  };
  await patch(call(1), call(2, "in_progress", { title: "npm run dev", toolKind: "execute", content: [{ kind: "terminal", terminalId: "dev" }] }), { kind: "terminalStarted", blockId: "term-block-dev", command: null }, call(3), call(4), call(5), call(6));
  await reads("Step 1 | npm run dev | Step 3 | Step 4 | Step 5 | Step 6", "a gap too short to fold shows its calls");
  await patch({ kind: "terminalOutputArrived", blockId: "term-block-dev", text: "ready on 3000\n", replaces: false }, call(7), call(8, "failed"), call(9), call(10, "in_progress"));
  await reads("Step 1 | npm run dev | 5 tool calls | Step 8 | Step 9 | Step 10", "one still running stands in its place, the last three too, the rest folded between");
  check(`[${theme}] a command running in a run shows what it prints`, (await p.locator(".tool-call", { hasText: "npm run dev" }).locator(".shell").innerText()).includes("ready on 3000"));
  const breaks = await p.$$eval(".chat [data-item]:not([data-item=u1]) .step-mark", (els) => els.filter((el, i) => (i > 0 && !el.classList.contains("up")) || (i < els.length - 1 && !el.classList.contains("down"))).length);
  check(`[${theme}] the line runs through them all (${breaks} breaks)`, breaks === 0);
  await settled(p);
  await p.mouse.move(0, 0);
  await p.screenshot({ path: `${OUT}/live-run-${theme}.png`, fullPage: true });

  // a fold opened by hand stays open as calls join it
  await p.locator(".tool-hd", { hasText: "5 tool calls" }).click();
  await patch(call(10), call(11));
  await reads("Step 1 | npm run dev | 6 tool calls | Step 3 | Step 4 | Step 5 | Step 6 | Step 7 | Step 8 | Step 9 | Step 10 | Step 11", "an opened fold stays open as a call joins it");
  await p.locator(".tool-hd", { hasText: "6 tool calls" }).click();

  // what the user has open doesn't fold away under them
  await p.locator(".tool-call", { hasText: "Step 9" }).locator(".codicon").first().click();
  await p.locator("text=what step 9 found").waitFor();
  await patch(call(12), call(13), call(14));
  await reads("Step 1 | npm run dev | 6 tool calls | Step 9 | Step 10 | Step 11 | Step 12 | Step 13 | Step 14", "a call opened by hand stays, open, as the run goes on");
  check(`[${theme}] and its details stay up`, await p.locator("text=what step 9 found").isVisible());
  await patch({ kind: "terminalExited", blockId: "term-block-dev", exitCode: 0 }, { kind: "toolCallUpserted", blockId: "c2", status: "completed" }, { kind: "agentTextDelta", blockId: "said", text: "Found it." });
  await reads("8 tool calls | Step 9 | 5 tool calls", "once the turn moves on the run folds, around the call still open");
  await p.locator(".tool-call", { hasText: "Step 9" }).locator(".tool-hd .codicon").first().click();
  await reads("14 tool calls", "and whole once that is closed");
  await p.close();
}

for (const theme of themesOf("tool-bodies")) {
  // ── #214: a call is one line, and opens to what it carries ──
  const p = await page(browser, theme, { width: 420, height: 1700 });
  const state = agentViewState({ live: true });
  await renderView(p, "agent-view", { ...state, transcripts: { ...state.transcripts, s1: toolBodiesTranscript } });
  await p.waitForSelector(".chat .tool-call");
  await settled(p);
  await p.mouse.move(0, 0);
  await p.screenshot({ path: `${OUT}/tool-bodies-${theme}.png`, fullPage: true });
  const call = (title) => p.locator(".tool-call", { has: p.locator(".tool-hd", { hasText: title }) });
  const last = () => p.evaluate(() => window.__actions.at(-1));
  const ends = (title) => call(title).locator(".tool-hd .st").allInnerTexts();
  const open = (title) => call(title).locator(".tool-hd .codicon").first().click();

  const tall = await p.$$eval(".tool-call", (els) => els.filter((el) => el.getBoundingClientRect().height > 24 || el.querySelector(".card") !== null).length);
  check(`[${theme}] every call is one line until asked for more (${tall} are not)`, tall === 0);
  check(`[${theme}] its line says how a command ended, when not simply well`, JSON.stringify([await ends("Check the types"), await ends("npm run watch"), await ends("npm run build")]) === '[["Exit code 2"],["Killed by SIGTERM"],[]]');

  const done = await call("grep -c TODO").locator(".st").evaluate((el) => ({ words: el.textContent, color: getComputedStyle(el).color }));
  const plain = await call("Edit later.ts").locator(".st").evaluate((el) => getComputedStyle(el).color);
  check(`[${theme}] the words of a call that is done stay plain, as its dot does (${JSON.stringify(done)})`, done.words === "Exit code 1" && done.color === plain);

  // the step for a user who reads every command: theirs start open
  const setDisplay = (executeCalls) => p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: prefs }]), { ...preferences, executeCalls });
  await setDisplay("uncollapsed");
  await p.waitForSelector(".shell");
  check(`[${theme}] uncollapsed starts commands open — a call's and one on its own`, (await p.$$(".shell")).length === 5 && (await p.$$(".diff-body")).length === 0);
  await setDisplay("grouped");
  await p.waitForSelector(".shell", { state: "detached" });

  const titles = ["npm run build", "Check the types", "npm run quiet", "npm run watch", "Edit config.ts", "Rewrite api.ts", "Rename the flag"];
  for (const title of titles) await open(title);
  await p.waitForSelector(".diff-line .tok");
  const boxed = await p.$$eval(".tool-hd", (els) => els.filter((el) => el.closest(".card") !== null || getComputedStyle(el).borderTopWidth !== "0px").length);
  check(`[${theme}] a call's line stands in no box (${boxed})`, boxed === 0);
  const labels = (title) => call(title).locator(".shell .lbl").allInnerTexts();
  check(`[${theme}] a command its line already names shows only what came out`, JSON.stringify([await labels("npm run build"), await labels("npm run watch")]) === '[["OUT"],["OUT"]]');
  check(`[${theme}] one the line doesn't name shows both`, JSON.stringify(await labels("Check the types")) === '["IN","OUT"]');
  check(`[${theme}] a command that said nothing says so`, (await call("npm run quiet").locator(".shell").innerText()) === "No output");
  // the end of a long output, and all of it on a click, its end in view
  const build = call("npm run build");
  const shownLines = async () => (await build.locator(".out").innerText()).split("\n").length;
  check(`[${theme}] long output shows its last lines (${await shownLines()})`, (await shownLines()) === 8 && (await build.locator(".out").innerText()).endsWith("line 40"));
  await build.locator(".out").click();
  const whole = await build.locator(".out").evaluate((el) => ({ lines: el.innerText.split("\n").length, scrolls: el.scrollHeight > el.clientHeight, atEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 1 }));
  check(`[${theme}] a click shows all of it, at its end (${JSON.stringify(whole)})`, whole.lines >= 40 && whole.scrolls && whole.atEnd);
  await build.getByRole("button", { name: "OUT" }).press("Enter");
  check(`[${theme}] the keyboard folds it back`, (await shownLines()) === 8);

  const edit = call("Edit config.ts");
  check(`[${theme}] a small change shows whole, its lines in their language's colors`, (await edit.locator(".diff-line").count()) === 5 && (await edit.locator(".diff-line.add .tok").count()) > 2);
  const grounds = await edit.locator(".diff-line").evaluateAll((els) => [...new Set(els.map((el) => getComputedStyle(el).backgroundColor))].length);
  check(`[${theme}] a line kept, added and removed each stands on its own ground (${grounds})`, grounds === 3);
  await edit.locator(".diff-body").click({ position: { x: 60, y: 12 } });
  check(`[${theme}] a click on it opens the diff editor`, JSON.stringify(await last()) === JSON.stringify({ kind: "openToolCallDiff", patchbaySessionId: "s1", toolCallId: "edit", path: "/ws/src/config.ts" }));
  const large = call("Rewrite api.ts");
  check(`[${theme}] a change too large shows none of itself, and says why`, (await large.locator(".too-large").count()) === 1 && (await large.locator(".diff-line").count()) === 0);
  await large.locator(".too-large").click();
  check(`[${theme}] and a click on that opens it too`, (await last()).toolCallId === "large");
  check(`[${theme}] a change to two files names each`, JSON.stringify(await call("Rename the flag").locator(".diff-file code").allInnerTexts()) === '["/ws/a.py","/ws/notes.txt"]');
  check(`[${theme}] a file in no known language shows plain`, (await call("Rename the flag").locator(".card", { has: p.locator(".diff-file", { hasText: "notes.txt" }) }).locator(".tok").count()) === 0);

  const read = call("Read markdown.tsx");
  check(`[${theme}] a read is one line, naming its file once`, (await read.locator(".tool-loc").count()) === 0 && (await read.boundingBox()).height < 24);
  await read.locator(".tool-read").click();
  check(`[${theme}] its title opens the file at its line`, JSON.stringify(await last()) === JSON.stringify({ kind: "openFile", path: "/ws/src/markdown.tsx", line: 40 }));
  await read.getByRole("button", { name: "Show details" }).click();
  check(`[${theme}] what it read stays behind its chevron`, (await read.locator(".card .msg-agent").count()) === 1);
  await p.mouse.move(0, 0);
  await p.screenshot({ path: `${OUT}/tool-bodies-opened-${theme}.png`, fullPage: true });
  const wide = await p.$$eval(".tool-call, .tool-call *", (els) => els.filter((el) => el.getBoundingClientRect().right > innerWidth).length);
  check(`[${theme}] nothing reaches past a narrow panel (${wide})`, wide === 0);
  for (const title of titles) await open(title);
  check(`[${theme}] a second click folds each back`, (await p.$$(".shell, .diff-body")).length === 0);

  // a command's output shows on its own while it prints, and folds once the turn moves on
  const patch = (...events) => p.evaluate((evs) => window.__patch(evs), events.map((e) => ({ patchbaySessionId: "s1", ...e })));
  const start = (id, title) => [
    { kind: "toolCallUpserted", blockId: id, title, status: "in_progress", toolKind: "execute", content: [{ kind: "terminal", terminalId: id }] },
    { kind: "terminalStarted", blockId: `term-block-${id}`, command: null },
  ];
  const print = (id, text) => ({ kind: "terminalOutputArrived", blockId: `term-block-${id}`, text, replaces: false });
  const finish = (id, exitCode = 0) => [
    { kind: "terminalExited", blockId: `term-block-${id}`, exitCode },
    { kind: "toolCallUpserted", blockId: id, status: exitCode === 0 ? "completed" : "failed" },
  ];
  const say = (id) => ({ kind: "agentTextDelta", blockId: id, text: "And the next." });
  const shows = (title) => call(title).locator(".shell").count();
  await patch(say("w0"), ...start("slow", "npm test"));
  await call("npm test").waitFor();
  check(`[${theme}] a command with nothing printed yet is one line`, (await shows("npm test")) === 0);
  await patch(print("slow", "1 passed\n"));
  await call("npm test").locator(".shell").waitFor({ timeout: 3000 }).catch(() => {});
  check(`[${theme}] what a running command prints shows without a click, and nothing else does`, (await shows("npm test")) === 1 && (await call("npm test").locator(".card").count()) === 1);
  await p.screenshot({ path: `${OUT}/tool-bodies-live-${theme}.png`, fullPage: true });
  await patch(...finish("slow", 2));
  await call("npm test").locator(".st", { hasText: "Exit code 2" }).waitFor();
  check(`[${theme}] ended, it stays in view until the turn moves on`, (await shows("npm test")) === 1);
  await patch(say("w1"));
  await call("npm test").locator(".shell").waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  check(`[${theme}] then folds to its line, a failed one too`, (await shows("npm test")) === 0);
  await patch(...start("quick", "echo hi"), print("quick", "hi\n"), ...finish("quick"));
  await call("echo hi").waitFor();
  check(`[${theme}] one that ends with all it had to say never opens`, (await shows("echo hi")) === 0);
  await patch(say("w2"), ...start("shut", "npm run lint"), print("shut", "linting\n"));
  await call("npm run lint").locator(".shell").waitFor();
  await open("npm run lint");
  await patch(print("shut", "still linting\n"));
  await settled(p);
  check(`[${theme}] one closed by hand stays closed as it prints on`, (await shows("npm run lint")) === 0);
  await open("npm run lint");
  await patch(...finish("shut"), say("w3"));
  await p.locator("[data-item=w3]").waitFor();
  check(`[${theme}] and one opened by hand stays open once the turn moves on`, (await shows("npm run lint")) === 1);
  await p.close();
}

if (runs("composer-keyboard")) {
  const inComposer = (p) => p.evaluate(() => document.activeElement?.classList.contains("prompt-editor") === true);
  const blur = (p) => p.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

  // a view the user is in
  let p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  check("the composer has the cursor when its view mounts focused", await p.waitForFunction(() => document.activeElement?.classList.contains("prompt-editor") === true, null, { timeout: 3000 }).then(() => true, () => false));
  await blur(p);
  await p.evaluate(() => window.__patch([{ kind: "composerFocusRequested" }]));
  check("a chat opened for typing puts the cursor in the composer", await inComposer(p));
  await blur(p);
  await p.evaluate(() => window.__patch([{ kind: "sessionActivated", patchbaySessionId: "s2" }]));
  check("a session switched to in a focused view takes the cursor", await inComposer(p));
  await p.close();

  // a view the user is not in: nothing pulls focus into it
  p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await p.evaluate(() => {
    document.hasFocus = () => false;
  });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  check("a view mounting without focus leaves the cursor alone", !(await inComposer(p)));
  await p.evaluate(() => window.__patch([{ kind: "sessionActivated", patchbaySessionId: "s2" }]));
  check("a switch made while the view has no focus leaves the cursor alone", !(await inComposer(p)));
  // a request that lands just ahead of its view's focus waits for it
  await p.evaluate(() => window.__patch([{ kind: "composerFocusRequested" }]));
  check("a request ahead of the view's focus doesn't take it", !(await inComposer(p)));
  await p.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event("focus"));
  });
  check("the view's focus arriving puts the cursor in the composer", await inComposer(p));
  // no clock on the wait: a focus that comes late still finds the request —
  // and takes it once, never again on a later focus
  await blur(p);
  await p.evaluate(() => {
    document.hasFocus = () => false;
    window.__patch([{ kind: "composerFocusRequested" }]);
  });
  await new Promise((r) => setTimeout(r, 1500));
  await p.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event("focus"));
  });
  check("a request still takes the view's focus when it comes late", await inComposer(p));
  await blur(p);
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  check("a request is taken once — a later focus leaves the cursor alone", !(await inComposer(p)));
  await p.close();
}

// ── reading back keeps its place as earlier messages load: each time the
// chat mounts more of a long transcript above the user, the view goes on
// moving up with the wheel — never thrown forward by the rows added.
// Theme-independent: run once. ──
if (runs("reading-back")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  const state = agentViewState({ live: false });
  await renderView(p, "agent-view", { ...state, activePatchbaySessionId: "s2", transcripts: { ...state.transcripts, s2: longTranscript } });
  await p.waitForSelector(".chat .msg-agent");
  await settled(p);
  const box = await p.locator(".chat").boundingBox();
  await p.mouse.move(box.x + 40, box.y + 100);
  // the number of the row at the chat's top edge, and how many rows are mounted
  const reading = () =>
    p.evaluate(() => {
      const top = document.querySelector(".chat").getBoundingClientRect().top;
      const rows = [...document.querySelectorAll(".chat-body > *")].filter((r) => r.textContent.trim().startsWith("Reading line"));
      const el = rows.find((r) => r.getBoundingClientRect().bottom > top);
      return { row: Number(/Reading line (\d+)/.exec(el?.textContent ?? "")?.[1]), mounted: rows.length };
    });
  const loads = [];
  let before = await reading();
  for (let i = 0; i < 80 && before.mounted < longTranscript.length; i++) {
    await p.mouse.wheel(0, -100);
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const after = await reading();
    if (after.mounted !== before.mounted) loads.push([before.row, after.row]);
    before = after;
  }
  check(
    `reading back, every load of earlier messages keeps the view moving up (${JSON.stringify(loads)})`,
    loads.length >= 2 && loads.every(([was, now]) => now <= was),
  );
  await p.close();
}

// ── a session keeps the user's place (#132): left scrolled back, it comes
// back with the same row at the top and the way to the latest showing —
// even a row the chat's mounted window no longer holds; left following its
// end, it comes back at its end, still following. Theme-independent: run
// once. ──
if (runs("keeps-place")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  const state = agentViewState({ live: false });
  await renderView(p, "agent-view", { ...state, activePatchbaySessionId: "s2", transcripts: { ...state.transcripts, s2: longTranscript } });
  await p.waitForSelector(".chat .msg-agent");
  // the row at the chat's top edge, and how far the edge is into it
  const topRow = () =>
    p.evaluate(() => {
      const top = document.querySelector(".chat").getBoundingClientRect().top;
      const el = [...document.querySelectorAll(".chat-body > *")].find((r) => r.getBoundingClientRect().bottom > top);
      return el === undefined ? null : { text: el.textContent.trim().split(".")[0], offset: Math.round(top - el.getBoundingClientRect().top) };
    });
  const steady = async () => {
    await settled(p);
    for (let i = 0, last = null; i < 20; i++) {
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const now = JSON.stringify(await topRow());
      if (now === last) return JSON.parse(now);
      last = now;
    }
    return topRow();
  };
  const switchTo = (s) => p.evaluate((id) => window.__patch([{ kind: "sessionActivated", patchbaySessionId: id }]), s);
  const atEnd = () =>
    p.waitForFunction(() => {
      const chat = document.querySelector(".chat");
      return chat !== null && chat.scrollHeight - chat.scrollTop - chat.clientHeight <= 2;
    }, null, { timeout: 3000 }).then(() => true, () => false);

  // read back to row 20 — far past the mounted window — and leave it a few
  // pixels into the top edge
  await p.waitForFunction(
    () => {
      document.querySelector(".chat").scrollTop = 0;
      return [...document.querySelectorAll(".chat-body > *")].some((r) => r.textContent.trim().startsWith("Reading line 20."));
    },
    null,
    { timeout: 5000, polling: 100 },
  ).catch(() => {});
  await p.evaluate(() => {
    const chat = document.querySelector(".chat");
    const el = [...document.querySelectorAll(".chat-body > *")].find((r) => r.textContent.trim().startsWith("Reading line 20."));
    chat.scrollTop += el.getBoundingClientRect().top - chat.getBoundingClientRect().top + 9;
  });
  const left = await steady();
  check(`reading back leaves row 20 at the top (${JSON.stringify(left)})`, left?.text === "Reading line 20" && (await p.$(".chat-jump")) !== null);

  await switchTo("s1");
  await p.waitForSelector('.chat [data-item="u1"]', { timeout: 3000 }).catch(() => {});
  await switchTo("s2");
  await p.waitForSelector(".chat .msg-agent", { timeout: 3000 }).catch(() => {});
  const back = await steady();
  check(
    `back in the session, the same row is at the top (${JSON.stringify(back)} for ${JSON.stringify(left)})`,
    back?.text === left?.text && Math.abs(back.offset - left.offset) <= 2,
  );
  check("…and the way to the latest still shows", (await p.$(".chat-jump")) !== null);

  // following the end: the session comes back at its end, still following
  await p.click(".chat-jump button");
  check("Jump to latest reaches the end", await atEnd());
  await switchTo("s1");
  await p.waitForSelector('.chat [data-item="u1"]', { timeout: 3000 }).catch(() => {});
  await switchTo("s2");
  await p.waitForSelector(".chat .msg-agent", { timeout: 3000 }).catch(() => {});
  check("a session left at its end comes back at its end", (await atEnd()) && (await p.$(".chat-jump")) === null);
  await p.evaluate(() =>
    window.__patch([{ kind: "agentTextDelta", patchbaySessionId: "s2", blockId: "r-new", text: "Reading line new.\n\nOne more.\n\nAnd more." }]),
  );
  await p.waitForFunction(() => document.querySelector(".chat-body").textContent.includes("Reading line new."), null, { timeout: 3000 }).catch(() => {});
  check("…still following what arrives", await atEnd());
  await p.close();
}

// ── what folds in a chat followed to its end leaves the words above it where
// they were (#222): the room it gives up stays blank below, until what comes
// next fills it. Theme-independent: run once. ──
if (runs("fold-hold")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 800 });
  const state = agentViewState({ live: true });
  const said = (id, text) => ({ kind: "text", id, text });
  const call = (id, over = {}) => ({ kind: "toolCall", id, title: `Read ${id}.ts`, status: "completed", toolKind: "read", input: null, output: null, locations: [], content: [], diffs: {}, denied: false, ...over });
  const prompt = { kind: "user", id: "u1", parts: [{ kind: "text", text: "build it" }] };
  // calls that don't fold into a run, each a line half as high as a row not drawn yet is taken to be
  const before = [prompt, ...Array.from({ length: 24 }, (_, i) => (i % 3 === 2 ? said(`w${i}`, `Looked at part ${i}.`) : call(`c${i}`)))];
  await renderView(p, "agent-view", { ...state, transcripts: { ...state.transcripts, s1: [...before], s2: [prompt, said("other", "Elsewhere.")] } });
  await p.waitForSelector('.chat [data-item="w23"]');
  const frames = (n = 4) => p.evaluate(async (count) => { for (let i = 0; i < count; i++) await new Promise((r) => requestAnimationFrame(r)); }, n);
  const patch = async (...events) => {
    await p.evaluate((evs) => window.__patch(evs), events.map((e) => ({ patchbaySessionId: "s1", ...e })));
    await frames();
    await settled(p);
    await frames();
  };
  const topOf = (id) => p.$eval(`.chat [data-item="${id}"]`, (el) => Math.round(el.getBoundingClientRect().top * 10) / 10);
  // the room between the end of what is shown and the end of the view
  const blank = () => p.evaluate(() => Math.round(document.querySelector(".chat").getBoundingClientRect().bottom - document.querySelector(".chat-body").getBoundingClientRect().bottom));
  const same = (a, b) => Math.abs(a - b) <= 1;
  const command = (id, n) => [
    { kind: "toolCallUpserted", blockId: id, title: `npm run ${id}`, status: "in_progress", toolKind: "execute", content: [{ kind: "terminal", terminalId: id }] },
    { kind: "terminalStarted", blockId: `term-block-${id}`, command: null },
    { kind: "terminalOutputArrived", blockId: `term-block-${id}`, text: Array.from({ length: n }, (_, i) => `${id} line ${i}`).join("\n"), replaces: false },
  ];
  const ended = (id) => [{ kind: "terminalExited", blockId: `term-block-${id}`, exitCode: 0 }, { kind: "toolCallUpserted", blockId: id, status: "completed" }];
  await frames(10);
  check(`a chat opens at its end, with no room left below (${await blank()}px)`, same(await blank(), 0));

  for (let i = 0; i < 5; i++) await patch({ kind: "toolCallUpserted", blockId: `one${i}`, title: `Read one${i}.ts`, status: "completed", toolKind: "read", content: [] }, { kind: "agentTextDelta", blockId: `said${i}`, text: `Read ${i}.` });
  check(`rows arriving one by one leave none either (${await blank()}px)`, same(await blank(), 0));
  await patch({ kind: "agentTextDelta", blockId: "go", text: "I'll build it now." });

  await patch(...command("build", 12));
  check(`following its end, the chat shows the output as it grows (${await blank()}px)`, same(await blank(), 0) && (await p.locator(".chat .shell").count()) === 1);
  const at = await topOf("go");
  // every frame on the way: a place given back a frame later is still a jump
  await p.evaluate(() => {
    window.__tops = [];
    const read = () => {
      window.__tops.push(document.querySelector('.chat [data-item="go"]').getBoundingClientRect().top);
      window.__watch = requestAnimationFrame(read);
    };
    read();
  });
  await patch(...ended("build"), { kind: "agentTextDelta", blockId: "built", text: "Built." });
  const moved = await p.evaluate((from) => {
    cancelAnimationFrame(window.__watch);
    return Math.max(...window.__tops.map((top) => Math.abs(top - from)));
  }, at);
  const room = await blank();
  check(`the output folds and the words above it stay, in every frame (moved ${moved.toFixed(1)}px, ${room}px left blank)`, (await p.locator(".chat .shell").count()) === 0 && moved <= 1 && room > 60);
  check("the chat is still at its latest", (await p.$(".chat-jump")) === null);
  await p.screenshot({ path: `${OUT}/fold-hold.png` });

  await patch({ kind: "toolCallUpserted", blockId: "next", title: "Read next.ts", status: "completed", toolKind: "read", content: [] });
  check(`what comes next fills the room (${room} → ${await blank()}px), the words still in place`, (await blank()) < room && (await blank()) > 0 && same(await topOf("go"), at));
  await patch({ kind: "agentTextDelta", blockId: "more", text: Array.from({ length: 12 }, (_, i) => `Paragraph ${i}.`).join("\n\n") });
  check(`once it is full, the chat follows its end again (${await blank()}px)`, same(await blank(), 0) && (await topOf("go")) < at);

  // the user's own scroll: by as much as they scrolled, and no more
  const fold = async (id) => {
    await patch(...command(id, 12));
    const top = await topOf("more");
    await patch(...ended(id), { kind: "agentTextDelta", blockId: `${id}-said`, text: "Done." });
    return { top, now: await topOf("more"), room: await blank() };
  };
  const second = await fold("test");
  check(`a second one holds too (${JSON.stringify(second)})`, same(second.top, second.now) && second.room > 60);
  await p.mouse.move(200, 300);
  await p.mouse.wheel(0, -30);
  await frames(10);
  const scrolled = (await topOf("more")) - second.now;
  check(`scrolling up moves the chat by just that (${scrolled}px, ${await blank()}px left)`, same(scrolled, 30) && same(await blank(), second.room - 30));
  await p.mouse.wheel(0, -400);
  await frames(10);
  await p.click(".chat-jump button");
  await frames(10);
  check(`Jump to latest goes to the end of what there is (${await blank()}px)`, same(await blank(), 0) && (await p.$(".chat-jump")) === null);

  // read back a little, the end still in view: what folds there holds as well
  await patch(...command("lint", 12));
  await p.mouse.wheel(0, -20);
  await frames(10);
  const readAt = await topOf("more");
  await patch(...ended("lint"), { kind: "agentTextDelta", blockId: "linted", text: "Clean." });
  check(`reading back near the end, a fold moves nothing (${readAt} → ${await topOf("more")})`, (await p.$(".chat-jump")) !== null && same(await topOf("more"), readAt));
  await p.mouse.wheel(0, 2000);
  await frames(10);

  // the turn ends in a blank: it stays, and the next prompt takes it
  const third = await fold("pack");
  await patch({ kind: "turnEnded", blockId: "end-1", stopReason: "end_turn", startedAt: "2026-01-01T00:00:00Z", at: "2026-01-01T00:01:00Z", usage: null });
  check(`the turn's end leaves the words where they are (${third.now} → ${await topOf("more")})`, same(third.top, third.now) && same(await topOf("more"), third.now) && (await blank()) > 0);

  // a panel resized: no fold, so no room appears
  const switchTo = async (s) => {
    await p.evaluate((id) => window.__patch([{ kind: "sessionActivated", patchbaySessionId: id }]), s);
    await frames(10);
  };
  await switchTo("s2");
  await switchTo("s1");
  check(`back from another session, the chat is at its end (${await blank()}px)`, same(await blank(), 0));
  for (const size of [{ width: 420, height: 700 }, { width: 420, height: 860 }, { width: 600, height: 860 }, { width: 360, height: 860 }]) {
    await p.setViewportSize(size);
    await frames(10);
    check(`resized to ${size.width}×${size.height}, it stays at its end (${await blank()}px)`, same(await blank(), 0));
  }

  await p.setViewportSize({ width: 420, height: 800 });
  await frames(10);
  // nor does one the prompt box gives back
  const box = p.locator('.input-shell [contenteditable="true"]');
  const chatHeight = () => p.$eval(".chat", (el) => el.clientHeight);
  await box.click();
  const short = await chatHeight();
  for (let i = 0; i < 12; i++) await p.keyboard.press("Shift+Enter");
  await frames(10);
  const shorter = await chatHeight();
  await p.keyboard.press("ControlOrMeta+A");
  await p.keyboard.press("Delete");
  await frames(10);
  check(`a long draft cleared, it stays at its end (chat ${short} → ${shorter} → ${await chatHeight()}px, ${await blank()}px)`, shorter < short && (await chatHeight()) === short && same(await blank(), 0));

  // what the user folds by hand stays under the pointer
  await patch(...command("serve", 12), ...ended("serve"), { kind: "agentTextDelta", blockId: "served", text: "Up." });
  const line = p.locator('.chat [data-item="serve"] .tool-hd');
  await line.locator(".codicon").first().click();
  await frames(10);
  check(`opening a call by hand keeps the chat at its end (${await blank()}px)`, (await p.locator(".chat .shell").count()) === 1 && same(await blank(), 0) && (await p.$(".chat-jump")) === null);
  const opened = (await line.boundingBox()).y;
  await line.locator(".codicon").first().click();
  await frames(10);
  check(`a click folds a call under the pointer (${opened} → ${(await line.boundingBox()).y})`, (await p.locator(".chat .shell").count()) === 0 && same((await line.boundingBox()).y, opened));
  await p.close();
}

// ── every overlay goes through the shared layer (#79): the diagram's
// download menu and fullscreen view, the drawers and the token gauge's
// tooltip take the keyboard and close on Escape, and the composer's menu
// stays inside a short view. Theme-independent: run once. ──
if (runs("overlays")) {
  const theme0 = Object.keys(THEMES)[0];
  // Focus moves when the overlay's own effects run, a frame or so after
  // the key or click: waited for, never read once.
  const focusIn = (p, sel) =>
    p.waitForFunction((s) => document.querySelector(s)?.contains(document.activeElement) === true, sel, { timeout: 3000 }).then(() => true, () => false);
  const focusOn = (p, sel) =>
    p.waitForFunction((s) => document.activeElement === document.querySelector(s), sel, { timeout: 3000 }).then(() => true, () => false);
  const shown = (p, sel) => p.waitForSelector(sel, { timeout: 3000 }).then(() => true, () => false);
  const gone = (p, sel) => p.waitForSelector(sel, { state: "detached", timeout: 3000 }).then(() => true, () => false);
  let p = await page(browser, theme0, { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector('[data-streamdown="mermaid-block"] svg', { timeout: 8000 });

  // the diagram's download menu
  const download = '[data-streamdown="mermaid-block-actions"] button[title="Download diagram"]';
  await p.click(download);
  check("a diagram's download menu is the shared menu", await shown(p, '[data-slot="dropdown-menu-content"]'));
  const formats = await p.$$eval('[data-slot="dropdown-menu-content"] [role="menuitem"]', (els) => els.map((el) => el.textContent.trim()).join());
  check(`it offers SVG, PNG and MMD as menu items (${formats})`, formats === "SVG,PNG,MMD");
  await p.keyboard.press("ArrowDown");
  check("the keyboard walks its items", await focusIn(p, '[data-slot="dropdown-menu-content"]'));
  await p.keyboard.press("Escape");
  check("Escape closes the download menu", await gone(p, '[data-slot="dropdown-menu-content"]'));
  check("focus returns to the download button", await focusOn(p, download));

  // the diagram's fullscreen view
  const fullscreen = '[data-streamdown="mermaid-block-actions"] button[title="View fullscreen"]';
  await p.click(fullscreen);
  check("a diagram's fullscreen view is the shared dialog", await shown(p, '[data-slot="dialog-content"] svg'));
  check("focus moves into the fullscreen view", await focusIn(p, '[data-slot="dialog-content"]'));
  for (let i = 0; i < 6; i++) await p.keyboard.press("Tab");
  check("Tab stays inside the fullscreen view", await focusIn(p, '[data-slot="dialog-content"]'));
  await p.screenshot({ path: `${OUT}/mermaid-fullscreen.png` });
  await p.keyboard.press("Escape");
  check("Escape closes the fullscreen view", await gone(p, '[data-slot="dialog-content"]'));
  check("focus returns to the fullscreen button", await focusOn(p, fullscreen));

  // the token gauge's tooltip
  await p.evaluate(() =>
    window.__patch([
      { kind: "usageReported", patchbaySessionId: "s1", used: 50000, size: 200000, plan: { five_hour: { status: "ok", window: "five_hour", utilization: 0.4 } } },
    ]),
  );
  const gauge = await p.waitForSelector(".composer-stats .gauge", { timeout: 3000 });
  check("the token gauge carries no native title beside its tooltip", (await gauge.getAttribute("title")) === null);
  await gauge.focus();
  const tip = await p.waitForSelector('[data-slot="tooltip-content"]', { timeout: 3000 }).then((el) => el.textContent(), () => "");
  check(`the keyboard reaches the token gauge's tooltip ("${tip}")`, tip.includes("50,000 / 200,000 tokens"));
  await p.keyboard.press("Escape");
  // the plan gauge's: the same shared tooltip, every window on its own line
  const planGauge = await p.waitForSelector(".composer-stats .plan-gauge", { timeout: 3000 });
  check("the plan gauge carries no native title beside its tooltip", (await planGauge.getAttribute("title")) === null);
  await planGauge.focus();
  const planTip = await p
    .waitForFunction(() => document.querySelector('[data-slot="tooltip-content"]')?.textContent.includes("Plan usage"), null, { timeout: 3000 })
    .then(() => p.$eval('[data-slot="tooltip-content"]', (el) => el.innerText), () => "");
  check(`the keyboard reaches the plan gauge's tooltip ("${planTip}")`, planTip.startsWith("Plan usage\n5h 40%"));
  await p.keyboard.press("Escape");

  // the sessions drawer
  const sessions = 'button[aria-label="Sessions"]';
  await p.click(sessions);
  await p.waitForSelector(".drawer .s-row");
  check("the sessions drawer is the shared sheet", (await p.$('[data-slot="sheet-content"].drawer')) !== null);
  check("focus moves into the open drawer", await focusIn(p, ".drawer"));
  await p.keyboard.press("Escape");
  check("Escape closes the drawer", await gone(p, ".drawer"));
  check("focus returns to the button that opened the drawer", await focusOn(p, sessions));
  // a session's menu opens inside the drawer, and Escape closes it alone
  await p.click(sessions, { timeout: 3000 }).catch(() => {});
  await p.click('.drawer .s-row button[aria-label="Session actions"]', { timeout: 3000 }).catch(() => {});
  check("a session's menu opens inside the drawer", await shown(p, '[data-slot="dropdown-menu-content"]'));
  await p.keyboard.press("Escape");
  check("Escape closes the menu and keeps the drawer", (await gone(p, '[data-slot="dropdown-menu-content"]')) && (await p.$(".drawer")) !== null);
  await p.keyboard.press("Escape");
  await gone(p, ".drawer");
  // New session from the sessions drawer opens the agents drawer in its
  // place: the closing sheet's focus return must not pull focus out of it
  await p.click(sessions, { timeout: 3000 }).catch(() => {});
  await p.click('.drawer .foot:has-text("New session")', { timeout: 3000 }).catch(() => {});
  check("New session in the sessions drawer opens the agents drawer", await shown(p, '.drawer h3:text-is("New chat with…")'));
  await settled(p); // the closing sheet's exit, and the focus return it makes
  check("focus stays inside the agents drawer", await focusIn(p, ".drawer"));
  await p.keyboard.press("Escape");
  await gone(p, ".drawer");
  // a drawer that didn't close covers its button: that fails the checks
  // below rather than ending the run
  await p.click(sessions, { timeout: 3000 }).catch(() => {});
  await p.waitForSelector(".drawer .s-row", { timeout: 3000 }).catch(() => {});
  // past the drawer's own search and filter, which come first
  for (let i = 0; i < 6 && !(await p.evaluate(() => document.querySelector(".drawer .s-row")?.contains(document.activeElement) === true)); i++) {
    await p.keyboard.press("Tab");
  }
  check("Tab reaches the drawer's first session", await focusIn(p, ".drawer .s-row"));
  await p.keyboard.press("Enter");
  const picked = await p.evaluate(() => window.__actions.at(-1));
  check(`Enter picks it (${JSON.stringify(picked)})`, picked?.kind === "switchSession" && picked.patchbaySessionId === "s2");
  check("picking a session closes the drawer", await gone(p, ".drawer"));
  await p.evaluate(() => window.__patch([{ kind: "sessionActivated", patchbaySessionId: "s2" }]));
  check(
    "the switch puts the cursor in the composer",
    await p.waitForFunction(() => document.activeElement?.classList.contains("prompt-editor") === true, null, { timeout: 3000 }).then(() => true, () => false),
  );
  await p.close();

  // the composer's menu in a view too short for it on either side of the
  // caret: placed on the side with more room and shortened to fit, never
  // past the window's edge
  p = await page(browser, theme0, { width: 420, height: 150 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  await p.click(".prompt-editor");
  await p.keyboard.type("/");
  await p.waitForSelector(".pop .it.sel", { timeout: 3000 });
  const box = await p.evaluate(() => {
    const pop = document.querySelector(".pop").getBoundingClientRect();
    const shell = document.querySelector(".input-shell").getBoundingClientRect();
    return { top: Math.round(pop.top), bottom: Math.round(pop.bottom), height: innerHeight, left: pop.left - shell.left, width: pop.width - shell.width };
  });
  check(`the composer's menu stays inside a short view (${box.top}..${box.bottom} of ${box.height})`, box.top >= 0 && box.bottom <= box.height);
  // inside the prompt box's 1px border, as it always sat
  check(`the composer's menu spans the prompt box (${box.left}, ${box.width})`, Math.abs(box.left - 1) < 0.5 && Math.abs(box.width + 2) < 0.5);
  await p.screenshot({ path: `${OUT}/composer-menu-short-view.png` });
  // arrows walk the list: it scrolls to the selected row, and one taller than
  // the list (a description in full) keeps its name in view
  const before = await p.evaluate(() => document.querySelector(".sidebar").scrollTop);
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("ArrowDown"); // create-plan → review → change-audit
  const walked = await p.evaluate(() => {
    const list = document.querySelector(".pop .rows").getBoundingClientRect();
    const name = document.querySelector(".pop .it.sel b");
    const r = name.getBoundingClientRect();
    return { name: name.textContent, top: Math.round(r.top - list.top), bottom: Math.round(list.bottom - r.bottom), sidebar: document.querySelector(".sidebar").scrollTop };
  });
  // …scrolling the list alone, never the sidebar behind it
  check(`walking the list keeps the selected name in view (${JSON.stringify(walked)})`, walked.name === "/change-audit" && walked.top >= 0 && walked.bottom >= 0 && walked.sidebar === before);
  await p.close();
}

// ── the `/` menu with a paragraph-long description (#89): the name the user
// is looking for stays whole on one line, every unselected row is one line
// with its description cut short, the selected row shows its description in
// full under the name — and the menu stays inside even the narrowest
// sidebar. Theme-independent. ──
// every row's shape, and where the menu sits
const slashMenu = (p) =>
  p.evaluate(() => {
    // line boxes a text run lays out in: distinct tops of its rects
    const lines = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    };
    const rows = [...document.querySelectorAll(".pop .it")].map((row) => {
      const name = row.querySelector("b");
      const desc = row.querySelector(".d:last-child");
      return {
        name: name.textContent,
        sel: row.classList.contains("sel"),
        nameLines: lines(name),
        descLines: desc === null ? 0 : lines(desc),
        descCut: desc !== null && desc.scrollWidth > desc.clientWidth,
        descBelow: desc !== null && desc.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1,
      };
    });
    const pop = document.querySelector(".pop").getBoundingClientRect();
    return { rows, left: Math.round(pop.left), right: Math.round(pop.right), W: document.documentElement.clientWidth };
  });
for (const width of runs("slash-menu") ? [420, 260, 180] : []) {
  const p = await page(browser, Object.keys(THEMES)[0], { width, height: 800 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  await p.click(".prompt-editor");
  await p.keyboard.type("/");
  await p.waitForSelector(".pop .it.sel", { timeout: 3000 });
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("ArrowDown"); // create-plan → review → change-audit
  const menu = await slashMenu(p);
  const broken = menu.rows.filter((r) => r.nameLines !== 1).map((r) => `${r.name} (${r.nameLines} lines)`);
  check(`[slash ${width}px] every command name stays on one line${broken.length > 0 ? ` — ${broken.join(", ")}` : ""}`, broken.length === 0);
  const sel = menu.rows.find((r) => r.sel);
  check(`[slash ${width}px] the selected row shows its description in full, under the name (${JSON.stringify(sel)})`, sel?.name === "/change-audit" && !sel.descCut && sel.descBelow);
  check(`[slash ${width}px] the menu stays inside the panel (${menu.left}..${menu.right} of ${menu.W})`, menu.left >= 0 && menu.right <= menu.W);
  await p.screenshot({ path: `${OUT}/composer-slash-${width}.png` });
  await p.keyboard.press("ArrowUp"); // the long row unselected: one line, cut short
  const long = (await slashMenu(p)).rows.at(-1);
  check(`[slash ${width}px] unselected, the long description is one line cut short (${JSON.stringify(long)})`, !long.sel && long.descLines === 1 && long.descCut);
  await p.close();
}

// ── a fork names its original under the title row, and opens it; one
// whose original the list no longer names says so. Theme-independent. ──
if (runs("fork")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".sess-row");
  check("a session that is no fork shows no fork line", (await p.$(".sess-fork")) === null);
  await p.evaluate(() => window.__patch([{ kind: "sessionRefreshed", patchbaySessionId: "s1", forkedFrom: "s2" }]));
  const link = await p.waitForSelector(".sess-fork button", { timeout: 3000 }).then((el) => el.textContent(), () => "");
  check(`a fork names its original under the title row ("${link}")`, link === "refactor bar");
  await p.click(".sess-fork button");
  const opened = await p.evaluate(() => window.__actions.at(-1));
  check("the fork line opens the original", JSON.stringify(opened) === JSON.stringify({ kind: "switchSession", patchbaySessionId: "s2" }));
  await p.evaluate(() => window.__patch([{ kind: "sessionRefreshed", patchbaySessionId: "s1", forkedFrom: "gone" }]));
  check(
    "a fork whose original is no longer listed says so",
    await p.waitForFunction(() => document.querySelector(".sess-fork")?.textContent === "Forked from a session no longer listed", null, { timeout: 3000 }).then(() => true, () => false),
  );
  await p.close();
}

// ── an agent's permission card shows the call it asks about, in full,
// before its buttons: the files (each diff openable), what the call
// produced, the input it will run with — open while pending (#80). ──
for (const theme of themesOf("permission-card")) {
  const p = await page(browser, theme, { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "permissionRequested",
        patchbaySessionId: "s1",
        patchbayAskId: "ask-perm",
        title: "Edit config",
        detail: "",
        facts: [],
        options: [
          { optionId: "y", label: "Allow once", kind: "allow_once" },
          { optionId: "n", label: "Reject", kind: "reject_once" },
        ],
        call: {
          toolCallId: "e1",
          toolKind: "edit",
          locations: [{ path: "/ws/src/config.ts", line: 3 }],
          content: [{ kind: "text", text: "Raise the retry limit." }],
          diffs: {
            "/ws/src/config.ts": {
              additions: 2,
              deletions: 1,
              preview: [
                { kind: "context", text: "export const config = {" },
                { kind: "del", text: "  retries: 3," },
                { kind: "add", text: "  retries: 5," },
                { kind: "add", text: "  backoff: 200," },
                { kind: "context", text: "};" },
              ],
            },
          },
          input: '{\n  "file": "/ws/src/config.ts",\n  "retries": 5\n}',
        },
      },
    ]),
  );
  const card = p.locator(".card.perm", { hasText: "Edit config" });
  await card.waitFor({ timeout: 3000 });
  check(`[${theme}] a permission card names the call's file at its line`, (await card.locator(".tool-files", { hasText: "config.ts:3" }).count()) === 1);
  check(`[${theme}] a permission card shows the call's change and its count (#90)`, (await card.locator(".diff-body .add").count()) === 2 && (await card.locator(".diff-file .diff-stat").textContent()).replace(/\s+/g, " ").trim() === "+2 −1");
  check(`[${theme}] the change's count lives once — no ± on the file row`, (await card.locator("button.diff-count").count()) === 0);
  check(`[${theme}] a permission card shows what the call produced`, (await card.locator(".msg-agent", { hasText: "Raise the retry limit." }).count()) === 1);
  check(`[${theme}] with a change to read, the input waits behind its toggle`, (await card.locator("pre", { hasText: '"retries": 5' }).count()) === 0);
  await card.locator('.acts button:has-text("Open diff")').click();
  const opened = await p.evaluate(() => window.__actions.at(-1));
  check(
    `[${theme}] Open diff opens the ask's change`,
    JSON.stringify(opened) === JSON.stringify({ kind: "openProposedDiff", patchbayAskId: "ask-perm" }),
  );
  await p.mouse.move(0, 0);
  await card.screenshot({ path: `${OUT}/permission-call-${theme}.png` });
  await p.close();
}

// ── a request waiting on the user whose card is out of view shows above the
// composer (#216): the way to it, and its answers only where its line is all
// the card shows; keys answer on a focused one. Theme-independent. ──
if (runs("ask-strip")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 800 });
  const av = agentViewState({ live: false });
  av.subagents = { s1: [{ id: "s1/w", parentId: "s1", title: "Write the notes", description: null, conversationTitle: null, state: { state: "requires_action" }, lastKnown: { state: "requires_action" }, cancel: false, cwd: null, additionalDirectories: null, config: [] }] };
  av.transcripts = {
    ...av.transcripts,
    // none waiting but the ones asked below
    s1: [...av.transcripts.s1.filter((b) => b.resolution !== null), ...Array.from({ length: 30 }, (_, i) => ({ kind: "text", id: `strip-fill${i}`, text: "The session goes on." }))],
    "s1/w": [{ kind: "text", id: "w-text", text: "Writing." }],
  };
  await renderView(p, "agent-view", av);
  await p.waitForSelector(".prompt-editor");
  await settled(p);
  const options = [{ optionId: "y", label: "Allow once", kind: "allow_once" }, { optionId: "n", label: "Reject", kind: "reject_once" }];
  const ask = (over) => ({ kind: "permissionRequested", patchbaySessionId: "s1", detail: "", facts: [], options, ...over });
  const patch = (...events) => p.evaluate((e) => window.__patch(e), events);
  const scroll = async (to) => {
    await p.$eval(".chat", (el, t) => (el.scrollTop = t === "end" ? el.scrollHeight : t), to);
    await p.waitForTimeout(150);
  };
  const answersSent = () => p.evaluate(() => window.__actions.filter((a) => a.kind.startsWith("resolve")));
  const inComposer = () => p.evaluate(() => document.activeElement?.closest(".prompt-editor") !== null);
  const focusedAsk = () => p.evaluate(() => document.activeElement?.closest("[data-ask]")?.getAttribute("data-ask") ?? null);
  const strip = p.locator(".ask-strip");

  // one arriving in view never shows a strip, not for a frame
  await p.evaluate(() => {
    window.__strips = 0;
    new MutationObserver(() => { if (document.querySelector(".ask-strip") !== null) window.__strips++; }).observe(document.body, { childList: true, subtree: true });
  });
  await patch(ask({ patchbayAskId: "ask-edit", title: "Edit config", call: { toolCallId: "e1", toolKind: "edit", locations: [{ path: "/ws/src/config.ts", line: 3 }], content: [{ kind: "text", text: "Raise it." }], diffs: {}, input: "{}" } }));
  await p.waitForSelector('[data-ask="ask-edit"]');
  await p.waitForTimeout(250);
  check("[ask-strip] a request whose card is in view shows no strip, not even in passing", (await p.evaluate(() => window.__strips)) === 0);
  await scroll(0);
  check("[ask-strip] scrolled away, it shows above the composer", (await strip.count()) === 1 && (await strip.locator(".line").innerText()) === "Edit config: /ws/src/config.ts");
  check("[ask-strip] directly above it, inside the panel", await p.evaluate(() => {
    const s = document.querySelector(".ask-strip").getBoundingClientRect();
    const box = document.querySelector(".prompt-editor").getBoundingClientRect();
    return s.bottom <= box.top && s.left >= 0 && s.right <= document.documentElement.clientWidth;
  }));
  check("[ask-strip] its card shows more than the line, so it offers the way there alone", (await strip.locator("[data-answer]").count()) === 0 && (await strip.locator('button:has-text("Go to")').count()) === 1);
  await p.screenshot({ path: `${OUT}/ask-strip.png` });
  await p.click(".prompt-editor");
  await p.keyboard.type("1");
  check("[ask-strip] a digit typed in the composer answers nothing", (await answersSent()).length === 0 && (await p.locator(".prompt-editor").innerText()).includes("1"));
  await p.keyboard.press("Backspace");
  await strip.locator('button:has-text("Go to")').click();
  await strip.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  check("[ask-strip] Go to brings the card into view with the keyboard on it, the strip gone", (await strip.count()) === 0 && (await focusedAsk()) === "ask-edit");
  const numbers = () => p.$$eval('[data-ask="ask-edit"] [data-answer]', (els) => els.map((el) => getComputedStyle(el, "::before").display));
  check("[ask-strip] its answers then show their numbers", (await numbers()).every((d) => d === "block"));
  await settled(p);
  await p.screenshot({ path: `${OUT}/ask-focused.png` });
  await p.keyboard.press("Escape");
  check("[ask-strip] Esc goes back to the composer and answers nothing", (await inComposer()) && (await answersSent()).length === 0);
  check("[ask-strip] the numbers go with the keyboard", (await numbers()).every((d) => d === "none"));
  await scroll(0);
  await strip.locator('button:has-text("Go to")').click();
  await p.waitForTimeout(150);
  await p.keyboard.press("3");
  check("[ask-strip] a number with no answer does nothing", (await answersSent()).length === 0 && (await focusedAsk()) === "ask-edit");
  await p.keyboard.press("2");
  check("[ask-strip] 2 picks the second answer, and the composer has the keyboard again", JSON.stringify(await answersSent()) === JSON.stringify([{ kind: "resolvePermission", patchbayAskId: "ask-edit", optionId: "n" }]) && (await inComposer()));

  // several waiting, the first from a sub-agent and whole on its line
  await patch(
    { kind: "permissionResolved", patchbaySessionId: "s1", patchbayAskId: "ask-edit", settlement: { status: "withdrawn" } },
    ask({ patchbayAskId: "ask-fits", title: "Delete", detail: "/ws/notes.txt", subagent: { id: "s1/w", title: "Write the notes" } }),
    { kind: "diffProposed", patchbaySessionId: "s1", patchbayAskId: "ask-write", file: "/ws/b.ts", additions: 1, deletions: 0, preview: [{ kind: "add", text: "b" }] },
  );
  await scroll(0);
  check("[ask-strip] of several, the first, and how many wait", (await strip.count()) === 1 && /1 of 2/.test(await strip.innerText()) && (await strip.locator(".line").innerText()) === "Delete: /ws/notes.txt");
  check("[ask-strip] it says which sub-agent asks", (await strip.locator(".asked-by", { hasText: "Write the notes" }).count()) === 1);
  check("[ask-strip] its line being all the card shows, it answers here", (await strip.locator("[data-answer]").allInnerTexts()).join("|") === "Allow once|Reject");
  await settled(p);
  await p.screenshot({ path: `${OUT}/ask-strip-answers.png` });
  await strip.locator('button:has-text("Go to")').focus();
  await p.keyboard.press("1");
  check("[ask-strip] 1 on the focused strip answers it", JSON.stringify((await answersSent()).at(-1)) === JSON.stringify({ kind: "resolvePermission", patchbayAskId: "ask-fits", optionId: "y" }) && (await inComposer()));
  await patch({ kind: "permissionResolved", patchbaySessionId: "s1", patchbayAskId: "ask-fits", settlement: { status: "withdrawn" } });
  await p.waitForTimeout(150);
  check("[ask-strip] answered, the next takes its place: a write, never answered from its line", (await strip.locator(".line").innerText()) === "File write: /ws/b.ts" && (await strip.locator("[data-answer]").count()) === 0 && !/ of /.test(await strip.innerText()));

  // inside a sub-agent's transcript, the session's requests are out of view
  await scroll("end");
  await strip.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  const gone = (await strip.count()) === 0;
  await p.click(".readout-strip .chip.subagents");
  await p.click('.subagents-panel .subagent-row:has-text("Write the notes") .open');
  await p.waitForSelector(".subagent-bar");
  await strip.waitFor({ timeout: 3000 }).catch(() => {});
  check("[ask-strip] a sub-agent's view has none of the session's cards, so the strip shows there", gone && (await strip.count()) === 1);
  await strip.locator('button:has-text("Go to")').click();
  await p.waitForSelector(".subagent-bar", { state: "detached", timeout: 3000 }).catch(() => {});
  await p.waitForTimeout(200);
  check("[ask-strip] Go to from there returns to the session, on the card", (await focusedAsk()) === "ask-write" && (await strip.count()) === 0);
  await p.keyboard.press("1");
  check("[ask-strip] 1 on a write card accepts it", JSON.stringify((await answersSent()).at(-1)) === JSON.stringify({ kind: "resolveDiff", patchbayAskId: "ask-write", accept: true }));

  // the chat left for the sessions list and back opens at its end, on the card
  await scroll(0);
  const away = (await strip.count()) === 1;
  for (const sessionsLayout of ["list", "chat"]) {
    await patch({ kind: "preferencesChanged", preferences: { ...av.preferences, sessionsLayout } });
    await p.waitForSelector(sessionsLayout === "list" ? ".sessions-home" : ".chat-body");
  }
  await p.waitForTimeout(250);
  check("[ask-strip] back from the sessions list, a card in view shows no strip", away && (await strip.count()) === 0);

  // a question: its fields take digits, its buttons take keys outside them
  await patch(
    { kind: "diffResolved", patchbaySessionId: "s1", patchbayAskId: "ask-write", settlement: { status: "withdrawn" } },
    { kind: "elicitationRequested", patchbaySessionId: "s1", patchbayAskId: "ask-q", message: "How many?", mode: "form", fields: [{ name: "n", type: "number", required: true }] },
  );
  await scroll(0);
  const before = (await answersSent()).length;
  await strip.locator('button:has-text("Go to")').click();
  await p.waitForTimeout(150);
  const field = p.locator('[data-ask="ask-q"] input');
  await field.click();
  await p.keyboard.type("12");
  check("[ask-strip] digits typed in a question's field are its answer's text", (await field.inputValue()) === "12" && (await answersSent()).length === before);
  check("[ask-strip] and no number shows on its buttons meanwhile", (await p.$$eval('[data-ask="ask-q"] [data-answer]', (els) => els.map((el) => getComputedStyle(el, "::before").display))).every((d) => d === "none"));
  await p.keyboard.press("Escape");
  check("[ask-strip] Esc leaves the field for the composer, the answer unsent", (await inComposer()) && (await answersSent()).length === before);
  await p.close();

  // narrow, everything long
  const n = await page(browser, Object.keys(THEMES)[0], { width: 260, height: 800 });
  await renderView(n, "agent-view", av);
  await n.waitForSelector(".prompt-editor");
  const LONGNAME = "an-extremely-long-unbreakable-name-that-goes-on-and-on-and-on";
  await n.evaluate((e) => window.__patch(e), [
    ask({ patchbayAskId: "n1", title: "Delete", detail: `/ws/${LONGNAME}/${LONGNAME}.txt`, subagent: { id: "s1/w", title: LONGNAME }, options: [...options, { optionId: "a", label: `Always allow ${LONGNAME}`, kind: "allow_always" }] }),
    ask({ patchbayAskId: "n2", title: "Other", detail: "x" }),
  ]);
  await n.$eval(".chat", (el) => (el.scrollTop = 0));
  await n.waitForSelector(".ask-strip", { timeout: 3000 }).catch(() => {});
  await settled(n);
  const fits = await n.evaluate(() => {
    const s = document.querySelector(".ask-strip");
    const W = document.documentElement.clientWidth;
    const line = s.querySelector(".line");
    return { inside: [s, ...s.querySelectorAll("*")].every((el) => el.getBoundingClientRect().right <= W + 0.5), whole: line.scrollWidth <= line.clientWidth };
  });
  check(`[ask-strip] at 260px everything stays inside, what is answered readable whole (${JSON.stringify(fits)})`, fits.inside && fits.whole);
  await n.screenshot({ path: `${OUT}/ask-strip-narrow.png` });
  await n.close();
}

// ── a failed turn says why under its turn line, in the error's own
// words (#80). Theme-independent. ──
if (runs("failed-turn")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "turnEnded",
        patchbaySessionId: "s1",
        blockId: "turn-err",
        startedAt: "2026-07-07T10:00:00Z",
        at: "2026-07-07T10:00:05Z",
        stopReason: "error",
        usage: null,
        error: "Internal error — process exited with code 1",
      },
    ]),
  );
  const line = await p.waitForSelector(".turn-error", { timeout: 3000 }).then((el) => el.textContent(), () => "");
  check(`a failed turn says why under its line ("${line}")`, line === "Internal error — process exited with code 1");
  // a terminal patchbay never ran says so, never "not started"; one a kill
  // ended names its signal (#80)
  await p.evaluate(() =>
    window.__patch([
      { kind: "toolCallUpserted", patchbaySessionId: "s1", blockId: "agent-run", title: "Run the agent's own command", status: "completed", toolKind: "execute", content: [{ kind: "terminal", terminalId: "agent-term-9" }] },
      { kind: "terminalStarted", patchbaySessionId: "s1", blockId: "term-block-killed", command: "sleep 60" },
      { kind: "terminalExited", patchbaySessionId: "s1", blockId: "term-block-killed", exitCode: null, signal: "SIGTERM" },
    ]),
  );
  // what the agent addressed to the model alone shows collapsed, a click away
  await p.evaluate(() =>
    window.__patch([{ kind: "agentPartAppended", patchbaySessionId: "s1", blockId: "part-model", part: { kind: "text", text: "context for the model", forModel: true }, thought: false }]),
  );
  const forModel = p.locator(".dim-line.for-model");
  check("content meant for the model shows collapsed, labeled so", (await forModel.filter({ hasText: "meant for the model" }).count()) === 1 && (await forModel.locator(".rendered").count()) === 0);
  await forModel.locator("button").click();
  check("a click shows it as it renders", (await forModel.locator(".rendered", { hasText: "context for the model" }).count()) === 1);
  await p.locator(".tool-hd", { hasText: "Run the agent's own command" }).locator(".codicon").first().click();
  const ghost = await p.waitForSelector(".ghost-terminal", { timeout: 3000 }).then((el) => el.textContent(), () => "");
  check(`a terminal patchbay didn't run says so ("${ghost}")`, ghost.includes("didn't run here"));
  check("a killed terminal names its signal", (await p.locator(".tool-hd", { hasText: "sleep 60" }).locator(".st", { hasText: "Killed by SIGTERM" }).count()) === 1);
  await p.close();
}

// ── a failure can be reported from where it is shown (#111): one control,
// the same on every surface, handing over what the surface said and what
// it concerns — the report itself is the host's. Theme-independent. ──
if (runs("report-failure")) {
  const theme0 = Object.keys(THEMES)[0];
  const reported = (p) => p.evaluate(() => window.__actions.filter((a) => a.kind === "reportFailure").at(-1)?.failure);
  const report = async (p, where) => {
    await p.locator(`[data-report-failure="${where}"]`).first().click();
    return reported(p);
  };

  // the chat: a turn that failed, in the agent's words, concerning the session's agent
  let p = await page(browser, theme0, { width: 420, height: 900 });
  const av = agentViewState({ live: false });
  await renderView(p, "agent-view", av);
  await p.waitForSelector(".prompt-editor");
  check("[report] no turn failed: no control to report one", (await p.locator('[data-report-failure="turn"]').count()) === 0);
  await p.evaluate(() =>
    window.__patch([
      { kind: "turnEnded", patchbaySessionId: "s1", blockId: "turn-err", startedAt: "2026-07-07T10:00:00Z", at: "2026-07-07T10:00:05Z", stopReason: "error", usage: null, error: "Overloaded" },
    ]),
  );
  await p.waitForSelector('[data-report-failure="turn"]');
  const turn = await report(p, "turn");
  const agentOfS1 = av.sessions.find((s) => s.id === "s1").patchbayAgentId;
  check(`[report] a failed turn hands over what it said and the session's agent (${JSON.stringify(turn)})`, turn?.where === "turn" && turn.said === "Overloaded" && turn.patchbayAgentId === agentOfS1);
  check("[report] the control says what it will do before it does it", ((await p.locator('[data-report-failure="turn"]').getAttribute("title")) ?? "").includes("for you to review and send"));

  // an agent that couldn't start: Patchbay's words around the agent's reason
  await p.evaluate((id) => window.__patch([{ kind: "chatConnectFailed", patchbayAgentId: id, reason: "spawn npx ENOENT" }]), agentOfS1);
  await p.waitForSelector('[data-report-failure="agentStart"]');
  const start = await report(p, "agentStart");
  check(`[report] an agent that couldn't start is reported as the pane says it (${JSON.stringify(start?.said)})`, start?.said.endsWith("couldn't start — spawn npx ENOENT") && start.patchbayAgentId === agentOfS1);
  await p.screenshot({ path: `${OUT}/report-failure-chat.png` });
  await p.close();

  // Settings: the registry that couldn't be read
  p = await page(browser, theme0, { width: 900, height: 900 });
  const st = settingsState();
  await renderView(p, "settings", st);
  await p.click("button[aria-expanded]"); // the add-agent tile, where the registry's state is told
  await p.evaluate(
    (agents) => window.__patch([{ kind: "registryChanged", agents, fetchedAt: "", reading: false, failure: { at: "2026-11-19T10:00:00Z", reason: "network error — read ECONNRESET" } }]),
    st.registryAgents,
  );
  await p.waitForSelector('[data-report-failure="registry"]');
  const registry = await report(p, "registry");
  check(
    `[report] a Settings failure is reported the same way, concerning no agent (${JSON.stringify(registry)})`,
    registry?.said === "The ACP registry couldn't be read: network error — read ECONNRESET" && registry.patchbayAgentId === undefined,
  );
  await p.close();
}

// ── Settings says what to do and keeps why a hover away: the add card's Add
// sits where the card begins, its standing notes behind one mark, and a
// pasted JSON shows the name agents will get; the matrix leaves an agent
// that hasn't connected here blank — nothing known is not "not declared".
// Theme-independent. ──
// every list takes the same keys (#198): the arrows go round, Page Up and
// Page Down move a page and stop at the ends, Home and End go to them — the
// composer's / list, a searched list, a select.
if (runs("list-keys")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  // the / list: its highlighted row by position
  await p.click(".prompt-editor");
  await p.keyboard.type("/");
  await p.waitForSelector(".pop .it.sel", { timeout: 3000 });
  const slashAt = () => p.$$eval(".pop .it", (rows) => rows.findIndex((r) => r.classList.contains("sel")));
  const slashCount = await p.locator(".pop .it").count();
  const slashMoves = [];
  for (const key of ["ArrowUp", "ArrowDown", "End", "Home", "PageDown", "PageUp"]) {
    await p.keyboard.press(key);
    slashMoves.push(await slashAt());
  }
  check(`[list keys] the / list: up from the first goes to the last, down from it back, End, Home, a page down and back (${JSON.stringify(slashMoves)} of ${slashCount})`,
    slashCount > 2 && JSON.stringify(slashMoves.slice(0, 4)) === JSON.stringify([slashCount - 1, 0, slashCount - 1, 0]) && slashMoves[4] > 0 && slashMoves[5] === 0);
  check("[list keys] …Home and End moved the list, the caret stayed behind the /", await p.evaluate(() => window.getSelection()?.anchorOffset === 1));
  await p.keyboard.press("Escape");
  await p.keyboard.press("Backspace");
  // a searched list (the model list) and a select (effort), forty models long
  const models = Array.from({ length: 40 }, (_, i) => ({ value: `m${i}`, name: `Model ${i}` }));
  await p.evaluate((options) =>
    window.__patch([{
      kind: "sessionKnobsSet",
      patchbaySessionId: "s1",
      knobs: [
        { id: "model", name: "Model", category: "model", type: "select", currentValue: "m0", options },
        { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "mid", name: "Mid" }, { value: "high", name: "High" }] },
      ],
    }]), models);
  await p.getByRole("combobox", { name: "Model" }).click();
  const list = p.locator('[data-slot="popover-content"]');
  await list.waitFor();
  const highlighted = () => list.locator('[cmdk-item][data-selected="true"] > span:nth-child(2)').textContent();
  const searched = [];
  for (const key of ["ArrowUp", "ArrowDown", "PageDown", "End", "PageDown", "Home"]) {
    await p.keyboard.press(key);
    searched.push(await highlighted());
  }
  check(`[list keys] the model list: round past the ends, a page, End, Home (${JSON.stringify(searched)})`,
    searched[0] === "Model 39" && searched[1] === "Model 0" && searched[2] !== "Model 0" && searched[2] !== "Model 1" && searched[3] === "Model 39" && searched[4] === "Model 39" && searched[5] === "Model 0");
  await p.keyboard.press("Escape");
  await p.locator(".input-foot [role=\"combobox\"]").nth(1).click();
  await p.waitForSelector('[data-slot="select-content"] [role="option"]');
  const focused = () => p.evaluate(() => document.activeElement?.textContent?.trim());
  await p.waitForFunction(() => document.activeElement?.getAttribute("role") === "option");
  const selected = [];
  for (const key of ["ArrowUp", "ArrowDown", "End", "Home"]) {
    await p.keyboard.press(key);
    selected.push(await focused());
  }
  check(`[list keys] a select: round past the ends, End, Home (${JSON.stringify(selected)})`, JSON.stringify(selected) === JSON.stringify(["High", "Low", "High", "Low"]));
  await p.close();
}

// an agent's model default is searched as the composer's model list is
// (#190): the same list, its agent-default entry first.
if (runs("model-defaults")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 900, height: 1000 });
  const st = settingsState();
  const agent = st.agents[0];
  const models = { knobs: [{ id: "model", name: "Model", category: "model", type: "select", values: [{ value: "opus", name: "Opus" }, { value: "sonnet", name: "Sonnet" }] }] };
  await renderView(p, "settings", { ...st, agentKnobs: { [agent.id]: models } });
  await p.locator(".card", { hasText: agent.name }).first().getByRole("button", { name: "Settings", exact: true }).click();
  const trigger = p.getByRole("combobox", { name: "Model" });
  await trigger.click();
  const list = p.locator('[data-slot="popover-content"]');
  const entries = await list.locator("[cmdk-item] > span:nth-child(2)").allTextContents();
  check(`[defaults] the model default is a search list, the agent's default first (${JSON.stringify(entries)})`, (await list.locator('[data-slot="command-input"]').count()) === 1 && JSON.stringify(entries) === JSON.stringify(["(agent default)", "Opus", "Sonnet"]));
  await list.locator('[data-slot="command-input"]').fill("son");
  await p.keyboard.press("Enter");
  const saved = await p.evaluate(() => window.__actions.filter((a) => a.kind === "addOrUpdateAgentConfig").at(-1));
  check(`[defaults] a pick saves the default (${JSON.stringify(saved?.config?.defaults)})`, saved?.config?.defaults?.model === "sonnet");
  await p.close();
}

if (runs("settings-forms")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 900, height: 1000 });
  const st = settingsState();
  await renderView(p, "settings", { ...st, section: "mcpServers" });
  const card = p.locator("[data-add-card]").first();
  if ((await card.count()) === 0) await p.click("button[aria-expanded]");
  await card.waitFor();
  await card.locator('button:has-text("Your own server")').click();
  const add = card.locator('button:text-is("Add")');
  const top = async (locator) => (await locator.first().boundingBox())?.y ?? -1;
  check(
    "[forms] Add sits in the card's first row, above every field",
    Math.abs((await top(add)) - (await top(card.locator('button[aria-label="Close this card"]')))) < 12 && (await top(add)) < (await top(card.locator('[role="radiogroup"]'))),
  );
  check("[forms] an add that can't go yet says why beside its button", (await card.locator(".row").first().innerText()).includes("a command is needed"));
  await card.locator('button[aria-label="About this form"]').hover();
  await p.waitForSelector('[role="tooltip"]');
  check("[forms] the form's standing notes sit behind its mark", (await p.locator('[role="tooltip"]').first().innerText()).includes("SecretStorage"));
  await p.mouse.move(0, 0);
  check("[forms] …and are not spelled out in the card", !(await card.innerText()).includes("SecretStorage"));
  await card.locator('[role="radio"]:has-text("JSON")').click();
  await card.locator('[aria-label="server JSON"]').fill('{"mcpServers": {"My Files": {"command": "npx", "args": ["-y", "files-server"]}}}');
  await card.locator(".note .font-mono").waitFor();
  check(
    `[forms] a pasted JSON shows the name agents will get ("${await card.locator(".note .font-mono").innerText()}")`,
    (await card.locator(".note .font-mono").innerText()) === "My_Files" && !(await add.isDisabled()),
  );
  await p.screenshot({ path: `${OUT}/settings-mcp-add-json.png` });

  // the matrix: an agent that hasn't connected in this window
  const never = { ...st.agents[0], id: "never", name: "Never Connected", status: "stopped", capabilities: undefined, protocolVersion: undefined, capabilitiesResetAt: undefined };
  await renderView(p, "settings", { ...st, section: "matrix", agents: [...st.agents, never] });
  await p.waitForSelector('[data-slot="table"]');
  const column = await p.locator('[data-slot="table"] thead th').evaluateAll((ths) => ths.findIndex((th) => th.textContent.includes("Never Connected")));
  const cells = await p.locator(`[data-slot="table"] tbody tr td:nth-child(${column + 1})`).evaluateAll((tds) => tds.map((td) => td.textContent.trim()));
  check(`[forms] an agent not connected here has blank cells — every one of ${cells.length}`, column > 0 && cells.length > 5 && cells.every((text) => text === ""));
  check("[forms] …and the legend says what blank means", (await p.locator(".legend").innerText()).includes("blank: not connected in this window"));
  check("[forms] an agent that has connected still shows what it didn't declare", (await p.locator('[data-slot="table"] .st-n').count()) > 0);
  await p.screenshot({ path: `${OUT}/settings-matrix-blank.png` });
  await p.close();
}

// ── a session's MCP chip says which of its servers is failing, and which
// it can't see into (#175): a failure the bridge saw for this session, the
// last check's where nothing nearer is known — each reportable — and "by
// agent" on one the agent connects to itself. Theme-independent. ──
if (runs("mcp-chip-failure")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  const mcpView = agentViewState({ live: false });
  const mcpAgent = mcpView.sessions.find((session) => session.id === "s1").patchbayAgentId;
  await renderView(p, "agent-view", mcpView);
  await p.waitForSelector(".prompt-editor");
  const at = "2026-11-19T10:00:00.000Z";
  const servers = [
    { id: "gh", name: "github", workspaces: "auto" },
    { id: "docs", name: "docs", workspaces: "auto", unreachable: { at, reason: "connect ECONNREFUSED 127.0.0.1:9" } },
    { id: "files", name: "files", workspaces: "auto" },
  ];
  const given = (failing) =>
    p.evaluate(
      ([list, f]) =>
        window.__patch([
          { kind: "mcpServersListed", servers: list },
          { kind: "sessionMcpChanged", patchbaySessionId: "s1", mcp: { given: ["patchbay:editor", "gh", "docs", "files"], added: [], bridged: ["gh", "docs"], failing: f } },
        ]),
      [servers, failing],
    );
  await given({});
  const chip = p.locator(".ctx-chip", { hasText: "MCP server" });
  await chip.waitFor();
  check("[mcp chip] a server the last check found unreachable marks the chip", (await chip.locator("[data-mcp-failing]").count()) === 1);
  await given({ gh: { at, reason: "HTTP 401 — unauthorized" } });
  await chip.click();
  const row = (name) => p.locator(`[data-mcp-row="${name}"]`);
  await row("github").waitFor();
  check(
    "[mcp chip] a server failing for this session says so, with the reason",
    (await row("github").locator('[data-mcp-failure="session"]').innerText()).includes("failing for this session: HTTP 401 — unauthorized"),
  );
  check("[mcp chip] the last check's failure stands where the session knows nothing nearer", (await row("docs").locator('[data-mcp-failure="check"]').innerText()).includes("ECONNREFUSED"));
  check(
    "[mcp chip] one the agent connects to itself is marked, and the chip says what that means — the bridged ones and the built-in are not",
    (await row("files").innerText()).includes("by agent") &&
      !(await row("github").innerText()).includes("by agent") &&
      !(await row("patchbay").innerText()).includes("by agent") &&
      (await p.locator('[data-slot="popover-content"]').innerText()).includes("tells Patchbay nothing of whether they work"),
  );
  check("[mcp chip] a server with nothing known against it shows no failure", (await row("files").locator("[data-mcp-failure]").count()) === 0);
  await row("github").locator("[data-report-failure]").click();
  const reported = await p.evaluate(() => window.__actions.filter((a) => a.kind === "reportFailure").at(-1)?.failure);
  check(
    `[mcp chip] the failure is reported from its row, naming its server (${JSON.stringify(reported)})`,
    reported?.where === "mcpSession" && reported.patchbayMcpServerId === "gh" && reported.said === "github: failing for this session: HTTP 401 — unauthorized",
  );
  // the composer is the session's as much as its chat is: the report names the session's agent
  check(`[mcp chip] …and the session's agent, though the chip sits in the composer (${reported?.patchbayAgentId})`, reported?.patchbayAgentId === mcpAgent);
  await p.screenshot({ path: `${OUT}/mcp-chip-failure.png` });
  // the popover with its failures stays inside a narrow panel — it follows
  // the panel's width a moment after it changes
  await p.setViewportSize({ width: 260, height: 800 });
  const fits = await p
    .waitForFunction(
      () => {
        const box = document.querySelector('[data-slot="popover-content"]')?.getBoundingClientRect();
        return box !== undefined && box.left >= 0 && box.right <= document.documentElement.clientWidth;
      },
      null,
      { timeout: 3000 },
    )
    .then(() => true, () => false);
  check("[mcp chip] the popover with its failures fits a narrow panel", fits);
  await p.close();
}

// ── what an agent says of its options and its plan reaches the user:
// same-named options told apart, each option's description in the list,
// a plan entry's priority (#80). Theme-independent. ──
if (runs("options-and-plan")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "sessionKnobsSet",
        patchbaySessionId: "s1",
        knobs: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "deep",
            options: [
              { value: "fast", name: "Sonnet", description: "Fast" },
              { value: "deep", name: "Sonnet", description: "Deep" },
              { value: "opus", name: "Opus", description: "Most capable" },
              { group: "openai", name: "OpenAI", options: [{ value: "gpt-5", name: "GPT-5" }] },
            ],
          },
        ],
      },
      {
        kind: "planUpdated",
        patchbaySessionId: "s1",
        plan: {
          planId: null,
          type: "items",
          entries: [
            { content: "ship it", status: "in_progress", priority: "high" },
            { content: "tell people", status: "pending" },
          ],
        },
      },
    ]),
  );
  const trigger = p.locator('.input-foot [role="combobox"]');
  check(`a same-named option shows its description in the pill ("${(await trigger.textContent())?.trim()}")`, (await trigger.textContent())?.includes("Sonnet · Deep") === true);
  // the model list searches (#190): a search, always shown, that narrows the
  // list by name, description and group, and picks nothing until a pick
  const list = p.locator('[data-slot="popover-content"]');
  const shown = () => list.locator("[cmdk-item] > span:nth-child(2)").allTextContents();
  const search = list.locator('[data-slot="command-input"]');
  const sentKnobs = () => p.evaluate(() => window.__actions.filter((a) => a.kind === "setSessionKnob").length);
  const before = await sentKnobs();
  await trigger.click();
  check("the model list opens with its search field, the cursor in it", (await search.count()) === 1 && (await search.evaluate((el) => el === document.activeElement)));
  const described = await list.locator(".select-item-description").allTextContents();
  check(`an option's description shows in the list, unless its label already carries it (${JSON.stringify(described)})`, JSON.stringify(described) === JSON.stringify(["Most capable"]));
  check("a group keeps its heading", (await list.locator("[cmdk-group-heading]", { hasText: "OpenAI" }).count()) === 1);
  await list.screenshot({ path: `${OUT}/knob-options-described.png` });
  await search.fill("openai");
  check(`typing narrows the list by a group's name (${JSON.stringify(await shown())})`, JSON.stringify(await shown()) === JSON.stringify(["GPT-5"]));
  await search.fill("capable");
  check(`…and by a description (${JSON.stringify(await shown())})`, JSON.stringify(await shown()) === JSON.stringify(["Opus"]));
  await search.fill("opcap"); // o-p of Opus, c-a-p of its "capable": letters, not a word
  check(`…by words, never by letters scattered across an entry (${JSON.stringify(await shown())})`, (await shown()).length === 0);
  await search.fill("zzz");
  const empty = (await list.locator("[cmdk-empty]").textContent())?.trim();
  check(`…and says so when nothing matches ("${empty}")`, empty === "No model matches “zzz”");
  await list.screenshot({ path: `${OUT}/knob-search-empty.png` });
  await p.keyboard.press("Escape");
  check("closing the list picks nothing", (await list.count()) === 0 && (await trigger.textContent())?.includes("Sonnet · Deep") === true && (await sentKnobs()) === before);
  await trigger.click();
  check("each open starts from the whole list", (await search.inputValue()) === "" && (await shown()).length === 4);
  await search.fill("gpt");
  await p.keyboard.press("Enter");
  const picked = await p.evaluate(() => window.__actions.filter((a) => a.kind === "setSessionKnob").at(-1));
  check("a pick sends the model", picked?.knobId === "model" && picked?.value === "gpt-5" && (await list.count()) === 0);
  await p.click(".readout-strip .chip.plan");
  check("a plan entry shows its priority", (await p.locator(".plan-panel .prio", { hasText: "high" }).count()) === 1);
  // a speed option shows its icon in place of its name, beside its switch,
  // and is named with its state by its tooltip (#189)
  const speed = (on) => ({
    kind: "sessionKnobsSet",
    patchbaySessionId: "s1",
    knobs: [
      { id: "model", name: "Model", category: "model", type: "select", currentValue: "opus", options: [{ value: "opus", name: "Opus" }] },
      { id: "fast", name: "Fast mode", category: "speed", type: "boolean", currentValue: on },
    ],
  });
  await p.evaluate((patch) => window.__patch([patch]), speed(true));
  const fast = p.getByRole("switch", { name: "Fast mode" });
  const field = p.locator(".input-foot .knob", { has: fast });
  await field.waitFor(); // the patch renders on the page's next frame
  check("the model option shows the model icon", (await p.locator(".input-foot .knob .codicon-sparkle").count()) === 1);
  check("fast mode is the speed icon and its switch, its name not written", (await field.locator(".codicon-zap").count()) === 1 && !(await field.innerText()).includes("Fast mode"));
  check("…the switch on", (await fast.getAttribute("aria-checked")) === "true");
  await field.hover();
  const tip = (await p.locator('[data-slot="tooltip-content"]').first().textContent())?.trim();
  check(`…named with its state by its tooltip ("${tip}")`, tip?.startsWith("Fast mode: on") === true);
  await p.locator(".input-foot").screenshot({ path: `${OUT}/knob-speed-on.png` });
  await p.mouse.move(0, 0);
  await p.evaluate((patch) => window.__patch([patch]), speed(false));
  check("…and off, its icon still there", (await fast.getAttribute("aria-checked")) === "false" && (await field.locator(".codicon-zap").count()) === 1);
  await p.close();
}

// ── a held prompt shows the chips it carries (#83). Theme-independent. ──
if (runs("held-prompt")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  const chip = (id) => ({ id, kind: "selection", label: `Selection ${id}`, content: "x" });
  await p.evaluate(
    (chips) => window.__patch([{ kind: "promptQueued", patchbaySessionId: "s1", prompt: { id: "q1", text: "held words", chips } }]),
    [chip("A"), chip("B")],
  );
  const att = await p.waitForSelector(".queue-row .att", { timeout: 3000 }).then(async (el) => ({ text: (await el.textContent()).trim(), title: await el.getAttribute("title") }), () => null);
  check(`a held prompt shows the chips it carries (${JSON.stringify(att)})`, att?.text === "2" && att.title === "Selection A, Selection B");
  // words a Stop paused (#196): the front row says why it waits and sends
  // by its own Send; the row behind it just waits
  await p.evaluate(() =>
    window.__patch([
      { kind: "promptQueueCleared", patchbaySessionId: "s1" },
      { kind: "promptQueued", patchbaySessionId: "s1", prompt: { id: "q1", text: "held one", stopped: true } },
      { kind: "promptQueued", patchbaySessionId: "s1", prompt: { id: "q2", text: "held two" } },
    ]),
  );
  const paused = p.locator(".queue-row.stopped");
  check(`the front of what a Stop paused says why it waits ("${(await paused.locator(".why").textContent())?.trim()}")`, (await paused.count()) === 1 && (await paused.locator(".why").textContent())?.trim() === "stopped —" && (await paused.textContent())?.includes("held one") === true);
  check("…and only it has a Send", (await p.locator('.queue-row [title="Send"]').count()) === 1);
  await p.locator(".queue-band").screenshot({ path: `${OUT}/queue-stopped.png` });
  await paused.locator('[title="Send"]').click();
  const sentHeld = await p.evaluate(() => window.__actions.at(-1));
  check("…which sends those words", sentHeld?.kind === "sendHeldPrompt" && sentHeld?.promptId === "q1");
  await p.close();
}

// ── an attachment sits in the words (#163, #147): staged, its token lands at
// the caret; a deleted token stays deleted; cut and paste move it; the
// prompt is sent with each attachment at its place. Theme-independent. ──
if (runs("attachments")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 700 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  // The host's two halves of an attach: the chip arrives staged, and, once
  // the box says it gave the chip its token, is marked placed.
  const stage = async (chip) => {
    await p.evaluate((c) => window.__patch([{ kind: "contextChipAdded", patchbaySessionId: "s1", chip: c }]), chip);
    await p.waitForFunction((id) => window.__actions.some((a) => a.kind === "markChipsPlaced" && a.chipIds.includes(id)), chip.id);
    await p.evaluate((id) => window.__patch([{ kind: "contextChipsPlaced", patchbaySessionId: "s1", chipIds: [id] }]), chip.id);
  };
  const tokens = () => p.$$eval(".input-shell .chip-token", (els) => els.map((el) => el.textContent));
  await p.click(".prompt-editor");
  await p.keyboard.type("in ");
  await stage({ id: "sel", kind: "selection", label: "Selection: /ws/src/xyz.go:12-34", content: "func abc() {}", sourceUri: "file:///ws/src/xyz.go#L12-34" });
  await p.waitForSelector(".input-shell .chip-token");
  await p.keyboard.type("rename abc, as in ");
  await stage({ id: "img", kind: "image", label: "Image: shot.png", content: "AAAA", mimeType: "image/png" });
  await p.waitForFunction(() => document.querySelectorAll(".input-shell .chip-token").length === 2);
  check(`a staged attachment's token lands at the caret, named as the user knows it (${JSON.stringify(await tokens())})`, JSON.stringify(await tokens()) === JSON.stringify(["@xyz.go:12-34", "@shot.png"]));
  // an image token's hover shows the image; a file's says where it is
  await p.hover('.input-shell .chip-token:has-text("@shot.png")');
  const preview = await p.waitForSelector('[data-slot="tooltip-content"] img.image-preview', { timeout: 3000 }).then(() => true, () => false);
  await p.hover(".hdr");
  const closed = await p.waitForSelector('[data-slot="tooltip-content"]', { state: "detached", timeout: 3000 }).then(() => true, () => false);
  check(`an image token's hover shows the image, and leaving it closes the preview (${preview}, ${closed})`, preview && closed);
  // the keyboard's way to it: the caret right after the token shows it too
  await p.keyboard.press("ArrowLeft");
  const byCaret = await p.waitForSelector('[data-slot="tooltip-content"] img.image-preview', { timeout: 3000 }).then(() => true, () => false);
  await p.keyboard.press("ArrowRight");
  const caretLeft = await p.waitForSelector('[data-slot="tooltip-content"]', { state: "detached", timeout: 3000 }).then(() => true, () => false);
  check(`the caret right after an image token shows the image, and moving on closes it (${byCaret}, ${caretLeft})`, byCaret && caretLeft);
  // deleted, it stays deleted — the next attachment is the only one added
  await stage({ id: "gone", kind: "attachment", label: "File: notes.txt", name: "notes.txt", path: "/home/u/notes.txt" });
  await p.waitForFunction(() => document.querySelectorAll(".input-shell .chip-token").length === 3);
  await p.keyboard.press("Backspace");
  await p.keyboard.press("Backspace");
  await stage({ id: "dir", kind: "attachment", label: "File: research", name: "research", path: "/home/u/research" });
  await p.waitForSelector('.input-shell .chip-token:has-text("@research")');
  check("a file or folder token's hover says where it is", (await p.getAttribute('.input-shell .chip-token:has-text("@research")', "title")) === "/home/u/research");
  check(`a deleted token is not put back when another attachment arrives (${JSON.stringify(await tokens())})`, JSON.stringify(await tokens()) === JSON.stringify(["@xyz.go:12-34", "@shot.png", "@research"]));
  // an undo brings a deleted token back
  await p.keyboard.press("Backspace");
  await p.keyboard.press("Backspace");
  const without = (await tokens()).length;
  await p.keyboard.press("Control+z");
  await p.keyboard.press("Control+z");
  check(`an undo brings a deleted token back (${without} → ${(await tokens()).length})`, without === 2 && (await tokens()).length === 3);
  // cut and paste keep the tokens: they are still attachments, in order
  await p.keyboard.press("Control+a");
  await p.keyboard.press("Control+x");
  const emptied = (await tokens()).length;
  await p.keyboard.press("Control+v");
  await p.waitForFunction(() => document.querySelectorAll(".input-shell .chip-token").length === 3, null, { timeout: 3000 }).catch(() => {});
  check(`cut and paste keep the tokens (${emptied} → ${JSON.stringify(await tokens())})`, emptied === 0 && JSON.stringify(await tokens()) === JSON.stringify(["@xyz.go:12-34", "@shot.png", "@research"]));
  await p.screenshot({ path: `${OUT}/composer-attachments.png` });
  await p.keyboard.press("Enter");
  const sent = await p.evaluate(() => window.__actions.filter((a) => a.kind === "sendPrompt").at(-1));
  const shape = (sent?.parts ?? []).map((part) => (part.kind === "chip" ? `<${part.id}>` : part.kind === "text" ? part.text : part.kind)).join("");
  check(`the prompt is sent with each attachment at its place (${JSON.stringify(shape)})`, shape.replace(/\s+/g, " ").trim() === "in <sel> rename abc, as in <img> <dir>");
  // the + menu links files or a folder
  await p.click(".ctx-add");
  await p.click('[data-slot="popover-content"] .it:has-text("Attach folder")');
  await p.click(".ctx-add");
  await p.click('[data-slot="popover-content"] .it:has-text("Attach files")');
  const picks = await p.evaluate(() => window.__actions.filter((a) => a.kind === "addFilePickerContext").map((a) => a.pick));
  check(`the + menu attaches files or a folder (${JSON.stringify(picks)})`, JSON.stringify(picks) === JSON.stringify(["folder", "files"]));
  check("no attachment chip sits above the input", (await p.$$(".ctx-row .ctx-chip .x")).length === 0);
  await p.close();
}

// ── the sessions drawer finds a session (#98) and opens one apart (#133):
// by a word of its title or — where its conversation is loaded here — of
// what was said; narrowed to one agent's; each row saying whether it is
// loaded; a tab and its pin (#217) from the row while it is pointed at, and
// those and a window from the menu always. Theme-independent. ──
if (runs("sessions-drawer")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.click('button[aria-label="Sessions"]');
  await p.waitForSelector(".drawer .s-row");
  const readsOnOpen = await p.evaluate(() => window.__actions.filter((a) => a.kind === "syncSessions").length);
  check(`[sessions] opening the drawer reads the agents' sessions once (${readsOnOpen})`, readsOnOpen === 1);
  const titles = () => p.$$eval(".drawer .s-row .nm", (els) => els.map((el) => el.textContent));
  const shownLine = () => p.$eval(".drawer .s-shown", (el) => el.textContent.trim());
  const loadedRows = await p.$$eval(".drawer .s-row", (rows) => rows.filter((r) => r.querySelector(".sub")?.textContent.includes("· loaded")).map((r) => r.querySelector(".nm").textContent));
  check(
    `[sessions] the drawer says how many sessions it holds and how many are loaded, and each loaded row says so (${await shownLine()}; ${loadedRows})`,
    (await shownLine()) === "4 sessions · 2 loaded" && JSON.stringify(loadedRows.sort()) === JSON.stringify(["find foo", "migrate the schema"]),
  );
  const find = p.locator('.drawer [aria-label="Find a session"]');
  await find.fill("RELEASE");
  check(`[sessions] a word of a title finds the session, loaded or not (${await titles()})`, JSON.stringify(await titles()) === '["write the release notes"]' && (await shownLine()) === "1 of 4 sessions · 2 loaded");
  await find.fill("fix it");
  await p.waitForSelector(".drawer .s-row .found");
  const found = await p.$eval(".drawer .s-row .found", (el) => el.textContent);
  check(`[sessions] a word of what was said finds the session whose conversation is here, showing where ("${found}")`, JSON.stringify(await titles()) === '["find foo"]' && found.includes("fix it"));
  await find.fill("no such words anywhere");
  check("[sessions] nothing found says a conversation is searched only where it is loaded", (await p.locator(".drawer .s-row .sub", { hasText: "searched only where it is loaded" }).count()) === 1);
  await find.fill("");
  await p.locator('.drawer [aria-label="Sessions of which agent"]').click();
  await p.locator('[role="option"]:has-text("Augment")').click();
  check("[sessions] narrowed to one agent's, only its sessions are listed", (await titles()).length === 0 && (await shownLine()) === "0 of 4 sessions · 2 loaded");
  await p.locator('.drawer [aria-label="Sessions of which agent"]').click();
  await p.locator('[role="option"]:has-text("all agents")').click();
  // the row's icons (#217): none at rest but a pinned row's pin; pointed at,
  // or the keyboard on one of its buttons, the tab and the pin
  const row = p.locator(".drawer .s-row", { hasText: "refactor bar" });
  // out of sight is clipped away, not gone: Tab still reaches it
  const iconsOf = (r) =>
    r.locator('button[aria-label]:not([aria-label="Session actions"])').evaluateAll((els) =>
      els.filter((el) => getComputedStyle(el.parentElement).clipPath === "none").map((el) => el.getAttribute("aria-label")),
    );
  const is = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  await p.mouse.move(0, 0);
  const atRest = await iconsOf(row);
  await row.hover();
  const pointedAt = await iconsOf(row);
  check(
    `[sessions] a row's icons come when it is pointed at (${atRest} → ${pointedAt})`,
    is(atRest, []) && is(pointedAt, ["Open in tab", "Pin"]),
  );
  await row.locator('button[aria-label="Open in tab"]').click();
  await p.mouse.move(0, 0);
  check(`[sessions] …and go when the pointer leaves, after a click too (${await iconsOf(row)})`, is(await iconsOf(row), []));
  await find.focus();
  const reached = [];
  for (let i = 0; i < 12 && reached.at(-1) !== "Session actions"; i++) {
    await p.keyboard.press("Tab");
    const label = await row.evaluate((el) => (el.contains(document.activeElement) ? (document.activeElement.getAttribute("aria-label") ?? "row") : null));
    if (label !== null) reached.push(label);
  }
  check(`[sessions] the keyboard reaches each of them, which shows them (${reached}; ${await iconsOf(row)})`, is(reached, ["row", "Open in tab", "Pin", "Session actions"]) && is(await iconsOf(row), ["Open in tab", "Pin"]));
  await row.hover();
  await row.locator('button[aria-label="Pin"]').click();
  // a pinned one: first in the list, its pin on view at rest, one click from gone
  const order = await titles();
  await p.evaluate(() => window.__patch([{ kind: "sessionRefreshed", patchbaySessionId: "s4", pinned: true }]));
  await p.mouse.move(0, 0);
  const pinnedRow = p.locator(".drawer .s-row", { hasText: "write the release notes" });
  await find.focus();
  const pinnedOrder = await titles();
  check(
    `[sessions] a pinned session comes first, the rest as they were (${order} → ${pinnedOrder})`,
    is(pinnedOrder, ["write the release notes", ...order.filter((t) => t !== "write the release notes")]),
  );
  check(`[sessions] …its pin on view at rest (${await iconsOf(pinnedRow)})`, is(await iconsOf(pinnedRow), ["Unpin"]) && is(await iconsOf(row), []));
  const pinLeft = () => pinnedRow.locator('button[aria-label="Unpin"]').evaluate((el) => Math.round(el.getBoundingClientRect().left));
  const restAt = await pinLeft();
  await p.screenshot({ path: `${OUT}/sessions-drawer-pinned.png` });
  await pinnedRow.hover();
  check(`[sessions] …and where it was when the row is pointed at (${restAt}, ${await pinLeft()})`, restAt === (await pinLeft()));
  await pinnedRow.locator('button[aria-label="Unpin"]').click();
  await pinnedRow.locator('button[aria-label="Session actions"]').click();
  const entriesOf = (page) => page.$$eval('[data-slot="dropdown-menu-content"] [role="menuitem"]', (els) => els.map((el) => el.textContent.trim()));
  const pinnedEntries = await entriesOf(p);
  await p.keyboard.press("Escape");
  await row.locator('button[aria-label="Session actions"]').click();
  const entries = await entriesOf(p);
  check(
    `[sessions] the menu holds every way: tab, window, pin (${entries.slice(0, 3)}; ${pinnedEntries[2]})`,
    is(entries.slice(0, 3), ["Open in tab", "Open in new window", "Pin"]) && pinnedEntries[2] === "Unpin",
  );
  await p.locator('[role="menuitem"]', { hasText: "Open in new window" }).click();
  await row.locator('button[aria-label="Session actions"]').click();
  await p.locator('[role="menuitem"]', { hasText: /^Pin$/ }).click();
  const did = await p.evaluate(() => window.__actions.filter((a) => a.kind === "detachSession" || a.kind === "pinSession").map((a) => `${a.patchbaySessionId}:${a.into ?? (a.pinned ? "pin" : "unpin")}`));
  check(`[sessions] each does what it says (${did})`, is(did, ["s2:tab", "s2:pin", "s4:unpin", "s2:window", "s2:pin"]));
  await p.mouse.move(0, 0);
  await p.screenshot({ path: `${OUT}/sessions-drawer-find.png` });
  // unpinned from the keyboard, the row moves down and keeps the focus
  await pinnedRow.locator('button[aria-label="Unpin"]').focus();
  await p.evaluate(() => window.__patch([{ kind: "sessionRefreshed", patchbaySessionId: "s4", pinned: false }]));
  await pinnedRow.locator('button[aria-label="Pin"]').waitFor();
  const kept = await pinnedRow.evaluate((el) => el.contains(document.activeElement) && document.activeElement.getAttribute("aria-label"));
  check(`[sessions] unpinned, its row moves back and the keyboard stays on its pin (${(await titles()).at(-1)}; ${kept})`, (await titles()).at(-1) === "write the release notes" && kept === "Pin");
  // beside the chat's own title too
  await p.keyboard.press("Escape");
  const titleRow = p.locator(".sess-row");
  const titleRest = await iconsOf(titleRow);
  await p.evaluate(() => window.__patch([{ kind: "sessionRefreshed", patchbaySessionId: "s1", pinned: true }]));
  const titlePinned = await iconsOf(titleRow);
  await titleRow.hover();
  check(
    `[sessions] the chat's title row shows the same (${titleRest}; pinned ${titlePinned}; pointed at ${await iconsOf(titleRow)})`,
    is(titleRest, []) && is(titlePinned, ["Unpin"]) && is(await iconsOf(titleRow), ["Open in tab", "Unpin"]),
  );
  await p.close();
  // a narrow row too, its text wrapping: nothing of it moves as it is
  // pointed at — the icons lie over the text's end, which fades beneath them
  const narrow = await page(browser, Object.keys(THEMES)[0], { width: 280, height: 900 });
  await renderView(narrow, "agent-view", agentViewState({ live: false }));
  await narrow.click('button[aria-label="Sessions"]');
  await narrow.waitForSelector(".drawer .s-row");
  const narrowRow = narrow.locator(".drawer .s-row", { hasText: "refactor bar" });
  await narrow.mouse.move(0, 0);
  await narrow.evaluate(() => window.__patch([{ kind: "sessionRefreshed", patchbaySessionId: "s2", title: "refactor bar so that every reader takes the same path" }]));
  await narrow.locator(".drawer .nm", { hasText: "every reader" }).waitFor();
  const narrowRest = await iconsOf(narrowRow);
  const placed = () =>
    narrow.$$eval(".drawer .s-row, .drawer .s-row-pick, .drawer .s-row .nm", (els) => els.map((el) => [el.getBoundingClientRect().top, el.getBoundingClientRect().width, el.getBoundingClientRect().height].map(Math.round).join()).join(" "));
  // the drawer drops into place as it opens
  await narrow.locator(".drawer").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const placedRest = await placed();
  await narrowRow.hover();
  const placedPointedAt = await placed();
  check(`[sessions] pointing at a narrow row moves nothing in the list${placedPointedAt === placedRest ? "" : ` (${placedRest} → ${placedPointedAt})`}`, placedPointedAt === placedRest);
  const fade = await narrowRow.locator(".nm").evaluate((el) => {
    const text = el.parentElement.getBoundingClientRect();
    const icon = el.closest(".s-row").querySelector('button[aria-label="Open in tab"]').getBoundingClientRect();
    return { clear: Number(/(?:transparent|rgba\(0, 0, 0, 0\)) (\d+)px/.exec(getComputedStyle(el.parentElement).maskImage)?.[1] ?? 0), covered: Math.round(text.right - icon.left) };
  });
  check(`[sessions] …and its text is gone where an icon lies over it (${JSON.stringify(fade)})`, fade.covered > 0 && fade.clear >= fade.covered && fade.clear - fade.covered <= 4);
  const menuRight = await narrowRow.locator('button[aria-label="Session actions"]').evaluate((el) => el.getBoundingClientRect().right);
  check(`[sessions] a narrow row shows them the same way, inside it (${narrowRest} → ${await iconsOf(narrowRow)}; menu ends at ${menuRight})`, is(narrowRest, []) && is(await iconsOf(narrowRow), ["Open in tab", "Pin"]) && menuRight <= 280);
  await narrow.screenshot({ path: `${OUT}/sessions-drawer-narrow-pointed.png` });
  await narrow.close();
}

// ── a session renamed where its title shows (#194): Rename in the menu only
// where the agent declares a title it stores; the title becomes its field,
// focused and selected; Enter sends what was typed, Escape keeps the title,
// a blank or unchanged one sends nothing — in the drawer too, where an
// Escape ends the edit and leaves the drawer open, and typing never picks
// the row. Theme-independent. ──
if (runs("rename")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  const state = agentViewState({ live: false });
  await renderView(p, "agent-view", state);
  await p.waitForSelector(".sess-row");
  const menuOf = async (scope) => {
    await scope.locator('button[aria-label="Session actions"]').first().click();
    const items = await p.$$eval('[data-slot="dropdown-menu-content"] [role="menuitem"]', (els) => els.map((el) => el.textContent.trim()));
    return items;
  };
  const activeRow = p.locator(".sess-row");
  check("[rename] an agent that declares no title it stores offers no Rename", !(await menuOf(activeRow)).includes("Rename"));
  await p.keyboard.press("Escape");
  const matrix = Object.fromEntries(CAPABILITY_ROWS.map((row) => [row, { declared: row === "session.title", used: false }]));
  await p.evaluate((agent) => window.__patch([{ kind: "agentUpserted", agent }]), { ...state.agents[0], capabilities: matrix });
  const renames = () => p.evaluate(() => window.__actions.filter((a) => a.kind === "renameSession"));
  const rename = async (scope) => {
    await menuOf(scope);
    await p.locator('[role="menuitem"]:has-text("Rename")').click();
  };
  const field = activeRow.locator('input[aria-label="Session title"]');
  await rename(activeRow);
  const focus = await field.evaluate((el) => ({ focused: document.activeElement === el, from: el.selectionStart, to: el.selectionEnd, value: el.value }));
  check(`[rename] Rename turns the title into its field — focused, the title selected (${JSON.stringify(focus)})`, focus.focused && focus.from === 0 && focus.to === focus.value.length && focus.value === "find foo");
  await field.fill("Investigate OAuth timeout");
  await p.screenshot({ path: `${OUT}/rename-row.png` });
  await field.press("Enter");
  check(
    `[rename] Enter sends the title typed, and the field ends (${JSON.stringify(await renames())})`,
    JSON.stringify(await renames()) === JSON.stringify([{ kind: "renameSession", patchbaySessionId: "s1", title: "Investigate OAuth timeout" }]) &&
      (await field.count()) === 0,
  );
  await rename(activeRow);
  await field.fill("not this");
  await field.press("Escape");
  check("[rename] Escape keeps the title — nothing sent", (await renames()).length === 1 && (await field.count()) === 0);
  await rename(activeRow);
  await field.fill("   ");
  await field.press("Enter");
  await rename(activeRow);
  await field.press("Enter");
  check("[rename] a blank or unchanged title sends nothing", (await renames()).length === 1);
  // the host moves the active session while a title is typed: the edit
  // belongs to the session it began on, never to the next one shown
  await rename(activeRow);
  await field.fill("meant for find foo");
  await p.evaluate(() => window.__patch([{ kind: "sessionActivated", patchbaySessionId: "s3" }]));
  await p.waitForFunction(() => document.querySelector(".sess-row .sess-title")?.textContent === "migrate the schema", null, { timeout: 3000 }).catch(() => {});
  const carried = (await renames()).filter((a) => a.patchbaySessionId === "s3");
  check(
    `[rename] an edit begun on one session never carries to the next one shown (${await field.count()} field, ${JSON.stringify(carried)})`,
    (await field.count()) === 0 && carried.length === 0,
  );
  await p.evaluate(() => window.__patch([{ kind: "sessionActivated", patchbaySessionId: "s1" }]));
  await p.click('button[aria-label="Sessions"]');
  await p.waitForSelector(".drawer .s-row");
  const row = p.locator(".drawer .s-row", { hasText: "refactor bar" });
  // the row's title is the field's value now — no longer its text
  const rowField = p.locator('.drawer .s-row input[aria-label="Session title"]');
  await rename(row);
  await rowField.fill("not this");
  await rowField.press("Escape");
  check("[rename] in the drawer, Escape ends the edit and the drawer stays", (await p.locator(".drawer").count()) === 1 && (await rowField.count()) === 0 && (await renames()).length === 1);
  const picks = () => p.evaluate(() => window.__actions.filter((a) => a.kind === "switchSession").length);
  const picked = await picks();
  await rename(row);
  await rowField.fill("Refactor the bar");
  await p.screenshot({ path: `${OUT}/rename-drawer.png` });
  await rowField.press("Enter");
  check(
    `[rename] a drawer row's Enter renames that session and never picks it (${JSON.stringify((await renames()).at(-1))})`,
    JSON.stringify((await renames()).at(-1)) === JSON.stringify({ kind: "renameSession", patchbaySessionId: "s2", title: "Refactor the bar" }) && (await picks()) === picked,
  );
  await p.close();
}

// ── prompt suggestions (#187): what the agent predicts, offered in the
// empty box — Tab takes it, or opens the list when there are more; taking
// one only fills the box. Theme-independent. ──
if (runs("suggestions")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  const offer = (suggestions) => p.evaluate((s) => window.__patch([{ kind: "promptSuggestionsUpdated", patchbaySessionId: "s1", suggestions: s }]), suggestions);
  const ghost = () => p.locator(".prompt-placeholder.suggestion .suggestion-text").textContent({ timeout: 2000 }).catch(() => null);
  const boxText = () => p.locator(".prompt-editor").evaluate((el) => el.textContent);
  const sends = () => p.evaluate(() => window.__actions.filter((a) => a.kind === "sendPrompt").length);
  const box = p.locator(".prompt-editor");
  const parser = "file:///workspace/src/parser.rs";

  await offer([[{ kind: "text", text: "Run the test suite and fix what breaks" }]]);
  await p.waitForSelector(".prompt-placeholder.suggestion", { timeout: 3000 }).catch(() => {});
  check(`[suggestions] the prediction shows in the empty box, in place of the placeholder (${await ghost()})`, (await ghost()) === "Run the test suite and fix what breaks");
  check("[suggestions] …and says Tab takes it", ((await p.locator(".prompt-placeholder .suggestion-hint").textContent()) ?? "").includes("Tab to accept"));
  await p.screenshot({ path: `${OUT}/suggestion-ghost.png` });
  await box.click();
  await p.keyboard.press("Tab");
  check(
    `[suggestions] Tab puts it in the box, and nothing is sent (${await boxText()})`,
    (await boxText()) === "Run the test suite and fix what breaks" && (await sends()) === 0 && (await p.locator(".prompt-placeholder").count()) === 0,
  );
  check("[suggestions] …the box keeps the keyboard", await box.evaluate((el) => el.contains(document.activeElement) || el === document.activeElement));
  await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  check("[suggestions] Undo takes it out, and it is offered again", (await boxText()) === "" && (await ghost()) === "Run the test suite and fix what breaks");
  await p.keyboard.type("x");
  check("[suggestions] a word typed takes the offer away", (await p.locator(".prompt-placeholder").count()) === 0);
  await p.keyboard.press("Tab");
  check("[suggestions] …and Tab is the editor's again: nothing taken", (await boxText()) === "x");
  await box.click();
  await p.keyboard.press("Backspace");

  await offer([
    [{ kind: "text", text: "Run the tests" }],
    [{ kind: "text", text: "Add tests for " }, { kind: "mention", name: "parser.rs", uri: parser }],
    [{ kind: "text", text: "Explain the failure" }],
  ]);
  await p.waitForFunction(() => document.querySelector(".prompt-placeholder .suggestion-hint")?.textContent?.includes("3 suggestions"), null, { timeout: 3000 }).catch(() => {});
  check("[suggestions] with more, the first shows and its hint counts them", ((await p.locator(".prompt-placeholder .suggestion-hint").textContent()) ?? "").includes("3 suggestions") && (await ghost()) === "Run the tests");
  await box.click();
  await p.keyboard.press("Tab");
  await p.waitForSelector(".pop.suggestions");
  const rows = await p.$$eval(".pop.suggestions .it", (els) => els.map((el) => el.textContent));
  check(`[suggestions] Tab opens the list, most likely first, a linked file by its @ name (${JSON.stringify(rows)})`, JSON.stringify(rows) === JSON.stringify(["Run the tests", "Add tests for @parser.rs", "Explain the failure"]));
  await p.screenshot({ path: `${OUT}/suggestion-list.png` });
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  check(
    `[suggestions] Enter on a row puts that prompt in the box — its link a mention — and sends nothing (${await boxText()})`,
    (await boxText()) === "Add tests for @parser.rs" && (await box.locator(".mention-token").count()) === 1 && (await sends()) === 0 && (await p.locator(".pop.suggestions").count()) === 0,
  );
  await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  await p.click(".prompt-placeholder .suggestion-hint button");
  await p.waitForSelector(".pop.suggestions");
  await p.keyboard.press("Escape");
  check("[suggestions] the count opens the list too, and Escape closes it with the box still empty", (await p.locator(".pop.suggestions").count()) === 0 && (await boxText()) === "");
  await p.click(".prompt-placeholder .suggestion-hint button");
  await p.locator(".pop.suggestions .it").nth(2).click();
  check("[suggestions] a click on a row takes it", (await boxText()) === "Explain the failure" && (await sends()) === 0);
  await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");

  await p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: prefs }]), { ...preferences, promptSuggestions: false });
  await p.waitForSelector(".prompt-placeholder.suggestion", { state: "detached", timeout: 3000 }).catch(() => {});
  check("[suggestions] with the preference off, nothing is offered", (await p.locator(".prompt-placeholder.suggestion").count()) === 0 && (await p.locator(".prompt-placeholder").count()) === 1);
  await p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: prefs }]), preferences);
  await p.waitForSelector(".prompt-placeholder.suggestion", { timeout: 3000 }).catch(() => {});
  await offer([]);
  await p.waitForSelector(".prompt-placeholder.suggestion", { state: "detached", timeout: 3000 }).catch(() => {});
  check("[suggestions] an empty list withdraws the offer", (await p.locator(".prompt-placeholder.suggestion").count()) === 0);
  await p.close();
}

// ── the Agent View's two layouts: the chat, or the sessions list in place
// with each chat in a tab — one switch in the header, either way. The list
// keeps the header's read-out of the other sessions and leaves out what it
// already is (the Sessions button, a second way to open a tab).
// Theme-independent. ──
if (runs("layout")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  // the header says so while commands run without asking (#165) — and only then
  {
    const asking = { machine: { alwaysAllow: false, unruled: "ask" }, workspace: { alwaysAllow: false, unruled: null }, effective: { alwaysAllow: false, unruled: "ask" } };
    const always = { ...asking, machine: { alwaysAllow: true, unruled: "ask" }, effective: { alwaysAllow: true, unruled: "ask" } };
    const blacklist = { ...asking, machine: { alwaysAllow: false, unruled: "allow" }, effective: { alwaysAllow: false, unruled: "allow" } };
    const set = (commandPolicy) => p.evaluate((cp) => window.__patch([{ kind: "commandPolicyChanged", commandPolicy: cp }]), commandPolicy);
    const last = (kind) => p.evaluate((k) => window.__actions.filter((a) => a.kind === k).at(-1), kind);
    check("[unasked] the header shows no mark while commands ask", (await p.$("[data-unasked]")) === null);
    await set(always);
    await p.waitForSelector('[data-unasked="stopAlwaysAllow"]');
    await p.click("[data-unasked]");
    check("[unasked] with always-allow on, the header's mark turns it off in one click", (await last("stopAlwaysAllowCommands")) !== undefined);
    await set(blacklist);
    await p.waitForSelector('[data-unasked="openCommands"]');
    await p.click("[data-unasked]");
    const opened = await last("openSettings");
    check(`[unasked] with only "no rule: allow", the mark opens the page that holds the choice (${JSON.stringify(opened)})`, opened?.section === "commands");
    await p.screenshot({ path: `${OUT}/header-unasked.png` });
    await set(asking);
    await p.waitForSelector("[data-unasked]", { state: "detached" });
    // an agent's own requests allowed by kind show it too, and open Permissions (#192)
    await p.evaluate((pp) => window.__patch([{ kind: "permissionPolicyChanged", permissionPolicy: pp }]), permissionPolicy({ execute: "allow" }));
    await p.waitForSelector('[data-unasked="openPermissions"]');
    check("[unasked] a kind of request allowed on Permissions is named on the mark", ((await p.getAttribute("[data-unasked]", "title")) ?? "").includes("Execute"));
    await p.click("[data-unasked]");
    check("[unasked] …and the mark opens Permissions", (await last("openSettings"))?.section === "permissions");
    await p.evaluate((pp) => window.__patch([{ kind: "permissionPolicyChanged", permissionPolicy: pp }]), permissionPolicy());
    await p.waitForSelector("[data-unasked]", { state: "detached" });
  }
  const toList = 'button[aria-label="Show the sessions list here, each chat in a tab"]';
  check("[layout] the chat's header offers the list", (await p.$(toList)) !== null && (await p.getAttribute(toList, "aria-pressed")) === "false");
  await p.click(toList);
  const asked = await p.evaluate(() => window.__actions.at(-1));
  check(`[layout] the switch asks for the list (${JSON.stringify(asked)})`, asked?.kind === "setPreferences" && asked.patch.sessionsLayout === "list");
  // the host's answer
  await p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: { ...prefs, sessionsLayout: "list" } }]), preferences);
  await p.waitForSelector(".sessions-home .s-row");
  const rows = await p.$$eval(".sessions-home .s-row .nm", (els) => els.map((el) => el.textContent));
  check(
    `[layout] the list is the view: every session in place, no chat and no composer (${rows})`,
    rows.length === 4 && (await p.$(".prompt-editor")) === null && (await p.$(".chat")) === null && (await p.$(".drawer")) === null,
  );
  check(
    "[layout] each row carries its mark, and the session in front is the row marked",
    (await p.$(".sessions-home .unseen-dot")) !== null &&
      (await p.$('.sessions-home [title="Waiting on you"]')) !== null &&
      (await p.$eval(".sessions-home .s-row.active .nm", (el) => el.textContent)) === "find foo",
  );
  check(
    "[layout] the header keeps its read-out of the other sessions and its New session, and leaves the Sessions button out",
    (await p.$('.hdr button[aria-label^="Other sessions:"]')) !== null && (await p.$('.hdr button[aria-label="New session"]')) !== null && (await p.$('.hdr button[aria-label="Sessions"]')) === null,
  );
  check("[layout] the list finds a session as the drawer does", (await p.$('.sessions-home [aria-label="Find a session"]')) !== null && (await p.$eval(".sessions-home .s-shown", (el) => el.textContent.trim())) === "4 sessions · 2 loaded");
  // the rows are the agents' session/list as last read: read again as the
  // list comes on view, as the user comes back to it, as a search starts
  // (not per keystroke) and on its refresh — never otherwise (#183)
  {
    const reads = () => p.evaluate(() => window.__actions.filter((a) => a.kind === "syncSessions").length);
    const onView = await reads();
    const find = p.locator('.sessions-home [aria-label="Find a session"]');
    await find.pressSequentially("re");
    const searched = (await reads()) - onView;
    await find.fill("");
    await find.pressSequentially("x");
    const again = (await reads()) - onView - searched;
    await find.fill("");
    const beforeRefresh = await reads();
    await p.click('.sessions-home button[aria-label="Refresh sessions"]');
    const refreshed = (await reads()) - beforeRefresh;
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    const back = (await reads()) - beforeRefresh - refreshed;
    check(
      `[layout] the list reads the agents' sessions on view, at a search's start, on refresh and on coming back (${onView}, ${searched}, ${again}, ${refreshed}, ${back})`,
      onView === 1 && searched === 1 && again === 1 && refreshed === 1 && back === 1,
    );
  }
  const row = p.locator(".sessions-home .s-row", { hasText: "refactor bar" });
  await row.locator(".s-row-pick").click();
  const picked = await p.evaluate(() => window.__actions.at(-1));
  check(`[layout] a pick puts the session in front — the host opens its tab (${JSON.stringify(picked)})`, picked?.kind === "switchSession" && picked.patchbaySessionId === "s2" && (await p.$(".sessions-home .s-row")) !== null);
  const layoutIcons = await row.locator("button[aria-label]").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
  check(`[layout] a row offers its pin and the menu, and no second way to open its tab (${layoutIcons})`, JSON.stringify(layoutIcons) === JSON.stringify(["Pin", "Session actions"]));
  await row.locator('button[aria-label="Session actions"]').click();
  const entries = await p.$$eval('[data-slot="dropdown-menu-content"] [role="menuitem"]', (els) => els.map((el) => el.textContent.trim()));
  check(`[layout] …nor does its menu (${entries.slice(0, 2)})`, entries[0] === "Open in new window" && !entries.includes("Open in tab"));
  await p.keyboard.press("Escape");
  await p.screenshot({ path: `${OUT}/sessions-list-layout.png` });
  const toChat = 'button[aria-label="Show the chat here"]';
  check("[layout] the list's header offers the chat back", (await p.getAttribute(toChat, "aria-pressed")) === "true");
  await p.click(toChat);
  const back = await p.evaluate(() => window.__actions.at(-1));
  check(`[layout] and one click asks for it (${JSON.stringify(back)})`, back?.kind === "setPreferences" && back.patch.sessionsLayout === "chat");
  await p.evaluate((prefs) => window.__patch([{ kind: "preferencesChanged", preferences: { ...prefs, sessionsLayout: "chat" } }]), preferences);
  check("[layout] the chat is back where it was", await p.waitForSelector(".prompt-editor", { timeout: 3000 }).then(() => true, () => false));
  await p.close();
  // an agent never says it gained a session, so the list reads every minute
  // it stays on view — counted from its last read — and never while its view
  // is hidden, as the host says (#183)
  {
    const t = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
    await t.clock.install();
    await renderView(t, "agent-view", { ...agentViewState({ live: false }), preferences: { ...preferences, sessionsLayout: "list" } });
    await t.waitForSelector(".sessions-home .s-row");
    const reads = () => t.evaluate(() => window.__actions.filter((a) => a.kind === "syncSessions").length);
    const seen = [await reads()];
    await t.clock.runFor(59_000);
    seen.push(await reads());
    await t.clock.runFor(1_000);
    seen.push(await reads());
    await t.click('.sessions-home button[aria-label="Refresh sessions"]');
    await t.clock.runFor(59_000);
    seen.push(await reads());
    await t.clock.runFor(1_000);
    seen.push(await reads());
    const screen = (shown) => t.evaluate((s) => window.__patch([{ kind: "screenChanged", pointer: s.length > 0, pinned: [], shown: s }]), shown);
    await screen([]);
    await t.clock.runFor(180_000);
    seen.push(await reads());
    await screen(["gate-surface"]);
    seen.push(await reads());
    await t.clock.runFor(60_000);
    seen.push(await reads());
    check(
      `[layout] on view the list reads every minute from its last read, and not at all while hidden (${seen})`,
      JSON.stringify(seen) === "[1,1,2,3,4,4,5,6]",
    );
    await t.close();
  }
}

// ── only the view the user is in gives an arriving attachment its token: a
// session open in two views gets it once, and a view without focus gives it
// when focus comes. Theme-independent. ──
if (runs("token-in-focused-view")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 700 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  const away = await p.evaluate(async () => {
    const own = Document.prototype.hasFocus;
    Document.prototype.hasFocus = () => false;
    window.__patch([{ kind: "contextChipAdded", patchbaySessionId: "s1", chip: { id: "away", kind: "attachment", label: "File: away.txt", name: "away.txt", path: "/home/u/away.txt" } }]);
    await new Promise((r) => setTimeout(r, 300));
    const tokens = document.querySelectorAll(".input-shell .chip-token").length;
    const marked = window.__actions.some((a) => a.kind === "markChipsPlaced");
    Document.prototype.hasFocus = own;
    window.dispatchEvent(new FocusEvent("focus"));
    await new Promise((r) => setTimeout(r, 300));
    return { tokens, marked, after: document.querySelectorAll(".input-shell .chip-token").length };
  });
  check(`a view without focus gives no token, and gives it when focus comes (${JSON.stringify(away)})`, away.tokens === 0 && !away.marked && away.after === 1);
  await p.close();
}

// ── a chip a box already gave its token is not given another: a view opened
// on a session whose token was deleted leaves the box as the user left it
// (the narrow shot above is the other half: one never placed gets its token).
// Theme-independent. ──
if (runs("token-once")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 700 });
  await renderView(p, "agent-view", { ...agentViewState({ live: false }), contextChips: { s1: [{ ...longSelectionChip, placed: true }] } });
  await p.waitForSelector(".prompt-editor");
  await p.click(".prompt-editor");
  await p.keyboard.type("as I left it");
  check(
    "a chip whose token was deleted gets no new one when the view opens",
    (await p.$$(".input-shell .chip-token")).length === 0 && !(await p.evaluate(() => window.__actions.some((a) => a.kind === "markChipsPlaced"))),
  );
  await p.close();
}

// ── a deep queue stays inside its band (#166): the rows scroll there, the
// newest in view, and the chat and composer keep their room. Theme-independent. ──
if (runs("queue-band")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 600 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  await p.evaluate(() =>
    window.__patch(
      Array.from({ length: 100 }, (_, i) => ({ kind: "promptQueued", patchbaySessionId: "s1", prompt: { id: `deep${i}`, text: `held prompt ${i}` } })),
    ),
  );
  await p.waitForFunction(() => document.querySelectorAll(".queue-row").length > 100);
  const deep = await p.evaluate(() => {
    const band = document.querySelector(".queue-band").getBoundingClientRect();
    const tail = [...document.querySelectorAll(".queue-row")].at(-1).getBoundingClientRect();
    return {
      band: Math.round(band.height),
      cap: Math.round(window.innerHeight / 4),
      tailInBand: tail.top >= band.top && tail.bottom <= band.bottom,
      chat: Math.round(document.querySelector(".chat").getBoundingClientRect().height),
      editorBottom: Math.round(document.querySelector(".prompt-editor").getBoundingClientRect().bottom),
      height: window.innerHeight,
    };
  });
  check(
    `a deep queue scrolls inside its band, newest in view, chat and composer in the panel (${JSON.stringify(deep)})`,
    deep.band <= deep.cap && deep.tailInBand && deep.chat > 0 && deep.editorBottom <= deep.height,
  );
  await p.screenshot({ path: `${OUT}/queue-deep.png` });
  await p.close();
}

// ── a cut turn's held words say why and send only by their own Send
// (#120) — at the narrowest panel, every control in view. Theme-independent. ──
if (runs("cut-turn")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 280, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  await p.evaluate(() =>
    window.__patch([
      { kind: "promptQueueCleared", patchbaySessionId: "s1" },
      { kind: "promptQueued", patchbaySessionId: "s1", prompt: { id: "cut1", text: "do the thing across the whole repository, every file", cut: true } },
      { kind: "promptQueued", patchbaySessionId: "s1", prompt: { id: "q2", text: "then this" } },
    ]),
  );
  const row = await p.waitForSelector(".queue-row.cut", { timeout: 3000 }).catch(() => null);
  const cut = await p.evaluate(() => {
    const el = document.querySelector(".queue-row.cut");
    const sendBtn = el?.querySelector('.act[title="Send again"]');
    const right = Math.max(...[...(el?.querySelectorAll(".act, .x") ?? [])].map((b) => Math.round(b.getBoundingClientRect().right)));
    sendBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const action = window.__actions.find((a) => a.kind === "sendHeldPrompt");
    return {
      why: el?.querySelector(".why")?.textContent?.trim(),
      plainRows: document.querySelectorAll(".queue-row:not(.cut)").length,
      plainSend: document.querySelectorAll('.queue-row:not(.cut) .act[title="Send again"]').length,
      inView: right <= window.innerWidth,
      action: action && `${action.patchbaySessionId}/${action.promptId}`,
    };
  });
  check(
    `a cut turn's held words say why and send by their own Send, inside the panel (${JSON.stringify(cut)})`,
    row !== null && cut.why === "cut off —" && cut.plainRows === 1 && cut.plainSend === 0 && cut.inView && cut.action === "s1/cut1",
  );
  await p.screenshot({ path: `${OUT}/queue-cut.png`, fullPage: true });
  await p.close();
}

// ── the composer foot wraps by what it holds (#117): the whole knob set
// and every read-out with details, across the widths a panel takes — every
// label whole on one line, the read-outs beside the knobs or on a line of
// their own above them, Send at the bottom-right. Theme-independent. ──
if (runs("composer-foot")) {
  const sel = (id, name, category, value, values) => ({ id, name, category, type: "select", currentValue: value, options: values.map((v) => ({ value: v, name: v })) });
  const footState = agentViewState({ live: false });
  footState.sessionKnobs = {
    s1: [
      sel("mode", "Mode", "mode", "Accept edits", ["Accept edits", "Plan"]),
      sel("model", "Model", "model", "Opus 5.5", ["Opus 5.5", "Sonnet 5.5"]),
      sel("effort", "Effort", "thought_level", "High", ["High", "Low"]),
      { id: "fast", name: "Fast mode", type: "boolean", currentValue: false },
      { id: "ultra", name: "Ultracode", type: "boolean", currentValue: false },
    ],
  };
  footState.sessionUsage = {
    s1: { used: 244400, size: 1000000, cost: { amount: 8.36, currency: "USD" }, plan: { seven_day: { status: "ok", window: "seven_day", utilization: 0.58, resetsAt: "2026-11-03T22:00:00.000Z" } } },
  };
  for (const width of [260, 340, 420, 480, 560, 650, 760, 900, 1100]) {
    const p = await page(browser, Object.keys(THEMES)[0], { width, height: 700 });
    await renderView(p, "agent-view", footState);
    await p.waitForSelector(".input-foot .composer-stats .plan-gauge");
    const foot = await p.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const footBox = box(document.querySelector(".input-foot"));
      const knobs = [...document.querySelectorAll(".input-foot .knob")];
      const strip = document.querySelector(".input-foot .composer-stats");
      const send = box(document.querySelector(".input-foot > button"));
      // a text broken over lines has a box per line
      const oneLine = (el) => {
        const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let t = texts.nextNode(); t !== null; t = texts.nextNode()) {
          if (t.textContent.trim() === "") continue;
          const r = document.createRange();
          r.selectNodeContents(t);
          if (new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size > 1) return false;
        }
        return true;
      };
      const whole = knobs.filter((k) => !(k.scrollWidth <= k.clientWidth + 1 && oneLine(k))).map((k) => k.textContent.trim());
      const pieces = [...strip.children].filter((c) => !oneLine(c)).map((c) => c.textContent.trim());
      const s = box(strip);
      const kb = knobs.map(box);
      const knobsTop = Math.min(...kb.map((r) => r.top));
      const lastLine = kb.filter((r) => r.bottom > Math.max(...kb.map((k) => k.bottom)) - 2);
      const beside = lastLine.some((r) => r.top < s.bottom && s.top < r.bottom) && kb.every((r) => r.right <= s.left + 1 || r.bottom <= s.top + 1 || r.top >= s.bottom - 1);
      const above = s.bottom <= knobsTop + 1;
      const W = document.documentElement.clientWidth;
      return {
        broken: [...whole, ...pieces],
        placed: beside ? "beside" : above ? "above" : "neither",
        sendCorner: Math.abs(send.right - footBox.right) <= 1 && Math.abs(send.bottom - footBox.bottom) <= 1,
        inside: [...kb, s, send].every((r) => r.left >= -1 && r.right <= W + 1),
      };
    });
    check(
      `the composer foot at ${width}px: every label whole, read-outs ${foot.placed}, Send bottom-right (${JSON.stringify(foot)})`,
      foot.broken.length === 0 && foot.placed !== "neither" && foot.sendCorner && foot.inside,
    );
    if (width === 650 || width === 1100) await p.locator(".input-foot").screenshot({ path: `${OUT}/composer-foot-${width}.png` });
    await p.close();
  }
}

// ── nothing hides at a narrow width (#67): with long unbreakable content
// everywhere — paths, names, titles — every control stays in view, none
// behind a sideways scroll, and every overlay opens inside the panel.
// Theme-independent: run once. ──
if (runs("narrow")) {
  const LONG = "an-extremely-long-unbreakable-name-that-keeps-going-and-going-without-one-space";
  const longPath = `/home/someone/projects/${LONG}/src/${LONG}`;
  const outOfView = (p) =>
    p.evaluate(() => {
      const W = document.documentElement.clientWidth;
      const scrollsX = (el) => {
        for (let a = el.parentElement; a !== null; a = a.parentElement) {
          const o = getComputedStyle(a).overflowX;
          if (o === "auto" || o === "scroll") return true;
        }
        return false;
      };
      const off = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.right > W + 1 || r.left < -1);
      };
      const name = (el) => (el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim().slice(0, 40);
      const controls = document.querySelectorAll(
        'button, [role="button"], [role="switch"], [role="combobox"], [role="menuitem"], [role="option"], input, select, textarea, a[href]',
      );
      const overlays = document.querySelectorAll(
        '[data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-slot="tooltip-content"], [data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"]',
      );
      return [
        ...[...controls].filter((el) => off(el)).map((el) => `control "${name(el)}"${scrollsX(el) ? " (in a scroller)" : ""}`),
        ...[...overlays].filter(off).map((el) => `overlay ${el.getAttribute("data-slot")}`),
      ];
    });
  // Inside the panel isn't enough: a box that clips what passes its edge
  // (a card, a bubble, a popup) hides the end of anything wider than it,
  // and a text that won't wrap (`nowrap`, a button's label) is the one that
  // gets wider. What runs past such a box must say so with an ellipsis —
  // the box's own, or the element's — or be in a scroller, where it can
  // still be reached.
  const cutOff = (p) =>
    p.evaluate(() => {
      const found = new Set();
      // what runs past is named once, where it starts — not each thing inside it
      const past = new Set();
      for (const el of document.body.querySelectorAll("*")) {
        if (past.has(el.parentElement)) {
          past.add(el);
          continue;
        }
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const own = getComputedStyle(el);
        // hidden, or clipped away on purpose (text for screen readers only)
        if (own.visibility === "hidden" || own.clip !== "auto" || own.clipPath !== "none") {
          past.add(el);
          continue;
        }
        // a fixed box is placed on the window, past every box's clip
        if (own.position === "fixed") continue;
        // what an element shows past its own box, where it doesn't clip it —
        // scaled as its box is (a diagram is drawn shrunk to fit)
        const scale = el instanceof HTMLElement && el.offsetWidth > 0 ? r.width / el.offsetWidth : 1;
        const right = own.overflowX === "visible" ? Math.max(r.right, r.left + el.scrollWidth * scale) : r.right;
        for (let a = el.parentElement; a !== null && a !== document.body; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX === "visible") {
            if (s.position === "fixed") break;
            continue;
          }
          // code and tables scroll sideways by design; anything else that
          // does — a list, a popup — hides what runs past behind it
          const scrolls = s.overflowX === "auto" || s.overflowX === "scroll";
          if (scrolls && (a.tagName === "PRE" || a.querySelector(":scope > table") !== null)) break;
          // a box clipped away on purpose — text kept for screen readers only
          if (s.clip !== "auto" || s.clipPath !== "none") break;
          const box = a.getBoundingClientRect();
          if ((scrolls || s.textOverflow !== "ellipsis") && (right > box.right + 1 || r.left < box.left - 1)) {
            const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
            const cls = (x) => (typeof x.className === "string" && x.className.trim() !== "" ? `.${x.className.trim().split(/\s+/)[0]}` : "");
            found.add(`${el.tagName.toLowerCase()}${cls(el)} in ${a.tagName.toLowerCase()}${cls(a)}${scrolls ? " (a sideways scroll)" : ""} "${label}" ${Math.round(r.left)}..${Math.round(right)} of ${Math.round(box.left)}..${Math.round(box.right)}`);
            past.add(el);
          }
          break;
        }
      }
      return [...found];
    });
  const sweep = async (p, where) => {
    const off = await outOfView(p);
    check(`[narrow] ${where}: every control and overlay in view${off.length > 0 ? ` — ${off.join(", ")}` : ""}`, off.length === 0);
    // a box mid-move (a card sliding in) isn't where it will stay
    await settled(p);
    const cut = await cutOff(p);
    check(`[narrow] ${where}: nothing cut off without an ellipsis${cut.length > 0 ? ` — ${cut.join(", ")}` : ""}`, cut.length === 0);
  };
  const opened = async (p, trigger, slot, where) => {
    // a trigger pushed out of view can't be clicked: that fails the check
    // below rather than ending the run
    await p.click(trigger, { timeout: 3000 }).catch(() => {});
    const shown = await p.waitForSelector(`[data-slot="${slot}"]`, { timeout: 3000 }).then(() => true, () => false);
    check(`[narrow] ${where} opens`, shown);
    if (shown) await sweep(p, where);
  };
  const theme0 = Object.keys(THEMES)[0];

  // the Agent View in a narrow sidebar
  const av = agentViewState({ live: false });
  av.agents = av.agents.map((a) => ({ ...a, name: `${a.name} ${LONG}` }));
  av.sessions = av.sessions.map((x) => ({ ...x, title: `${x.title} ${LONG}` }));
  av.workspaceRoots = [`/ws/${LONG}`];
  av.contextRoots = { s1: [longPath] };
  av.savedRoots = { entries: [], missing: [] };
  // the session's MCP servers: the built-in and one on here given, one of
  // its own waiting for the next open
  av.mcpServers = [
    { id: "files", name: "files", workspaces: ["file:///ws"] },
    { id: "deploy", name: `deploy-${LONG}`, workspaces: [] },
    { id: "spare", name: "spare", workspaces: [] },
  ];
  av.sessionMcp = { s1: { given: ["patchbay:editor", "files"], added: ["deploy"], bridged: [], failing: {} } };
  // sub-agents with long names, one in a worktree of a long path, one with
  // Cancel — the roster's every control inside the panel
  av.subagents = {
    s1: [
      { id: "s1/a", parentId: "s1", title: `Explore ${LONG}`, description: "general-purpose", conversationTitle: null, state: { state: "running" }, lastKnown: { state: "running" }, cancel: true, cwd: longPath, additionalDirectories: [], config: [] },
    ],
  };
  // long text where nothing wraps it (#178): a question's chosen option, a
  // permission's option, a sent mention, a command's name and input hint
  av.commandsBySession = { s1: [...av.commandsBySession.s1, { name: `run-${LONG}`, inputHint: `the ${LONG}`, description: "long" }] };
  const narrowAsks = [
    { kind: "user", id: "u-narrow", parts: [{ kind: "text", text: "look at " }, { kind: "mention", name: `${LONG}.ts`, uri: `file:///ws/${LONG}.ts` }] },
    {
      kind: "elicitation", id: "q-narrow", message: "Which one?", mode: "form", resolution: null,
      fields: [{ name: "pick", type: "select", required: true, default: "long", options: [{ value: "long", label: `Option ${LONG}` }, { value: "short", label: "Short" }] }],
    },
    {
      kind: "permission", id: "p-narrow", title: `Run ${LONG}`, detail: "", facts: [], resolution: null, subagent: { id: "s1/a", title: `Explore ${LONG}` },
      options: [
        { optionId: "allow", label: `Allow ${LONG} for this session`, kind: "allow_always" },
        { optionId: "deny", label: "Deny", kind: "reject_once" },
      ],
      call: { toolCallId: "narrow-call", toolKind: "execute", locations: [], content: [], diffs: {}, input: null },
    },
  ];
  av.transcripts = {
    ...av.transcripts,
    s1: [...av.transcripts.s1, ...narrowAsks, { kind: "sessionMessage", id: "message:narrow", direction: "to", peer: "s1/a", parts: [{ kind: "text", text: `Explore ${LONG}` }] }],
    "s1/a": [{ kind: "sessionMessage", id: "message:narrowin", direction: "from", peer: "s1", parts: [{ kind: "text", text: "Explore." }] },
      { kind: "toolCall", id: "narrow-open", title: `Read ${LONG}`, status: "in_progress", toolKind: "read", locations: [], content: [], diffs: {}, denied: false, interrupted: false, input: null, output: null },
    ],
  };
  av.sessionKnobs = {
    s1: [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "a",
        options: [
          { value: "a", name: `Model ${LONG}` },
          { value: "b", name: "Short" },
        ],
      },
    ],
  };
  // every read-out shown, each as wide as it gets
  av.sessionUsage = {
    s1: {
      used: 184321,
      size: 1000000,
      cost: { amount: 1234.56, currency: "USD" },
      plan: { seven_day_overage_included: { status: "warning", window: "seven_day_overage_included", utilization: 0.84, resetsAt: "2026-11-05T14:00:00.000Z" } },
    },
  };
  /** Every read-out of the strip inside the panel, none on top of another. */
  const stripFits = async (p, where) => {
    const strip = await p.evaluate(() => {
      const W = document.documentElement.clientWidth;
      const items = [...(document.querySelector(".composer-stats")?.children ?? [])].map((el) => el.getBoundingClientRect());
      const overlap = items.some((a, i) => items.slice(i + 1).some((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
      return { n: items.length, inside: items.every((r) => r.left >= -1 && r.right <= W + 1), overlap };
    });
    check(`[narrow] ${where}: every read-out in view, none over another (${JSON.stringify(strip)})`, strip.n === 4 && strip.inside && !strip.overlap);
  };
  let p = await page(browser, theme0, { width: 260, height: 800 });
  await renderView(p, "agent-view", av);
  await p.waitForSelector(".prompt-editor");
  await sweep(p, "agent view");
  await stripFits(p, "agent view");
  await p.locator(".input-foot").screenshot({ path: `${OUT}/narrow-composer-stats.png` });
  await opened(p, ".readout-strip .chip.subagents", "popover-content", "sub-agents roster");
  await p.keyboard.press("Escape");
  await p.waitForSelector(".subagents-panel", { state: "detached" });
  const atWorkMark = await p.$eval(".readout-strip .chip.at-work .live-dot", (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.right <= document.documentElement.clientWidth; }).catch(() => false);
  check("[narrow] the at-work chip keeps its mark in view however short of room", atWorkMark);
  await opened(p, ".readout-strip .chip.at-work", "popover-content", "sub-agents at work");
  await p.keyboard.press("Escape");
  await p.waitForSelector(".subagents-panel", { state: "detached" });
  await p.locator(".chat .subagent-card").scrollIntoViewIfNeeded();
  await sweep(p, "a sub-agent's card");
  const stateWhole = await p.$eval(".chat .subagent-card .state", (el) => el.scrollWidth <= el.clientWidth);
  check("[narrow] a long-named sub-agent's card still says how it stands, whole", stateWhole);
  const rows = await p.$eval(".chat .subagent-card", (card) => {
    const right = card.getBoundingClientRect().right;
    return [".doing", ".subagent-ask", ".session-message .head"].map((of) => {
      const box = card.querySelector(of)?.getBoundingClientRect();
      return box !== undefined && box.height > 0 && box.height < 24 && box.right <= right;
    });
  });
  check(`[narrow] what it is on, what it asks and what it was told keep to a line each, inside its card (${JSON.stringify(rows)})`, rows.every(Boolean));
  await p.locator(".chat .subagent-card").screenshot({ path: `${OUT}/narrow-subagent-card.png` });
  await p.click(".chat .subagent-card button.open");
  await p.waitForSelector(".subagent-bar");
  await sweep(p, "a sub-agent's bar");
  await p.locator(".subagent-bar").screenshot({ path: `${OUT}/narrow-subagent-bar.png` });
  await p.click(".subagent-bar .session-link");
  await p.waitForSelector(".subagent-bar", { state: "detached" });
  await opened(p, '.ctx-chip:has-text("root")', "popover-content", "roots popover");
  await opened(p, '[data-slot="popover-content"] button:has-text("Save")', "dropdown-menu-content", "a root's Save menu");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await opened(p, '.ctx-chip:has-text("MCP server")', "popover-content", "MCP chip");
  check(
    "[narrow] the MCP chip names what the session was given, and its own server waiting for the next open",
    (await p.locator('[data-slot="popover-content"]', { hasText: "built-in" }).count()) === 1 &&
      (await p.locator('[data-slot="popover-content"]', { hasText: "this session · at next open" }).count()) === 1,
  );
  await opened(p, '[data-slot="popover-content"] button:has-text("Save")', "dropdown-menu-content", "an MCP server's Save menu");
  await p.click('[data-slot="dropdown-menu-content"] [role="menuitem"]:has-text("Save for this workspace")');
  const savedMcp = await p.evaluate(() => window.__actions.at(-1));
  check(
    "[narrow] the chip's Save adds this workspace to where the server is on",
    savedMcp?.kind === "setMcpServerWorkspaces" && savedMcp.patchbayMcpServerId === "deploy" && JSON.stringify(savedMcp.workspaces) === '["file:///ws"]',
  );
  await p.keyboard.press("Escape");
  await opened(p, '.ctx-chip:has-text("MCP server")', "popover-content", "MCP chip again");
  await opened(p, '[data-slot="popover-content"] button:has-text("Add for this session")', "dropdown-menu-content", "the MCP chip's Add menu");
  await p.click('[data-slot="dropdown-menu-content"] [role="menuitem"]:has-text("spare")');
  const addedMcp = await p.evaluate(() => window.__actions.at(-1));
  check("[narrow] the chip's Add gives a server to this session", addedMcp?.kind === "addSessionMcpServer" && addedMcp.patchbayMcpServerId === "spare");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await opened(p, ".ctx-add", "popover-content", "context adder");
  await p.keyboard.press("Escape");
  await p.click(".prompt-editor");
  await p.keyboard.type("/");
  await p.waitForSelector(".pop.slash .it", { timeout: 3000 }).catch(() => {});
  await p.locator(".pop.slash .it").last().scrollIntoViewIfNeeded().catch(() => {});
  await sweep(p, "the / menu");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Backspace");
  await opened(p, '.sess-row button[aria-label="Session actions"]', "dropdown-menu-content", "session actions");
  await p.keyboard.press("Escape");
  await opened(p, 'button[aria-label^="Other sessions"]', "popover-content", "other sessions");
  await p.keyboard.press("Escape");
  await opened(p, '.input-foot [role="combobox"]', "popover-content", "the model list");
  await p.keyboard.press("Escape");
  await opened(p, '[data-streamdown="mermaid-block-actions"] button[title="Download diagram"]', "dropdown-menu-content", "a diagram's download menu");
  await p.keyboard.press("Escape");
  await opened(p, 'button[aria-label="Sessions"]', "sheet-content", "the sessions drawer");
  await p.keyboard.press("Escape");
  await opened(p, 'button[aria-label="New session"]', "sheet-content", "the agents drawer");
  await p.keyboard.press("Escape");
  await p.screenshot({ path: `${OUT}/narrow-agent-view.png` });
  await p.close();
  // a sidebar a little wider: the composer's row wraps, nothing outgrows it
  p = await page(browser, theme0, { width: 340, height: 800 });
  await renderView(p, "agent-view", av);
  await p.waitForSelector(".prompt-editor");
  await sweep(p, "agent view at 340px");
  await stripFits(p, "agent view at 340px");
  await p.close();

  // Settings in a narrow editor
  const st = settingsState();
  st.agents = st.agents.map((a) => ({ ...a, name: `${a.name} ${LONG}`, command: longPath }));
  st.agentConfigs = st.agentConfigs.map((c) => ({ ...c, name: `${c.name} ${LONG}`, command: longPath }));
  // scoped to agents with long names: the scope's label runs long (#178)
  st.commandRules = [{ kind: "command", pattern: `npm run ${LONG}`, verdict: "allow", agents: st.agents.map((a) => a.id) }];
  st.savedRoots = {
    entries: [
      { path: longPath, workspaces: ["file:///ws"] },
      { path: `/srv/${LONG}`, workspaces: "auto" },
      { path: "/srv/shared", workspaces: [`vscode-remote://ssh-remote%2Bbox/srv/${LONG}`] },
    ],
    missing: [],
  };
  // a server on here and in one other workspace, routed to one agent
  st.mcpServers = [
    {
      id: "srv1", name: "Files", sourceKind: "custom-stdio", command: "npx -y files-server", connected: true,
      workspaces: ["file:///ws", `vscode-remote://ssh-remote%2Bbox/srv/${LONG}`], onHere: true,
      routing: [st.agents[0].id], transport: "auto", busy: [], signedIn: false,
      draft: { type: "stdio", command: "npx", args: ["-y", "files-server"], env: { FILES_KEY: "sk-1" } },
    },
  ];
  p = await page(browser, theme0, { width: 520, height: 800 });
  await renderView(p, "settings", st);
  await p.waitForSelector(".section h1");
  // every section the nav renders — the compiler holds the nav to the
  // section list
  const sections = await p.$$eval(".nav .it", (items) => items.map((it) => it.textContent.trim()));
  check("[narrow] the nav renders its sections", sections.length > 0);
  for (const section of sections) {
    await p.click(`.nav .it:has-text("${section}")`);
    await p.waitForFunction((name) => document.querySelector(".section h1")?.textContent === name, section, { timeout: 3000 }).catch(() => {});
    // a section that failed to render shows no controls at all — never a pass
    check(`[narrow] settings › ${section} renders`, (await p.$(".section h1")) !== null);
    await sweep(p, `settings › ${section}`);
    await p.screenshot({ path: `${OUT}/narrow-settings-${section.replace(/\W+/g, "-").toLowerCase()}.png`, fullPage: true });
  }
  await opened(p, 'button:has-text("Erase all data")', "alert-dialog-content", "the erase dialog");
  await p.keyboard.press("Escape");
  await p.click('.nav .it:has-text("Preferences")');
  await opened(p, '.section [role="combobox"]', "select-content", "a preference's options");
  await p.keyboard.press("Escape");

  // ── where a server and a saved root are on: read and changed from any window (#70) ──
  await p.click('.nav .it:has-text("Saved roots")');
  await p.click('.section button[aria-expanded]:has-text("1 other workspace")');
  const rootScope = p.locator('.section [role="radiogroup"]');
  check(
    "[narrow] a saved root's workspaces name this one and the other by its path and host",
    (await rootScope.locator("label", { hasText: "this workspace" }).count()) === 1 &&
      (await rootScope.locator("label", { hasText: "· ssh-remote+box" }).count()) === 1,
  );
  await rootScope.locator("label", { hasText: "· ssh-remote+box" }).locator('[role="checkbox"]').click();
  const unsaved = await p.evaluate(() => window.__actions.at(-1));
  check(
    "[narrow] another workspace is taken out from this window",
    unsaved?.kind === "setSavedRootWorkspaces" && unsaved.path === "/srv/shared" && JSON.stringify(unsaved.workspaces) === "[]",
  );
  await sweep(p, "settings › a saved root's workspaces");
  await p.click('.nav .it:has-text("MCP Servers")');
  const files = p.locator(".card", { has: p.locator('.nm:text-is("Files")') });
  await files.waitFor();
  check("[narrow] a server card says where it is on", (await files.locator(".note", { hasText: "on in this and 1 other workspace" }).count()) === 1);
  await files.locator('button[aria-label="Settings"]').click();
  const who = files.locator("h3:text-is('Who gets it')");
  const groups = files.locator('[role="radiogroup"]');
  check(
    "[narrow] who gets it: the workspaces first, then the agents",
    (await who.count()) === 1 &&
      (await groups.count()) === 2 &&
      (await groups.nth(0).locator("text=only these workspaces").count()) === 1 &&
      (await groups.nth(1).locator("text=only these agents").count()) === 1,
  );
  await sweep(p, "settings › a server's who gets it");
  await p.screenshot({ path: `${OUT}/narrow-settings-who-gets-it.png`, fullPage: true });
  // a custom server's edit is the add card's form, on the server as kept — its name final
  await files.locator('button:has-text("Edit…")').click();
  check(
    "[narrow] a server's edit opens the add card's form, its name final",
    (await files.locator('[role="radio"]:has-text("JSON")').count()) === 1 &&
      (await files.locator('input[placeholder="npx"]').inputValue()) === "npx" &&
      (await files.locator('input[placeholder="my-server"]').count()) === 0,
  );
  await files.locator('input[placeholder="npx"]').fill("pnpm");
  await files.locator('button:has-text("Save")').click();
  const saved = await p.evaluate(() => window.__actions.at(-1));
  check(
    "[narrow] Save sends the edit, checked before it is kept",
    saved?.kind === "updateMcpServer" && saved.patchbayMcpServerId === "srv1" && saved.draft.command === "pnpm" && saved.signIn === false,
  );
  await sweep(p, "settings › a server's edit");
  await files.screenshot({ path: `${OUT}/narrow-settings-mcp-edit.png` });

  // a window with no workspace open: the add preselects no workspace, and
  // waits for the user to pick
  const empty = await page(browser, theme0, { width: 520, height: 800 });
  await renderView(empty, "settings", { ...st, workspace: null, section: "mcpServers" });
  await empty.locator('button[aria-expanded="false"]:has-text("add server")').click();
  const emptyCard = empty.locator("[data-add-card]");
  await emptyCard.locator('button:has-text("Your own server")').click();
  await emptyCard.locator('input[placeholder="my-server"]').fill("tool");
  await emptyCard.locator('input[placeholder="npx"]').fill("srv");
  const workspacesGroup = emptyCard.locator('[role="radiogroup"]').nth(1);
  check(
    "[narrow] with no workspace open, no workspace is preselected and Add waits for the pick",
    (await workspacesGroup.locator('[data-state="checked"]').count()) === 0 &&
      (await emptyCard.locator("text=No workspace is open").count()) === 1 &&
      (await emptyCard.locator('button:text-is("Add")').isDisabled()),
  );
  await workspacesGroup.locator('label:has-text("every workspace") [role="radio"]').first().click();
  check("[narrow] picked, Add goes", !(await emptyCard.locator('button:text-is("Add")').isDisabled()));
  await empty.close();

  // ── Import/Export: export sends the parts still ticked; none ticked, nothing to send ──
  await p.click('.nav .it:has-text("Import/Export")');
  await p.waitForSelector("[data-export-part]");
  check(
    "[narrow] export counts what each part carries",
    (await p.locator('[data-export-part="agents"]', { hasText: `${st.agentConfigs.length} agent` }).count()) === 1 &&
      (await p.locator('[data-export-part="mcpServers"]', { hasText: `${st.mcpServers.length} server` }).count()) === 1,
  );
  await p.click('[data-export-part="settings"] [role="checkbox"]');
  await p.click('button:has-text("Export…")');
  const exporting = await p.evaluate(() => window.__actions.at(-1));
  check(
    "[narrow] Export sends the parts still ticked",
    exporting?.kind === "exportConfiguration" && JSON.stringify(exporting.parts) === JSON.stringify(["agents", "mcpServers"]),
  );
  await p.click('[data-export-part="agents"] [role="checkbox"]');
  await p.click('[data-export-part="mcpServers"] [role="checkbox"]');
  check("[narrow] with nothing ticked, Export is off", await p.locator('button:has-text("Export…")').isDisabled());

  // ── Import: reviewed item by item; new ones start ticked, different ones don't ──
  // The file is read here, where the user sits — picked or dropped — and
  // its text handed to the host.
  const [chooser] = await Promise.all([p.waitForEvent("filechooser"), p.click('button:has-text("Import…")')]);
  await chooser.setFiles({ name: "picked.json", mimeType: "application/json", buffer: Buffer.from('{"patchbay":"configuration"}') });
  await p.waitForFunction(() => window.__actions.at(-1)?.kind === "readConfigImport");
  const picked = await p.evaluate(() => window.__actions.at(-1));
  check("[narrow] Import… reads the picked file here and hands its text to the host", picked.fileName === "picked.json" && picked.text === '{"patchbay":"configuration"}');
  await p.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['{"dropped":true}'], "dropped.json", { type: "application/json" }));
    const card = document.querySelector("[data-import-card]");
    card.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
    card.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await p.waitForFunction(() => window.__actions.at(-1)?.fileName === "dropped.json");
  check("[narrow] a file dropped on the Import card is read the same way", (await p.evaluate(() => window.__actions.at(-1))).text === '{"dropped":true}');
  const item = (id, part, kind, label, fate, differs = [], flags = []) => ({ id, part, kind, label, fate, differs, flags });
  await p.evaluate((items) =>
    window.__patch([{
      kind: "configImportChanged",
      configImport: {
        id: 7, stage: "review", fileName: "patchbay-config-2026-10-13.json", patchbayVersion: "9.0.0", newer: true,
        exportedAt: "2026-10-13T12:00:00.000Z", parts: ["agents", "mcpServers", "settings"], items,
        unread: ["an entry this version doesn't carry (acpPatchbay.laterThing)"],
      },
    }]), [
    item("agent:claude", "agents", "agent", "Claude", "differs", ["env values", "composer choices"]),
    item("agent:kimi", "agents", "agent", "Kimi CLI", "new", [], ["downloaded again for this machine at its first connect"]),
    item("mcpServer:github", "mcpServers", "mcpServer", "GitHub", "unchanged"),
    item("preferences", "settings", "preferences", "Preferences", "differs", ["knobSource", "idleCloseMinutes"]),
    item(`savedRoot:/srv/${LONG}`, "settings", "savedRoot", `/srv/${LONG}`, "new", [], ["doesn't exist on this machine"]),
  ]);
  await p.waitForSelector("[data-import-item]");
  const ticked = async (id) => (await p.locator(`[data-import-item="${id}"] [role="checkbox"]`).getAttribute("data-state")) === "checked";
  const unchanged = p.locator('[data-import-item="mcpServer:github"]');
  check(
    "[narrow] a new item starts ticked, a different one unticked, an unchanged one has no box and no click",
    (await ticked("agent:kimi")) && !(await ticked("agent:claude")) &&
      (await unchanged.locator('[role="checkbox"]').count()) === 0 &&
      (await unchanged.evaluate((el) => el.tagName !== "LABEL" && getComputedStyle(el).cursor !== "pointer")),
  );
  check(
    "[narrow] the review says the file is newer, what didn't read, and each item's flags",
    (await p.$("[data-import-newer]")) !== null && (await p.$("[data-import-unread]")) !== null &&
      (await p.locator('[data-import-item="agent:kimi"]', { hasText: "downloaded again" }).count()) === 1,
  );
  await sweep(p, "settings › Import/Export review");
  await p.locator(".card:has([data-import-item])").screenshot({ path: `${OUT}/narrow-settings-import-review.png` });
  const root = `[data-import-item="savedRoot:/srv/${LONG}"] [role="checkbox"]`;
  await p.click('[data-import-item="agent:kimi"] [role="checkbox"]');
  await p.click(root);
  check(
    "[narrow] with nothing ticked, Apply is off and says why",
    (await p.locator('button:has-text("Apply")').isDisabled()) && (await p.locator("text=Tick what to import.").count()) === 1,
  );
  await p.click('[data-import-item="agent:kimi"] [role="checkbox"]');
  await p.click(root);
  await p.click('[data-import-item="agent:claude"] [role="checkbox"]');
  await p.click('[data-import-part="settings"] > label [role="checkbox"]');
  await p.click('button:has-text("Apply")');
  const applying = await p.evaluate(() => window.__actions.at(-1));
  check(
    "[narrow] Apply sends the import and exactly the ticked items",
    applying?.kind === "applyConfigImport" && applying.importId === 7 &&
      JSON.stringify([...applying.take].sort()) === JSON.stringify(["agent:claude", "agent:kimi", "preferences", `savedRoot:/srv/${LONG}`].sort()),
  );
  await p.evaluate(() => window.__patch([{ kind: "configImportChanged", configImport: { id: 7, stage: "applied", fileName: "patchbay-config-2026-10-13.json", landed: 3, failures: ["Kimi CLI: the registry has no download of it for this machine — it stays as the file had it"] } }]));
  await p.waitForSelector("[data-import-applied]");
  check("[narrow] what landed is said, and what didn't", (await p.locator(".card", { hasText: "Imported 3 items" }).locator("text=Kimi CLI").count()) === 1);
  await p.click('button:has-text("Done")');
  check("[narrow] Done dismisses the import", (await p.evaluate(() => window.__actions.at(-1)))?.kind === "dismissConfigImport");

  // A file holding only what is already here: nothing to tick, nothing to apply.
  await p.evaluate((items) =>
    window.__patch([{
      kind: "configImportChanged",
      configImport: {
        id: 8, stage: "review", fileName: "same.json", patchbayVersion: null, newer: false, exportedAt: null,
        parts: ["agents", "mcpServers", "settings"], items, unread: [],
      },
    }]), [
    item("agent:claude", "agents", "agent", "Claude", "unchanged"),
    item("preferences", "settings", "preferences", "Preferences", "unchanged"),
  ]);
  await p.waitForSelector("[data-import-nothing]");
  check(
    "[narrow] a file with nothing new says so — no Apply, no boxes",
    (await p.locator('button:has-text("Apply")').count()) === 0 &&
      (await p.locator('[data-import-card] [role="checkbox"]').count()) === 0 &&
      (await p.locator('[data-import-card] button:has-text("Close")').count()) === 1,
  );
  const left = (selector) => p.locator(selector).first().evaluate((el) => Math.round(el.getBoundingClientRect().left));
  check(
    "[narrow] a part's items, or its \"nothing in the file\", sit under its name",
    (await left('[data-import-part="mcpServers"] [data-import-items] > div > :last-child')) ===
      (await left('[data-import-part="agents"] [data-import-items] > div > :last-child')),
  );
  await p.locator("[data-import-card]").screenshot({ path: `${OUT}/narrow-settings-import-nothing.png` });
  await p.click('[data-import-card] button:has-text("Close")');
  await p.close();

  // ── File writes: the machine's list, then this workspace's exceptions;
  // the temp dir shown, an overridden row says what holds here, the mute
  // dims what it sets aside — and a control asks the host, never itself ──
  const fw = settingsState();
  fw.section = "edits";
  p = await page(browser, theme0, { width: 900, height: 1100 });
  await renderView(p, "settings", fw);
  const machineCard = p.locator('[data-write-card="machine"]');
  const exceptionsCard = p.locator('[data-write-card="workspace"]');
  await machineCard.waitFor();
  const writeCards = p.locator('[data-write-card]');
  check("[file writes] the temp row shows the place it names", (await machineCard.locator('code:text("/tmp")').count()) === 1);
  check(
    "[file writes] the machine lists its own places — never a folder only this workspace added",
    (await machineCard.locator(".rule").count()) === fw.writeScope.rows.filter((r) => r.machine !== null).length &&
      (await machineCard.locator('code:text("/srv/infra/terraform/environments/production")').count()) === 0,
  );
  check(
    "[file writes] a folder only this workspace added sits in its own list — not among the exceptions",
    (await exceptionsCard.locator('[data-write-group="folders"] code:text("/srv/infra/terraform/environments/production")').count()) === 1 &&
      (await exceptionsCard.locator('[data-write-group="exceptions"] code:text("/srv/infra/terraform/environments/production")').count()) === 0,
  );
  check(
    "[file writes] the exceptions are exactly the machine's places this workspace answers otherwise",
    (await exceptionsCard.locator('[data-write-group="exceptions"] .rule').count()) ===
      fw.writeScope.rows.filter((r) => r.workspace !== null && r.machine !== null).length,
  );
  check("[file writes] an overridden machine row says what holds here", (await machineCard.locator('text="on here"').count()) === 1);
  // #154: each answer says which agents it is for, and its chip changes them
  check(
    "[file writes] an answer says the agents it is for — every agent, or the ones it names",
    (await machineCard.locator(".scope-chip").count()) === fw.writeScope.rows.filter((r) => r.machine !== null).length &&
      (await machineCard.locator(".rule", { has: p.locator('code:text("/home/me/.hermes")') }).locator(".scope-chip").innerText()).trim() === "only Augment" &&
      (await machineCard.locator(".rule").first().locator(".scope-chip").innerText()).trim() === "all agents",
  );
  await machineCard.locator(".rule", { has: p.locator('code:text("/tmp")') }).locator(".scope-chip").click();
  await p.locator('[data-slot="popover-content"] label:has-text("only these agents")').click();
  const placed = await p.evaluate(() => window.__actions.filter((a) => a.kind === "setWriteLocationScope").at(-1));
  check(`[file writes] a place's chip sets the agents its answer is for (${JSON.stringify(placed)})`, placed?.location.kind === "temp" && placed.layer === "machine" && JSON.stringify(placed.agents) === "[]");
  await p.keyboard.press("Escape");
  check("[file writes] nothing dimmed while the mute is off", (await writeCards.locator(".rule.opacity-50").count()) === 0);
  check("[file writes] adding a folder is open while the mute is off", (await writeCards.locator('button:has-text("Add folder…"):not([disabled])').count()) === 2);
  await machineCard.screenshot({ path: `${OUT}/settings-file-writes.png` });
  await exceptionsCard.screenshot({ path: `${OUT}/settings-file-writes-exceptions.png` });
  await machineCard.locator('[aria-label="/home/me/.hermes — this machine"]').click();
  let sent = await p.evaluate(() => window.__actions.at(-1));
  check(
    "[file writes] a machine switch sends that place's answer at that layer",
    sent?.kind === "setWriteLocation" && sent.layer === "machine" && sent.on === false && sent.location?.path === "/home/me/.hermes",
  );
  await exceptionsCard.locator('button:has-text("Add exception")').click();
  const below = (selector) => exceptionsCard.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  check(
    "[file writes] this workspace's Add folder… sits under its folders, apart from the exception row",
    (await below('button:has-text("Add folder…")')) > (await below('[data-write-group="folders"]')) &&
      (await below('[data-write-group="folders"]')) > (await below('button:has-text("Add exception")')),
  );
  sent = await p.evaluate(() => window.__actions.at(-1));
  check(
    "[file writes] a new exception starts as the other answer — the first place still followed, Always ask",
    sent?.kind === "setWriteLocation" && sent.layer === "workspace" && sent.on === true && sent.location?.kind === "alwaysAsk",
  );
  await exceptionsCard.locator('[aria-label="Remove the exception for Temp"]').click();
  sent = await p.evaluate(() => window.__actions.at(-1));
  check("[file writes] removing an exception follows the machine again", sent?.kind === "setWriteLocation" && sent.layer === "workspace" && sent.on === null);
  await p.evaluate((ws) => window.__patch([{ kind: "permissionRulesChanged", commandRules: [], machineCommandRules: [], writeScope: ws }]), {
    ...fw.writeScope,
    rows: fw.writeScope.rows.map((r) => (r.location.kind === "alwaysAsk" ? { ...r, workspace: true, on: true } : r)),
  });
  await machineCard.locator("text=Always ask is on").waitFor({ timeout: 3000 }).catch(() => {}); // the patch rendered
  check(
    "[file writes] always ask dims every other place, kept as set",
    (await machineCard.locator(".rule.opacity-50").count()) === fw.writeScope.rows.filter((r) => r.machine !== null).length - 1 &&
      (await machineCard.locator("text=Always ask is on").count()) === 1,
  );
  check(
    "[file writes] always ask mutes adding a folder on both cards — an exception, the way to lift it here, stays open",
    (await writeCards.locator('button:has-text("Add folder…")[disabled]').count()) === 2 &&
      (await exceptionsCard.locator('button:has-text("Add exception"):not([disabled])').count()) === 1,
  );
  await machineCard.screenshot({ path: `${OUT}/settings-file-writes-muted.png` });
  await p.close();

  // ── Commands (#103): a few hundred rules scroll within their own list —
  // the machine card after them, and the list's own add row, stay in reach ──
  const many = settingsState();
  many.section = "commands";
  many.commandRules = [
    ...Array.from({ length: 330 }, (_, i) => ({ kind: "command", pattern: `tool-${i} *`, verdict: "allow" })),
    ...Array.from({ length: 11 }, (_, i) => ({ kind: "word", pattern: `word-${i}`, verdict: i % 2 === 0 ? "deny" : "ask" })),
  ];
  p = await page(browser, theme0, { width: 900, height: 900 });
  const topOf = (selector) => p.locator(selector).first().evaluate((el) => el.getBoundingClientRect().top);
  // where the machine card starts once a list is long enough to scroll:
  // every rule after that must leave it there
  await renderView(p, "settings", { ...many, commandRules: many.commandRules.slice(0, 30) });
  await p.waitForSelector("[data-rule-list]");
  const machineTopAt30 = await topOf('h2:text("Command rules — this machine")');
  await renderView(p, "settings", many);
  await p.waitForSelector("[data-rule-list]");
  const machineTop = await topOf('h2:text("Command rules — this machine")');
  check(
    `[commands] 341 workspace rules: the machine card starts where it does with 30 — a short scroll away, never pushed off by the list (${Math.round(machineTop)} vs ${Math.round(machineTopAt30)})`,
    Math.abs(machineTop - machineTopAt30) <= 1 && machineTop < 2 * 900,
  );
  check("[commands] 341 workspace rules: the list's own add row stays on screen", (await topOf('button:has-text("Add rule")')) < 900);
  check(
    "[commands] the long list scrolls within itself, every rule kept",
    (await p.locator("[data-rule-list]").first().evaluate((el) => el.scrollHeight > el.clientHeight)) &&
      (await p.locator("[data-rule-list]").first().locator(".rule").count()) === 341,
  );
  check(
    "[commands] the counts read the list: 341 rules, 11 of them words, none allowing",
    /total\s*6\s*5\s*330\s*341/.test(await p.locator("[data-rule-counts]").first().innerText()) &&
      /word\s*6\s*5\s*—\s*11/.test(await p.locator("[data-rule-counts]").first().innerText()),
  );
  check(
    "[commands] the list leads with what wins: deny, then ask, then allow",
    (await p.locator("[data-rule-list]").first().locator(".rule .verdict").first().innerText()) === "deny",
  );
  await p.locator("[data-rule-list] .rule").nth(3).click();
  check("[commands] a press in the rule list focuses the list", await p.locator("[data-rule-list]").first().evaluate((el) => el === document.activeElement));
  await p.keyboard.press("PageDown");
  await p.waitForFunction(() => document.querySelector("[data-rule-list]").scrollTop > 0, null, { timeout: 2000 }).catch(() => {});
  check("[commands] the rule list keeps its Page keys", await p.locator("[data-rule-list]").first().evaluate((el) => el.scrollTop > 0));
  await p.screenshot({ path: `${OUT}/settings-commands-long.png` });

  // ── Commands, rules for named agents (#154): a long list is worked through
  // its filter — by pattern and by agent — and the agents of every rule it
  // shows are set at once; a rule that names agents says so on its row, one
  // for every agent stays as it was ──
  const workspaceCard = p.locator(".card", { has: p.locator('h2:text("Command rules — this workspace")') });
  const lastAction = (kind) => p.evaluate((k) => window.__actions.filter((a) => a.kind === k).at(-1), kind);
  check("[commands] a rule for every agent says nothing of agents on its row", (await workspaceCard.locator("[data-rule-list] .scope-chip span").count()) === 0);
  await workspaceCard.locator('[aria-label="Filter rules by pattern"]').fill("WORD-");
  await workspaceCard.locator("[data-rule-shown]").waitFor();
  check(
    "[commands] the filter narrows the list and the counts with it, and says how many it shows",
    (await workspaceCard.locator("[data-rule-list] .rule").count()) === 11 &&
      /11 of 341 rules shown/.test(await workspaceCard.locator("[data-rule-shown]").innerText()) &&
      /total\s*6\s*5\s*0\s*11/.test(await workspaceCard.locator("[data-rule-counts]").innerText()),
  );
  await workspaceCard.locator('button:has-text("Agents for these 11")').click();
  const bulk = p.locator('[data-slot="popover-content"]');
  check("[commands] the bulk change sets nothing until its agents are chosen", await bulk.locator('button:has-text("Choose the agents")').isDisabled());
  await bulk.locator('label:has-text("only these agents")').click();
  await bulk.locator('label:has-text("Claude Code")').click();
  await bulk.locator('button:has-text("Apply to 11 rules: only Claude Code")').click();
  const scoped = await lastAction("setCommandRulesScope");
  check(
    `[commands] the agents of every rule the filter shows are set at once (${scoped?.rules?.length} rules, ${JSON.stringify(scoped?.agents)})`,
    scoped?.layer === "workspace" && scoped.rules.length === 11 && scoped.rules.every((r) => r.kind === "word" && Object.keys(r).length === 2) && JSON.stringify(scoped.agents) === '["claude"]',
  );
  // the host's answer: those rules now name their agent
  await p.evaluate(
    ([rules, ws]) =>
      window.__patch([{ kind: "permissionRulesChanged", commandRules: rules.map((r) => (r.kind === "word" ? { ...r, agents: ["claude"] } : r)), machineCommandRules: [], writeScope: ws }]),
    [many.commandRules, many.writeScope],
  );
  await workspaceCard.locator(".scope-chip.named").first().waitFor();
  check(
    "[commands] a rule that names agents says so on its row",
    (await workspaceCard.locator("[data-rule-list] .scope-chip.named").count()) === 11 &&
      (await workspaceCard.locator("[data-rule-list] .scope-chip.named").first().innerText()).trim() === "only Claude Code",
  );
  await workspaceCard.locator('[aria-label="Filter rules by pattern"]').fill("");
  const pick = async (label, option) => {
    await workspaceCard.locator(`[aria-label="${label}"]`).click();
    await p.locator(`[role="option"]:has-text("${option}")`).click();
  };
  await pick("Filter rules by agent", "applies to Augment");
  check("[commands] by agent, the list is what that agent is judged by — the rules for another agent left out", (await workspaceCard.locator("[data-rule-list] .rule").count()) === 330);
  await pick("Filter rules by agent", "applies to Claude Code");
  check("[commands] …and every rule that applies to the agent chosen, its own and every agent's", (await workspaceCard.locator("[data-rule-list] .rule").count()) === 341);
  await pick("Filter rules by agent", "for every agent");
  check("[commands] …or the rules for every agent alone", (await workspaceCard.locator("[data-rule-list] .rule").count()) === 330);
  await pick("Filter rules by agent", "all rules");
  // one rule's chip sets that rule alone, saved as it is chosen
  await workspaceCard.locator("[data-rule-list] .scope-chip.named").first().click();
  await p.locator('[data-slot="popover-content"] label:has-text("all agents except these")').click();
  const one = await lastAction("setCommandRulesScope");
  check(`[commands] a rule's own chip sets that rule alone (${JSON.stringify(one?.rules)})`, one?.rules.length === 1 && JSON.stringify(one.agents) === '{"except":[]}');
  await p.keyboard.press("Escape");
  // the add row carries the agents the new rule is for, and the tester judges as the agent chosen
  await workspaceCard.locator('button[title="Which agents the rule being added applies to"]').click();
  await p.locator('[data-slot="popover-content"] label:has-text("only these agents")').click();
  await p.locator('[data-slot="popover-content"] label:has-text("Augment")').click();
  await p.keyboard.press("Escape");
  await workspaceCard.locator('input[placeholder="kubectl get *"]').fill("make deploy");
  await workspaceCard.locator('button:has-text("Add rule")').click();
  const added = await lastAction("addCommandRule");
  check(`[commands] a rule is added for the agents its row names (${JSON.stringify(added?.rule)})`, added?.rule.pattern === "make deploy" && JSON.stringify(added.rule.agents) === '["aug"]');
  await p.fill('[aria-label="Command to test"]', "npm test");
  await p.locator('[aria-label="Test as"]').click();
  await p.locator('[role="option"]:has-text("as Augment")').click();
  const tested = await p.waitForFunction(() => window.__actions.filter((a) => a.kind === "testCommand").find((a) => a.agent === "aug"), null, { timeout: 3000 }).then((h) => h.jsonValue(), () => null);
  check("[commands] the tester judges the line as the agent chosen", tested?.line === "npm test" && tested.agent === "aug");
  // ── without asking (#165): the always-allow switch and the choice for a
  // command no rule decides, each at both layers; a change that lets
  // commands run unasked says so first ──
  const layerRow = (layer) => p.locator(`[data-command-policy="${layer}"]`);
  const summary = p.locator("[data-policy-summary]");
  const alwaysSwitch = layerRow("workspace").locator('[role="switch"]');
  check(
    "[unasked] each layer's rules card holds its two choices, and the page starts asking",
    (await layerRow("workspace").count()) === 1 && (await layerRow("machine").count()) === 1 && (await summary.innerText()).includes("a command no rule decides asks"),
  );
  await layerRow("machine").locator('button[aria-label=\'About "Always allow terminal commands"\']').hover();
  await p.waitForSelector('[role="tooltip"]');
  check("[unasked] what a choice means sits behind its info mark", (await p.locator('[role="tooltip"]').first().innerText()).includes("every workspace on this machine"));
  await p.mouse.move(0, 0);
  const before = await p.evaluate(() => window.__actions.length);
  await alwaysSwitch.click();
  const warned = p.locator('[role="alertdialog"]');
  await warned.waitFor();
  check(
    "[unasked] turning always-allow on first says what it means — nothing sent yet",
    (await warned.innerText()).includes("deny rules included") && (await p.evaluate((n) => window.__actions.slice(n).every((a) => a.kind !== "setAlwaysAllowCommands"), before)),
  );
  await warned.locator('button:has-text("Turn on")').click();
  const turnedOn = await lastAction("setAlwaysAllowCommands");
  check(`[unasked] …and is sent on the second click (${JSON.stringify(turnedOn)})`, turnedOn?.layer === "workspace" && turnedOn.on === true);
  const policyNow = (machine, workspace) => ({
    machine,
    workspace,
    effective: { alwaysAllow: machine.alwaysAllow || workspace.alwaysAllow, unruled: workspace.unruled ?? machine.unruled },
  });
  const said = (text) => p.waitForFunction((t) => document.querySelector("[data-policy-summary]")?.textContent?.includes(t), text);
  await p.evaluate((commandPolicy) => window.__patch([{ kind: "commandPolicyChanged", commandPolicy }]), policyNow({ alwaysAllow: false, unruled: "ask" }, { alwaysAllow: true, unruled: null }));
  await said("every command runs without asking");
  check(
    "[unasked] while it is on, both layers' rules and their other choice are shown set aside, not to be worked on — the switches still are",
    (await p.locator("[data-rules][inert]").count()) === 2 && (await p.locator("[data-unruled][inert]").count()) === 2 && (await p.locator("[data-command-policy] [role='switch']").count()) === 2,
  );
  // off again needs no warning
  await alwaysSwitch.click();
  const turnedOff = await lastAction("setAlwaysAllowCommands");
  check("[unasked] turning it off asks nothing", turnedOff?.on === false && (await warned.count()) === 0);
  await p.evaluate((commandPolicy) => window.__patch([{ kind: "commandPolicyChanged", commandPolicy }]), policyNow({ alwaysAllow: false, unruled: "ask" }, { alwaysAllow: false, unruled: null }));
  await said("a command no rule decides asks");
  const choose = async (label, option) => {
    await p.locator(`[aria-label="${label}"]`).click();
    await p.locator(`[role="option"]:has-text("${option}")`).click();
  };
  await choose("When no rule decides — this machine", "deny —");
  const denied = await lastAction("setUnruledCommands");
  check(`[unasked] deny for what no rule decides is a tightening: sent at once (${JSON.stringify(denied)})`, denied?.layer === "machine" && denied.verdict === "deny" && (await warned.count()) === 0);
  await choose("When no rule decides — this workspace", "allow —");
  await warned.waitFor();
  check("[unasked] allow says a deny rule stops only what can be read", (await warned.innerText()).includes("a deny rule stops only what Patchbay can read"));
  await warned.locator('button:has-text("Allow")').click();
  const allowed = await lastAction("setUnruledCommands");
  check(`[unasked] …then is sent for the layer chosen (${JSON.stringify(allowed)})`, allowed?.layer === "workspace" && allowed.verdict === "allow");
  await p.evaluate((commandPolicy) => window.__patch([{ kind: "commandPolicyChanged", commandPolicy }]), policyNow({ alwaysAllow: false, unruled: "deny" }, { alwaysAllow: false, unruled: "allow" }));
  await said("runs without asking (this workspace's choice)");
  check("[unasked] the page says how the two layers come out here", true);
  await choose("When no rule decides — this workspace", "as this machine (deny)");
  const followed = await lastAction("setUnruledCommands");
  check("[unasked] a workspace can leave the choice to the machine", followed?.layer === "workspace" && followed.verdict === null);
  await p.screenshot({ path: `${OUT}/settings-commands-unasked.png` });
  await p.evaluate((commandPolicy) => window.__patch([{ kind: "commandPolicyChanged", commandPolicy }]), policyNow({ alwaysAllow: false, unruled: "ask" }, { alwaysAllow: false, unruled: null }));
  await sweep(p, "settings › Commands with agent scopes");
  await p.screenshot({ path: `${OUT}/settings-commands-scoped.png` });
  await p.close();

  // ── Permissions (#192): what an agent's own requests get, by kind, at
  // both layers; allowing a kind says what it means first ──
  {
    const perms = settingsState();
    perms.section = "permissions";
    p = await page(browser, theme0, { width: 900, height: 900 });
    await renderView(p, "settings", perms);
    await p.waitForSelector('[data-permission-card="machine"]');
    const trust = await p.locator(".nav .it .name").allInnerTexts();
    check(
      `[permissions] Trust reads Edits, Terminal commands, Permissions, Audit, Data (${JSON.stringify(trust.slice(-5))})`,
      JSON.stringify(trust.slice(-5).map((t) => t.trim())) === JSON.stringify(["Edits", "Terminal commands", "Permissions", "Audit", "Data"]),
    );
    const rows = await p.locator("[data-permission-card] [data-permission-kind]").evaluateAll((els) => els.map((e) => e.getAttribute("data-permission-kind")));
    check(
      `[permissions] two cards, each listing every kind but edit and read (${rows.length})`,
      rows.length === 16 && !rows.includes("edit") && !rows.includes("read"),
    );
    const warned = p.locator('[role="alertdialog"]');
    const pick = async (label, option) => {
      await p.locator(`[aria-label="${label}"]`).click();
      await p.locator(`[role="option"]:has-text("${option}")`).click();
    };
    const before = await p.evaluate(() => window.__actions.length);
    await pick("Execute — this machine", "Allow —");
    await warned.waitFor();
    // its text as written: the title is styled upper-case, which innerText would return
    const said = (await warned.textContent()) ?? "";
    const sent = await p.evaluate((n) => window.__actions.slice(n).filter((a) => a.kind === "setPermissionAnswer"), before);
    check(
      `[permissions] allowing a kind first says what it means — nothing sent yet (${sent.length} sent)`,
      said.includes("Allow Execute requests without asking?") && sent.length === 0,
    );
    await warned.locator('button:has-text("Allow")').click();
    const allowed = await lastAction("setPermissionAnswer");
    check(`[permissions] …and is sent on the second click (${JSON.stringify(allowed)})`, allowed?.layer === "machine" && allowed.toolKind === "execute" && allowed.verdict === "allow");
    await pick("Delete — this workspace", "Reject —");
    const rejected = await lastAction("setPermissionAnswer");
    check(`[permissions] rejecting is a tightening: sent at once (${JSON.stringify(rejected)})`, rejected?.toolKind === "delete" && rejected.verdict === "deny" && (await warned.count()) === 0);
    await p.evaluate((pp) => window.__patch([{ kind: "permissionPolicyChanged", permissionPolicy: pp }]), permissionPolicy({ execute: "allow" }, { delete: "deny", execute: "ask" }));
    await pick("Execute — this workspace", "as this machine (Allow)");
    await warned.waitFor();
    check("[permissions] a workspace handing a kind back to a machine that allows it is warned of too", (await warned.innerText()).includes("in this workspace"));
    await warned.locator('button:has-text("Cancel")').click();
    await p.screenshot({ path: `${OUT}/settings-permissions.png` });
    await sweep(p, "settings › Permissions");
    await p.close();
  }

  // ── Commands tester (#95, #104): a line is asked about with the rule being
  // typed as its draft, and the answer reads command by command ──
  for (const width of [900, 520]) {
    const tester = settingsState();
    tester.section = "commands";
    p = await page(browser, theme0, { width, height: 900 });
    await renderView(p, "settings", tester);
    await p.waitForSelector('[aria-label="Command to test"]');
    const line = `kubectl get pods --watch && rm -rf build && echo $(id) ${LONG}`;
    await p.fill('[aria-label="Command to test"]', line);
    await p.locator('input[placeholder="kubectl get *"]').first().fill("kubectl get *");
    if (width === 900) {
      const copied = await hostCopy(p, p.locator('h2:text("Command rules — this machine")'));
      check(`[commands] text selected after typing in a field survives the host's copy (${JSON.stringify(copied)})`, /this machine/i.test(copied ?? ""));
    }
    const asked = await p
      .waitForFunction(() => window.__actions.filter((a) => a.kind === "testCommand").find((a) => a.draft !== null), null, { timeout: 3000 })
      .then((h) => h.jsonValue())
      .catch(() => null);
    check(
      `[commands ${width}px] the tester asks with the rule being typed as its draft`,
      asked?.line === line && asked?.shell === "none" && asked?.draft?.layer === "workspace" && asked?.draft?.rule?.pattern === "kubectl get *",
    );
    const draft = { rule: { kind: "command", pattern: "kubectl get *", verdict: "allow" }, layer: "workspace" };
    await p.evaluate(
      ([l, d]) =>
        window.__patch([
          {
            kind: "commandJudged",
            line: l,
            shell: "none",
            agent: null,
            judgement: {
              verdict: "deny",
              commands: [
                { text: "kubectl get pods --watch", verdict: "deny", by: { rule: { kind: "word", pattern: "--watch", verdict: "deny" }, layer: "machine" }, also: [d] },
                { text: "rm -rf build", verdict: "ask", by: null, also: [] },
              ],
              unreadable: [{ text: "$(id)", reason: "a command substitution — its output is only known when it runs" }],
              policy: { alwaysAllow: false, unruled: "ask" },
            },
          },
        ]),
      [line, draft],
    );
    await p.waitForSelector("[data-command-judgement]");
    const read = await p.locator("[data-command-judgement]").innerText();
    check(
      `[commands ${width}px] each command reads with its rule, the rules that lost, and what can't be seen`,
      read.includes("word --watch (machine)") && read.includes("allow kubectl get * (workspace) — being typed") &&
        read.includes("no rule matched") && read.includes("its output is only known when it runs") && /Line:\s*deny/.test(read),
    );
    await sweep(p, `settings › Commands tester at ${width}px`);
    await p.screenshot({ path: `${OUT}/settings-commands-tester-${width}.png`, fullPage: true });
    await p.close();
  }

  // Every text the user or an agent gives, long at once: the surfaces above
  // feed long text where it was known to bite; this feeds it everywhere the
  // fixtures show text, so a surface nobody suspected is checked too.
  const SHOWN = new Set(["name", "title", "label", "description", "message", "detail", "command", "pattern", "inputHint", "content", "path", "conversationTitle", "hint", "note", "error", "serverName", "unavailableReason", "reported", "pinned", "from", "to"]);
  const lengthen = (v, key) =>
    Array.isArray(v)
      ? v.map((x) => lengthen(x, key))
      : v !== null && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lengthen(x, k)]))
        : typeof v === "string" && SHOWN.has(key) && v !== ""
          ? `${v} ${LONG}`
          : v;
  const longAv = lengthen(agentViewState({ live: true }));
  for (const width of [260, 340]) {
    p = await page(browser, theme0, { width, height: 900 });
    await renderView(p, "agent-view", longAv);
    await p.waitForSelector(".prompt-editor");
    // every collapsed thing open, so what it holds is measured too
    // (a disclosure, not a menu: a popup's own pass opens it below)
    for (const toggle of await p.$$('.chat [aria-expanded="false"]:not([aria-haspopup]):not([role="combobox"])')) await toggle.click({ timeout: 2000 }).catch(() => {});
    await sweep(p, `everything long › agent view at ${width}px`);
    await p.screenshot({ path: `${OUT}/narrow-everything-long-${width}.png`, fullPage: true });
    for (const [trigger, slot, where] of [
      [".readout-strip .chip.plan", null, "the plan"],
      ['button[aria-label="Sessions"]', "sheet-content", "the sessions drawer"],
      ['button[aria-label="New session"]', "sheet-content", "the agents drawer"],
      ['button[aria-label^="Other sessions"]', "popover-content", "other sessions"],
      [".ctx-add", "popover-content", "the context adder"],
      ['.sess-row button[aria-label="Session actions"]', "dropdown-menu-content", "session actions"],
    ]) {
      if (slot === null) {
        await p.click(trigger, { timeout: 3000 }).catch(() => {});
        await sweep(p, `everything long › ${where} at ${width}px`);
      } else {
        await opened(p, trigger, slot, `everything long › ${where} at ${width}px`);
      }
      await p.keyboard.press("Escape");
    }
    await p.click(".prompt-editor");
    await p.keyboard.type("/");
    await p.waitForSelector(".pop.slash .it", { timeout: 3000 }).catch(() => {});
    await sweep(p, `everything long › the / menu at ${width}px`);
    await p.close();
  }
  // Settings at the narrow editor width the passes above use. A disclosure
  // is opened to measure what it holds; a select is not — its open list
  // would hold the page, and every click after it would wait for nothing.
  p = await page(browser, theme0, { width: 520, height: 900 });
  await renderView(p, "settings", lengthen(settingsState()));
  await p.waitForSelector(".section h1");
  for (const section of await p.$$eval(".nav .it", (items) => items.map((it) => it.textContent.trim()))) {
    await p.click(`.nav .it:has-text("${section}")`);
    await p.waitForFunction((name) => document.querySelector(".section h1")?.textContent === name, section, { timeout: 3000 }).catch(() => {});
    for (const toggle of await p.$$('.section [aria-expanded="false"]:not([aria-haspopup]):not([role="combobox"])')) await toggle.click({ timeout: 2000 }).catch(() => {});
    await sweep(p, `everything long › settings › ${section}`);
    // a toggle may have opened a layer that holds the page (a dialog)
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
  }
  await p.close();

  // Settings in an editor narrower than its nav was drawn for (#179): at
  // the narrow width the nav is a rail of icons, each named by a tooltip
  // there and only there, and every section keeps its controls in view.
  p = await page(browser, theme0, { width: 360, height: 900 });
  await renderView(p, "settings", settingsState());
  await p.waitForSelector(".section h1");
  const rail = await p.$eval(".nav", (el) => Math.round(el.getBoundingClientRect().width));
  check(`[narrow] Settings at 360px: the nav is a rail of icons (${rail}px)`, rail <= 60);
  await p.hover(".nav .it >> nth=0");
  const named = await p
    .waitForFunction(() => document.querySelector('[data-slot="tooltip-content"]')?.checkVisibility() === true, null, { timeout: 3000 })
    .then(() => p.$eval('[data-slot="tooltip-content"]', (el) => el.innerText), () => "");
  check(`[narrow] Settings at 360px: a rail icon is named by its tooltip (${JSON.stringify(named)})`, named.includes("Agents"));
  await p.mouse.move(300, 600);
  for (const section of await p.$$eval(".nav .it", (items) => items.map((it) => it.textContent.trim()))) {
    await p.click(`.nav .it:has-text("${section}")`);
    await p.waitForFunction((name) => document.querySelector(".section h1")?.textContent === name, section, { timeout: 3000 }).catch(() => {});
    await p.mouse.move(300, 600);
    await sweep(p, `settings at 360px › ${section}`);
  }
  await p.screenshot({ path: `${OUT}/settings-rail-360.png` });
  await p.close();
  p = await page(browser, theme0, { width: 900, height: 700 });
  await renderView(p, "settings", settingsState());
  await p.waitForSelector(".section h1");
  await p.hover(".nav .it >> nth=0");
  await p.waitForTimeout(600);
  const tipWide = await p.$eval('[data-slot="tooltip-content"]', (el) => el.checkVisibility()).catch(() => false);
  check("[narrow] Settings at full width: the nav shows its labels, and no tooltip repeats one", !tipWide);
  await p.close();
}

// ── sub-agents (#60): a chip in the read-out strip in the session marks'
// vocabulary, its own last-known look for work no longer confirmed; a
// Radix roster in tree order, Cancel only where granted; a row opens the
// sub-agent's transcript inside the session's chat, under the path back through
// its parents; one card per delegation, its messages collapsed inside; a
// sub-agent's ask names it.
// Theme-independent: run once. ──
// a tool call names the sub-agent it works on (#197): a line in its details,
// the sub-agent's name opening its transcript as its card does; a session
// this window doesn't hold is said to be unknown, not dropped.
if (runs("tool-session-ref")) {
  const av = agentViewState({ live: false });
  av.subagents = {
    s1: [{ id: "s1/a", parentId: "s1", title: "Explore src", description: "general-purpose", conversationTitle: null, state: { state: "running" }, lastKnown: { state: "running" }, cancel: false, cwd: null, additionalDirectories: null, config: [] }],
  };
  const call = (id, ref) => ({ kind: "toolCall", id, title: `Task ${id}`, status: "in_progress", toolKind: "think", input: null, output: null, locations: [], content: [{ kind: "session", id: ref }], diffs: {}, denied: false });
  av.transcripts = { ...av.transcripts, s1: [...av.transcripts.s1, call("task-1", "s1/a"), call("task-2", null)], "s1/a": [{ kind: "text", id: "sub-text", text: "Looking." }] };
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", av);
  await p.waitForSelector(".prompt-editor");
  const card = (title) => p.locator(".tool-call", { has: p.locator(".tool-hd", { hasText: title }) });
  for (const title of ["Task task-1", "Task task-2"]) {
    const toggle = card(title).locator('button[aria-label="Show details"]');
    if ((await toggle.count()) > 0) await toggle.click();
  }
  const named = card("Task task-1").locator(".tool-session");
  check(`[tool session] a call names the sub-agent it works on ("${(await named.textContent())?.trim()}")`, (await named.textContent())?.trim() === "Sub-agent:Explore src" && (await named.locator("button.session-link").count()) === 1);
  check(`[tool session] …one this window doesn't hold is said to be unknown ("${(await card("Task task-2").locator(".tool-session").textContent())?.trim()}")`, (await card("Task task-2").locator(".tool-session").textContent())?.trim() === "Sub-agent:another session, not known here");
  check("[tool session] …and no placeholder is left", (await p.getByText("session · not shown here").count()) === 0);
  await card("Task task-1").screenshot({ path: `${OUT}/tool-session-ref.png` });
  await named.locator("button.session-link").click();
  check("[tool session] …its name opens the sub-agent's transcript", await p.waitForSelector('.subagent-bar .subagent-head:has-text("Explore src")', { timeout: 3000 }).then(() => true, () => false));
  await p.close();
}

// ── env profiles (#200): the person button on the card names the profile
// this window runs the agent with; its menu switches, the default first;
// Edit profiles opens the editor, which won't save a nameless or repeated
// name; a profile removed under this window says so. Theme-independent. ──
if (runs("agent-profiles")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 900, height: 800 });
  const st = settingsState();
  await renderView(p, "settings", st);
  await p.waitForSelector(".section h1");
  const card = p.locator(".card", { has: p.locator(".nm", { hasText: "Claude Code" }) });
  const button = card.locator(".profile-trigger");
  check("[profiles] the person button is on the card, the default showing as the person alone", (await button.getAttribute("aria-label")) === "Claude Code: its default profile" && ((await button.textContent()) ?? "").trim() === "");
  const config = st.agentConfigs.find((c) => c.id === "claude");
  const row = st.agents.find((a) => a.id === "claude");
  await p.evaluate(
    ([c, r]) => window.__patch([{ kind: "agentConfigsChanged", configs: [c] }, { kind: "agentUpserted", agent: r }]),
    [{ ...config, profiles: [{ id: "p1", name: "work", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok" } }] }, { ...row, profile: { id: "p1", name: "work" } }],
  );
  await p.waitForFunction(() => document.querySelector(".profile-trigger")?.textContent?.includes("work"), null, { timeout: 3000 }).catch(() => {});
  check("[profiles] a window on another profile names it on the button", ((await button.textContent()) ?? "").includes("work"));
  await button.click();
  const items = (await p.locator('[data-slot="dropdown-menu-content"] [role="menuitem"]').allTextContents()).map((t) => t.trim());
  check(`[profiles] the menu: the default first, each profile, then Edit profiles (${JSON.stringify(items)})`, JSON.stringify(items) === JSON.stringify(["Defaultits own sign-in", "work", "Edit profiles…"]));
  await p.screenshot({ path: `${OUT}/agent-profiles-menu.png` });
  await p.getByRole("menuitem", { name: /^Default/ }).click();
  const picked = await p.evaluate(() => window.__actions.filter((a) => a.kind === "setAgentProfile").at(-1));
  check(`[profiles] picking the default asks the host to switch (${JSON.stringify(picked)})`, JSON.stringify(picked) === JSON.stringify({ kind: "setAgentProfile", patchbayAgentId: "claude", profileId: null }));
  await button.click();
  await p.getByRole("menuitem", { name: "work" }).click();
  check("[profiles] picking the profile already in use asks nothing", (await p.evaluate(() => window.__actions.filter((a) => a.kind === "setAgentProfile").length)) === 1);
  await button.click();
  await p.getByRole("menuitem", { name: "Edit profiles…" }).click();
  const form = card.locator(".profiles-form");
  await form.waitFor({ timeout: 3000 });
  check("[profiles] Edit profiles opens the editor with each profile and its values", (await form.locator('input[aria-label="Profile name"]').inputValue()) === "work" && (await form.locator("textarea").inputValue()) === "CLAUDE_CODE_OAUTH_TOKEN=tok");
  await form.getByRole("button", { name: "Add profile" }).click();
  const save = form.getByRole("button", { name: "Save" });
  check("[profiles] a nameless profile can't be saved, and says why", (await save.isDisabled()) && (await form.getByText("Every profile needs a name.").count()) === 1);
  await form.locator('input[aria-label="Profile name"]').nth(1).fill("WORK");
  check("[profiles] nor two with one name", (await save.isDisabled()) && (await form.getByText("Two profiles have the same name.").count()) === 1);
  await form.locator('input[aria-label="Profile name"]').nth(1).fill("personal");
  await form.locator("textarea").nth(1).fill("ANTHROPIC_API_KEY=sk-personal");
  await p.screenshot({ path: `${OUT}/agent-profiles-form.png` });
  await save.click();
  const saved = await p.evaluate(() => window.__actions.filter((a) => a.kind === "saveAgentProfiles").at(-1));
  check(
    `[profiles] Save sends the profiles whole, the new one without an id (${JSON.stringify(saved)})`,
    JSON.stringify(saved) ===
      JSON.stringify({
        kind: "saveAgentProfiles",
        patchbayAgentId: "claude",
        profiles: [
          { id: "p1", name: "work", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok" } },
          { name: "personal", env: { ANTHROPIC_API_KEY: "sk-personal" } },
        ],
      }) && (await form.count()) === 0,
  );
  await p.evaluate((r) => window.__patch([{ kind: "agentUpserted", agent: r }]), { ...row, profile: { gone: true } });
  check("[profiles] a profile removed under this window says the agent runs with its default", await card.getByText(/was removed — it runs with its default/).waitFor({ timeout: 3000 }).then(() => true, () => false));
  await p.close();
}

// ── the accounts an agent says it is set up with (#195): on its card in
// Settings, the ones in use first, the others dimmed; none, no line; a long
// one wraps in a narrow pane rather than run past it. Theme-independent. ──
if (runs("agent-accounts")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 360, height: 700 });
  await renderView(p, "settings", settingsState());
  await p.waitForSelector(".section h1");
  const line = p.locator(".card", { has: p.locator(".nm", { hasText: "Claude Code" }) }).locator(".note.agent-accounts");
  check("[accounts] an agent that names no account shows no line", (await line.count()) === 0);
  const claudeRow = settingsState().agents.find((a) => a.id === "claude");
  await p.evaluate((row) => window.__patch([{ kind: "agentUpserted", agent: row }]), {
    ...claudeRow,
    accounts: [
      { label: "Anthropic API key", active: false, description: "ANTHROPIC_API_KEY" },
      { label: "Claude subscription", active: true, name: "Ann Example", email: "ann.example.with.a.long.address@example-organization.com", organization: "Example Org" },
    ],
  });
  await line.waitFor({ timeout: 3000 });
  const shown = await line.locator(".account").evaluateAll((els) => els.map((el) => ({ text: el.textContent, idle: el.classList.contains("idle") })));
  check(
    `[accounts] the ones in use first, each as the agent describes it, the others dimmed (${JSON.stringify(shown)})`,
    JSON.stringify(shown) ===
      JSON.stringify([
        { text: "Claude subscription — Ann Example · ann.example.with.a.long.address@example-organization.com · Example Org", idle: false },
        { text: "Anthropic API key (ANTHROPIC_API_KEY)", idle: true },
      ]),
  );
  check("[accounts] a long one wraps within the card, never past it", await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await line.screenshot({ path: `${OUT}/agent-accounts.png` });
  await p.close();
}

// ── editing a sent prompt (#185, #91): Edit where the agent forks before
// the prompt (a cursor there) and on the first prompt (a new session), none
// elsewhere; the edit asks the host, and the words come back in the new
// session's composer, its files staged from the session they were sent in.
// Theme-independent. ──
if (runs("prompt-edit")) {
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", agentViewState({ live: false }));
  await p.waitForSelector(".prompt-editor");
  const editOn = (text) => p.locator(".group", { has: p.locator(".msg-user", { hasText: text }) }).locator('button[aria-label="Edit prompt"]');
  check("[edit] an agent that doesn't fork offers no Edit anywhere", (await p.locator('button[aria-label="Edit prompt"]').count()) === 0);
  const state = agentViewState({ live: false });
  const matrix = Object.fromEntries(CAPABILITY_ROWS.map((row) => [row, { declared: row === "session.fork", used: false }]));
  await p.evaluate((agent) => window.__patch([{ kind: "agentUpserted", agent }]), { ...state.agents[0], capabilities: matrix });
  await editOn("find foo").waitFor({ timeout: 3000 }).catch(() => {});
  check("[edit] the first prompt can be edited — in a new session, nothing before it to fork at", (await editOn("find foo").count()) === 1);
  check("[edit] a prompt with no cursor before it can't", (await editOn("keep going").count()) === 0);
  check("[edit] a harness's message in the user's place never can", (await p.locator('button[aria-label="Edit prompt"]').count()) === 1);
  await p.evaluate(() => window.__patch([{ kind: "cursorUpdated", patchbaySessionId: "s1", cursor: { cursorId: "before:u2", blockId: "u2", position: "before", fork: true } }]));
  await editOn("keep going").waitFor({ timeout: 3000 }).catch(() => {});
  check("[edit] where the agent announces a fork cursor before it, it can", (await editOn("keep going").count()) === 1);
  await p.locator(".msg-user", { hasText: "keep going" }).hover();
  await editOn("keep going").click();
  const asked = await p.evaluate(() => window.__actions.filter((a) => a.kind === "editPrompt").at(-1));
  check(`[edit] Edit asks the host to edit that prompt (${JSON.stringify(asked)})`, JSON.stringify(asked) === JSON.stringify({ kind: "editPrompt", patchbaySessionId: "s1", blockId: "u2" }));
  await p.evaluate(() => window.__patch([{ kind: "cursorUpdated", patchbaySessionId: "s1", cursor: { cursorId: "before:u2", blockId: "u2", position: "before", fork: false } }]));
  await editOn("keep going").waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  check("[edit] a cursor the agent no longer forks at takes the Edit away", (await editOn("keep going").count()) === 0);
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "composerPrefilled",
        patchbaySessionId: "s1",
        from: "s0",
        prompt: { kind: "user", id: "u1", parts: [{ kind: "text", text: "find foo in " }, { kind: "mention", name: "api.ts", uri: "file:///ws/src/api.ts" }, { kind: "text", text: " and fix it" }] },
      },
    ]),
  );
  await p.waitForFunction(() => document.querySelector(".prompt-editor")?.textContent === "find foo in @api.ts and fix it", null, { timeout: 3000 }).catch(() => {});
  const box = await p.locator(".prompt-editor").textContent();
  check(`[edit] the edited prompt's words land in the new session's composer, a mention a token again (${box})`, box === "find foo in @api.ts and fix it" && (await p.locator(".prompt-editor .mention-token").count()) === 1);
  check("[edit] …and nothing is sent", (await p.evaluate(() => window.__actions.filter((a) => a.kind === "sendPrompt").length)) === 0);
  const restaged = await p.evaluate(() => window.__actions.filter((a) => a.kind === "restagePromptFiles").at(-1));
  check(`[edit] …its files staged from the session it was sent in (${JSON.stringify(restaged)})`, restaged?.from === "s0" && restaged?.blockId === "u1" && restaged?.patchbaySessionId === "s1");
  check("[edit] …and the composer takes it, so nothing fills a box with it again", (await p.evaluate(() => window.__actions.filter((a) => a.kind === "takeComposerPrefill").length)) === 1);
  await p.screenshot({ path: `${OUT}/prompt-edit.png` });
  await p.close();
  // a view that opens after the edit — the new session's own tab — finds the
  // words waiting and takes them
  const late = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(late, "agent-view", {
    ...agentViewState({ live: false }),
    composerPrefill: { seq: 3, patchbaySessionId: "s1", from: "s0", prompt: { kind: "user", id: "u1", parts: [{ kind: "text", text: "the edited words" }] } },
  });
  await late.waitForFunction(() => document.querySelector(".prompt-editor")?.textContent === "the edited words", null, { timeout: 3000 }).catch(() => {});
  check(
    "[edit] a view that opens after the edit — the new session's tab — still gets the words, and takes them",
    (await late.locator(".prompt-editor").textContent()) === "the edited words" &&
      JSON.stringify(await late.evaluate(() => window.__actions.filter((a) => a.kind === "takeComposerPrefill"))) === JSON.stringify([{ kind: "takeComposerPrefill", seq: 3 }]),
  );
  await late.close();
}

// ── plans by id (#186): the checklists stacked under one chip, newest
// first; a plan the agent wrote as a document under a chip of its own,
// rendered as its messages are, its file or the whole plan a click away; a
// removed plan gone; and the strip following the conversation in view — a
// sub-agent's plans inside it. Theme-independent. ──
if (runs("plans")) {
  const av = agentViewState({ live: false });
  av.subagents = {
    s1: [{ id: "s1/a", parentId: "s1", title: "Explore src", description: "general-purpose", conversationTitle: null, state: { state: "running" }, lastKnown: { state: "running" }, cancel: false, cwd: null, additionalDirectories: null, config: [] }],
  };
  const call = { kind: "toolCall", id: "task-1", title: "Task task-1", status: "in_progress", toolKind: "think", input: null, output: null, locations: [], content: [{ kind: "session", id: "s1/a" }], diffs: {}, denied: false };
  av.transcripts = { ...av.transcripts, s1: [...av.transcripts.s1, call], "s1/a": [{ kind: "text", id: "sub-text", text: "Looking." }] };
  av.plans = { ...av.plans, "s1/a": [{ planId: "plan", type: "items", entries: [{ content: "read a", status: "completed" }, { content: "read b", status: "in_progress" }, { content: "read c", status: "pending" }] }] };
  const p = await page(browser, Object.keys(THEMES)[0], { width: 420, height: 900 });
  await renderView(p, "agent-view", av);
  await p.waitForSelector(".readout-strip .chip.plan");
  const patch = (events) => p.evaluate((e) => window.__patch(e), events);
  const chipText = (sel) => p.locator(sel).textContent({ timeout: 2000 }).then((t) => t.trim(), () => null);
  const last = (kind) => p.evaluate((k) => window.__actions.filter((a) => a.kind === k).at(-1), kind);

  await patch([{ kind: "planUpdated", patchbaySessionId: "s1", plan: { planId: "plan", type: "items", entries: [{ content: "write it", status: "in_progress" }, { content: "test it", status: "pending" }] } }]);
  await p.waitForFunction(() => document.querySelector(".readout-strip .chip.plan")?.textContent?.includes("0/2"), null, { timeout: 3000 }).catch(() => {});
  check(`[plans] the checklist chip reads the most recently changed checklist (${await chipText(".readout-strip .chip.plan")})`, (await chipText(".readout-strip .chip.plan"))?.startsWith("Plan 0/2 — write it") === true);
  await p.click(".readout-strip .chip.plan");
  await p.waitForSelector(".plan-panel .checklist");
  const lists = await p.$$eval(".plan-panel .checklist", (els) => els.map((el) => el.textContent.trim().slice(0, 12)));
  check(`[plans] its panel stacks every checklist, newest first (${JSON.stringify(lists)})`, lists.length === 2 && lists[0].startsWith("write it"));
  await p.locator(".plan-panel").screenshot({ path: `${OUT}/plans-checklists.png` });
  await p.click(".plan-panel .head .close");

  check("[plans] no document, no document chip", (await p.locator(".readout-strip .chip.plan-doc").count()) === 0);
  await patch([{ kind: "planUpdated", patchbaySessionId: "s1", plan: { planId: "plan-mode", type: "markdown", content: "## Ship the fix\n\n1. Write the test in [the parser](src/parser.ts)\n2. Make it pass" } }]);
  await p.waitForSelector(".readout-strip .chip.plan-doc", { timeout: 3000 });
  await p.click(".readout-strip .chip.plan-doc");
  await p.waitForSelector(".plan-doc-panel .plan-doc");
  check(
    `[plans] a plan written as a document opens rendered, as the agent's messages are ("${await p.locator(".plan-doc-panel .plan-doc h2").textContent().catch(() => null)}")`,
    (await p.locator(".plan-doc-panel .plan-doc h2").textContent().catch(() => null)) === "Ship the fix" && (await p.locator(".plan-doc-panel .plan-doc ol li").count()) === 2,
  );
  await p.locator(".plan-doc-panel").screenshot({ path: `${OUT}/plans-document.png` });
  await p.click('.plan-doc-panel a:has-text("the parser")');
  check(`[plans] a local link in a plan opens against where its agent works (${JSON.stringify(await last("openLink"))})`, JSON.stringify(await last("openLink")) === JSON.stringify({ kind: "openLink", patchbaySessionId: "s1", href: "src/parser.ts" }));
  await p.click('.plan-doc-panel button:has-text("Open in editor")');
  check(`[plans] without a file, Open in editor asks for the whole plan in a tab (${JSON.stringify(await last("openPlanDocument"))})`, JSON.stringify(await last("openPlanDocument")) === JSON.stringify({ kind: "openPlanDocument", patchbaySessionId: "s1", planId: "plan-mode" }));
  await patch([{ kind: "planUpdated", patchbaySessionId: "s1", plan: { planId: "design", type: "markdown", content: "Design notes", path: "/home/u/project/PLAN.md" } }]);
  await p.waitForFunction(() => document.querySelectorAll(".plan-doc-panel .plan-doc").length === 2, null, { timeout: 3000 }).catch(() => {});
  check("[plans] two documents: both in the panel, the chip counts them", (await p.locator(".plan-doc-panel .plan-doc").count()) === 2 && (await chipText(".readout-strip .chip.plan-doc")) === "Plan document 2");
  await p.click('.plan-doc-panel button:has-text("Open file")');
  check(`[plans] with a file, Open file opens it (${JSON.stringify(await last("openFile"))})`, (await last("openFile"))?.path === "/home/u/project/PLAN.md");
  await patch([
    { kind: "planRemoved", patchbaySessionId: "s1", planId: "plan-mode" },
    { kind: "planRemoved", patchbaySessionId: "s1", planId: "design" },
  ]);
  await p.waitForSelector(".readout-strip .chip.plan-doc", { state: "detached", timeout: 3000 }).catch(() => {});
  check("[plans] removed plans go, their chip and its panel with them", (await p.locator(".readout-strip .chip.plan-doc").count()) === 0 && (await p.locator(".plan-doc-panel").count()) === 0);

  const card = p.locator(".tool-call", { has: p.locator(".tool-hd", { hasText: "Task task-1" }) });
  const toggle = card.locator('button[aria-label="Show details"]');
  if ((await toggle.count()) > 0) await toggle.click();
  await card.locator(".tool-session button.session-link").click();
  await p.waitForSelector(".subagent-bar", { timeout: 3000 });
  await p.waitForFunction(() => document.querySelector(".readout-strip .chip.plan")?.textContent?.includes("1/3"), null, { timeout: 3000 }).catch(() => {});
  check(`[plans] inside a sub-agent's conversation, the strip shows its plan (${await chipText(".readout-strip .chip.plan")})`, (await chipText(".readout-strip .chip.plan"))?.startsWith("Plan 1/3 — read b") === true);
  await p.close();
}

if (runs("subagents")) {
  const theme0 = Object.keys(THEMES)[0];
  const sub = (id, over) => ({
    id, parentId: "s1", title: null, description: "general-purpose", conversationTitle: null, state: null, lastKnown: null,
    cancel: false, cwd: null, additionalDirectories: null, config: [], ...over,
  });
  const av = agentViewState({ live: false });
  av.subagents = {
    s1: [
      sub("s1/a", { title: "Count lines in a.txt", state: { state: "running" }, lastKnown: { state: "running" }, cancel: true, config: [{ id: "model", name: "Model", type: "select", currentValue: "haiku", options: [{ value: "haiku", name: "Haiku" }] }] }),
      sub("s1/b", { title: "Create c.txt", state: { state: "requires_action" }, lastKnown: { state: "requires_action" }, cwd: "/ws/.claude/worktrees/agent-b" }),
      sub("s1/a1", { parentId: "s1/a", title: "Nested read", state: { state: "unknown" }, lastKnown: { state: "running" } }),
      sub("s1/d", { title: "Done one", state: { state: "idle", stopReason: "end_turn" }, lastKnown: { state: "idle", stopReason: "end_turn" }, cancel: true }),
    ],
  };
  av.transcripts = {
    ...av.transcripts,
    s1: [
      ...av.transcripts.s1,
      { kind: "sessionMessage", id: "message:m1", direction: "to", peer: "s1/a", parts: [{ kind: "text", text: "Count the lines in /ws/a.txt." }] },
      { kind: "text", id: "text-between", text: "Waiting on the counter." },
      { kind: "sessionMessage", id: "message:m1r", direction: "from", peer: "s1/a", parts: [{ kind: "text", text: "a.txt has **4** lines." }] },
      { kind: "sessionMessage", id: "message:m2", direction: "to", peer: "s1/d", parts: [{ kind: "text", text: "Read b.txt too." }] },
      { kind: "sessionMessage", id: "message:m2r", direction: "from", peer: "s1/d", parts: [{ kind: "text", text: "Read it." }] },
      { kind: "sessionMessage", id: "message:m3", direction: "to", peer: "s1/d", parts: [{ kind: "text", text: "And c.txt." }] },
      { kind: "sessionMessage", id: "message:m4", direction: "to", peer: "s1/b", parts: [{ kind: "text", text: "Create c.txt with one line." }] },
      ...Array.from({ length: 12 }, (_, i) => ({ kind: "text", id: `fill${i}`, text: "The session goes on." })),
      {
        kind: "permission", id: "perm-sub", subagent: { id: "s1/b", title: "Create c.txt" }, title: "Write c.txt", detail: "", facts: [],
        options: [{ optionId: "y", label: "Allow once", kind: "allow_once" }, { optionId: "n", label: "Reject", kind: "reject_once" }], resolution: null,
      },
    ],
    "s1/a": [
      { kind: "sessionMessage", id: "message:m1in", direction: "from", peer: "s1", parts: [{ kind: "text", text: "Count the lines in /ws/a.txt." }] },
      { kind: "text", id: "text-sub-1", text: "Reading it now." },
      { kind: "toolCall", id: "sub-call", title: "Read a.txt", status: "in_progress", toolKind: "read", locations: [], content: [], diffs: {}, denied: false, interrupted: false, input: null, output: null },
      { kind: "sessionMessage", id: "message:n1", direction: "to", peer: "s1/a1", parts: [{ kind: "text", text: "Read the first line." }] },
    ],
    "s1/a1": [
      { kind: "sessionMessage", id: "message:n1in", direction: "from", peer: "s1/a", parts: [{ kind: "text", text: "Read the first line." }] },
      { kind: "text", id: "text-sub-2", text: "Nested at work." },
    ],
  };
  const p = await page(browser, theme0, { width: 420, height: 900 });
  await renderView(p, "agent-view", av);
  await p.waitForSelector(".readout-strip .chip.subagents");
  const chip = await p.$eval(".readout-strip .chip.subagents", (el) => el.textContent.trim());
  check(`[sub-agents] the full roster's chip counts them ("${chip}")`, chip === "4 sub-agents");
  const atWorkChip = await p.$eval(".readout-strip .chip.at-work", (el) => el.textContent.trim());
  const atWorkTitle = await p.$eval(".readout-strip .chip.at-work", (el) => el.title);
  check(`[sub-agents] the at-work chip says what they do, whole on hover ("${atWorkTitle}")`, atWorkTitle === "1 running · 1 waiting on you · 1 not confirmed" && atWorkChip === atWorkTitle);
  check("[sub-agents] the at-work chip carries the most urgent mark — waiting on you", (await p.$(".readout-strip .chip.at-work .bg-warn")) !== null);
  check("[sub-agents] the roster's chip carries no mark of its own", (await p.$(".readout-strip .chip.roster .bg-warn")) === null);
  const chips = await p.$$eval(".readout-strip .chip", (els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  const overlap = chips.some((a, i) => chips.slice(i + 1).some((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
  check(`[sub-agents] five chips share the strip, none over another (${chips.length})`, chips.length === 5 && !overlap);
  const planBottom = await p.$eval(".readout-strip .chip.plan", (el) => el.getBoundingClientRect().bottom);
  const rowTops = await p.$$eval(".readout-strip .chip:not(.plan)", (els) => els.map((el) => el.getBoundingClientRect().top));
  check(`[sub-agents] the plan has its own row above the others, which share one (${[...new Set(rowTops)].join(", ")})`, rowTops.every((top) => top >= planBottom) && new Set(rowTops).size === 1);
  check("[sub-agents] the count stays whole at 420px: what they do is what gives way", await p.$eval(".readout-strip .chip.roster .label", (el) => el.scrollWidth <= el.clientWidth));
  await p.locator(".readout-strip").screenshot({ path: `${OUT}/subagents-strip.png` });
  await p.click(".readout-strip .chip.at-work");
  check("[sub-agents] the at-work chip opens its own panel, a Radix popover", await p.waitForSelector('[data-slot="popover-content"].subagents-panel.at-work', { timeout: 3000 }).then(() => true, () => false));
  const working = await p.$$eval(".subagents-panel.at-work .subagent-row .name", (els) => els.map((el) => el.textContent));
  check(`[sub-agents] it lists only those at work, in the roster's order (${working.join(", ")})`, JSON.stringify(working) === JSON.stringify(["Count lines in a.txt", "Nested read", "Create c.txt"]));
  const pads = await p.$$eval(".subagents-panel.at-work .subagent-row", (els) => els.map((el) => el.style.paddingLeft));
  check(`[sub-agents] flat, nested ones not indented (${pads.join(", ")})`, new Set(pads).size === 1);
  check("[sub-agents] a row there has the same head, Cancel where granted", (await p.locator(".subagents-panel.at-work .subagent-row", { hasText: "Count lines in a.txt" }).locator(".cancel").count()) === 1);
  await settled(p);
  await p.screenshot({ path: `${OUT}/subagents-at-work.png` });
  await p.click('.subagents-panel.at-work .subagent-row:has-text("Nested read") .open');
  check("[sub-agents] a row there opens its transcript, the panel closing", await p.waitForSelector('.subagent-bar .subagent-head:has-text("Nested read")', { timeout: 3000 }).then(() => true, () => false) && (await p.$(".subagents-panel")) === null);
  await p.click('.subagent-bar .session-link:has-text("find foo")');
  await p.waitForSelector(".subagent-bar", { state: "detached" });
  await p.click(".readout-strip .chip.subagents");
  check("[sub-agents] the roster opens from the strip, a Radix popover", await p.waitForSelector('[data-slot="popover-content"].subagents-panel', { timeout: 3000 }).then(() => true, () => false));
  const names = await p.$$eval(".subagents-panel .subagent-row .name", (els) => els.map((el) => el.textContent));
  check(`[sub-agents] the roster is in tree order (${names.join(", ")})`, JSON.stringify(names) === JSON.stringify(["Count lines in a.txt", "Nested read", "Create c.txt", "Done one"]));
  const nested = p.locator(".subagents-panel .subagent-row", { hasText: "Nested read" });
  check("[sub-agents] work no longer confirmed shows its last-known look, never live", (await nested.locator(".unknown-dot.running").count()) === 1 && (await nested.locator(".live-dot").count()) === 0);
  check("[sub-agents] it says what was last known", (await nested.locator(".state", { hasText: "unknown — last running" }).count()) === 1);
  check("[sub-agents] where its agent placed it apart, the row says where", (await p.locator(".subagents-panel .subagent-row", { hasText: "Create c.txt" }).locator(".where", { hasText: "worktrees/agent-b" }).count()) === 1);
  check(
    "[sub-agents] Cancel only where granted and there is work to cancel",
    (await p.locator(".subagents-panel .subagent-row .cancel").count()) === 1 &&
      (await p.locator(".subagents-panel .subagent-row", { hasText: "Count lines in a.txt" }).locator(".cancel").count()) === 1,
  );
  await settled(p); // the panel's entry animation (rise)
  await p.screenshot({ path: `${OUT}/subagents-roster.png` });
  await p.click('.subagents-panel .subagent-row:has-text("Count lines in a.txt") .cancel');
  const cancelled = await p.evaluate(() => window.__actions.at(-1));
  check("[sub-agents] Cancel asks the host for that sub-agent", JSON.stringify(cancelled) === JSON.stringify({ kind: "cancelSubagent", patchbaySessionId: "s1", subagentId: "s1/a" }));
  await p.click('.subagents-panel .subagent-row:has-text("Count lines in a.txt") .open');
  check("[sub-agents] a row opens its transcript inside the session's chat", await p.waitForSelector(".subagent-bar", { timeout: 3000 }).then(() => true, () => false));
  check("[sub-agents] the roster closes as it opens one", (await p.$(".subagents-panel")) === null);
  const bar = await p.$eval(".subagent-bar", (el) => el.textContent);
  check(`[sub-agents] the bar names it, its state and settings ("${bar}")`, bar.includes("Count lines in a.txt") && bar.includes("running") && bar.includes("Model: Haiku"));
  check("[sub-agents] the bar's head is the same head, Cancel where granted", (await p.locator(".subagent-bar .subagent-head .cancel").count()) === 1);
  check(
    "[sub-agents] the bar's own name opens nothing, so it isn't coloured as a link",
    await p.evaluate(() => getComputedStyle(document.querySelector(".subagent-bar .name")).color !== getComputedStyle(document.querySelector(".subagent-bar .session-link")).color),
  );
  check("[sub-agents] nothing in the bar calls it read-only: the composer stays live for the session", !bar.includes("read-only"));
  const task = p.locator(".chat .session-message", { hasText: "From" });
  check("[sub-agents] its own transcript shows — the task it was given, from the session", (await task.locator(".session-link", { hasText: "find foo" }).count()) === 1 && (await p.locator(".chat .msg-agent", { hasText: "Reading it now." }).count()) === 1);
  check("[sub-agents] the task is collapsed like every message between sessions", (await p.locator(".chat", { hasText: "Count the lines" }).count()) === 0);
  await task.locator('button[aria-expanded="false"]').click();
  check("[sub-agents] the task opens on a click", (await task.locator(".body", { hasText: "Count the lines" }).count()) === 1);
  check("[sub-agents] none of the session's own blocks show inside it", (await p.locator(".chat .msg-user").count()) === 0);
  await p.screenshot({ path: `${OUT}/subagents-transcript.png`, fullPage: true });
  // Nested: the child's own sub-agent is a card here, and the path goes through it.
  await p.click('.chat .subagent-card button.open:has-text("Nested read")');
  await p.waitForSelector('.subagent-bar .subagent-head:has-text("Nested read")');
  const crumbs = await p.$$eval(".subagent-bar .session-link", (els) => els.map((el) => el.textContent));
  check(`[sub-agents] a nested sub-agent's bar goes back through every parent (${crumbs.join(" / ")})`, JSON.stringify(crumbs) === JSON.stringify(["find foo", "Count lines in a.txt"]));
  await p.screenshot({ path: `${OUT}/subagents-nested.png`, fullPage: true });
  await p.click('.subagent-bar .session-link:has-text("Count lines in a.txt")');
  check("[sub-agents] a segment of the path opens that parent, not the session", await p.waitForSelector('.subagent-bar .subagent-head:has-text("Count lines in a.txt")', { timeout: 3000 }).then(() => true, () => false));
  await p.click('.subagent-bar .session-link:has-text("find foo")');
  check("[sub-agents] its first segment is the session's chat again", await p.waitForSelector(".subagent-bar", { state: "detached", timeout: 3000 }).then(() => true, () => false));
  const heads = await p.$$eval(".chat .subagent-card", (els) => els.map((el) => el.querySelector(".subagent-head").textContent));
  check(`[sub-agents] one card per delegation, in the chat where it happened (${JSON.stringify(heads)})`, heads.length === 4 && heads[0].includes("Count lines in a.txt"));
  check("[sub-agents] a card says how it stands, from the roster", heads[0].includes("running") && (await p.locator(".chat .subagent-card").first().locator(".live-dot").count()) === 1);
  const firstCard = p.locator(".chat .subagent-card").first();
  const nameColor = (el) => getComputedStyle(el).color;
  const linkColor = await p.$eval(".chat .asked-by .session-link", nameColor);
  check("[sub-agents] a card's name reads as the link it is, like every link to a session", (await firstCard.locator(".name").evaluate(nameColor)) === linkColor);
  check("[sub-agents] the reply sits in its card, not where it arrived", (await firstCard.locator(".session-message").count()) === 2 && (await p.locator(".chat-row .session-message:not(.card *)").count()) === 0);
  const begins = await firstCard.locator(".session-message").allInnerTexts();
  check(`[sub-agents] what they said is one row each, showing how it begins (${JSON.stringify(begins)})`, (await firstCard.locator(".session-message .body").count()) === 0 && begins[0].includes("Count the lines in /ws/a.txt.") && begins[1].includes("a.txt has 4 lines."));
  const tall = await firstCard.evaluate((el) => el.getBoundingClientRect().height);
  check(`[sub-agents] so a card stays three lines (${tall}px)`, tall < 80);
  check("[sub-agents] one running says what it is on", (await firstCard.locator(".doing").innerText()) === "· Read a.txt" && (await p.locator(".chat .subagent-card .doing").count()) === 1);
  await firstCard.locator(".session-message", { hasText: "From" }).locator("button").click();
  const reply = await firstCard.locator(".session-message", { hasText: "From" }).locator(".body").innerText();
  check(`[sub-agents] a reply opens rendered as an agent's prose (${JSON.stringify(reply)})`, reply.includes("a.txt has 4 lines.") && !reply.includes("**"));
  check("[sub-agents] and its row stops repeating how it begins", (await firstCard.locator(".session-message .begins").count()) === 1);
  const old = p.locator(".chat .subagent-card").nth(1);
  const latest = p.locator(".chat .subagent-card").nth(2);
  check("[sub-agents] a resume opens a new card: the older says only who", (await old.locator(".state").count()) === 0 && (await old.locator(".name", { hasText: "Done one" }).count()) === 1 && (await old.locator(".session-message").count()) === 2);
  check("[sub-agents] its latest card carries the state and Cancel's gate", (await latest.locator(".state", { hasText: "finished" }).count()) === 1 && (await latest.locator(".cancel").count()) === 0);
  await firstCard.locator(".subagent-head .cancel").click();
  const cancelledInCard = await p.evaluate(() => window.__actions.at(-1));
  check("[sub-agents] Cancel in a card goes through the session", JSON.stringify(cancelledInCard) === JSON.stringify({ kind: "cancelSubagent", patchbaySessionId: "s1", subagentId: "s1/a" }));
  await p.screenshot({ path: `${OUT}/subagents-cards.png`, fullPage: true });
  // one waiting on the user: its card says for what, and leads there
  const toAsk = p.locator(".chat .subagent-card .subagent-ask");
  check("[sub-agents] one waiting on you says what for", (await toAsk.allInnerTexts()).join("|").trim() === "Write c.txt");
  const askInView = () => p.evaluate(() => {
    const row = document.querySelector('.chat-body > [data-item="perm-sub"]')?.getBoundingClientRect();
    const chat = document.querySelector(".chat").getBoundingClientRect();
    return row !== undefined && row.top >= chat.top - 1 && row.top < chat.bottom;
  });
  await toAsk.scrollIntoViewIfNeeded();
  await p.$eval(".chat", (el) => (el.scrollTop = Math.max(0, el.scrollTop - 400)));
  await settled(p);
  const before = await askInView();
  await toAsk.evaluate((el) => el.click());
  await p.waitForTimeout(300);
  check(`[sub-agents] and a click goes to it (in view before: ${before})`, !before && (await askInView()));
  await p.evaluate(() => window.__patch([{ kind: "permissionResolved", patchbaySessionId: "s1", patchbayAskId: "perm-sub", settlement: { status: "withdrawn" } }]));
  check("[sub-agents] answered, its card stops pointing there", await toAsk.waitFor({ state: "detached", timeout: 3000 }).then(() => true, () => false));
  check("[sub-agents] a sub-agent's ask names it above its card", (await p.locator(".chat .asked-by", { hasText: "Asked by sub-agent" }).locator(".session-link", { hasText: "Create c.txt" }).count()) === 1);
  const offsets = await p.$$eval(".chat .subagent-card .name", (els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
  check(`[sub-agents] names line up, card to card, marked or not (${offsets.join(", ")})`, new Set(offsets).size === 1);
  await firstCard.locator(".subagent-head button.open").click();
  check("[sub-agents] a card's title opens its transcript", await p.waitForSelector(".subagent-bar", { timeout: 3000 }).then(() => true, () => false));
  await p.click(".readout-strip .chip.prompts");
  await p.click('.prompts-panel .prompt-row[data-prompt-row="u1"] .words');
  check("[sub-agents] going to a prompt from a sub-agent's view takes the chat back to the session", await p.waitForSelector(".subagent-bar", { state: "detached", timeout: 3000 }).then(() => true, () => false));
  await settled(p);
  const landed = await p.evaluate(() => {
    const row = document.querySelector('.chat-body > [data-item="u1"]');
    const chat = document.querySelector(".chat");
    return row !== null && Math.abs(row.getBoundingClientRect().top - chat.getBoundingClientRect().top) < 2;
  });
  check("[sub-agents] and the prompt lands at the top of it", landed);
  await firstCard.locator(".subagent-head button.open").click();
  await p.waitForSelector(".subagent-bar");
  await p.click(".prompt-editor");
  await p.keyboard.type("to the session");
  await p.keyboard.press("Enter");
  check("[sub-agents] a prompt sent from a sub-agent's view goes to the session's chat, where it appears", await p.waitForSelector(".subagent-bar", { state: "detached", timeout: 3000 }).then(() => true, () => false));
  // a nested one's request, from the card inside its parent's transcript: the
  // request is in the session's chat, so the click goes back there too
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "permissionRequested", patchbaySessionId: "s1", patchbayAskId: "perm-nested", subagent: { id: "s1/a1", title: "Nested read" }, title: "Read line one", detail: "", facts: [],
        options: [{ optionId: "y", label: "Allow once", kind: "allow_once" }],
      },
    ]),
  );
  await firstCard.locator(".subagent-head button.open").click();
  await p.waitForSelector(".subagent-bar");
  await p.click('.chat .subagent-card:has-text("Nested read") .subagent-ask');
  await p.waitForSelector(".subagent-bar", { state: "detached", timeout: 3000 }).catch(() => {});
  await settled(p);
  const nestedAsk = await p.evaluate(() => {
    const row = document.querySelector('.chat-body > [data-item="perm-nested"]')?.getBoundingClientRect();
    const chat = document.querySelector(".chat").getBoundingClientRect();
    return row !== undefined && row.bottom > chat.top && row.top < chat.bottom;
  });
  check("[sub-agents] a nested one's request is reached from its parent's view, back in the session's chat", nestedAsk && (await p.$(".subagent-bar")) === null);
  const sent = await p.evaluate(() => window.__actions.filter((a) => a.kind === "sendPrompt").at(-1));
  check("[sub-agents] the prompt was the session's", sent?.patchbaySessionId === "s1" && sent?.text === "to the session");
  // A card is a memoized row: a roster report alone must still reach it.
  await p.evaluate(() =>
    window.__patch([
      {
        kind: "subagentUpserted",
        patchbaySessionId: "s1",
        subagent: { id: "s1/a", parentId: "s1", title: "Count lines in a.txt", description: "general-purpose", conversationTitle: null, state: { state: "idle", stopReason: "cancelled" }, lastKnown: { state: "idle", stopReason: "cancelled" }, cancel: true, cwd: null, additionalDirectories: null, config: [] },
      },
    ]),
  );
  check("[sub-agents] a card follows the roster: its state changes with no new message", await p.waitForSelector('.chat .subagent-card:has-text("Count lines in a.txt") .state:has-text("cancelled")', { timeout: 3000 }).then(() => true, () => false));
  check("[sub-agents] and Cancel goes with the work", (await firstCard.locator(".cancel").count()) === 0 && (await firstCard.locator(".live-dot").count()) === 0);
  // The at-work chip lives only while there is work; its panel goes with it.
  const reportOf = (id, title, parentId, state) => ({ kind: "subagentUpserted", patchbaySessionId: "s1", subagent: { id, parentId, title, description: null, conversationTitle: null, state, lastKnown: state, cancel: false, cwd: null, additionalDirectories: null, config: [] } });
  await p.click(".readout-strip .chip.at-work");
  await p.waitForSelector(".subagents-panel.at-work");
  const ended = { state: "idle", stopReason: "end_turn" };
  await p.evaluate((events) => window.__patch(events), [reportOf("s1/b", "Create c.txt", "s1", ended), reportOf("s1/a1", "Nested read", "s1/a", ended)]);
  check("[sub-agents] with no work left, the at-work chip and its open panel are gone", await p.waitForSelector(".subagents-panel.at-work", { state: "detached", timeout: 3000 }).then(() => true, () => false) && (await p.$(".readout-strip .chip.at-work")) === null);
  check("[sub-agents] the full roster's chip stays", (await p.$(".readout-strip .chip.subagents")) !== null);
  await p.evaluate((events) => window.__patch(events), [reportOf("s1/b", "Create c.txt", "s1", { state: "running" })]);
  await p.waitForSelector(".readout-strip .chip.at-work");
  check("[sub-agents] work back, the chip returns with its panel shut, unasked for", (await p.$(".subagents-panel.at-work")) === null);
  await p.close();
}

await browser.close();

// How long each part took — where the gate's time goes.
parts.forEach((part, i) => {
  if (part.run) console.log(`  ${String(Math.round(((parts[i + 1]?.at ?? Date.now()) - part.at) / 1000)).padStart(4)}s  ${part.name}`);
});
if (LISTING) {
  console.log(parts.map((part) => part.name).join("\n"));
  process.exit(0);
}
if (PARTIAL) {
  const ran = parts.filter((part) => part.run).map((part) => part.name);
  if (ran.length === 0) {
    console.error(`ui-gate: no part is named by ${ONLY.map((o) => `"${o}"`).join(", ")} — the parts: ${parts.map((part) => part.name).join(", ")}`);
    process.exit(2);
  }
  const themes = ONLY_THEMES.length > 0 ? `, under ${ONLY_THEMES.join(", ")} only` : "";
  console.log(`\nui-gate: PARTIAL — ${ran.length} of ${parts.length} parts ran (${ran.join(", ")})${themes}. ${failures === 0 ? "They pass" : `${failures} failed`}; the gate is the whole run.`);
  process.exit(failures === 0 ? 0 : 1);
}
if (SHARD !== null) {
  console.log(`\nui-gate: shard ${SHARD.k}/${SHARD.n} — ${failures === 0 ? "its checks pass" : `${failures} FAILURE(S)`}; the gate is every shard.`);
  process.exit(failures === 0 ? 0 : 1);
}
console.log(failures === 0 ? `\nui-gate: all checks passed → ${OUT}/` : `\nui-gate: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
