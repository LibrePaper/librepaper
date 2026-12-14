// How long LibrePaper's Typst paper renderer takes to draw one block of a
// document. The answer decides whether a paragraph can be re-rendered on every
// keystroke (under about 16 ms) and again when the caret leaves it (under about
// 100 ms). The budgets are read from the p90 of paragraph misses.
//
// Per document, in the order the editor uses (src/lib/paper/formats.js, index.js):
//   1. renderer creation: typst.wasm instantiated (best of 3);
//   2. prepare: the images and packages the preamble needs. Run once, since a
//      second call is a no-op; it may fetch packages over the network, so it is
//      kept apart from the rest;
//   3. the whole document, block by block, as build() does for a format with no
//      whole-document render: blockSource, render, then unframe when there is a
//      frame prefix. Before each of 3 runs the render cache is emptied (by
//      changing a project text), so every block is a miss. Per-block times are
//      the best of the 3 runs;
//   4. up to 20 paragraph-like blocks spread through the document (drawn, not a
//      heading or a comment, with a letter in them):
//        miss: render the block's source with one more character, a text the
//              renderer has not seen (3 different characters, best kept);
//        hit:  render the same source again, timing the second call.
//
// Usage:
//   node web/tools/paper-bench/typst-blocks.mjs [--json] <file.typ> [more.typ ...]
// With no file, docs/examples/tutorial-typst/librepaper.typ is measured. A
// document's project is its directory: the text files beside it are texts, and
// the image files are assets, as the editor sees a project.
//
// Needs web/wasm/typst.wasm and web/wasm/typst-syntax.wasm (both are fetched or
// built with the repository's asset pins, not committed).

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createTypstPaperRenderer } from "../../src/lib/paper/typst-renderer.js";
import { splitTypstBlocks, typstBlockSource, typstFramePrefix, typstPreamble } from "../../src/lib/paper/typst-blocks.js";
import { loadTypstSyntax } from "../../src/lib/typst-language/module.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const webDir = resolve(here, "../..");
const TYPST_WASM = resolve(webDir, "wasm/typst.wasm");
const SYNTAX_WASM = resolve(webDir, "wasm/typst-syntax.wasm");
const DEFAULT_DOCUMENT = resolve(webDir, "../docs/examples/tutorial-typst/librepaper.typ");

const RUNS = 3;
const PARAGRAPHS = 20;
const KEYSTROKE_BUDGET_MS = 16;
const LEAVE_BUDGET_MS = 100;
const TEXT_EXTENSIONS = new Set([".typ", ".bib", ".csv", ".json", ".yml", ".yaml", ".txt"]);
const IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};
// Characters appended for a miss, so that no two renders of a block share a text.
const MISS_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

const now = () => performance.now();

/** @param {() => unknown} fn */
function timed(fn) {
  const start = now();
  fn();
  return now() - start;
}

/** @param {number[]} values */
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p) => (sorted.length ? sorted[Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length))) - 1] : NaN);
  return { n: sorted.length, min: sorted[0] ?? NaN, p50: pick(50), p90: pick(90), max: sorted.at(-1) ?? NaN };
}

/** Up to `count` items spread evenly through `items`, in order. @template T @param {T[]} items @param {number} count */
function spread(items, count) {
  if (items.length <= count) return items;
  const picked = [];
  for (let k = 0; k < count; k++) picked.push(items[Math.round((k * (items.length - 1)) / (count - 1))]);
  return [...new Set(picked)];
}

/** Every file under `dir`, as slash-separated paths relative to `root`. */
function walk(dir, root = dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".") || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, root, out);
    else out.push(relative(root, full).split(sep).join("/"));
  }
  return out;
}

/**
 * The editor's project for a document: its main file's name, the texts and
 * the assets of its directory. Assets are served as data URLs, which Node's
 * fetch reads the way the page reads a blob.
 * @param {string} file
 */
