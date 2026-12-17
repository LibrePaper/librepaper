/* Real-browser typing benchmark for the standalone V2 page (tools/pm/v2.html).
 *
 * Usage, from the repository root:
 *   node tools/pm/v2-bench.mjs [--profile] [--json] [--formats latex,typst,markdown,quarto]
 *     [--sizes 10000,50000,200000] [--repeats 1] [--session-ops 300]
 * Prerequisites: `bun install` in tools/pm (vite, playwright-core) and a
 * Chromium binary on PATH or in CHROMIUM. The dev server uses PM_V2_BENCH_PORT
 * (default 4181). Exit status is 1 on any failed assertion or page error.
 *
 * Latency, per keystroke: from the keydown reaching window's capture listener to
 * the first task run after a requestAnimationFrame callback queued during that
 * same keydown. It includes the keydown's default action (typing, paragraph
 * split, undo or redo), V2's reparse of the native source, the host state write,
 * and the next frame's rendering. It excludes Playwright's dispatch overhead and
 * the correctness read, which runs after the timed interval. The synchronous time
 * until the source changed is not reported.
 *
 * Before measuring, the demo's #v2-source textarea (which receives a full copy of
 * the source on every edit) is hidden with a style tag, so its layout cost is not
 * counted as editor latency. The script waits until every formula in the document
 * has rendered (.pmv2-rendered-math) before the warm-up, so asynchronous math
 * rendering does not overlap the measured keys.
 *
 * Percentiles use the nearest-rank rule: for n sorted samples, p(q) is the
 * element at index ceil(q * n) - 1. Latencies are rounded to 0.1 ms.
 */
import { timingPlugin, installTiming, phaseStats } from "./v2-profile.mjs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const argv = process.argv.slice(2);
const option = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
const JSON_OUTPUT = argv.includes("--json");
const PROFILE = argv.includes("--profile");
const FORMATS = option("--formats", "latex,typst,markdown,quarto").split(",");
const SIZES = option("--sizes", "10000,50000,200000").split(",").map(Number);
const REPEATS = Number(option("--repeats", "1"));
const SESSION_OPS = Number(option("--session-ops", "300"));
const PORT = Number(process.env.PM_V2_BENCH_PORT || 4181);
// The character each format escapes when typed: V2 spells it with a backslash
// (see tools/pm/v2-browser.mjs).
const SPECIAL = { latex: "%", typst: "#", markdown: "*", quarto: "*" };

for (const format of FORMATS) if (!SPECIAL[format]) throw new Error(`unknown format ${format}`);
for (const value of [REPEATS, SESSION_OPS, ...SIZES]) if (!Number.isInteger(value) || value < 1) throw new Error("sizes, repeats and session ops must be positive integers");

/// One unit per index: a heading, a rich prose paragraph with inline math and
/// bold, a plain paragraph (the only place Enter splits, since V2 splits only
/// single-field plain paragraphs), a list and a table. Each paragraph starts with
/// a unique marker that the script finds again after each edit, so no offsets
/// are stored.
function unit(format, n) {
  const bold = format === "latex" ? `\\textbf{bold ${n}}` : format === "typst" ? `*bold ${n}*` : `**bold ${n}**`;
  const heading = format === "latex" ? `\\section{Section ${n}}` : format === "typst" ? `= Section ${n}` : `## Section ${n}`;
  const prose = `Paragraph ${n} opens here with prose, math $x_${n}^2 + y$ and ${bold} text that keeps going.`;
  const plain = `Plain ${n} stays here as ordinary text.`;
  const list = format === "latex" ? `\\begin{itemize}\n\\item First item ${n}\n\\item Second item ${n}\n\\end{itemize}` : `- First item ${n}\n- Second item ${n}`;
  const table = format === "latex" ? `\\begin{tabular}{lr}\nGroup & Mean \\\\\nA${n} & 1.0 \\\\\n\\end{tabular}`
    : format === "typst" ? `#table(columns: 2, [Group], [Mean], [A${n}], [1.0])`
      : `| Group | Mean |\n| --- | ---: |\n| A${n} | 1.0 |`;
  return [heading, prose, plain, list, table].join("\n\n");
}

