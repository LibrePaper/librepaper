// The top-level blocks of a Typst source, for visual mode: the Typst
// counterpart of blocks.js. Typst markup is flat, so a block is a run of
// markup between blank lines, or a heading, and each is a range of whole
// lines. A block is compiled alone, so what the rest of the document gives it
// (settings, definitions, numbers, reference text) is put in front of it.
// A template's show rule frames every block, so typstFramePrefix gives the
// renderer the frame's prefix to take the frame off.

import { typstTree } from "../source-trees.js";
import { typstFacts } from "../visual-markup/typst-facts.js";
import { lineEnd, lineStart } from "./blocks.js";

/** @typedef {{ from: number, to: number, kind: string, render: boolean, rules?: [number, number][] }} PaperBlock */

/** @type {{ text: string, blocks: PaperBlock[] } | null} the last split, by its text */
let last = null;

/** What a document gives every block, computed once per split. @type {WeakMap<PaperBlock[], { text: string, typst: Record<string, string>, path: string, refs: string, numbered: any[] }>} */
const contexts = new WeakMap();

// Rules that set the document up. They are never drawn and go in front of every block.
// An include is not one of them: it emits the included file's content, and Typst does
// not let definitions or set/show rules escape an included file, so it is never replayed.
const PREAMBLE = new Set(["SetRule", "ShowRule", "LetBinding", "ModuleImport"]);
const TRIVIA = new Set(["Space", "Parbreak", "LineComment", "BlockComment", "Label"]);
const COMMENTS = new Set(["LineComment", "BlockComment"]);

/**
 * Splits a Typst source into its top-level blocks, in order, each widened to
 * whole lines. Blocks that would share a line are merged. Set, show, let,
 * import rules and comments are kept as source, because the editor never draws
 * them alone. An include is a block of its own, kind `ModuleInclude`, that is
 * not drawn and not replayed. Null while typst-syntax.wasm is not loaded.
 * @param {string} text
 * @returns {PaperBlock[] | null}
 */
export function splitTypstBlocks(text) {
  if (last && last.text === text) return last.blocks;
  const tree = typstTree(text);
  if (!tree) return null;
  /** @type {PaperBlock[]} */
  const blocks = [];
  /** @param {number} from @param {number} to @param {string} kind @param {boolean} render @param {boolean} [trivia] @param {[number, number]} [rule] */
  const emit = (from, to, kind, render, trivia = false, rule = undefined) => {
    from = lineStart(text, from);
    to = lineEnd(text, to);
    // A preamble rule keeps its exact range: other text on its line is not
    // part of the setup that every block replays.
    const previousBlock = blocks.at(-1);
    if (rule && previousBlock && from <= previousBlock.to) {
      (previousBlock.rules ??= []).push(rule);
    }
    const previous = blocks.at(-1);
    // Two blocks on one line cannot both be shown as whole lines, so they become one.
    // A merged block stays source if either part does, except that a label
    // or comment sharing the line (`= Intro <sec:intro>`) changes nothing.
    if (previous && from <= previous.to) {
      previous.to = Math.max(previous.to, to);
      if (!trivia) previous.render = previous.render && render;
      return;
    }
    blocks.push(rule ? { from, to, kind, render, rules: [rule] } : { from, to, kind, render });
  };

  // The run of markup being collected: from its first non-space child to its last.
  /** @type {{ from: number, to: number, kind: string, content: boolean } | null} */
  let run = null;
  const flush = () => {
    if (run) {
      const comment = run.kind !== "" && !run.content;
      emit(run.from, run.to, comment ? "Comment" : run.kind, run.content, !run.content);
    }
    run = null;
  };

  const markup = tree.topNode.firstChild;
  for (let node = markup?.firstChild ?? null; node; node = node.nextSibling) {
    const name = node.name;
    if (name === "Space") continue;
    if (name === "Parbreak") {
      flush();
      continue;
    }
    // Only a display occupying its own lines can be selected independently.
    if (name === "Equation" && text[node.from] === "$" && text[node.to - 1] === "$") {
      const lineFrom = lineStart(text, node.from);
      const mathLineEnd = lineEnd(text, node.to);
      const delimiterWhitespace = /\s/.test(text[node.from + 1] ?? "") && /\s/.test(text[node.to - 2] ?? "");
      let label = null;
      let next = node.nextSibling;
      while (next && next.name === "Space" && !/[\r\n]/.test(text.slice(next.from, next.to))) next = next.nextSibling;
      if (next?.name === "Label") label = next;
      const labelLineEnd = label ? lineEnd(text, label.to) : mathLineEnd;
      const leading = text.slice(lineFrom, node.from).trim() === "";
      const mathTail = text.slice(node.to, label ? label.from : mathLineEnd);
      const trailing = /^\s*$/.test(mathTail) && text.slice(label ? label.to : node.to, labelLineEnd).trim() === "";
      const standalone = delimiterWhitespace && leading && trailing;
      if (standalone) {
        flush();
        const end = label?.to ?? node.to;
        emit(node.from, end, "DisplayEquation", true);
        if (label) node = label;
        continue;
      }
    }
    if (name === "Hash" && node.nextSibling && PREAMBLE.has(node.nextSibling.name)) {
      flush();
      const rule = node.nextSibling;
      emit(node.from, rule.to, rule.name, false, false, [node.from, rule.to]);
      node = rule;
      continue;
    }
    // An include is kept as its own block: it is not drawn, and no later block replays it.
    if (name === "Hash" && node.nextSibling && node.nextSibling.name === "ModuleInclude") {
      flush();
      const include = node.nextSibling;
      emit(node.from, include.to, "ModuleInclude", false);
      node = include;
      continue;
    }
    if (name === "Heading") {
      flush();
      emit(node.from, node.to, name, true);
      continue;
    }
    // A standalone vertical-space call is a layout instruction rather than
    // document content. Keep its source as a block so visual mode can collapse
    // the line when inactive and reveal it when the caret enters it.
    if (name === "Hash" && node.nextSibling?.name === "FuncCall") {
      const call = node.nextSibling;
      const source = text.slice(node.from, call.to);
      const start = lineStart(text, node.from);
      const end = lineEnd(text, call.to);
      if (/^#v\s*\(.*\)$/.test(source) && text.slice(start, node.from).trim() === "" && text.slice(call.to, end).trim() === "") {
        flush();
        emit(node.from, call.to, "Layout", false);
        node = call;
        continue;
      }
    }
    const content = !TRIVIA.has(name);
    // A `#` and the code it starts are one thing, named by the code.
    const kind = name === "Hash" && node.nextSibling ? node.nextSibling.name : name;
    if (!run) run = { from: node.from, to: node.to, kind, content };
    else {
      run.to = node.to;
      run.content = run.content || content;
      if (content && COMMENTS.has(run.kind)) run.kind = kind;
    }
  }
  flush();
  last = { text, blocks };
  return blocks;
}

