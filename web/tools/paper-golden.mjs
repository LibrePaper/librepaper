// Snapshot updater for the paper visual mode's goldens. Per tutorial example
// (docs/examples/tutorial-*), it writes the blocks the format's adapter splits
// the main file into and, for Markdown, Quarto, Org and Typst, what the wasm
// renderer draws for each block (as a short hash, plus whether it drew anything
// and whether it is a lone paragraph). LaTeX is blocks and counters only: its
// HTML needs a LaTeXML mirror. Run it after an intended change to how documents
// are split or drawn, then review the golden diff (git diff of
// web/tests/unit/goldens/paper): a change you did not mean to make shows there.
// It does not decide what is right; the reviewed diff does.
//
// An edit to docs/examples needs both tools run: this one and tools/visual-golden.mjs.
//
// The Typst example is drawn with no network: a package it imports is not
// fetched, so its blocks are the ones that compile without one.
//
// Run from web/: node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs tools/paper-golden.mjs
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { paperFormat } from "../src/lib/paper/formats.js";
import { createPaperRenderer } from "../src/lib/paper/renderer.js";
import { createTypstPaperRenderer } from "../src/lib/paper/typst-renderer.js";
import { typstPreamble } from "../src/lib/paper/typst-blocks.js";
import { latexCounters, latexPreamble } from "../src/lib/paper/latex-blocks.js";
import { loadOrgSyntaxForTests } from "../tests/helpers/org-syntax.mjs";
import { loadTypstSyntaxForTests } from "../tests/helpers/typst-syntax.mjs";

const WEB = fileURLToPath(new URL("../", import.meta.url));
export const EXAMPLES_DIR = resolve(WEB, "../docs/examples");
export const GOLDEN_DIR = resolve(WEB, "tests/unit/goldens/paper");

/** The examples under test: golden name, folder, main file, adapter format. */
export const EXAMPLES = [
  { name: "markdown", dir: "tutorial-markdown", main: "librepaper.md", format: "markdown" },
  { name: "quarto", dir: "tutorial-quarto", main: "librepaper.qmd", format: "quarto" },
  { name: "org", dir: "tutorial-org", main: "librepaper.org", format: "org" },
  { name: "typst", dir: "tutorial-typst", main: "librepaper.typ", format: "typst" },
  { name: "latex", dir: "tutorial-latex", main: "librepaper.tex", format: "latex" },
];

const TEXT_FILE = /\.(md|qmd|org|typ|tex|bib|txt)$/;
const ASSET_FILE = /\.(png|jpe?g|svg|gif)$/;

/** Every file of a folder, as project paths (forward slashes). */
function walk(root, dir = root) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(root, full));
    else found.push(relative(root, full).split("\\").join("/"));
  }
  return found.sort();
}

export function goldenPath(example) {
  return join(GOLDEN_DIR, `${example.name}.json`);
}

const sha = (html) => createHash("sha256").update(html).digest("hex").slice(0, 16);
const firstLineOf = (text, block) => text.slice(block.from, block.to).split(/\r\n|\r|\n/, 1)[0].slice(0, 60);

// The renderers are loaded as the paper unit tests load them: the wasm bytes
// are read from web/wasm and handed to the module's own constructor.
let renderers = null;
async function loadRenderers() {
  if (renderers) return renderers;
  const wasm = (name) => readFileSync(join(WEB, "wasm", name));
  renderers = {
    markdown: await createPaperRenderer(wasm("markdown.wasm")),
    org: await createPaperRenderer(wasm("org.wasm")),
  };
  return renderers;
}

/** A fresh Typst renderer per example, so one project's cache never reaches another. */
async function typstRenderer() {
  return createTypstPaperRenderer(readFileSync(join(WEB, "wasm", "typst.wasm")), {
    fetchNeeds: async () => false,
    fetchBytes: async (url) => readFileSync(url.replace(/^file:/, "")),
  });
}

