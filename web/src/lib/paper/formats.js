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
import { splitTypstBlocks, splitTypstMarkedHtml, typstBlockSource, typstFramePrefix, typstMarkedDocument, typstPreamble } from "./typst-blocks.js";
import { hashText } from "./typst-renderer.js";
import { latexBlockKey, latexFragment, latexJoins, latexMarkedDocument, latexPlainParagraph, splitLatexBlocks, splitMarkedHtml } from "./latex-blocks.js";
import { loadOrgSyntax } from "../org-language/module.js";
import { loadTypstSyntax } from "../typst-language/module.js";
import { markdownTree } from "../source-trees.js";
import { latexFolds, markdownFolds, orgFolds, typstFolds } from "../visual/fold-finders.js";

/** @type {WeakMap<object, { timer: ReturnType<typeof setTimeout> | null, requested: string, failed: string, cache: { text: string, path: string, version: number, blocks: import("./blocks.js").PaperBlock[], header: string } | null }>} */
const typstDocuments = new WeakMap();

/** Whether a single full compile supplies facts that independent blocks cannot. */
function typstNeedsDocument(text, blocks) {
  if (blocks.some((block) => block.rules?.some(([from, to]) => /^#show\s*:/.test(text.slice(from, to))))) return true;
  const withoutComments = text.replace(/^\s*\/\/.*$/gm, "");
  return [...withoutComments.matchAll(/#bibliography\s*\(/g)].length === 1;
}

function typstDocumentState(renderer) {
  let state = typstDocuments.get(renderer);
  if (!state) {
    state = { timer: null, requested: "", failed: "", cache: null };
    typstDocuments.set(renderer, state);
  }
  return state;
}

/** The exact whole-document result, or null while it is being refreshed. */
function readyTypstDocument(text, renderer, path) {
  const state = typstDocuments.get(renderer);
  const cache = state?.cache;
  return cache && cache.text === text && cache.path === path && cache.version === (renderer.renderVersion?.() ?? 0)
    ? cache
    : null;
}

function priorTypstDocument(renderer, path) {
  const cache = typstDocuments.get(renderer)?.cache;
  return cache?.path === path ? cache : null;
}

function deferTypstBlocks(text, renderer, path) {
  const blocks = splitTypstBlocks(text);
  if (!blocks || !typstNeedsDocument(text, blocks)) return false;
  const state = typstDocuments.get(renderer);
  const key = `${path}\0${renderer.renderVersion?.() ?? 0}\0${text}`;
  return Boolean(state?.cache?.path === path && state.failed !== key);
}

/** Schedule a full contextual render after the user pauses typing. */
function prepareTypstDocument(text, renderer, path, onUpdate, immediate) {
  const blocks = splitTypstBlocks(text);
  if (!blocks || !typstNeedsDocument(text, blocks) || !renderer.renderVersion) return;
  const state = typstDocumentState(renderer);
  if (state.requested !== `${path}\0${text}`) return;
  const key = `${path}\0${renderer.renderVersion()}\0${text}`;
  if (readyTypstDocument(text, renderer, path) || state.failed === key) return;
  const compile = () => {
    state.timer = null;
    if (state.requested !== `${path}\0${text}`) return;
    const marked = typstMarkedDocument(text, blocks);
    const html = renderer.render(marked.source);
    const split = html && splitTypstMarkedHtml(html, marked.markers);
    if (!split || split.blocks.size !== marked.markers.length) {
      state.failed = key;
      onUpdate();
      return;
    }
    const rendered = blocks.map((block) => {
      const fragment = split.blocks.get(block);
      return fragment === undefined ? block : { ...block, html: fragment };
    });
    state.cache = { text, path, version: renderer.renderVersion(), blocks: rendered, header: split.before };
    state.failed = "";
    onUpdate();
  };
  if (immediate) compile();
  else state.timer = setTimeout(compile, 300);
}

/**
 * @typedef {{
 *   module: "markdown" | "org" | "typst" | "latex",
 *   splitBlocks: (text: string) => import("./blocks.js").PaperBlock[] | null,
 *   blockSource: (text: string, block: import("./blocks.js").PaperBlock, blocks: import("./blocks.js").PaperBlock[], files?: Record<string, string> | null, path?: string) => string,
 *   renderedBlocks?: (text: string, renderer: import("./renderer.js").PaperRenderer, path: string, extras?: { quartoResults?: any }) => import("./blocks.js").PaperBlock[] | null,
 *   deferBlocks?: (text: string, renderer: any, path: string) => boolean,
 *   ready: () => Promise<void>,
 *   prepare?: (text: string, renderer: any, project: any, onUpdate: () => void, again?: boolean) => void,
 *   folds: (text: string) => import("../visual/fold-finders.js").Fold[],
 *   framePrefix?: (text: string, block: import("./blocks.js").PaperBlock, blocks: import("./blocks.js").PaperBlock[], files: Record<string, string> | null, path: string) => string | null,
 *   header?: (text: string, blocks: import("./blocks.js").PaperBlock[], folds: import("../visual/fold-finders.js").Fold[], renderer: import("./renderer.js").PaperRenderer, files: Record<string, string> | null, path: string, deferred?: boolean) => (import("./blocks.js").PaperBlock & { html: string }) | null,
 *   numbersMath: boolean,
 *   loneParagraph: RegExp,
 *   paragraphOnly?: (text: string, block: import("./blocks.js").PaperBlock) => boolean,
 *   headStyle?: (renderer: import("./renderer.js").PaperRenderer) => { id: string, css: string } | null,
 *   joins?: (source: string) => { from: number, to: number }[],
 *   plainParagraph?: (source: string) => boolean,
 * }} PaperFormat
 *
 * Fields beyond the blocks and rendering:
 * - numbersMath: display math is numbered across the document for KaTeX output. False where the renderer numbers its own math (Typst, LaTeX).
 * - loneParagraph: matches a block's HTML when it is one paragraph and nothing else, so its inline markup may be drawn in place.
 * - paragraphOnly: a further source check that the block is a paragraph of its own; absent, every block passes.
 * - headStyle: CSS the house stylesheet does not cover; the core injects it once per `id`.
 * - joins: the line breaks of a paragraph's source that read as a space, in the source's own offsets; the layer draws them as spaces, so the paragraph wraps as its drawn block does.
 * - plainParagraph: whether a block's source is ordinary prose, so a paragraph just typed is styled as one before its first compile.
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

const FIGURE_EXTENSIONS = ["", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf"];

/** @param {string} path the directory of a project path, with a trailing slash or "" */
const directoryOf = (path) => path.slice(0, path.lastIndexOf("/") + 1);

/** @param {string} path a project path, with "." and ".." segments folded */
function normalizePath(path) {
  /** @type {string[]} */
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length) parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/**
 * The project asset paths the document's \includegraphics calls name. A name
 * is tried as written and with each image extension, relative to the main
 * file's directory and to each \graphicspath directory.
 * @param {string} text
 * @param {string} main the main file's project path
 * @param {Record<string, string>} assets path -> digest
 * @returns {string[]}
 */
function latexFigurePaths(text, main, assets) {
  const base = directoryOf(main);
  const dirs = [base];
  for (const list of text.matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}/g)) {
    for (const dir of list[1].matchAll(/\{([^{}]*)\}/g)) dirs.push(normalizePath(base + dir[1]) + (dir[1] ? "/" : ""));
  }
  const found = new Set();
  for (const call of text.matchAll(/\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g)) {
    const name = call[1].trim();
    if (!name) continue;
    search: for (const dir of dirs) {
      for (const extension of FIGURE_EXTENSIONS) {
        const path = normalizePath(dir + name + extension);
        if (Object.prototype.hasOwnProperty.call(assets, path)) {
          found.add(path);
          break search;
        }
      }
    }
  }
  return [...found];
}

// Which figure bytes the adapter holds, as a hash of the sorted path:digest
// pairs. A block that names a figure puts it in its key, so its cached HTML is
// replaced when bytes arrive, while the blocks without figures keep theirs.
let figureState = "";

// What a piece of LaTeX text pulls in: the names it \input's and whether it cites.
// Scanned once per distinct text; the map is cleared when it grows large.
/** @type {Map<string, { inputs: string[], cites: boolean }>} */
const scans = new Map();

/** @param {string} text */
function scanLatex(text) {
  const hit = scans.get(text);
  if (hit) return hit;
  const body = text.replace(/(?<!\\)%.*/g, "");
  /** @type {string[]} */
  const inputs = [];
  for (const match of body.matchAll(/\\(?:input|include|subfile)\s*\{([^{}]*)\}/g)) inputs.push(match[1].trim());
  for (const match of body.matchAll(/\\input[ \t]+([^\s{}\\]+)/g)) inputs.push(match[1]);
  for (const match of body.matchAll(/\\(?:sub)?import\*?\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g)) inputs.push(`${match[1].trim()}/${match[2].trim()}`);
  const cites = /\\(?:cite|citep|citet|citeauthor|citeyear|nocite|autocite|parencite|textcite|footcite|fullcite)\*?\s*[[{]/.test(body);
  const scan = { inputs: inputs.filter(Boolean), cites };
  if (scans.size > 3000) scans.clear();
  scans.set(text, scan);
  return scan;
}

// A project file's hash, recomputed only when its text differs from the last one seen.
/** @type {Map<string, { text: string, hash: string }>} */
const fileHashes = new Map();

/**
 * @param {string} path
 * @param {string} text
 */
function fileHash(path, text) {
  const held = fileHashes.get(path);
  if (held && held.text === text) return held.hash;
  const hash = hashText(text);
  fileHashes.set(path, { text, hash });
  return hash;
}

const MAX_INPUT_DEPTH = 8;

/**
 * The files a piece of LaTeX text pulls in, followed recursively, and whether it or they cite.
 * @param {string} text
 * @param {Record<string, string>} files
 * @param {string} path the open file's project path
 * @returns {{ deps: string[], cites: boolean }}
 */
function latexDependencies(text, files, path) {
  /** @type {Set<string>} */
  const deps = new Set();
  const seen = new Set();
  let cites = false;
  /** @param {string} body @param {string} base @param {number} depth */
  const visit = (body, base, depth) => {
    const scan = scanLatex(body);
    if (scan.cites) cites = true;
    if (depth >= MAX_INPUT_DEPTH) return;
    for (const name of scan.inputs) {
      let found = "";
      search: for (const dir of base ? [base, ""] : [""]) {
        for (const extension of ["", ".tex"]) {
          const candidate = normalizePath(dir + name + extension);
          if (Object.prototype.hasOwnProperty.call(files, candidate)) {
            found = candidate;
            break search;
          }
        }
      }
      if (!found) {
        deps.add(`${normalizePath(base + name + ".tex")}=-`);
        continue;
      }
      if (seen.has(found)) continue;
      seen.add(found);
      deps.add(`${found}=${fileHash(found, files[found])}`);
      visit(files[found], directoryOf(found), depth + 1);
    }
  };
  visit(text, directoryOf(path), 0);
  return { deps: [...deps], cites };
}

/**
 * The cache key of a LaTeX block: its fragment key, plus the figure state when
 * the block's own text includes a graphic, plus the contents of the files it
 * inputs and, when it cites, of the bibliography files.
 * @param {string} text
 * @param {import("./blocks.js").PaperBlock} block
 * @param {import("./blocks.js").PaperBlock[]} blocks
 * @param {Record<string, string> | null} [files] the project's texts
 * @param {string} [path] the open file's project path
 */
function latexKey(text, block, blocks, files, path = "") {
  const own = text.slice(block.from, block.to);
  let key = latexBlockKey(text, block, blocks);
  if (figureState && own.includes("\\includegraphics")) key = `${key}|${figureState}`;
  if (!files) return key;
  const { deps, cites } = latexDependencies(own, files, path);
  if (deps.length) key += `|in:${hashText(deps.sort().join("\n"))}`;
  if (cites) {
    const bibs = Object.keys(files)
      .filter((name) => /\.(?:bib|bbl)$/.test(name))
      .sort()
      .map((name) => `${name}=${fileHash(name, files[name])}`);
    key += `|bib:${hashText(bibs.join("\n"))}`;
  }
  return key;
}

/**
 * The LaTeX adapter's `prepare`. It remembers the text of the previous call,
 * so the block the user is editing compiles before the rest.
 *
 * Figures: the project holds digests, so the adapter finds the files the text
 * names (\includegraphics, \graphicspath), keeps their bytes in a cache keyed
 * by path and digest, and puts them in the tree's assets. Prepare never waits
 * for them: it compiles at once with the bytes it has. When bytes are missing
 * or an image was replaced, it fetches them in the background, changes the
 * figure state (so only the blocks that name a figure get new keys) and
 * prepares again; the renderer is not cleared, so the other blocks keep their
 * HTML and a running compile is not thrown away. A digest that fetched nothing is remembered and not asked for again.
 * @returns {PaperFormat["prepare"]}
 */
function latexPrepare() {
  let previous = "";
  let edit = 0;
  // The latest call, which a late figure fetch prepares again with.
  let latest = /** @type {any[] | null} */ (null);
  /** @type {Map<string, { sha: string, bytes: Uint8Array }>} */
  const held = new Map();
  /** @type {Set<string>} path + digest pairs that are fetching or fetched nothing */
  const tried = new Set();
  /** @type {PaperFormat["prepare"]} */
  const prepare = (text, renderer, project, onUpdate, again = false) => {
    const blocks = splitLatexBlocks(text);
    if (!blocks || !renderer.prepare) return;
    if (!again) {
      latest = [text, renderer, project, onUpdate];
      // The first offset where the text differs from the previous one.
      edit = 0;
      const limit = Math.min(text.length, previous.length);
      while (edit < limit && text[edit] === previous[edit]) edit++;
      previous = text;
    }
    const drawn = blocks.filter((block) => block.render);
    const first = drawn.find((block) => edit >= block.from && edit <= block.to);
    const ordered = first ? [first, ...drawn.filter((block) => block !== first)] : drawn;
    // A TitleBlock's fragment asks for the page's title header, not its body.
    // The source is built only when the renderer compiles a miss, not for every block drawn.
    const fragments = ordered.map((block) => ({
      key: latexKey(text, block, blocks, project.texts, project.main),
      source: () => latexFragment(text, block, blocks),
      title: block.kind === "TitleBlock",
    }));
    const { source, markers } = latexMarkedDocument(text, blocks);
    const whole = {
      source,
      split: (/** @type {string} */ html) => new Map([...splitMarkedHtml(html, markers)].map(([block, cut]) => [latexKey(text, block, blocks, project.texts, project.main), cut])),
    };
    const digests = project.assets || {};
    const paths = latexFigurePaths(text, project.main, digests);
    /** @type {Record<string, Uint8Array>} */
    const assets = {};
    /** @type {Record<string, string>} */
    const wanted = {};
    for (const path of paths) {
      const have = held.get(path);
      if (have) assets[path] = have.bytes;
      if ((!have || have.sha !== digests[path]) && !tried.has(path + "\0" + digests[path])) wanted[path] = digests[path];
    }
    const tree = { main: project.main, texts: { ...project.texts, [project.main]: text }, assets };
    renderer.prepare({ tree, fragments, whole }, onUpdate);
    if (!Object.keys(wanted).length || !project.figureBytes) return;
    for (const [path, sha] of Object.entries(wanted)) tried.add(path + "\0" + sha);
    Promise.resolve(project.figureBytes(wanted)).then(
      (bytes) => {
        let changed = false;
        for (const [path, sha] of Object.entries(wanted)) {
          if (!bytes?.[path]) continue;
          held.set(path, { sha, bytes: bytes[path] });
          changed = true;
        }
        if (!changed || !latest) return;
        figureState = hashText([...held].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, have]) => `${path}:${have.sha}`).join("\n"));
        // The newest text, which may have moved on while the bytes were fetched.
        const [now, ...rest] = latest;
        prepare(now, rest[0], rest[1], rest[2], true);
      },
      () => {},
    );
  };
  return prepare;
}

/**
 * A regex for a block's HTML that is one <p> inside the format's wrapper.
 * @param {string} open the wrapper's opening pattern, "" for none
 * @param {string} close the wrapper's closing pattern, "" for none
 */
const loneParagraphIn = (open = "", close = "") => new RegExp(`^\\s*${open}<p(?:\\s[^>]*)?>[\\s\\S]*<\\/p>\\s*${close}$`, "i");

// The simple form: a <p> and nothing else.
const PLAIN_PARAGRAPH = loneParagraphIn();
// Org's renderer wraps each block in a section.
const ORG_PARAGRAPH = loneParagraphIn("(?:<section(?:\\s[^>]*)?>\\s*)?", "(?:<\\/section>\\s*)?");
// LaTeXML wraps a paragraph as <div class="ltx_para"><p class="ltx_p">…</p></div>, maybe inside a section.
const LATEX_PARAGRAPH = loneParagraphIn(
  "(?:<section(?:\\s[^>]*)?>\\s*)?(?:<div\\s[^>]*\\bltx_para\\b[^>]*>\\s*)?",
  "(?:<\\/div>\\s*)?(?:<\\/section>\\s*)?",
);

// Markdown's Lezer tree says whether the block is a top-level paragraph of its own. The last parse is kept, as the layer asks once per block.
/** @type {{ text: string, tree: any } | null} */
let parsed = null;

/** @type {NonNullable<PaperFormat["paragraphOnly"]>} */
function markdownParagraphOnly(text, block) {
  if (!parsed || parsed.text !== text) parsed = { text, tree: markdownTree(text).tree };
  const tree = parsed.tree;
  if (!tree) return true;
  let probe = block.from;
  while (probe < block.to && /[\t ]/.test(text[probe])) probe++;
  let node = tree.resolveInner(Math.min(probe, tree.length), 1);
  while (node && node.name !== "Paragraph") node = node.parent;
  return !(!node || node.parent?.name !== "Document" || node.from < block.from || node.to > block.to);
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
    numbersMath: true,
    loneParagraph: PLAIN_PARAGRAPH,
    paragraphOnly: markdownParagraphOnly,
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
    numbersMath: true,
    loneParagraph: PLAIN_PARAGRAPH,
    // Quarto's module is Markdown's, so it passed the same tree check.
    paragraphOnly: markdownParagraphOnly,
  },
  org: {
    module: "org",
    splitBlocks: splitOrgBlocks,
    blockSource: orgBlockSource,
    ready: () => loadOrgSyntax().then(() => {}),
    folds: orgFolds,
    numbersMath: true,
    loneParagraph: ORG_PARAGRAPH,
  },
  typst: {
    module: "typst",
    splitBlocks: splitTypstBlocks,
    blockSource: typstBlockSource,
    ready: () => loadTypstSyntax().then(() => {}),
    folds: typstFolds,
    numbersMath: false,
    loneParagraph: PLAIN_PARAGRAPH,
    // The page stylesheet does not cover Typst's MathML, so Typst brings its own rules.
    headStyle: (renderer) => (renderer.mathCss ? { id: "typst", css: renderer.mathCss } : null),
    framePrefix: (text, block, blocks, files, path) => typstFramePrefix(text, block.from, blocks, files, path),
    renderedBlocks(text, renderer, path) {
      return readyTypstDocument(text, renderer, path)?.blocks ?? null;
    },
    deferBlocks: deferTypstBlocks,
    // What the document's template writes before the body is the header's title block, drawn under the Preamble pill.
    header(text, blocks, folds, renderer, files, path, deferred) {
      const fold = folds.find((candidate) => candidate.kind === "preamble");
      if (!fold || !renderer.frame) return null;
      const contextual = deferred ? priorTypstDocument(renderer, path) : readyTypstDocument(text, renderer, path);
      let before = contextual?.header;
      if (before === undefined) {
        const prefix = typstFramePrefix(text, fold.to + 1, blocks, files, path);
        if (prefix === null) return null;
        before = renderer.frame(prefix)?.before ?? "";
      }
      if (before.replace(/<[^>]*>/g, "").trim() === "" && !/<(img|svg)\b/.test(before)) return null;
      return { from: fold.from, to: fold.to, kind: "TitleBlock", render: true, html: '<header class="title-block">' + before + "</header>" };
    },
    // Fetches the images and packages the project needs, then asks for a redraw.
    prepare(text, renderer, project, onUpdate) {
      const blocks = splitTypstBlocks(text);
      if (!blocks || !renderer.prepare) return;
      const state = typstDocumentState(renderer);
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.requested = `${project.main}\0${text}`;
      const document = { ...project, texts: { ...project.texts, [project.main]: text } };
      renderer.prepare(document, typstPreamble(text, blocks), onUpdate).then((prepared) => {
        prepareTypstDocument(text, renderer, project.main, onUpdate, prepared || (!state.failed && state.cache?.path !== project.main));
      });
    },
  },
  latex: {
    module: "latex",
    splitBlocks: splitLatexBlocks,
    // The key is short and changes exactly when the block's fragment would; the renderer keys its cache by it.
    blockSource: (text, block, blocks, files, path) => latexKey(text, block, blocks, files, path),
    // The LaTeX tokenizer reads the shared Lezer parse synchronously, so there is nothing to load.
    ready: () => Promise.resolve(),
    folds: latexFolds,
    numbersMath: false,
    loneParagraph: LATEX_PARAGRAPH,
    joins: latexJoins,
    plainParagraph: latexPlainParagraph,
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
