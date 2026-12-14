// Measures how long LaTeXML takes to recompile ONE paragraph of a LaTeX
// project as a stand-alone fragment: the document's preamble, plus the
// top-level definitions in the body before that paragraph, plus the paragraph.
// It drives the app's real HTML adapter (web/src/lib/latex/html.js) in
// headless Chromium, so the numbers include everything the product pays for
// each compile (file staging, worker reuse, the engine run, diagnostics).
//
// Per project it reports: full document compile (cold, then warm), a
// preamble-only compile, and p50/p90/max over up to N sampled paragraphs,
// plus the error count of the fragment compiles and the number of body
// definitions found. Times are performance.now() inside the page around the
// compile call; node wall time is recorded beside them.
//
// Usage:
//   LATEXML_MIRROR_URL=<https url of latex/<id>/> \
//     node web/tools/paper-bench/latex-fragments.mjs <project-dir> [more dirs ...] \
//     [--paragraphs N] [--json]
//
// Based on web/tests/browser/latex-html-browser.mjs (hosted-mirror path only).
import { createServer } from "node:http";
import { readFileSync, readdirSync, statSync, mkdtempSync } from "node:fs";
import { resolve, join, extname, relative, basename } from "node:path";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../../tests/helpers/browser-driver.mjs";
import { extractFragments } from "./latex-fragments-lib.mjs";

const root = resolve(import.meta.dirname, "../../..");
const args = process.argv.slice(2);
const json = args.includes("--json");
let paragraphCount = 12;
const dirs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--json") continue;
  if (args[i] === "--paragraphs") paragraphCount = Number(args[++i]);
  else dirs.push(args[i]);
}
const mirrorUrl = process.env.LATEXML_MIRROR_URL?.replace(/\/?$/, "/");
if (!mirrorUrl || !dirs.length || !(paragraphCount > 0)) {
  console.error("usage: LATEXML_MIRROR_URL=<https url> node web/tools/paper-bench/latex-fragments.mjs <project-dir> [more dirs ...] [--paragraphs N] [--json]");
  process.exit(2);
}
if (!/^https:\/\//i.test(mirrorUrl)) { console.error("LATEXML_MIRROR_URL must use HTTPS"); process.exit(2); }

const TEXT = new Set([".tex", ".sty", ".cls", ".bib", ".bbl", ".def", ".cfg", ".bst"]);
function readProject(dir) {
  const texts = {};
  (function walk(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) { if (!entry.name.startsWith(".")) walk(path); }
      else if (TEXT.has(extname(entry.name).toLowerCase())) texts[relative(dir, path).split("\\").join("/")] = readFileSync(path, "utf8");
    }
  })(dir);
  const candidates = Object.keys(texts).filter((p) => !p.includes("/") && p.endsWith(".tex") && /^[^%\n]*\\documentclass/m.test(texts[p]));
  if (!candidates.length) throw new Error(`${dir}: no top-level .tex file with \\documentclass`);
  const main = ["main.tex", "ms.tex"].find((n) => candidates.includes(n)) ?? candidates.sort()[0];
  return { texts, main };
}

const percentile = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : null;