function loadProject(file) {
  const abs = resolve(file);
  if (!existsSync(abs)) throw new Error(`no such file: ${file}`);
  const root = dirname(abs);
  const main = basename(abs);
  /** @type {Record<string, string>} */
  const texts = {};
  /** @type {Record<string, string>} */
  const assets = {};
  /** @type {Record<string, { bytes: Buffer, type: string }>} */
  const assetFiles = {};
  for (const path of walk(root)) {
    const ext = extname(path).toLowerCase();
    const full = join(root, path);
    if (TEXT_EXTENSIONS.has(ext)) texts[path] = readFileSync(full, "utf8");
    else if (IMAGE_TYPES[/** @type {keyof typeof IMAGE_TYPES} */ (ext)]) {
      const bytes = readFileSync(full);
      assetFiles[path] = { bytes, type: IMAGE_TYPES[/** @type {keyof typeof IMAGE_TYPES} */ (ext)] };
      assets[path] = createHash("sha256").update(bytes).digest("hex");
    }
  }
  const assetUrl = async (path) => {
    const held = assetFiles[path];
    return held ? `data:${held.type};base64,${held.bytes.toString("base64")}` : null;
  };
  return { main, texts, assets, assetUrl };
}

/**
 * Empties the renderer's render cache: a changed project text bumps the
 * renderer's revision, and the cache is dropped with it.
 * @param {any} renderer
 * @param {any} project
 * @param {{ count: number }} counter
 */
function invalidate(renderer, project, counter) {
  counter.count++;
  renderer.setProject({ ...project, texts: { ...project.texts, "__bench.txt": String(counter.count) } });
}

/**
 * Measures one document.
 * @param {string} file
 * @param {Uint8Array} typstBytes
 * @param {{ count: number }} counter
 */
async function measureDocument(file, typstBytes, counter) {
  const project = loadProject(file);
  const text = project.texts[project.main];
  const blocks = splitTypstBlocks(text);
  if (!blocks) throw new Error("typst-syntax.wasm is not loaded; the blocks cannot be split");
  const files = project.texts;
  const drawn = blocks.filter((block) => block.render);

  // 1. Renderer creation, best of 3. The last renderer is the one measured below.
  /** @type {any} */
  let renderer = null;
  const creation = [];
  for (let run = 0; run < RUNS; run++) {
    const start = now();
    renderer = await createTypstPaperRenderer(typstBytes);
    creation.push(now() - start);
  }

  // 2. Prepare, once: a second call with the same inputs does nothing.
  renderer.setProject(project);
  const prepareStart = now();
  await renderer.prepare({ ...project, texts: { ...project.texts, [project.main]: text } }, typstPreamble(text, blocks), () => {});
  const prepareMs = now() - prepareStart;

  // 3. The whole document, block by block, as build() draws it.
  /** @type {Set<string>} every source rendered so far, so a miss is a text not seen before */
  const seen = new Set();
  /** @type {{ total: number, perBlock: number[] }[]} */
  const wholeRuns = [];
  for (let run = 0; run < RUNS; run++) {
    invalidate(renderer, project, counter);
    const perBlock = [];
    const start = now();
    for (const block of drawn) {
      const blockStart = now();
      try {
        const source = typstBlockSource(text, block, blocks, files, project.main);
        seen.add(source);
        const html = renderer.render(source);
        const prefix = typstFramePrefix(text, block.from, blocks, files, project.main);
        if (prefix !== null) renderer.unframe(html, prefix);
      } catch {
        // build() skips a block that throws; the time spent still counts.
      }
      perBlock.push(now() - blockStart);
    }
    wholeRuns.push({ total: now() - start, perBlock });
  }
  const wholeTotals = wholeRuns.map((run) => run.total);
  const perBlockBest = drawn.map((_, index) => Math.min(...wholeRuns.map((run) => run.perBlock[index])));

  // 4. Paragraph-like blocks: a miss (one character more, a text not seen) and a hit (the same source again).
  const paragraphs = spread(
    drawn.filter((block) => block.kind !== "Heading" && block.kind !== "Comment" && /\p{L}/u.test(text.slice(block.from, block.to))),
    PARAGRAPHS,
  );
  const misses = [];
  const hits = [];
  let nextChar = 0;
  for (const block of paragraphs) {
    const source = typstBlockSource(text, block, blocks, files, project.main);
    const missRuns = [];
    for (let run = 0; run < RUNS; run++) {
      let fresh = "";
      for (let attempt = 0; ; attempt++) {
        if (attempt > MISS_CHARS.length) throw new Error("no unseen text left for a miss");
        fresh = source + MISS_CHARS[nextChar++ % MISS_CHARS.length];
        if (!seen.has(fresh)) break;
      }
      seen.add(fresh);
      missRuns.push(timed(() => renderer.render(fresh)));
    }
    misses.push(Math.min(...missRuns));

    renderer.render(source);
    const hitRuns = [];
    for (let run = 0; run < RUNS; run++) hitRuns.push(timed(() => renderer.render(source)));
    hits.push(Math.min(...hitRuns));
  }

  const miss = stats(misses);
  return {
    file: resolve(file),
    blocks: { total: blocks.length, drawn: drawn.length, paragraphs: paragraphs.length, texts: Object.keys(project.texts).length, assets: Object.keys(project.assets).length },
    rendererCreateMs: { runs: creation, ...stats(creation) },
    prepareMs,
    wholeDocument: { runsMs: wholeTotals, bestMs: Math.min(...wholeTotals), perBlock: stats(perBlockBest) },
    paragraphMiss: miss,
    paragraphHit: stats(hits),
    budgets: {
      keystroke16ms: miss.p90 <= KEYSTROKE_BUDGET_MS,
      leave100ms: miss.p90 <= LEAVE_BUDGET_MS,
    },
    raw: { missMs: misses, hitMs: hits, wholeBlockMs: perBlockBest },
  };
}

