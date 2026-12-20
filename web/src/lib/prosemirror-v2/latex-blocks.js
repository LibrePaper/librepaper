import { projectComments } from "../prosemirror-shared/comments.js";

// Opaque LaTeX blocks that the engine may draw, and the LaTeX that draws one.
// Pure: no DOM, no engine. Every failure answers false or null, never a throw.

// Longer documents are not scanned, so a pathological file cannot stall the editor.
const MAX_DOCUMENT = 2_000_000;
const FALLBACK_PREAMBLE = "\\documentclass{article}\n";
const BEGIN_DOCUMENT = "\\begin{document}";

const ALLOWED = new Set([
  "table", "table*", "longtable", "sidewaystable", "tabular", "tabularx",
  "itemize", "enumerate", "description", "algorithm", "tikzpicture",
]);
// LaTeXML loses image paths, and tcolorbox boxes are not drawn faithfully.
const UNSUPPORTED = /\\includegraphics(?![A-Za-z])|\\(?:begin|end)\{(?:tcolorbox|tcb[A-Za-z]*)\}|\\tcolorbox(?![A-Za-z])|\\tcb[A-Za-z]*/;

// Definitions copied from the body into a fragment, with their argument counts.
const DEFINERS = new Set([
  "newcommand", "renewcommand", "providecommand", "DeclareMathOperator",
  "newtheorem", "newenvironment", "setlength", "definecolor",
]);
const MAX_GROUPS = { newcommand: 4, renewcommand: 4, providecommand: 4, newenvironment: 5, newtheorem: 4, definecolor: 3 };
const MIN_GROUPS = { definecolor: 3 };

/**
 * The text of a block with comments removed, or null when it cannot be read.
 * @param {string} source
 * @returns {string | null}
 */
function codeOf(source) {
  return projectComments(source, "latex").text;
}

/**
 * Whether the text is exactly one allow-listed environment: it opens with
 * \begin{NAME}, that \begin closes only at the very end with \end{NAME}, and no
 * other top-level environment follows it.
 * @param {string} code trimmed, comment-free text
 */
function singleEnvironment(code) {
  const open = /^\\begin\{([^{}]+)\}/.exec(code);
  if (open === null || !ALLOWED.has(open[1])) return false;
  const token = /\\(begin|end)\{([^{}]*)\}/g;
  let depth = 0;
  for (let match = token.exec(code); match !== null; match = token.exec(code)) {
    if (match[1] === "begin") {
      depth++;
      continue;
    }
    depth--;
    if (depth === 0) return match.index + match[0].length === code.length && match[2] === open[1];
    if (depth < 0) return false;
  }
  return false;
}

/**
 * Whether an opaque LaTeX block should be drawn by LaTeXML.
 * @param {{ source: string, format: string, inline: boolean, presentation?: string | null }} object
 * @returns {boolean}
 */
export function latexRenderable(object) {
  try {
    if (!object || object.format !== "latex" || object.inline) return false;
    if (object.presentation) return false;
    if (typeof object.source !== "string") return false;
    const code = codeOf(object.source)?.trim() ?? "";
    if (code === "" || code.length > MAX_DOCUMENT) return false;
    if (UNSUPPORTED.test(code)) return false;
    return singleEnvironment(code);
  } catch {
    return false;
  }
}

/**
 * The offset of the first \begin{document} that is not inside a comment, or -1.
 * @param {string} source
 */
function beginDocumentAt(source) {
  for (let at = source.indexOf(BEGIN_DOCUMENT); at >= 0; at = source.indexOf(BEGIN_DOCUMENT, at + 1)) {
    const lineStart = source.lastIndexOf("\n", at - 1) + 1;
    const line = source.slice(lineStart, at);
    let commented = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "\\") i++;
      else if (line[i] === "%") { commented = true; break; }
    }
    if (!commented) return at;
  }
  return -1;
}

/**
 * Index just past the balanced group opening at `i`, or -1.
 * @param {string} text
 * @param {number} i
 */