/// A document of at least `bytes` characters (ASCII, so bytes too).
function buildDocument(format, bytes) {
  const head = format === "latex" ? "\\documentclass{article}\n\\begin{document}\n" : format === "quarto" ? '---\ntitle: "Typing bench"\n---\n\n' : "";
  const foot = format === "latex" ? "\n\\end{document}\n" : "\n";
  let body = "";
  let paragraphs = 0;
  while (head.length + body.length + foot.length < bytes) {
    paragraphs += 1;
    body += (paragraphs > 1 ? "\n\n" : "") + unit(format, paragraphs);
  }
  return { source: head + body + foot, paragraphs };
}

/// Offset just after a paragraph's marker text, found in the current source.
function anchor(source, marker) {
  const at = source.indexOf(marker);
  if (at < 0) throw new Error(`marker "${marker}" missing from the document`);
  return at + marker.length;
}

/// The expected source, kept by the script itself: edits, caret and the undo and
/// redo stacks mirror the demo's rules (100 undo records, cleared by new edits).
const commit = (m, next) => { m.undo.push(m.source); if (m.undo.length > 100) m.undo.shift(); m.redo = []; m.source = next; };
const insertAt = (m, text) => { commit(m, m.source.slice(0, m.caret) + text + m.source.slice(m.caret)); m.caret += text.length; };
const deleteBefore = m => { commit(m, m.source.slice(0, m.caret - 1) + m.source.slice(m.caret)); m.caret -= 1; };
function undo(m) {
  const previous = m.undo.pop();
  if (previous === undefined) throw new Error("undo with an empty expected stack");
  m.redo.push(m.source);
  m.source = previous;
  m.caret = null;
}
function redo(m) {
  const next = m.redo.pop();
  if (next === undefined) throw new Error("redo with an empty expected stack");
  m.undo.push(m.source);
  m.source = next;
  m.caret = null;
}
function apply(m, op) {
  if (op.insert !== undefined) insertAt(m, op.insert);
  else if (op.delete) deleteBefore(m);
  else if (op.undo) undo(m);
  else redo(m);
}

/// Each keystroke is a real keyboard action. Latency is read in the page (see the
/// header), then the expected source is applied and compared; the latency is
/// returned only when the source matches.
async function keystroke(page, m, label, keys, op) {
  if (keys.length === 1) await page.keyboard.type(keys);
  else await page.keyboard.press(keys);
  const ms = await page.evaluate(() => window.__bench.inflight);
  if (typeof ms !== "number") throw new Error(`${m.where}: ${label}: no keydown observed`);
  apply(m, op);
  const actual = await page.evaluate(() => window.pmV2Demo.source);
  if (actual !== m.source) {
    let at = 0;
    while (at < actual.length && actual[at] === m.source[at]) at += 1;
    throw new Error(`${m.where}: ${label}: source differs from expected at offset ${at}: expected ${JSON.stringify(m.source.slice(at, at + 40))}, got ${JSON.stringify(actual.slice(at, at + 40))}`);
  }
  if (PROFILE) {
    const phases = await page.evaluate(() => window.__v2Timing.last);
    if (!phases) throw new Error(`${m.where}: ${label}: missing phase timings`);
    const category = op.undo || op.redo || op.delete || /[\r\n]/.test(op.insert || "") ? "structural"
      : keys.length === 1 && /^[A-Za-z ]$/.test(keys) ? "words" : "special";
    (m.phaseSamples ??= []).push({ ...phases, category, frameMs: ms });
  }
  return ms;
}

const select = (page, m, offset) => { m.caret = offset; return page.evaluate(value => window.pmV2Demo.editor.selectSource(value), offset); };

/// Mounts the document and waits until every formula (one per unit) has rendered,
/// since math renders asynchronously and would otherwise overlap measured keys.
async function mount(page, format, source, formulas) {
  await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  await page.locator(".pmv2-content").waitFor({ state: "visible" });
  await page.waitForFunction(count => document.querySelectorAll(".pmv2-rendered-math").length === count, formulas, { timeout: 300000 })
    .catch(() => { throw new Error(`${format} document (${source.length} characters): ${formulas} formulas did not all render (.pmv2-rendered-math) within 300 s`); });
}

const round = value => Math.round(value * 10) / 10;
/// Nearest-rank percentiles (see the header).
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = q => (sorted.length ? round(sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]) : null);
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.length ? round(sorted.at(-1)) : null };
}

function kindStats(samples) {
  return Object.fromEntries(["words", "special", "structural"].map(kind => {
    const selected = samples.filter(sample => sample.category === kind);
    return [kind, { frame: stats(selected.map(sample => sample.frameMs)), phases: phaseStats(selected, stats) }];
  }));
}