const f = (value) => (Number.isFinite(value) ? value.toFixed(2) : "-");

/** @param {string[][]} rows */
function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd()).join("\n");
}

/** @param {any} result */
function report(result) {
  const rows = [
    ["measure (ms)", "best/min", "p50", "p90", "max", "n"],
    ["renderer create", f(result.rendererCreateMs.min), "-", "-", "-", String(result.rendererCreateMs.runs.length)],
    ["prepare (once)", f(result.prepareMs), "-", "-", "-", "1"],
    ["whole doc, total", f(result.wholeDocument.bestMs), "-", "-", "-", String(RUNS)],
    ["whole doc, per block", f(result.wholeDocument.perBlock.min), f(result.wholeDocument.perBlock.p50), f(result.wholeDocument.perBlock.p90), f(result.wholeDocument.perBlock.max), String(result.wholeDocument.perBlock.n)],
    ["paragraph miss", f(result.paragraphMiss.min), f(result.paragraphMiss.p50), f(result.paragraphMiss.p90), f(result.paragraphMiss.max), String(result.paragraphMiss.n)],
    ["paragraph hit", f(result.paragraphHit.min), f(result.paragraphHit.p50), f(result.paragraphHit.p90), f(result.paragraphHit.max), String(result.paragraphHit.n)],
  ];
  const verdict = (ok) => (ok ? "pass" : "fail");
  return [
    `${result.file}`,
    `  ${result.blocks.drawn} drawn of ${result.blocks.total} blocks, ${result.blocks.paragraphs} paragraphs, ${result.blocks.texts} texts, ${result.blocks.assets} assets`,
    table(rows).split("\n").map((line) => `  ${line}`).join("\n"),
    `  budgets (miss p90): keystroke ${KEYSTROKE_BUDGET_MS} ms ${verdict(result.budgets.keystroke16ms)}, leave ${LEAVE_BUDGET_MS} ms ${verdict(result.budgets.leave100ms)}`,
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg.startsWith("--") && arg !== "--json");
  if (unknown.length) throw new Error(`unknown option: ${unknown.join(" ")}`);
  const json = args.includes("--json");
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (!files.length) files.push(DEFAULT_DOCUMENT);

  if (!existsSync(TYPST_WASM)) throw new Error(`typst.wasm missing at ${TYPST_WASM}`);
  if (!existsSync(SYNTAX_WASM)) throw new Error(`typst-syntax.wasm missing at ${SYNTAX_WASM}`);
  const typstBytes = readFileSync(TYPST_WASM);
  const syntax = await loadTypstSyntax(readFileSync(SYNTAX_WASM));
  if (!syntax) throw new Error(`typst-syntax.wasm did not load from ${SYNTAX_WASM}`);

  const counter = { count: 0 };
  const results = [];
  for (const file of files) {
    results.push(await measureDocument(file, typstBytes, counter));
  }

  if (json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  for (const result of results) console.log(report(result) + "\n");
  const worstP90 = Math.max(...results.map((result) => result.paragraphMiss.p90));
  const keystroke = results.every((result) => result.budgets.keystroke16ms);
  const leave = results.every((result) => result.budgets.leave100ms);
  console.log(
    `summary: ${results.length} document(s), worst paragraph miss p90 ${f(worstP90)} ms; ` +
      `keystroke (${KEYSTROKE_BUDGET_MS} ms) ${keystroke ? "pass" : "fail"}; leave (${LEAVE_BUDGET_MS} ms) ${leave ? "pass" : "fail"}`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
