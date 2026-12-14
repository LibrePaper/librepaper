// The formats the paper layer draws. Each adapter says what the layer needs
// from a format: the blocks of a source, the text to render for one block,
// the renderer module that draws it, and when the format can split text.
// An adapter may also render the whole document at once (renderedBlocks), so
// that footnotes and cross-references number as they do in the preview.
// Two optional hooks, framePrefix and header, let a format name the source that
// frames each block and draw a document header from what that source writes.

import { blockSource, splitBlocks } from "./blocks.js";
import { withCodeCells } from "./code-cells.js";
import { quartoSidecarSync } from "../engines/quarto.js";
import { orgBlockSource, splitOrgBlocks } from "./org-blocks.js";
import { splitTypstBlocks, typstBlockSource, typstFramePrefix, typstPreamble } from "./typst-blocks.js";
import { latexBlockKey, latexFragment, latexMarkedDocument, splitLatexBlocks, splitMarkedHtml } from "./latex-blocks.js";
import { loadOrgSyntax } from "../org-language/module.js";
import { loadTypstSyntax } from "../typst-language/module.js";
import { latexFolds, markdownFolds, orgFolds, typstFolds } from "../visual/fold-finders.js";

/**
 * @typedef {{
 *   module: "markdown" | "org" | "typst" | "latex",
 *   splitBlocks: (text: string) => import("./blocks.js").PaperBlock[] | null,
 *   blockSource: (text: string, block: import("./blocks.js").PaperBlock, blocks: import("./blocks.js").PaperBlock[], files?: Record<string, string> | null, path?: string) => string,
 *   renderedBlocks?: (text: string, renderer: import("./renderer.js").PaperRenderer, path: string, extras?: { quartoResults?: any }) => import("./blocks.js").PaperBlock[] | null,
 *   ready: () => Promise<void>,
 *   prepare?: (text: string, renderer: any, project: any, onUpdate: () => void) => void,
 *   folds: (text: string) => import("../visual/folds.js").Fold[],
 *   framePrefix?: (text: string, block: import("./blocks.js").PaperBlock, blocks: import("./blocks.js").PaperBlock[], files: Record<string, string> | null, path: string) => string | null,
 *   header?: (text: string, blocks: import("./blocks.js").PaperBlock[], folds: import("../visual/folds.js").Fold[], renderer: import("./renderer.js").PaperRenderer, files: Record<string, string> | null, path: string) => (import("./blocks.js").PaperBlock & { html: string }) | null,
 * }} PaperFormat
 */

/**
 * The line ranges of a text, 1-based by index + 1. Each range is the line's
 * content: `from` is its first offset, `to` the offset of its break (or the
 * text's end), so a line with no trailing newline still ends at the text's end.
 * @param {string} text
 * @returns {{ from: number, to: number }[]}
 */
function lineRanges(text) {
  const lines = [];
  let from = 0;
  const breaks = /\r\n|\r|\n/g;
  let match;
  while ((match = breaks.exec(text))) {
    lines.push({ from, to: match.index });
    from = match.index + match[0].length;
  }
  lines.push({ from, to: text.length });
  return lines;
}

/**
 * The blocks the module renders for a whole document, as paper blocks with
 * their HTML set. Null when the module cannot render the document whole.
 * `sidecar` is the saved Run outputs as JSON, or "" for none.
 * @param {string} text
 * @param {import("./renderer.js").PaperRenderer} renderer
 * @param {string} path the main file's project path; its name selects the dialect
 * @param {string} [sidecar]
 * @returns {import("./blocks.js").PaperBlock[] | null}
 */
export function renderedBlocksOf(text, renderer, path, sidecar = "") {
  const rendered = renderer.renderBlocks?.(text, path, sidecar) ?? null;
  if (!rendered) return null;
  const lines = lineRanges(text);
  const blocks = [];
  for (const block of rendered) {
    const first = lines[block.fromLine - 1];
    const last = lines[block.toLine - 1];
    if (!first || !last || block.toLine < block.fromLine) continue;
    blocks.push({ from: first.from, to: last.to, kind: "Block", render: true, html: block.html });
  }
  return blocks;
}

// The layer rebuilds on every caret move, not only on edits; the last sidecar
// is kept so a move does not walk and hash every cell again.
/** @type {{ text: string, path: string, results: any, sidecar: string } | null} */
let lastSidecar = null;

/**
 * The saved Run outputs of a Quarto source as the module's sidecar JSON, or ""
 * when there are none or they cannot be placed.
 * @param {string} text
 * @param {string} path
 * @param {any} results `{ cells, inlines, note }`, or null
 * @returns {string}
 */
function sidecarFor(text, path, results) {
  if (!results) return "";
  if (lastSidecar && lastSidecar.text === text && lastSidecar.path === path && lastSidecar.results === results) return lastSidecar.sidecar;
  let sidecar = "";
  try {
    sidecar = JSON.stringify(quartoSidecarSync(text, { path, results }));
  } catch {
    sidecar = "";
  }
  lastSidecar = { text, path, results, sidecar };
  return sidecar;
}