// An isolated page with the same mounted document. This bypasses dispatch and
// source/model/host work deliberately; it is a rendering floor, not an editor.
async function bareFloor(browser, format, size, doc) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.addInitScript(installTiming);
    await page.goto(`http://127.0.0.1:${PORT}/v2.html`);
    await page.waitForFunction(() => Boolean(window.pmV2Demo));
    await page.addStyleTag({ content: "#v2-source{display:none!important}" });
    await mount(page, format, doc.source, doc.paragraphs);
    const samples = await page.evaluate(async ({ marker, count }) => {
      const editor = window.pmV2Demo.editor, view = editor.view, source = window.pmV2Demo.source;
      let position = null;
      view.state.doc.descendants((node, at) => {
        if (position == null && node.isText && node.text.includes(marker)) position = at + node.text.indexOf(marker) + marker.length;
      });
      if (position == null) throw new Error("Bare PM floor marker missing");
      const { node } = view.domAtPos(position);
      (node.nodeType === 3 ? node.parentElement : node).scrollIntoView({ block: "center" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const values = [], initialSize = view.state.doc.content.size;
      for (let index = 0; index < count + 3; index++) {
        const start = performance.now();
        view.updateState(view.state.apply(view.state.tr.insertText("x", position)));
        await new Promise(resolve => requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(); };
          channel.port2.postMessage(null);
        }));
        if (index >= 3) values.push(performance.now() - start);
        position++;
      }
      if (window.pmV2Demo.source !== source || view.state.doc.content.size !== initialSize + count + 3) throw new Error("Bare PM floor escaped its disposable projection");
      return values;
    }, { marker: `Paragraph ${Math.ceil(doc.paragraphs / 2)} opens`, count: Math.min(30, SESSION_OPS) });
    if (errors.length) throw new Error(`Bare PM floor page errors: ${errors.join("; ")}`);
    return { format, size, position: "middle", frame: stats(samples),
      method: "Disposable page; direct state.apply(tr.insertText) + view.updateState, 3 warmups; no native parsing/model/source sync/history. Frame timing starts in evaluate, not keydown: diagnostic floor, not identical end-to-end latency." };
  } finally { await page.close(); }
}

/// Types the fixed string at three paragraphs: near the start, middle and end.
async function typing(page, format, size, doc) {
  const special = SPECIAL[format];
  const m = { where: `${format} ${size}`, source: doc.source, undo: [], redo: [], caret: 0 };
  await mount(page, format, doc.source, doc.paragraphs);
  const middle = Math.ceil(doc.paragraphs / 2);
  await select(page, m, anchor(m.source, `Paragraph ${middle} opens`));
  await keystroke(page, m, "warm-up type", "w", { insert: "w" });
  await keystroke(page, m, "warm-up backspace", "Backspace", { delete: true });
  const cells = [];
  for (const [position, n] of [["start", 1], ["middle", middle], ["end", doc.paragraphs]]) {
    const samples = [];
    m.phaseSamples = [];
    for (let repeat = 0; repeat < REPEATS; repeat += 1) {
      await select(page, m, anchor(m.source, `Paragraph ${n} opens`));
      for (const char of `alpha ${special}beta`) {
        samples.push(await keystroke(page, m, `type ${JSON.stringify(char)} at ${position}`, char, { insert: char === special ? `\\${char}` : char }));
      }
    }
    cells.push({ position, ...stats(samples), ...(PROFILE ? { phases: phaseStats(m.phaseSamples, stats), byKind: kindStats(m.phaseSamples) } : {}) });
  }
  return cells;
}