const server = createServer((req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname === "/") {
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><meta charset="utf-8"><script type="module">
import {compile} from "/src/lib/latex/html.js";
window.project = null;
window.measure = async (id, mainText) => {
  const texts = { ...window.project.texts, [window.project.main]: mainText };
  const t0 = performance.now();
  let out;
  try {
    const r = await compile({ main: window.project.main, texts }, { base: ${JSON.stringify(mirrorUrl)}, settings: {} });
    out = { ms: performance.now() - t0, ok: r.ok, errors: r.diagnostics.filter((d) => d.severity === "error").length, firstError: r.diagnostics.find((d) => d.severity === "error")?.message?.slice(0, 160) ?? null };
  } catch (e) { out = { ms: performance.now() - t0, ok: false, errors: 1, firstError: String(e.message).slice(0, 160) }; }
  window.results[id] = out;
};
window.results = {};
window.ready = true;
</script>`);
      return;
    }
    if (!pathname.startsWith("/src/")) { res.writeHead(404).end(); return; }
    const directory = join(root, "web/src");
    const path = resolve(directory, pathname.slice(5));
    if (!path.startsWith(`${directory}/`)) { res.writeHead(403).end(); return; }
    res.setHeader("content-type", { ".js": "text/javascript", ".json": "application/json", ".css": "text/css" }[extname(path)] || "application/octet-stream");
    res.end(readFileSync(path));
  } catch (error) { res.writeHead(404).end(error.message); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const scratch = mkdtempSync(join(tmpdir(), "librepaper-latex-fragments-"));
let tab;
const reports = [];
try {
  tab = await browser(process.env.BROWSER || "chromium", join(scratch, "profile"), 19000 + Math.floor(Math.random() * 1000));
  let counter = 0;
  async function measure(text) {
    const id = `m${counter++}`;
    const wall = performance.now();
    await tab.evaluate(`window.measure(${JSON.stringify(id)}, ${JSON.stringify(text)}); true`);
    await until(`compile ${id}`, () => tab.evaluate(`${JSON.stringify(id)} in window.results`), 245000);
    const out = JSON.parse(await tab.evaluate(`JSON.stringify(window.results[${JSON.stringify(id)}])`));
    return { ...out, wallMs: performance.now() - wall };
  }
  for (const dir of dirs) {
    const { texts, main } = readProject(dir);
    const { preamble, tail, fragments, definitionCount } = extractFragments(texts[main], paragraphCount);
    // A fresh page gives a fresh adapter and worker, so the first compile is cold
    // (the browser's HTTP cache for mirror files may still be warm from earlier projects).
    await tab.navigate(base);
    await until("adapter ready", () => tab.evaluate("window.ready === true"));
    await tab.evaluate(`window.project = ${JSON.stringify({ texts, main })}; true`);
    const full = await measure(texts[main]);
    const fullWarm = await measure(texts[main]);
    const pre = await measure(`${preamble}\\begin{document}\n\\end{document}\n`);
    const runs = [];
    for (const fragment of fragments) {
      const r = await measure(`${preamble}\\begin{document}\n${fragment.definitions.join("\n")}\n${fragment.text}\n${tail}`);
      runs.push({ ...r, chars: fragment.text.length, definitions: fragment.definitions.length, offset: fragment.offset });
    }
    const sorted = runs.map((r) => r.ms).sort((a, b) => a - b);
    reports.push({
      project: basename(resolve(dir)), main, definitionCount,
      full: { cold: full, warm: fullWarm }, preambleOnly: pre,
      fragments: { count: runs.length, p50: percentile(sorted, 0.5), p90: percentile(sorted, 0.9), max: sorted.at(-1) ?? null, errors: runs.filter((r) => r.errors > 0).length, runs },
    });
  }
} finally {
  await tab?.close();
  await new Promise((done) => { server.closeAllConnections?.(); server.close(done); });
  removeTemporary(scratch);
}

const s = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(2)}s`);
if (json) console.log(JSON.stringify(reports, null, 2));
else {
  for (const r of reports) {
    console.log(`\n== ${r.project} (${r.main}) ==`);
    console.log(`full cold ${s(r.full.cold.ms)} (errors ${r.full.cold.errors}), warm ${s(r.full.warm.ms)}; preamble-only ${s(r.preambleOnly.ms)} (errors ${r.preambleOnly.errors})`);
    console.log(`fragments n=${r.fragments.count}: p50 ${s(r.fragments.p50)}, p90 ${s(r.fragments.p90)}, max ${s(r.fragments.max)}; with errors ${r.fragments.errors}; body definitions ${r.definitionCount}`);
    for (const run of r.fragments.runs.filter((x) => x.errors)) console.log(`  error fragment @${run.offset}: ${run.firstError}`);
  }
  console.log("\nproject | full cold | full warm | preamble | frag p50 | frag p90 | frag max | frag errors | defs");
  for (const r of reports) {
    console.log([r.project, s(r.full.cold.ms), s(r.full.warm.ms), s(r.preambleOnly.ms), s(r.fragments.p50), s(r.fragments.p90), s(r.fragments.max), `${r.fragments.errors}/${r.fragments.count}`, r.definitionCount].join(" | "));
  }
}