// The word a reference to this kind of label reads.
const KIND_WORDS = { section: "Section", equation: "Equation", figure: "Figure", table: "Table", listing: "Listing" };

// The kind of figure a counter update names, in Typst's own spelling.
const FIGURE_KINDS = { figure: "image", table: "table", listing: "raw" };

/** @param {string} kind */
function kindWord(kind) {
  return KIND_WORDS[/** @type {keyof typeof KIND_WORDS} */ (kind)] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
}

/** Whether two path-to-text maps hold the same texts. @param {Record<string, string>} a @param {Record<string, string>} b */
function sameTexts(a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}

/**
 * What the whole document gives every block: its preamble-independent facts.
 * The open file is `text`, at project path `path`; `files` are the other project
 * texts, so that the numbered elements of included files count too.
 * @param {string} text
 * @param {PaperBlock[]} blocks
 * @param {Record<string, string> | null} files
 * @param {string} path
 */
function contextOf(text, blocks, files, path) {
  // Only Typst sources can be included; the rest of the project is not scanned.
  /** @type {Record<string, string>} */
  const typst = {};
  for (const [name, body] of Object.entries(files || {})) if (name.endsWith(".typ") && name !== path) typst[name] = body;
  const cached = contexts.get(blocks);
  // The editor hands over a fresh texts object on every call, so the cache is
  // checked by content: a caret move or an edit elsewhere does not rescan.
  if (cached && cached.text === text && cached.path === path && sameTexts(cached.typst, typst)) return cached;
  const facts = typstFacts({ ...typst, [path]: text }, path, path, []);
  const entries = [...facts.labels].map(
    ([label, { number, kind }]) => `${JSON.stringify(label)}: ${JSON.stringify(`${kindWord(kind)} ${number}`)}`,
  );
  const refs =
    `#let __lp_refs = (${entries.length ? entries.join(", ") : ":"})\n` +
    '#show ref: it => link("#" + str(it.target), __lp_refs.at(str(it.target), default: "[" + str(it.target) + "]"))\n';
  const context = { text, typst, path, refs, numbered: facts.numbered };
  contexts.set(blocks, context);
  return context;
}

/**
 * The counter updates that put the numbering where it stands before `block`:
 * the heading numbers in force, and how many figures of each kind and display
 * equations have gone by. An item of an included file counts at the include
 * that brings it in (its `rootAt`), so it is before a block that follows the include.
 * @param {any[]} numbered
 * @param {PaperBlock} block
 */
