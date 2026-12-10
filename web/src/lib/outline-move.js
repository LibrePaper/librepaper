/*
 * Planning moves of outline sections. Everything here is pure: it takes the
 * source text and the headings from extractOutline and returns edits to apply.
 * Offsets are UTF-16 string indices, as in outline.js and CodeMirror.
 *
 * Known limits, accepted as rare: the LaTeX end of the document is found by
 * lines that start with \end{document} and the like, so one that shares a line
 * with body text, or a command-shaped line inside verbatim, is misread. A Typst
 * line starting with `#bibliography(` inside a raw block is read as the
 * bibliography. Keyboard moves in Org do not see hidden COMMENT parents, so a
 * subheading can move into the previous visible parent. Two moves less than a
 * second apart may undo together, since the shared undo manager merges nearby
 * changes.
 */

const MOVABLE_FORMATS = new Set(["markdown", "md", "quarto", "qmd", "typst", "typ", "latex", "tex", "org"]);
const LATEX_FORMATS = new Set(["latex", "tex"]);
const TYPST_FORMATS = new Set(["typst", "typ"]);
const MARKDOWN_FORMATS = new Set(["markdown", "md", "quarto", "qmd"]);

// Lines that close the document body for section moves: a section moved to the
// end goes before these, not after them.
const LATEX_END_COMMANDS = [
  "\\end{document}",
  "\\appendix",
  "\\bibliography{",
  "\\bibliographystyle{",
  "\\printbibliography",
  "\\begin{thebibliography}",
];
const TYPST_END_COMMANDS = ["#bibliography("];

function formatKey(format) {
  return String(format || "").toLowerCase();
}

function validIndex(headings, index) {
  return Array.isArray(headings) && Number.isInteger(index) && index >= 0 && index < headings.length;
}

/** Whether sections of this format can be moved. */
export function canMoveSections(format) {
  return MOVABLE_FORMATS.has(formatKey(format));
}

// The start of the line holding `offset`. Handles \n, \r\n and \r, since the
// line ends at either character.
function lineStartOf(source, offset) {
  let i = offset;
  while (i > 0 && source[i - 1] !== "\n" && source[i - 1] !== "\r") i--;
  return i;
}

// The start of the line after the one holding `offset`.
function nextLineStart(source, offset) {
  let i = offset;
  while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;
  if (source[i] === "\r" && source[i + 1] === "\n") return i + 2;
  return Math.min(i + 1, source.length);
}

// A heading preceded only by spaces or tabs moves with its whole line.
function normalizeStart(source, offset) {
  const start = lineStartOf(source, offset);
  return /^[ \t]*$/u.test(source.slice(start, offset)) ? start : offset;
}

// Whether only spaces and tabs precede the heading on its line. A heading
// inside a blockquote, or after other text, cannot move as a whole line.
function startsItsLine(source, offset) {
  return normalizeStart(source, offset) === lineStartOf(source, offset);
}

// The first line starting at or after `offset` that begins (after spaces and
// tabs) with one of the format's closing commands, or the end of the source.
function endBound(source, format, offset) {
  const key = formatKey(format);
  let commands;
  if (LATEX_FORMATS.has(key)) commands = LATEX_END_COMMANDS;
  else if (TYPST_FORMATS.has(key)) commands = TYPST_END_COMMANDS;
  else return source.length;
  for (let p = offset; p < source.length; p++) {
    if (p > 0 && source[p - 1] !== "\n" && source[p - 1] !== "\r") continue;
    let q = p;
    while (source[q] === " " || source[q] === "\t") q++;
    if (commands.some((command) => source.startsWith(command, q))) return p;
  }
  return source.length;
}

// Whether the line starting at `offset` begins (after spaces and tabs) with \appendix.
function startsAppendix(source, offset) {
  let q = offset;
  while (source[q] === " " || source[q] === "\t") q++;
  return source.startsWith("\\appendix", q);
}

// The start of the first \appendix line starting in [start, end), or -1.
function firstAppendixLine(source, start, end) {
  for (let p = start; p < end; p++) {
    if (p > 0 && source[p - 1] !== "\n" && source[p - 1] !== "\r") continue;
    if (startsAppendix(source, p)) return p;
  }
  return -1;
}

// Whether a line starting in [start, end) is an \appendix line.
function appendixBetween(source, start, end) {
  return firstAppendixLine(source, start, end) >= 0;
}

// Org headings that extractOutline hides (such as COMMENT headlines) still end
// a section when they are at the same or a higher level. Returns the start of
// the first such line in (the heading's line, `to`), or `to`.
function hiddenOrgHeadingBound(source, heading, to) {
  for (let p = nextLineStart(source, heading.from); p < to; p = nextLineStart(source, p)) {
    const stars = /(\*+)[ \t]/y;
    stars.lastIndex = p;
    const match = stars.exec(source);
    if (match && match[1].length <= heading.level) return p;
  }
  return to;
}