function skipGroup(text, i) {
  const open = text[i];
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Top-level definitions in comment-free body text, as their source text. Only
 * brace depth 0 counts, so a definition inside a group or an environment's
 * argument is not copied.
 * @param {string} text
 * @returns {string[]}
 */
function definitionsIn(text) {
  const found = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") { depth++; continue; }
    if (c === "}") { depth = Math.max(0, depth - 1); continue; }
    if (c !== "\\") continue;
    const name = /^[A-Za-z]+/.exec(text.slice(i + 1, i + 40))?.[0];
    if (!name) { i++; continue; }
    if (depth !== 0 || (name !== "def" && !DEFINERS.has(name))) { i += name.length; continue; }
    let j = i + 1 + name.length;
    if (text[j] === "*") j++;
    if (name === "def") {
      // \def\name<parameter text>{body}
      const open = text.indexOf("{", j);
      if (open < 0) break;
      const end = skipGroup(text, open);
      if (end < 0) break;
      found.push(text.slice(i, end));
      i = end - 1;
      continue;
    }
    // The name (braced or a control sequence), then the argument groups in order.
    const max = MAX_GROUPS[name] ?? 2;
    const min = MIN_GROUPS[name] ?? 2;
    let end = j, groups = 0, ok = true;
    while (groups < max) {
      let k = end;
      while (/\s/.test(text[k] ?? "")) k++;
      let next = -1;
      if (text[k] === "{" || text[k] === "[") next = skipGroup(text, k);
      else if (groups === 0 && text[k] === "\\") next = k + 1 + (/^[A-Za-z]+/.exec(text.slice(k + 1, k + 60))?.[0].length || 1);
      else break;
      if (next < 0) { ok = false; break; }
      end = next;
      groups++;
    }
    if (ok && groups >= min) found.push(text.slice(i, end));
    i = Math.max(i, end - 1);
  }
  return found;
}

/**
 * The \setcounter lines that make the captions and sections before a block
 * number as they do in the whole document. A heuristic count over comment-free
 * text: captions in complete table, figure and algorithm floats, and
 * non-starred \section and \subsection (a section resets the subsection).
 * @param {string} text comment-free text before the block
 * @returns {string}
 */
function counterPrelude(text) {
  const counts = { section: 0, subsection: 0, figure: 0, table: 0, algorithm: 0 };
  const events = /\\(section|subsection)(?:\[[^\]]*\])?\s*\{|\\begin\{(table\*?|longtable|sidewaystable|figure\*?|algorithm)\}/g;
  for (let match = events.exec(text); match !== null; match = events.exec(text)) {
    if (match[1] === "section") {
      counts.section++;
      counts.subsection = 0;
    } else if (match[1] === "subsection") {
      counts.subsection++;
    } else {
      const name = match[2];
      const close = `\\end{${name}}`;
      const end = text.indexOf(close, events.lastIndex);
      if (end < 0) break;
      const content = text.slice(events.lastIndex, end);
      events.lastIndex = end + close.length;
      const counter = name.startsWith("figure") ? "figure" : name === "algorithm" ? "algorithm" : "table";
      counts[counter] += (content.match(/\\caption(?![A-Za-z])/g) ?? []).length;
    }
  }
  const lines = [];
  for (const name of ["section", "subsection", "figure", "table", "algorithm"]) {
    if (counts[name] > 0) lines.push(`\\setcounter{${name}}{${counts[name]}}`);
  }
  return lines.join("\n");
}

/**
 * FNV-1a over UTF-16 code units, as hex, the same hash as hashText in
 * web/src/lib/paper/typst-renderer.js.
 * @param {string} text
 */
function hashText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

/**
 * The LaTeX document that draws one block. The preamble is the document's text
 * before \begin{document}, verbatim; body definitions before the block come
 * right after \begin{document}, then the counter prelude, then the block. A
 * document with no \begin{document} is taken as a body under a standard article
 * preamble.
 * @param {string} documentSource the whole document
 * @param {string} blockSource the block's source text
 * @param {{ blockFrom?: number }} [options] offset of the block in documentSource, or -1 to search for it
 * @returns {{ source: string, preamble: string, key: string } | null}
 */
export function latexFragment(documentSource, blockSource, { blockFrom = -1 } = {}) {
  try {
    if (typeof documentSource !== "string" || typeof blockSource !== "string") return null;
    if (documentSource.length > MAX_DOCUMENT || blockSource.trim() === "") return null;
    const begin = beginDocumentAt(documentSource);
    const bodyStart = begin < 0 ? 0 : begin + BEGIN_DOCUMENT.length;
    const preamble = begin < 0 ? FALLBACK_PREAMBLE : documentSource.slice(0, begin) || FALLBACK_PREAMBLE;

    const at = blockFrom >= 0 && documentSource.startsWith(blockSource, blockFrom)
      ? blockFrom
      : documentSource.indexOf(blockSource);
    if (at < bodyStart) return null;

    const before = codeOf(documentSource.slice(bodyStart, at)) ?? "";
    const definitions = definitionsIn(before).join("\n");
    const prelude = [definitions, counterPrelude(before)].filter((part) => part !== "").join("\n");
    const head = preamble.endsWith("\n") ? preamble : `${preamble}\n`;
    const source = `${head}${BEGIN_DOCUMENT}\n${prelude === "" ? "" : `${prelude}\n`}${blockSource.trim()}\n\\end{document}\n`;
    return { source, preamble, key: hashText(source) };
  } catch {
    return null;
  }
}