function counterUpdates(numbered, block) {
  const headings = [0, 0, 0, 0, 0, 0];
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const item of numbered) {
    if ((item.rootAt ?? item.at) >= block.from) break;
    if (item.type === "heading") {
      headings[item.level - 1] += 1;
      headings.fill(0, item.level);
    } else {
      const key = item.type === "equation" ? "equation" : item.kind;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let out = "";
  let depth = headings.length;
  while (depth > 0 && headings[depth - 1] === 0) depth--;
  if (depth > 0) out += `#counter(heading).update((${headings.slice(0, depth).join(", ")},))\n`;
  for (const [key, count] of counts) {
    if (key === "equation") out += `#counter(math.equation).update(${count})\n`;
    else {
      const kind = FIGURE_KINDS[/** @type {keyof typeof FIGURE_KINDS} */ (key)] ?? JSON.stringify(key);
      out += `#counter(figure.where(kind: ${kind})).update(${count})\n`;
    }
  }
  return out;
}

/**
 * The Typst to compile for one block: every preamble rule before it, then the
 * reference table and the counter updates, then its own text.
 * `files` are the project's texts (null when there are none) and `path` the open
 * file's project path, so that the numbering counts what the included files number.
 * @param {string} text
 * @param {PaperBlock} block
 * @param {PaperBlock[]} blocks the result of splitTypstBlocks(text)
 * @param {Record<string, string> | null} [files]
 * @param {string} [path]
 * @returns {string}
 */
export function typstBlockSource(text, block, blocks, files = null, path = "main.typ") {
  const context = contextOf(text, blocks, files, path);
  return rulesBefore(text, blocks, block.from) + context.refs + counterUpdates(context.numbered, block) + text.slice(block.from, block.to);
}

/**
 * The text of every preamble rule of the blocks that start before `offset`,
 * each followed by a newline, in order.
 * @param {string} text
 * @param {PaperBlock[]} blocks
 * @param {number} offset
 * @returns {string}
 */
function rulesBefore(text, blocks, offset) {
  let preamble = "";
  for (const other of blocks) {
    if (other.from >= offset) break;
    if (other.rules) for (const [from, to] of other.rules) preamble += text.slice(from, to) + "\n";
  }
  return preamble;
}

// A rule that starts a whole-document show rule, `#show: template`, rather than a show rule for one element.
const WHOLE_DOCUMENT_SHOW = /^#show\s*:/;

/**
 * The Typst that frames a body at `offset`: the preamble rules before it and
 * the reference table, when one of those rules is a whole-document show rule
 * (`#show: template`), which is what writes around the body. Null otherwise:
 * nothing is written around the body, and there is no frame to take off.
 * @param {string} text
 * @param {number} offset
 * @param {PaperBlock[]} blocks the result of splitTypstBlocks(text)
 * @param {Record<string, string> | null} [files]
 * @param {string} [path]
 * @returns {string | null}
 */
export function typstFramePrefix(text, offset, blocks, files = null, path = "main.typ") {
  const framed = blocks.some(
    (other) =>
      other.from < offset && other.rules?.some(([from, to]) => WHOLE_DOCUMENT_SHOW.test(text.slice(from, to))),
  );
  if (!framed) return null;
  return rulesBefore(text, blocks, offset) + contextOf(text, blocks, files, path).refs;
}

/**
 * Every preamble rule of the document, in order: what each block is compiled
 * after. Compiled alone, it shows which packages the document imports.
 * @param {string} text
 * @param {PaperBlock[]} blocks the result of splitTypstBlocks(text)
 * @returns {string}
 */
export function typstPreamble(text, blocks) {
  let preamble = "";
  for (const block of blocks) {
    if (block.rules) for (const [from, to] of block.rules) preamble += text.slice(from, to) + "\n";
  }
  return preamble;
}

/**
 * A full Typst document with a marker immediately before every block whose
 * rendered output belongs in the paper. Includes are marked too because their
 * output is expanded at the include site.
 * @param {string} text
 * @param {PaperBlock[]} blocks
 * @returns {{ source: string, markers: { marker: string, block: PaperBlock }[] }}
 */
export function typstMarkedDocument(text, blocks) {
  /** @type {string[]} */
  const parts = [];
  /** @type {{ marker: string, block: PaperBlock }[]} */
  const markers = [];
  let offset = 0;
  for (const block of blocks) {
    if (!block.render && block.kind !== "ModuleInclude") continue;
    const marker = `mark-${block.from}`;
    markers.push({ marker, block });
    parts.push(text.slice(offset, block.from));
    parts.push(`#html.elem("div", attrs: (id: ${JSON.stringify(marker)}))\n`);
    parts.push(text.slice(block.from, block.to));
    offset = block.to;
  }
  parts.push(text.slice(offset));
  return { source: parts.join(""), markers };
}

/**
 * Split a whole-document HTML result at the empty marker divs. Fragments may
 * start or end inside a parent element. Browsers balance those when a widget
 * assigns them to innerHTML.
 * @param {string} html
 * @param {{ marker: string, block: PaperBlock }[]} markers
 * @returns {{ before: string, blocks: Map<PaperBlock, string> } | null} null when a marker was lost or moved
 */
export function splitTypstMarkedHtml(html, markers) {
  /** @type {{ block: PaperBlock, start: number, end: number }[]} */
  const found = [];
  let search = 0;
  for (const { marker, block } of markers) {
    const needle = `<div id="${marker}"></div>`;
    const at = html.indexOf(needle, search);
    if (at === -1) return null;
    search = at + needle.length;
    found.push({ block, start: at, end: search });
  }
  const blocksBySource = new Map();
  for (let i = 0; i < found.length; i++) {
    const from = found[i].end;
    const to = found[i + 1]?.start ?? html.length;
    if (to < from) return null;
    blocksBySource.set(found[i].block, html.slice(from, to).trim());
  }
  return { before: html.slice(0, found[0]?.start ?? html.length).trim(), blocks: blocksBySource };
}