// Distinct from the rich-paragraph edge workload: stay strictly inside one
// existing plain word, then prove that structural editing still accepts it.
async function plainInterior(page, format, size, doc, modifier) {
  const m = { where: `${format} ${size} plain interior`, source: doc.source, undo: [], redo: [], caret: 0 };
  await mount(page, format, doc.source, doc.paragraphs);
  const n = Math.ceil(doc.paragraphs / 2), marker = `Plain ${n} stays here as ordinary text.`;
  const at = m.source.indexOf(marker);
  if (at < 0) throw new Error(`${m.where}: plain owner missing`);
  await select(page, m, at + marker.indexOf("ordinary") + 4);
  await keystroke(page, m, "interior warmup", "w", { insert: "w" });
  await keystroke(page, m, "interior warmup delete", "Backspace", { delete: true });
  m.phaseSamples = [];
  const frames = [];
  for (let index = 0; index < 30; index++) frames.push(await keystroke(page, m, "ordinary interior letter", "x", { insert: "x" }));
  const phases = phaseStats(m.phaseSamples, stats);
  const followup = [];
  followup.push(await keystroke(page, m, "interior next split", "Enter", { insert: "\n\n" }));
  followup.push(await keystroke(page, m, "interior split undo", `${modifier}+z`, { undo: true }));
  followup.push(await keystroke(page, m, "interior split redo", `${modifier}+Shift+z`, { redo: true }));
  return { format, size, position: "middle", letters: 30, frame: stats(frames), phases,
    followingStructural: { frame: stats(followup), phases: phaseStats(m.phaseSamples.slice(30), stats) },
    method: "Native typing strictly inside ordinary in a single plain paragraph; exact independent source checked after every key, followed by split/undo/redo." };
}

/// One mounted editor, many mixed operations at moving paragraphs. Each cycle
/// types, deletes, escapes and adds a letter in a rich paragraph (never Enter
/// there), then selects just after the marker of a plain paragraph, presses Enter,
/// and undoes and redoes that split. No escape is typed in the plain paragraph.
/// After undo and redo the caret is unknown, so every cycle selects again first.
async function session(page, format, size, doc, modifier) {
  const special = SPECIAL[format];
  const m = { where: `${format} ${size} session`, source: doc.source, undo: [], redo: [], caret: 0 };
  await mount(page, format, doc.source, doc.paragraphs);
  const rich = [
    ["type q", "q", { insert: "q" }],
    ["Backspace", "Backspace", { delete: true }],
    ["type z", "z", { insert: "z" }],
    [`type ${special} (escaped)`, special, { insert: `\\${special}` }],
    ["type r", "r", { insert: "r" }],
  ];
  const split = [
    ["Enter (split)", "Enter", { insert: "\n\n" }],
    ["undo", `${modifier}+z`, { undo: true }],
    ["redo", `${modifier}+Shift+z`, { redo: true }],
  ];
  const samples = [];
  for (let cycle = 0; samples.length < SESSION_OPS; cycle += 1) {
    const n = 1 + ((cycle * 37) % doc.paragraphs);
    await select(page, m, anchor(m.source, `Paragraph ${n} opens`));
    for (const [label, keys, op] of rich) samples.push(await keystroke(page, m, label, keys, op));
    await select(page, m, anchor(m.source, `Plain ${n} stays`));
    for (const [label, keys, op] of split) samples.push(await keystroke(page, m, label, keys, op));
  }
  const third = Math.floor(samples.length / 3);
  return {
    ...(PROFILE ? { byKind: kindStats(m.phaseSamples), phases: { all: phaseStats(m.phaseSamples, stats), early: phaseStats(m.phaseSamples.slice(0, third), stats), late: phaseStats(m.phaseSamples.slice(samples.length - third), stats) } } : {}),
    operations: samples.length,
    all: stats(samples),
    early: stats(samples.slice(0, third)),
    late: stats(samples.slice(samples.length - third)),
  };
}

/// Installed before the page loads: records each keydown and resolves after the
/// next frame and a macrotask, so the page's own timing is the number reported.
function installProbe() {
  window.__bench = { inflight: null };
  window.addEventListener("keydown", event => {
    if (["Shift", "Control", "Meta", "Alt"].includes(event.key)) return;
    const start = performance.now();
    window.__v2Timing?.begin();
    window.__bench.inflight = new Promise(resolve => requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { channel.port1.close(); window.__v2Timing?.end(); resolve(performance.now() - start); };
      channel.port2.postMessage(null);
    }));
  }, true);
}

function printTable(results) {
  const pad = (text, width) => String(text).padEnd(width);
  console.log(`Chromium ${results.browser.version}, modifier ${results.browser.modifier}, repeats ${REPEATS}, session ops ${SESSION_OPS}, sizes ${SIZES.join(",")}`);
  console.log(`${pad("format", 9)}${pad("bytes", 9)}${pad("position", 10)}${pad("count", 7)}${pad("p50 ms", 9)}${pad("p95 ms", 9)}max ms`);
  for (const row of results.typing) {
    console.log(`${pad(row.format, 9)}${pad(row.size, 9)}${pad(row.position, 10)}${pad(row.count, 7)}${pad(row.p50, 9)}${pad(row.p95, 9)}${row.max}`);
  }
  console.log("\nLong session (largest size)");
  console.log(`${pad("format", 9)}${pad("part", 8)}${pad("count", 7)}${pad("p50 ms", 9)}${pad("p95 ms", 9)}max ms`);
  for (const row of results.session) {
    for (const part of ["early", "late", "all"]) {
      const s = row[part];
      console.log(`${pad(row.format, 9)}${pad(part, 8)}${pad(s.count, 7)}${pad(s.p50, 9)}${pad(s.p95, 9)}${s.max}`);
    }
  }
}