/** The range a section occupies: { from, to }, or null for a bad index. */
export function sectionRange(source, format, headings, index) {
  if (!validIndex(headings, index)) return null;
  const heading = headings[index];
  const from = normalizeStart(source, heading.from);
  let to = endBound(source, format, heading.from);
  for (let k = index + 1; k < headings.length; k++) {
    if (headings[k].level <= heading.level) {
      // A heading inside a blockquote does not start its line; cut at the line start.
      to = Math.min(to, lineStartOf(source, headings[k].from));
      break;
    }
  }
  if (formatKey(format) === "org") to = hiddenOrgHeadingBound(source, heading, to);
  return { from, to };
}

/**
 * For keyboard moves: the target index for moving section `index` up or down
 * past its sibling, or null. Targets follow planSectionMove: target j means
 * "insert before heading j", and headings.length means the end bound.
 */
export function siblingTarget(headings, index, direction) {
  if (!validIndex(headings, index)) return null;
  const level = headings[index].level;
  if (direction === "up") {
    for (let j = index - 1; j >= 0; j--) {
      if (headings[j].level <= level) return headings[j].level === level ? j : null;
    }
    return null;
  }
  if (direction === "down") {
    let k = index + 1;
    while (k < headings.length && headings[k].level > level) k++;
    if (k >= headings.length || headings[k].level < level) return null;
    for (let m = k + 1; m < headings.length; m++) {
      if (headings[m].level <= level) return m;
    }
    return headings.length;
  }
  return null;
}

/**
 * Plan moving section `index` so it starts before heading `target`
 * (or at the end bound when target === headings.length).
 * Returns { edits, from } or null when the move is invalid or a no-op.
 * `edits` refer to the original source and are sorted by `from`. `from` is the
 * offset of the moved heading itself in the resulting text (its `#` or `*`),
 * which for an indented heading is past the start of its line.
 */
export function planSectionMove(source, format, headings, index, target) {
  if (!canMoveSections(format) || typeof source !== "string") return null;
  if (!validIndex(headings, index)) return null;
  if (!Number.isInteger(target) || target < 0 || target > headings.length) return null;
  if (!startsItsLine(source, headings[index].from)) return null;
  if (target < headings.length && !startsItsLine(source, headings[target].from)) return null;
  const range = sectionRange(source, format, headings, index);
  if (!range) return null;
  const { from, to } = range;
  const latex = LATEX_FORMATS.has(formatKey(format));
  let at;
  if (target < headings.length) {
    at = normalizeStart(source, headings[target].from);
  } else {
    // The end of the main body, unless the section is already in the appendix.
    const bound = endBound(source, format, headings[index].from);
    const keepBound = latex && startsAppendix(source, bound);
    at = keepBound ? bound : endBound(source, format, headings[headings.length - 1].from);
  }
  // LaTeX: a move down onto the first appendix section lands before \appendix,
  // the end of the main body, unless a heading sits between them.
  if (latex && at > to) {
    const appendix = firstAppendixLine(source, to, at);
    if (appendix >= 0 && !headings.some((h) => h.from > appendix && h.from < at)) at = appendix;
  }
  // Dropping on itself, inside its own subsections, or right where it is.
  if (at >= from && at <= to) return null;
  // A LaTeX section stays on its side of \appendix.
  if (latex && (at > to ? appendixBetween(source, to, at) : appendixBetween(source, at, from))) return null;

  // In Markdown a paragraph line right above an underlined (setext) heading
  // becomes part of that heading, and a heading straight after a paragraph
  // reads poorly, so a moved section has a blank line on both sides.
  const markdown = MARKDOWN_FORMATS.has(formatKey(format));
  const eol = /\r\n/u.test(source) ? "\r\n" : /\r(?!\n)/u.test(source) ? "\r" : "\n";
  const blankEnd = /(?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|\n|\r)$/u;
  let text = source.slice(from, to);
  if (!/[\r\n]$/u.test(text)) text += eol;
  if (markdown && !blankEnd.test(text)) text += eol;
  // Appending after a last line with no newline needs a line break first.
  let lead = at === source.length && source.length > 0 && !/[\r\n]$/u.test(source) ? eol : "";
  if (markdown && at > 0 && !blankEnd.test(source.slice(Math.max(0, at - 256), at) + lead)) lead += eol;
  text = lead + text;
  const prefix = lead.length;

  // Removing a section between two blocks in Markdown can merge them, as a
  // paragraph above an underlined heading does, so keep a blank line there.
  const removalInsert =
    markdown &&
    from > 0 &&
    !blankEnd.test(source.slice(Math.max(0, from - 256), from)) &&
    to < source.length &&
    /\S/u.test(source.slice(to))
      ? eol
      : "";

  const edits = [
    { from, to, insert: removalInsert },
    { from: at, to: at, insert: text },
  ];
  edits.sort((a, b) => a.from - b.from);
  const movedLineStart = (at < from ? at : at - (to - from) + removalInsert.length) + prefix;
  return { edits, from: movedLineStart + (headings[index].from - from) };
}
