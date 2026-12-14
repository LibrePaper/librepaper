// The top-level blocks of a LaTeX source, for visual mode: the LaTeX counterpart
// of blocks.js and org-blocks.js. A block is a range of whole lines, so the
// editor can reveal its source by line. A drawn block is compiled through
// LaTeXML as a fragment: the preamble, the definitions before it, and the block
// itself. This file is string code only, with no DOM and no editor state.

import { lineStart } from "./blocks.js";
import { latexmlTitle } from "./latex-renderer.js";
import { hashText } from "./typst-renderer.js";

/** @typedef {{ from: number, to: number, kind: string, render: boolean, name?: string }} PaperBlock */

/** @type {{ text: string, blocks: PaperBlock[] } | null} the last split, by its text */
let lastSplit = null;

/** @type {{ text: string, hash: string } | null} the last preamble hashed, by its text */
let lastPreamble = null;

/**
 * The hashes of the definitions before each block of one split, keyed by the
 * split's blocks array. `hashes[i]` hashes the definitions before block i.
 * @type {WeakMap<PaperBlock[], string[]>}
 */
const definitionHashes = new WeakMap();

// Commands that define or set something up, and so draw nothing.
const DEFINITION_COMMANDS = new Set([
  "newcommand",
  "renewcommand",
  "providecommand",
  "DeclareMathOperator",
  "newtheorem",
  "newenvironment",
  "renewenvironment",
  "def",
  "let",
  "setcounter",
  "setlength",
  "makeatletter",
  "makeatother",
  "theoremstyle",
  "bibliographystyle",
  "graphicspath",
]);

// A line that opens with a sectioning command, starred or not.
const HEADING = /^\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?(?![A-Za-z])/;

// Display environments: a block that is only one of these is drawn as math.
const MATH_ENVIRONMENTS = new Set(["equation", "align", "gather", "multline"]);

// Environments whose content is text, not TeX: braces and \begin or \end inside
// them must not change the nesting that decides where a block ends.
const VERBATIM_ENVIRONMENTS = new Set(["verbatim", "lstlisting"]);

// The preamble of a fragment whose source has none, as an included chapter file.
const FALLBACK_PREAMBLE = "\\documentclass{article}\n";

/**
 * The lines of a text, without their line breaks.
 * @param {string} text
 * @returns {{ start: number, end: number, raw: string }[]}
 */
function splitLines(text) {
  const lines = [];
  let start = 0;
  while (start <= text.length) {
    let breakAt = text.indexOf("\n", start);
    if (breakAt === -1) breakAt = text.length;
    let end = breakAt;
    if (end > start && text[end - 1] === "\r") end--;
    lines.push({ start, end, raw: text.slice(start, end) });
    if (breakAt === text.length) break;
    start = breakAt + 1;
  }
  return lines;
}

/**
 * A fresh scanner state: the brace depth, the open environments, and the
 * verbatim environment whose content is being skipped, if any.
 */
function freshState() {
  return { depth: 0, envs: [], verbatim: null };
}

/**
 * Closes the named environment, and any opened inside it.
 * @param {{ envs: string[] }} state
 * @param {string} name
 */
function popEnvironment(state, name) {
  const at = state.envs.lastIndexOf(name);
  if (at !== -1) state.envs.length = at;
}

/**
 * The part of one line that TeX reads as code. A comment is cut, an escaped
 * percent is kept, and the brace depth and environments are updated across the
 * line. A verbatim environment's opening line ends the scan, because the rest
 * of the line is its content.
 * @param {string} raw
 * @param {{ depth: number, envs: string[], verbatim: string | null }} state
 * @returns {string}
 */