/**
 * The LaTeX adapter's `prepare`. It remembers the text of the previous call,
 * so the block the user is editing compiles before the rest.
 * @returns {PaperFormat["prepare"]}
 */
function latexPrepare() {
  let previous = "";
  return (text, renderer, project, onUpdate) => {
    const blocks = splitLatexBlocks(text);
    if (!blocks || !renderer.prepare) return;
    // The first offset where the text differs from the previous one.
    let edit = 0;
    const limit = Math.min(text.length, previous.length);
    while (edit < limit && text[edit] === previous[edit]) edit++;
    previous = text;
    const drawn = blocks.filter((block) => block.render);
    const first = drawn.find((block) => edit >= block.from && edit <= block.to);
    const ordered = first ? [first, ...drawn.filter((block) => block !== first)] : drawn;
    // A TitleBlock's fragment asks for the page's title header, not its body.
    // The source is built only when the renderer compiles a miss, not for every block drawn.
    const fragments = ordered.map((block) => ({
      key: latexBlockKey(text, block, blocks),
      source: () => latexFragment(text, block, blocks),
      title: block.kind === "TitleBlock",
    }));
    const { source, markers } = latexMarkedDocument(text, blocks);
    const whole = {
      source,
      split: (/** @type {string} */ html) => new Map([...splitMarkedHtml(html, markers)].map(([block, cut]) => [latexBlockKey(text, block, blocks), cut])),
    };
    // Figures are not sent yet: the project gives digests, not bytes, so a
    // figure compiles as missing until the assets are fetched here.
    const tree = { main: project.main, texts: { ...project.texts, [project.main]: text }, assets: {} };
    renderer.prepare({ tree, fragments, whole }, onUpdate);
  };
}

/** @type {Record<string, PaperFormat>} */
const formats = {
  markdown: {
    module: "markdown",
    splitBlocks,
    blockSource,
    renderedBlocks: (text, renderer, path) => withCodeCells(text, renderedBlocksOf(text, renderer, path), renderer, path),
    ready: () => Promise.resolve(),
    folds: markdownFolds,
  },
  quarto: {
    module: "markdown",
    // No fallback: a Quarto file is drawn whole by the module or not at all.
    splitBlocks: () => null,
    blockSource: () => "",
    // The saved Run outputs go to the module as its sidecar, so each cell's output is folded into its block.
    renderedBlocks: (text, renderer, path, extras) =>
      withCodeCells(text, renderedBlocksOf(text, renderer, path, sidecarFor(text, path, extras?.quartoResults ?? null)), renderer, path),
    ready: () => Promise.resolve(),
    folds: markdownFolds,
  },
  org: {
    module: "org",
    splitBlocks: splitOrgBlocks,
    blockSource: orgBlockSource,
    ready: () => loadOrgSyntax().then(() => {}),
    folds: orgFolds,
  },
  typst: {
    module: "typst",
    splitBlocks: splitTypstBlocks,
    blockSource: typstBlockSource,
    ready: () => loadTypstSyntax().then(() => {}),
    folds: typstFolds,
    framePrefix: (text, block, blocks, files, path) => typstFramePrefix(text, block.from, blocks, files, path),
    // What the document's template writes before the body is the header's title block, drawn under the Preamble pill.
    header(text, blocks, folds, renderer, files, path) {
      const fold = folds.find((candidate) => candidate.kind === "preamble");
      if (!fold || !renderer.frame) return null;
      const prefix = typstFramePrefix(text, fold.to + 1, blocks, files, path);
      if (prefix === null) return null;
      const before = renderer.frame(prefix)?.before ?? "";
      if (before.replace(/<[^>]*>/g, "").trim() === "" && !/<(img|svg)\b/.test(before)) return null;
      return { from: fold.from, to: fold.to, kind: "TitleBlock", render: true, html: '<header class="title-block">' + before + "</header>" };
    },
    // Fetches the images and packages the project needs, then asks for a redraw.
    prepare(text, renderer, project, onUpdate) {
      const blocks = splitTypstBlocks(text);
      if (!blocks || !renderer.prepare) return;
      renderer.prepare({ ...project, texts: { ...project.texts, [project.main]: text } }, typstPreamble(text, blocks), onUpdate);
    },
  },
  latex: {
    module: "latex",
    splitBlocks: splitLatexBlocks,
    // The key is short and changes exactly when the block's fragment would; the renderer keys its cache by it.
    blockSource: (text, block, blocks) => latexBlockKey(text, block, blocks),
    // The LaTeX tokenizer reads the shared Lezer parse synchronously, so there is nothing to load.
    ready: () => Promise.resolve(),
    folds: latexFolds,
    // Compiles in the background and asks for a redraw as each block's HTML arrives.
    prepare: latexPrepare(),
  },
};

/** The names of the formats the paper layer draws. */
export const PAPER_FORMATS = new Set(["markdown", "quarto", "org", "typst", "latex"]);

/**
 * The adapter for a format, or null when the paper layer does not draw it.
 * @param {string} name "markdown", "quarto", "org" or "typst"
 * @returns {PaperFormat | null}
 */
export function paperFormat(name) {
  return PAPER_FORMATS.has(name) ? formats[name] : null;
}