async function main() {
  const pageErrors = [];
  const docs = new Map();
  let server;
  let browser;
  let results;
  let failure = null;
  try {
    server = await createServer({
      plugins: PROFILE ? [timingPlugin()] : [],
      configFile: join(here, "vite.config.js"), root: here, logLevel: "error",
      server: { host: "127.0.0.1", port: PORT, strictPort: true, watch: null, hmr: false, fs: { allow: [repo] } },
    });
    await server.listen();
    const executable = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    browser = await chromium.launch({ executablePath: executable, headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(120000);
    page.on("pageerror", error => pageErrors.push(error.message));
    if (PROFILE) await page.addInitScript(installTiming);
    await page.addInitScript(installProbe);
    await page.goto(`http://127.0.0.1:${PORT}/v2.html`);
    await page.waitForFunction(() => Boolean(window.pmV2Demo));
    // The demo copies the whole source into this textarea on every edit; hide it
    // so its layout cost is not part of the editor latency.
    await page.addStyleTag({ content: "#v2-source{display:none!important}" });
    const modifier = await page.evaluate(() => (/Mac/.test(navigator.platform) ? "Meta" : "Control"));
    results = {
      browser: { name: "chromium", version: browser.version(), modifier },
      settings: { formats: FORMATS, sizes: SIZES, repeats: REPEATS, sessionOperations: SESSION_OPS, percentiles: "nearest-rank", port: PORT, profile: PROFILE, ...(PROFILE ? { phaseMethod: "Exclusive synchronous call-site timings, instrumented benchmark only; excludes uninstrumented model/host work and browser layout/paint outside updateState. Instrumentation adds overhead; compare uninstrumented latency separately." } : {}) },
      documents: [],
      typing: [],
      ...(PROFILE ? { plainInterior: [] } : {}),
      session: [],
    };
    for (const format of FORMATS) {
      for (const size of SIZES) {
        const doc = buildDocument(format, size);
        docs.set(`${format}/${size}`, doc);
        results.documents.push({ format, size, characters: doc.source.length, paragraphs: doc.paragraphs });
        for (const cell of await typing(page, format, size, doc)) results.typing.push({ format, size, ...cell });
        if (PROFILE) results.plainInterior.push(await plainInterior(page, format, size, doc, modifier));
      }
    }
    const largest = Math.max(...SIZES);
    for (const format of FORMATS) {
      const doc = docs.get(`${format}/${largest}`);
      results.session.push({ format, size: largest, ...(await session(page, format, largest, doc, modifier)) });
    }
    if (pageErrors.length) throw new Error(`page errors: ${pageErrors.join("; ")}`);
    // All genuine editing/source assertions finish before disposable PM mutation.
    if (PROFILE) {
      results.barePMFloor = [];
      for (const format of FORMATS) results.barePMFloor.push(await bareFloor(browser, format, largest, docs.get(`${format}/${largest}`)));
    }
  } catch (error) {
    failure = error;
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
  if (failure) {
    console.error(`v2-bench failed: ${failure.message}`);
    process.exitCode = 1;
    return;
  }
  if (JSON_OUTPUT) process.stdout.write(`${JSON.stringify(results)}\n`);
  else {
    printTable(results);
    if (PROFILE) {
      console.log("\nInstrumented exclusive phase times (ms); instrumentation overhead is included.");
      for (const row of results.typing) console.log(JSON.stringify({ format: row.format, size: row.size, position: row.position, phases: row.phases, byKind: row.byKind }));
      for (const row of results.session) console.log(JSON.stringify({ format: row.format, size: row.size, sessionPhases: row.phases, byKind: row.byKind }));
      for (const row of results.plainInterior) console.log(JSON.stringify({ plainInterior: row }));
      for (const row of results.barePMFloor) console.log(JSON.stringify({ barePMFloor: row }));
    }
  }
}

await main();
