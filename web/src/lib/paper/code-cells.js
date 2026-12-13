// The code cells of a Quarto or Markdown source, for visual mode. A chunk that
// the renderer draws as nothing (echo: false, include: false) would fall
// through to its raw fence, and a chunk with echo on is drawn as a plain code
// block. Either way the reader sees source with `#|` option lines. So every
// executable chunk is drawn here as a card: a caption bar (language, label, and
// a note when the code is not in the document) over the code, without options.
// A card is collapsed to its caption bar and a line count when its code is not
// in the document or `code-fold` hides it; the code itself is one click away
// in the source. The saved output of a chunk, which the module folds into the
// chunk's blocks, is kept under its card: a collapsed card keeps it too.

import { parseQuarto, scalar } from "../engines/quarto.js";
import { m } from "../paraglide/messages.js";

/** @typedef {{ from: number, to: number, kind: string, render: boolean, html?: string }} PaperBlock */

// The start offset of every line, counting "\n" breaks as parseQuarto does.
function lineOffsets(text) {
  const offsets = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") offsets.push(i + 1);
  return offsets;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// The execute defaults of the front matter, as expandedCells reads them.
function defaultsOf(parsed) {
  const meta = parsed.metadata?.execute;
  return meta && typeof meta === "object" ? meta : {};
}

// The chunk's range on whole lines: from its fence line to the end of its closing fence line.
function rangeOf(text, offsets, cell) {
  const from = offsets[cell.startLine];
  const lineStart = offsets[cell.endLine];
  if (from === undefined || lineStart === undefined) return null;
  let to = text.indexOf("\n", lineStart);
  if (to < 0) to = text.length;
  else if (text[to - 1] === "\r") to -= 1;
  return { from, to };
}

// The language as the opening fence writes it, so `{R}` shows as `R`.
function languageOf(text, from, fallback) {
  const end = text.indexOf("\n", from);
  const opener = text.slice(from, end < 0 ? text.length : end);
  const match = /^\s*(?:`{3,}|~{3,})\s*\{\s*([A-Za-z][A-Za-z0-9_-]*)/.exec(opener);
  return match ? match[1] : fallback;
}

// Why the code is not in the document, by the same precedence the document uses.
function noteOf(options) {
  if (options.include === false) return m.codecells_not_in_output();
  if (options.echo === false) return m.codecells_code_hidden();
  if (options.eval === false) return m.codecells_not_run();
  return null;
}

// `format: html: code-fold:` read from the front matter's own lines. The front
// matter reader keeps two levels, so it stores every format's code-fold in one
// slot; reading the lines keeps the html branch apart from revealjs and the rest.
function htmlCodeFoldOf(raw) {
  const lines = String(raw || "").split(/\r?\n/);
  let inFormat = false;
  let htmlIndent = -1;
  for (const line of lines) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    const match = /^\s*([^:#]+):\s*(.*)$/.exec(line);
    if (indent === 0) {
      inFormat = Boolean(match && match[1].trim() === "format" && !match[2].trim());
      htmlIndent = -1;
      continue;
    }
    if (!inFormat || !match) continue;
    if (htmlIndent >= 0 && indent <= htmlIndent) htmlIndent = -1;
    if (htmlIndent < 0) {
      if (match[1].trim() === "html" && !match[2].trim()) htmlIndent = indent;
      continue;
    }
    if (match[1].trim() === "code-fold") {
      // An inline comment is not part of the value; the engine's scalar reader handles quotes and TRUE.
      return scalar(match[2].replace(/\s+#.*$/, ""));
    }
  }
  return undefined;
}

// The code-fold in force for a chunk: its own option, else the front matter's
// top-level key, else format.html's. A chunk's value overrides the document's.
function codeFoldOf(metadata, options, raw) {
  if (options["code-fold"] !== undefined) return options["code-fold"];
  if (metadata?.["code-fold"] !== undefined) return metadata["code-fold"];
  return htmlCodeFoldOf(raw);
}

// A card is collapsed when its code is not in the document, or code-fold is true.
// eval: false alone leaves the code shown, so the card stays open.
function collapsedOf(options, codeFold) {
  if (options.include === false || options.echo === false) return true;
  return codeFold === true || codeFold === "true";
}

// The number of lines in the code. The parser joins the body without a final
// separator, so a trailing newline is a blank last line; empty code has none.
function lineCountOf(code) {
  return code ? code.split(/\r?\n/).length : 0;
}

// The fence for the code: longer than any backtick run in it, so the code cannot close it.
function fenceFor(code) {
  const longest = Math.max(0, ...(code.match(/`+/g) || []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

// The card for one chunk: its caption bar, then the code drawn through the renderer.
// A collapsed card is the caption bar alone, with the line count in place of the code.
function cardHtml(cell, language, defaults, metadata, raw, renderer) {
  const options = { ...defaults, ...cell.options };
  const note = noteOf(options);
  const quiet = note !== null ? " lp-paper-cell-quiet" : "";
  const collapsed = collapsedOf(options, codeFoldOf(metadata, options, raw));
  const folded = collapsed ? " lp-paper-cell-collapsed" : "";
  let caption = `<span class="lp-paper-cell-lang">${escapeHtml(language)}</span>`;
  if (cell.label) caption += `<span class="lp-paper-cell-label">${escapeHtml(cell.label)}</span>`;
  if (note !== null) caption += `<span class="lp-paper-cell-note">${escapeHtml(note)}</span>`;
  const code = String(cell.code ?? "");
  if (collapsed) {
    const lines = m.codecells_lines({ count: lineCountOf(code) });
    caption += `<span class="lp-paper-cell-lines">${escapeHtml(lines)}</span>`;
    return `<div class="code-filename lp-paper-cell-head${quiet}${folded}">${caption}</div>`;
  }
  const body = code
    ? renderer.render(`${fenceFor(code)}${language}\n${code}\n${fenceFor(code)}\n`)
    : "<pre><code></code></pre>";
  return `<div class="code-filename lp-paper-cell-head${quiet}">${caption}</div>${body}`;
}

// The output a chunk's blocks carry: the module puts each cell's output in a
// `cell-outputs` container, always as the last thing of the cell. The HTML from
// that container's start to the end of the joined blocks, or "" when there is none.
const OUTPUTS_START = /<div\b[^>]*\bclass="cell-outputs\b/;
function outputsOf(insideHtml) {
  const match = OUTPUTS_START.exec(insideHtml);
  return match ? insideHtml.slice(match.index) : "";
}

/**
 * The blocks of a Quarto or Markdown source with every executable chunk drawn
 * as a code card. A chunk's blocks are replaced by one CodeCell block whose
 * HTML is the card followed by the chunk's saved output, if the module folded
 * one into those blocks; a chunk that a block straddles is left as it was, and
 * so is a chunk that fails.
 * @param {string} text
 * @param {PaperBlock[] | null} blocks the blocks the module renders, or null
 * @param {{ render: (markdown: string) => string }} renderer
 * @param {string} path the main file's project path
 * @returns {PaperBlock[] | null}
 */
export function withCodeCells(text, blocks, renderer, path) {
  if (!blocks) return null;
  let parsed;
  try {
    parsed = parseQuarto(text, { path });
  } catch {
    return blocks;
  }
  const offsets = lineOffsets(text);
  const defaults = defaultsOf(parsed);
  const replaced = new Set();
  const cards = [];
  for (const cell of parsed.cells) {
    try {
      if (!cell.language) continue;
      const range = rangeOf(text, offsets, cell);
      if (!range) continue;
      const touching = blocks.filter((block) => block.from <= range.to && block.to >= range.from);
      const inside = touching.filter((block) => block.from >= range.from && block.to <= range.to);
      // A block that runs past the chunk's edge belongs to the chunk's neighbour; this chunk is left alone.
      if (inside.length !== touching.length) continue;
      const language = languageOf(text, range.from, cell.language);
      const card = cardHtml(cell, language, defaults, parsed.metadata, parsed.frontMatter?.raw, renderer);
      const html = card + outputsOf(inside.map((block) => block.html ?? "").join(""));
      for (const block of inside) replaced.add(block);
      cards.push({ kind: "CodeCell", from: range.from, to: range.to, render: true, html });
    } catch {
      // One bad chunk leaves that chunk as it was.
    }
  }
  if (!cards.length) return blocks;
  return [...blocks.filter((block) => !replaced.has(block)), ...cards].sort((a, b) => a.from - b.from);
}