function scanCode(raw, state) {
  let code = "";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "%") break;
    if (ch === "{") state.depth++;
    else if (ch === "}") state.depth = Math.max(0, state.depth - 1);
    if (ch !== "\\") {
      code += ch;
      i++;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined || !/[A-Za-z]/.test(next)) {
      // A control symbol such as \% or \\ is two characters. It is copied whole,
      // so an escaped percent never starts a comment.
      const length = next === undefined ? 1 : 2;
      code += raw.slice(i, i + length);
      i += length;
      continue;
    }
    let j = i + 1;
    while (j < raw.length && /[A-Za-z]/.test(raw[j])) j++;
    const name = raw.slice(i + 1, j);
    if (name === "verb") {
      // \verb|...| runs to the next copy of its delimiter, so braces inside are text.
      const start = raw[j] === "*" ? j + 1 : j;
      const close = start < raw.length ? raw.indexOf(raw[start], start + 1) : -1;
      const stop = close === -1 ? raw.length : close + 1;
      code += raw.slice(i, stop);
      i = stop;
      continue;
    }
    if (name === "begin" || name === "end") {
      const argument = /^\{([^{}]*)\}/.exec(raw.slice(j));
      if (argument !== null) {
        const envName = argument[1];
        const stop = j + argument[0].length;
        code += raw.slice(i, stop);
        i = stop;
        if (name === "end") {
          popEnvironment(state, envName);
        } else {
          state.envs.push(envName);
          if (VERBATIM_ENVIRONMENTS.has(envName)) {
            state.verbatim = envName;
            break;
          }
        }
        continue;
      }
    }
    code += raw.slice(i, j);
    i = j;
  }
  return code;
}

/**
 * One line, scanned from the state the line starts in. Lines inside a verbatim
 * environment carry no code, except the line that ends it.
 * @param {{ start: number, end: number, raw: string }} line
 * @param {number} lineIndex
 * @param {{ depth: number, envs: string[], verbatim: string | null }} state
 */
function scanLine(line, lineIndex, state) {
  const row = {
    lineIndex,
    start: line.start,
    end: line.end,
    blank: line.raw.trim() === "",
    code: "",
    depthStart: state.depth,
    envStart: state.envs.length,
    depthEnd: 0,
    envEnd: 0,
  };
  if (state.verbatim !== null) {
    if (line.raw.includes(`\\end{${state.verbatim}}`)) {
      row.code = line.raw.trim();
      popEnvironment(state, state.verbatim);
      state.verbatim = null;
    }
  } else {
    row.code = scanCode(line.raw, state);
  }
  row.depthEnd = state.depth;
  row.envEnd = state.envs.length;
  return row;
}

/**
 * Whether a line of code is a definition or setting, by its command.
 * @param {string} code
 */
function isDefinition(code) {
  const match = /^\\([A-Za-z]+)/.exec(code.trim());
  return match !== null && DEFINITION_COMMANDS.has(match[1]);
}

/**
 * Whether a line of code is prose: text that does not open with a command.
 * @param {{ code: string }} row
 */
function isProse(row) {
  const code = row.code.trim();
  return code !== "" && !code.startsWith("\\");
}

/**
 * The name of the one environment that the code rows make up, or null when
 * they are something else. The first row must open it, the last must close it,
 * and no row between may close it early.
 * @param {{ code: string, envStart: number, envEnd: number }[]} code the rows with code
 * @returns {string | null}
 */
function singleEnvironment(code) {
  const begin = /^\\begin\{([^}]*)\}/.exec(code[0].code.trim());
  if (begin === null || code[0].envStart !== 0) return null;
  const last = code[code.length - 1];
  const end = /\\end\{([^}]*)\}$/.exec(last.code.trim());
  if (end === null || end[1] !== begin[1] || last.envEnd !== 0) return null;
  for (let k = 0; k < code.length - 1; k++) if (code[k].envEnd === 0) return null;
  return begin[1];
}

/**
 * The kind of a block made of these non-blank rows, without the heading check,
 * which the caller makes first.
 * @param {{ code: string, depthStart: number, envStart: number, envEnd: number }[]} rows
 * @returns {{ kind: string, render: boolean, name?: string }}
 */
function classifyRows(rows) {
  const code = rows.filter((row) => row.code.trim() !== "");
  if (code.length === 0) return { kind: "Comment", render: false };
  const statements = code.filter((row) => row.depthStart === 0 && row.envStart === 0);
  if (statements.length > 0 && statements.every((row) => isDefinition(row.code))) {
    return { kind: "Definitions", render: false };
  }
  if (code.length === 1 && /^\\maketitle\s*$/.test(code[0].code.trim())) {
    return { kind: "TitleBlock", render: true };
  }
  const joined = code.map((row) => row.code.trim()).join("\n");
  if (/^\\\[[\s\S]*\\\]$/.test(joined) || /^\$\$[\s\S]*\$\$$/.test(joined)) {
    return { kind: "Math", render: true };
  }
  const environment = singleEnvironment(code);
  if (environment !== null) {
    if (MATH_ENVIRONMENTS.has(environment.replace(/\*$/, ""))) return { kind: "Math", render: true };
    return { kind: "Environment", render: true, name: environment };
  }
  return { kind: "Paragraph", render: true };
}