/** The golden for one example, as a plain object. */
export async function computeGolden(example) {
  const root = join(EXAMPLES_DIR, example.dir);
  const files = walk(root);
  const texts = {};
  const assets = {};
  for (const file of files) {
    if (TEXT_FILE.test(file)) texts[file] = readFileSync(join(root, file), "utf8");
    else if (ASSET_FILE.test(file)) assets[file] = "v1";
  }
  const text = texts[example.main];
  if (text === undefined) throw new Error(`${example.dir}: no ${example.main}`);

  const adapter = paperFormat(example.format);
  const golden = { format: example.format, main: example.main, blocks: [] };
  const entry = (block, extra = {}) => ({
    kind: block.kind,
    from: block.from,
    to: block.to,
    render: Boolean(block.render),
    firstLine: firstLineOf(text, block),
    ...extra,
  });
  const drawnFields = (html) => ({ drawn: html.trim() !== "", lone: adapter.loneParagraph.test(html), sha: sha(html) });

  if (example.format === "latex") {
    const blocks = adapter.splitBlocks(text);
    const scan = latexCounters(text, blocks, latexPreamble(text, blocks));
    golden.blocks = blocks.map((block, i) =>
      entry(block, block.render ? { counters: scan.before[i], appendix: scan.appendix[i], prelude: scan.preludes[i] ?? "", rewritten: scan.bodies[i] !== null && scan.bodies[i] !== undefined } : {}),
    );
    return golden;
  }

  if (example.format === "org") await loadOrgSyntaxForTests();
  if (example.format === "typst") await loadTypstSyntaxForTests();
  const renderer = example.format === "typst" ? await typstRenderer() : (await loadRenderers())[example.format === "org" ? "org" : "markdown"];
  const path = example.main;

  if (example.format === "typst") {
    const project = {
      main: path,
      texts,
      assets,
      assetUrl: (asset) => "file:" + join(root, asset),
    };
    renderer.setProject(project);
    const own = adapter.splitBlocks(text);
    // What the view's loader does after each edit: fetch the images the document names, then draw.
    if (own) await renderer.prepare(project, typstPreamble(text, own));
  }

  // The same steps as build() in lib/paper/index.js: a format that renders the whole document uses that; the rest draw each block alone.
  let whole = null;
  if (adapter.renderedBlocks) {
    try {
      whole = adapter.renderedBlocks(text, renderer, path, { quartoResults: null });
    } catch {
      whole = null;
    }
  }
  const blocks = whole ?? adapter.splitBlocks(text);
  if (!blocks) throw new Error(`${example.dir}: the adapter gives no blocks`);
  const project = example.format === "typst" ? texts : null;
  for (const block of blocks) {
    if (!block.render) {
      golden.blocks.push(entry(block));
      continue;
    }
    let html = "";
    if (whole) html = block.html ?? "";
    else {
      try {
        html = renderer.render(adapter.blockSource(text, block, blocks, project, path));
        const prefix = adapter.framePrefix ? adapter.framePrefix(text, block, blocks, project, path) : null;
        if (prefix !== null && renderer.unframe) html = renderer.unframe(html, prefix);
      } catch {
        html = "";
      }
    }
    golden.blocks.push(entry(block, drawnFields(html)));
  }

  // Typst draws what the template writes before the body as the header's title block.
  if (adapter.header) {
    const folds = adapter.folds(text);
    let header = null;
    try {
      header = adapter.header(text, blocks, folds, renderer, project, path);
    } catch {
      header = null;
    }
    if (header) {
      golden.header = { ...entry(header), ...drawnFields(header.html) };
    }
  }
  return golden;
}

export const serialize = (golden) => JSON.stringify(golden, null, 2) + "\n";

async function main() {
  mkdirSync(GOLDEN_DIR, { recursive: true });
  for (const example of EXAMPLES) {
    const file = goldenPath(example);
    const before = existsSync(file) ? readFileSync(file, "utf8") : null;
    const golden = await computeGolden(example);
    const after = serialize(golden);
    writeFileSync(file, after);
    const status = before === null ? "new" : before === after ? "unchanged" : "changed";
    console.log(`${example.name}: ${golden.blocks.length} blocks, ${status}`);
  }
  console.log(`wrote ${EXAMPLES.length} golden files to ${GOLDEN_DIR}`);
}

// The test imports computeGolden; only a direct run writes.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