/**
 * Adds one block that runs from the start of one row to the end of another.
 * @param {PaperBlock[]} blocks
 * @param {{ start: number }} from
 * @param {{ end: number }} to
 * @param {string} kind
 * @param {boolean} render
 * @param {string} [name]
 */
function emit(blocks, from, to, kind, render, name) {
  /** @type {PaperBlock} */
  const block = { from: from.start, to: to.end, kind, render };
  if (name !== undefined) block.name = name;
  blocks.push(block);
}

/**
 * Adds the blocks of one run of lines, from the first to the last non-blank
 * line. A heading that is followed directly by prose is split from it, so the
 * heading is drawn alone and the prose is drawn as a paragraph.
 * @param {PaperBlock[]} blocks
 * @param {{ start: number, end: number, lineIndex: number, blank: boolean, code: string, depthStart: number, depthEnd: number, envStart: number, envEnd: number }[]} infos
 * @param {number} first
 * @param {number} last
 */
function splitChunk(blocks, infos, first, last) {
  const rows = [];
  for (let i = first; i <= last; i++) if (!infos[i].blank) rows.push(infos[i]);
  const head = rows.find((row) => row.code.trim() !== "");
  if (head !== undefined && HEADING.test(head.code.trim())) {
    const after = rows[rows.indexOf(head) + 1];
    // A heading whose braces close on its own line is one line; a heading that
    // spans lines is not split, because its next line is part of the heading.
    const splits =
      head.depthEnd === 0 && after !== undefined && after.lineIndex === head.lineIndex + 1 && isProse(after);
    if (splits) {
      emit(blocks, rows[0], head, "Heading", true);
      const rest = classifyRows(rows.slice(rows.indexOf(after)));
      emit(blocks, after, rows[rows.length - 1], rest.kind, rest.render, rest.name);
      return;
    }
    emit(blocks, rows[0], rows[rows.length - 1], "Heading", true);
    return;
  }
  const kind = classifyRows(rows);
  emit(blocks, rows[0], rows[rows.length - 1], kind.kind, kind.render, kind.name);
}

/**
 * Splits a LaTeX source into its top-level blocks, in order, each a range of
 * whole lines. The preamble up to \begin{document}, and the text from
 * \end{document} on, are blocks of their own and are not drawn. Body blocks
 * are separated by blank lines at top level: a blank line inside an
 * environment or an open brace does not separate. A text without a preamble,
 * as an included chapter file, is all body.
 * @param {string} text
 * The last split is kept, so a text split again returns the same array.
 * @returns {PaperBlock[]}
 */
export function splitLatexBlocks(text) {
  if (lastSplit && lastSplit.text === text) return lastSplit.blocks;
  const blocks = splitLatexText(text);
  lastSplit = { text, blocks };
  return blocks;
}

/**
 * The work of splitLatexBlocks, without the memo.
 * @param {string} text
 * @returns {PaperBlock[]}
 */
function splitLatexText(text) {
  const lines = splitLines(text);
  const infos = [];
  let state = freshState();
  let documentLine = -1;
  let sawDocumentClass = false;
  for (let i = 0; i < lines.length; i++) {
    const row = scanLine(lines[i], i, state);
    infos.push(row);
    const code = row.code.trim();
    if (/^\\documentclass\b/.test(code)) sawDocumentClass = true;
    if (documentLine === -1 && sawDocumentClass && /^\\begin\{document\}/.test(code)) {
      documentLine = i;
      // The body starts at top level, so the document environment is not an open one.
      state = freshState();
    }
  }

  const bodyStart = documentLine === -1 ? 0 : documentLine + 1;
  let endLine = -1;
  for (let i = bodyStart; i < infos.length && endLine === -1; i++) {
    if (/^\\end\{document\}/.test(infos[i].code.trim())) endLine = i;
  }
  const bodyEnd = endLine === -1 ? infos.length : endLine;

  /** @type {PaperBlock[]} */
  const blocks = [];
  if (documentLine !== -1) emit(blocks, infos[0], infos[documentLine], "Preamble", false);

  /** @type {{ first: number, last: number }[]} */
  const chunks = [];
  let open = null;
  for (let i = bodyStart; i < bodyEnd; i++) {
    const row = infos[i];
    if (row.blank && row.depthStart === 0 && row.envStart === 0) {
      if (open !== null) {
        chunks.push(open);
        open = null;
      }
      continue;
    }
    if (open === null) {
      if (row.blank) continue;
      open = { first: i, last: i };
    }
    if (!row.blank) open.last = i;
  }
  if (open !== null) chunks.push(open);
  for (const chunk of chunks) splitChunk(blocks, infos, chunk.first, chunk.last);

  if (endLine !== -1) blocks.push({ from: infos[endLine].start, to: text.length, kind: "End", render: false });
  return blocks;
}

/**
 * The preamble's text, up to but not including the \begin{document} line.
 * @param {string} text
 * @param {PaperBlock[]} blocks the result of splitLatexBlocks(text)
 * @returns {string} "" when there is no preamble
 */
export function latexPreamble(text, blocks) {
  const preamble = blocks.find((block) => block.kind === "Preamble");
  if (!preamble) return "";
  return text.slice(0, lineStart(text, preamble.to));
}

/**
 * The LaTeX that draws one block: the preamble, the definitions before the
 * block, and the block. A paragraph that mixes a \newcommand with prose is not
 * one of those definitions, which is a known gap.
 *
 * latexBlockKey relies on this same preamble and definitions rule. If the rule
 * changes here, change it there too, or the cache keys go stale.
 * @param {string} text
 * @param {PaperBlock} block
 * @param {PaperBlock[]} blocks the result of splitLatexBlocks(text)
 * @param {string} [preamble] the preamble to use instead, as for a chapter of a main file
 * @returns {string}
 */
export function latexFragment(text, block, blocks, preamble) {
  const head = preamble ?? latexPreamble(text, blocks);
  const body = head === "" ? FALLBACK_PREAMBLE : head;
  const before = blocks.slice(0, blocks.indexOf(block));
  const definitions = before
    .filter((other) => other.kind === "Definitions")
    .map((other) => text.slice(other.from, other.to))
    .join("\n");
  return `${body}\n\\begin{document}\n${definitions}\n${text.slice(block.from, block.to)}\n\\end{document}\n`;
}

/**
 * The hash of the preamble, computed once per distinct preamble string.
 * @param {string} head
 * @returns {string}
 */
function preambleHash(head) {
  if (lastPreamble === null || lastPreamble.text !== head) lastPreamble = { text: head, hash: hashText(head) };
  return lastPreamble.hash;
}

/**
 * For each block of a split, the hash of the definitions before it. One pass
 * over the blocks: at each Definitions block the running concatenation is
 * hashed, and each block takes the latest value before it. The concatenation
 * joins the definitions as latexFragment does.
 * @param {string} text
 * @param {PaperBlock[]} blocks
 * @returns {string[]}
 */
function definitionHashesOf(text, blocks) {
  const cached = definitionHashes.get(blocks);
  if (cached) return cached;
  const hashes = [];
  /** @type {string[]} */
  const definitions = [];
  let current = hashText("");
  for (const other of blocks) {
    hashes.push(current);
    if (other.kind !== "Definitions") continue;
    definitions.push(text.slice(other.from, other.to));
    current = hashText(definitions.join("\n"));
  }
  definitionHashes.set(blocks, hashes);
  return hashes;
}

/**
 * A short key for the LaTeX that latexFragment would build for one block. It
 * changes exactly when that fragment would change: the preamble, the
 * definitions before the block, or the block's own text. A later block's
 * change does not change it. Hashes are used for the first two parts, so
 * a preamble or the definitions are not walked once per block.
 * @param {string} text
 * @param {PaperBlock} block
 * @param {PaperBlock[]} blocks the result of splitLatexBlocks(text)
 * @param {string} [preamble] the preamble to use instead, as for latexFragment
 * @returns {string}
 */
export function latexBlockKey(text, block, blocks, preamble) {
  const head = preamble ?? latexPreamble(text, blocks);
  const definitions = definitionHashesOf(text, blocks)[blocks.indexOf(block)];
  return `${preambleHash(head)}:${definitions}:${text.slice(block.from, block.to)}`;
}

/**
 * One source that compiles the whole document, with a marker paragraph before
 * each drawn block, so that each block's HTML can be cut out of the result.
 * Blocks that are not drawn are included without markers: definitions must
 * still be defined, and comments are harmless.
 * @param {string} text
 * @param {PaperBlock[]} blocks the result of splitLatexBlocks(text)
 * @returns {{ source: string, markers: { marker: string, block: PaperBlock }[] }}
 */
export function latexMarkedDocument(text, blocks) {
  const preamble = blocks.find((block) => block.kind === "Preamble");
  const head = preamble
    ? `${text.slice(0, preamble.to)}\n`
    : `${FALLBACK_PREAMBLE}\\begin{document}\n`;
  /** @type {string[]} */
  const parts = [head];
  /** @type {{ marker: string, block: PaperBlock }[]} */
  const markers = [];
  blocks.forEach((block, index) => {
    if (block.kind === "Preamble" || block.kind === "End") return;
    if (block.render) {
      const marker = `LPBLOCK${String(index).padStart(4, "0")}X`;
      markers.push({ marker, block });
      parts.push(`\n\n\\par\\noindent ${marker}\\par\n\n`);
    }
    parts.push(text.slice(block.from, block.to), "\n\n");
  });
  parts.push("\\end{document}\n");
  return { source: parts.join(""), markers };
}

/**
 * Cuts LaTeXML's HTML for the marked document into each block's HTML. A
 * marker's element starts at the nearest ltx_para div before the marker and
 * ends at its matching close. A block's HTML runs from its marker element to
 * the next marker's element, or, for the last block, to the end of the article
 * or body. The HTML before the first marker is dropped. LaTeXML writes the title
 * header before the first marker, so that is where a TitleBlock (\maketitle)
 * gets its HTML: the header, not the text between its marker and the next.
 *
 * A slice can hold unbalanced tags, for example a section opened in one block
 * and closed in a later one. That is acceptable, because the browser balances
 * each innerHTML fragment. A marker that is not found, or that has no ltx_para
 * div before it, gives no entry.
 * @param {string} html
 * @param {{ marker: string, block: PaperBlock }[]} markers
 * @returns {Map<PaperBlock, string>}
 */
export function splitMarkedHtml(html, markers) {
  const paragraphs = [...html.matchAll(/<div\b[^>]*\bclass="ltx_para\b[^>]*>/g)].map((match) => match.index);
  /** @type {{ block: PaperBlock, cut: number, end: number }[]} */
  const found = [];
  /** @type {PaperBlock | null} */
  let title = null;
  for (const { marker, block } of markers) {
    const at = html.indexOf(marker);
    if (at === -1) continue;
    // The title block's HTML is the page header, wherever its marker landed (LaTeXML
    // puts a marker before \maketitle in the title page's own wrapper, not a paragraph).
    if (block.kind === "TitleBlock") {
      title = block;
      continue;
    }
    let cut = -1;
    for (const start of paragraphs) {
      if (start > at) break;
      cut = start;
    }
    if (cut === -1) continue;
    found.push({ block, cut, end: elementEnd(html, cut, at + marker.length) });
  }
  /** @type {Map<PaperBlock, string>} */
  const slices = new Map();
  if (title) slices.set(title, latexmlTitle(html));
  if (found.length === 0) return slices;
  found.sort((a, b) => a.cut - b.cut);

  const lastEnd = found[found.length - 1].end;
  let stop = html.indexOf("</article>", lastEnd);
  if (stop === -1) stop = html.indexOf("</body>", lastEnd);
  if (stop === -1) stop = html.length;

  found.forEach((entry, i) => {
    const next = i + 1 < found.length ? found[i + 1].cut : stop;
    slices.set(entry.block, html.slice(entry.end, next).trim());
  });
  return slices;
}

/**
 * The end of the div that opens at `start`: the position after its matching
 * close tag, counting nested divs.
 * @param {string} html
 * @param {number} start
 * @param {number} fallback where to end if the div never closes
 */
function elementEnd(html, start, fallback) {
  const tag = /<(\/?)div\b[^>]*>/g;
  tag.lastIndex = start;
  let depth = 0;
  for (let match = tag.exec(html); match !== null; match = tag.exec(html)) {
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return fallback;
}
