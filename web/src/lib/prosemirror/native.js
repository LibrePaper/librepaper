import { typstLinks } from "./inline-scanner.js";
import { markdownEntityAt } from "./markdown-inline-source.js";

const clean = n => {
  if (Array.isArray(n)) return n.map(clean);
  if (!n || typeof n !== "object") return n;
  const out = { type: n.type };
  if (n.type === "text") { out.text = n.text; if (n.marks?.length) out.marks = n.marks.map(m => ({ type: m.type })); return out; }
  const attrs = { ...(n.attrs || {}) };
  for (const key of ["raw", "original", "format", "source", "originalValue", "leading", "trailing"]) delete attrs[key];
  for (const [key, value] of Object.entries(attrs)) if (value == null || value === "") delete attrs[key];
  for (const [key, value] of Object.entries(attrs)) if (key === "level" && value === 1 || key === "environment" && value === "figure") delete attrs[key];
  if (Object.keys(attrs).length) out.attrs = Object.fromEntries(Object.entries(attrs).sort(([a], [b]) => a.localeCompare(b)));
  // Styling an atom is an edit too. Sorted, because a schema reorders parsed marks.
  if (n.marks?.length) out.marks = n.marks.map(m => m.type).sort();
  if (n.content?.length) out.content = n.content.map(clean);
  return out;
};
export const fingerprint = n => JSON.stringify(clean(n));
/** After a hidden space is shown, make a node's fingerprints describe its content again, as the parser does. */
export function refreshOriginal({ attrs, ...node }) {
  if (!attrs?.original) return;
  // A frame compares its body apart from its title, and `original` covers that attribute.
  if (attrs.bodyOriginal) attrs.bodyOriginal = fingerprint({ type: "doc", content: (node.content || []).slice(attrs.frameTitle ? 1 : 0) });
  attrs.original = fingerprint({ ...node, attrs });
}
/**
 * Visit parsed children with their committed counterparts. An emptied paragraph
 * exists only in the view, so pair from both ends while the types match.
 */
export function pairCommittedChildren(node, live, visit) {
  const parsed = node.content || [], size = Math.min(parsed.length, live.childCount);
  const pair = (child, shown) => child.type === shown.type.name && (visit(child, shown), true);
  let start = 0, end = 0;
  while (start < size && pair(parsed[start], live.child(start))) start++;
  while (end < size - start && pair(parsed.at(-1 - end), live.child(live.childCount - 1 - end))) end++;
}
// Native blocks retain their separators. PM-created blocks have none.
export function joinBlocks(renderBlock, nodes, fmt, newline = "\n") {
  let result = "";
  for (let i = 0; i < nodes.length; i++) {
    const part = renderBlock(nodes[i], fmt);
    if (i) {
      const prev = nodes[i - 1];
      // A wrapped Markdown list may follow prose without a blank line.
      // Keep its original boundary. New paragraphs need a blank line.
      const listStart = (fmt === "markdown" || fmt === "quarto") &&
        prev.attrs?.raw && /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(nodes[i].attrs?.raw ?? "");
      const footnoteDefinition = node => {
        if (!node.attrs?.raw || !node.attrs?.original) return false;
        const prefix = node.attrs.leading || node.attrs.raw;
        return /^[ \t]*\[\^[^\]\r\n]+\]:[ \t]*/.test(prefix);
      };
      const adjacentFootnotes = (fmt === "markdown" || fmt === "quarto") &&
        footnoteDefinition(prev) && footnoteDefinition(nodes[i]);
      const latexMetadataParagraph = node => node.type === "paragraph" &&
        /^\s*\\(?:title|author|date|keywords|address|affiliation|affil|institute|curraddr|email|ead|cortext|authornote|phone|homepage|IEEEauthorblockN|IEEEauthorblockA|cvitemwithcomment|cvlistitem)\b/.test(node.attrs.leading || "");
      const adjacentLatexMetadata = fmt === "latex" && prev.attrs?.raw != null && nodes[i].attrs?.raw != null &&
        (latexMetadataParagraph(prev) || latexMetadataParagraph(nodes[i]));
      const inlineMathBoundary = fmt === "typst" &&
        ((prev.type === "math_display" && prev.attrs?.inlineJoinAfter) ||
         (nodes[i].type === "math_display" && nodes[i].attrs?.inlineJoinBefore));
      // A scope opened on the same line as preceding prose has no newline between them.
      const sameLineScope = fmt === "typst" && nodes[i].type === "container" && nodes[i].attrs?.environment === "scope" &&
        /^#\[/.test(nodes[i].attrs.raw ?? "") && typeof prev.attrs?.raw === "string" && !/\n[ \t]*$/.test(prev.attrs.raw);
      const need = inlineMathBoundary || sameLineScope ? 0 : adjacentFootnotes || adjacentLatexMetadata ? 1 : !listStart && prev.type === "paragraph" && nodes[i].type === "paragraph" ? 2 : 1;
      const boundary = (result.match(/\s*$/)?.[0] || "") + (part.match(/^\s*/)?.[0] || "");
      result += newline.repeat(Math.max(0, need - (boundary.match(/\n/g)?.length || 0)));
    }
    result += part;
  }
  return result;
}

// Apply only validated, base-coordinate splices. The expected slices are
// checked before any write so a stale plan cannot partially update source.
export function applySourceChanges(source, changes) {
  const ordered = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let previousEnd = 0;
  for (const change of ordered) {
    if (!Number.isInteger(change.from) || !Number.isInteger(change.to) ||
        change.from < previousEnd || change.to < change.from || change.to > source.length ||
        typeof change.insert !== "string" || typeof change.expected !== "string" ||
        source.slice(change.from, change.to) !== change.expected) return null;
    previousEnd = change.to;
  }
  let result = source;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const { from, to, insert } = ordered[i];
    result = result.slice(0, from) + insert + result.slice(to);
  }
  return result;
}

// Join validated splices that start at the same offset, in the order
// applySourceChanges uses. Only an insertion can precede another splice at its
// offset. Splices that merely touch end to start stay separate.
export function joinChangesAtSameStart(changes) {
  const joined = [];
  for (const change of [...changes].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = joined.at(-1);
    if (last && last.from === change.from && last.to === change.from) {
      joined[joined.length - 1] = { ...change, insert: last.insert + change.insert };
    } else joined.push(change);
  }
  return joined;
}

/**
 * Escape text for its place in native source. With `before`, the source in front of typed or pasted text,
 * Typst markers inside a bare link stay bare, because a backslash would end the link.
 */
export function escapeNativeText(value, format, before = null) {
  const escapes = format === "latex"
    ? { "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "%": "\\%", "#": "\\#", "&": "\\&", "_": "\\_", "$": "\\$", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" }
    : format === "typst"
      ? { "\\": "\\\\", "{": "\\{", "}": "\\}", "#": "\\#", "*": "\\*", "_": "\\_", "$": "\\$", "[": "\\[", "]": "\\]", "@": "\\@" }
      : { "\\": "\\\\", "`": "\\`", "*": "\\*", "_": "\\_", "{": "\\{", "}": "\\}", "[": "\\[", "]": "\\]", "<": "\\<", ">": "\\>", "#": "\\#", "|": "\\|" };
  if (format !== "typst" || before == null) return [...value].map(char => escapes[char] ?? char).join("");
  const line = before.slice(before.lastIndexOf("\n") + 1), links = typstLinks(line + value.replace(/[\\{}[\]]/g, " "));
  return value.replace(/[\\{}#*_$[\]@]/g, (char, at) => links.some(link => link.from < line.length + at && line.length + at < link.to) ? char : `\\${char}`);
}

/**
 * Escape a marker that would turn already escaped paragraph text into a list, a heading or another block.
 * Dashes before a word stay: `-- text` is an en dash. A Markdown line of three or more is a rule.
 * Spaces before a marker do not disarm it, but four of them start a Markdown code block.
 */
export function escapeParagraphStart(value, format) {
  if (format === "markdown" || format === "quarto") return value
    .replace(/^( {0,3})(?=[-+*:~](?:\s|$)|#{1,6}(?:\s|$)|>|:::|~~~|([-*_])(?:[ \t]*\2){2,}[ \t]*(?:\r?\n|$))/, "$1\\")
    .replace(/^( {0,3}\(?\d+)([.)])(?=\s|$)/, "$1\\$2");
  if (format === "typst") return value
    .replace(/^([ \t]*)(?=[-+/](?:\s|$)|\/\/|=+(?:\s|$))/, "$1\\")
    .replace(/^([ \t]*\d+)\.(?=\s|$)/, "$1\\.");
  return value;
}

/** The escape that prose at `at` needs to start a paragraph: replace source up to `to` with `insert`. */
export function paragraphStartEscape(source, at, format) {
  const line = /^.*/.exec(source.slice(at))[0];
  const escaped = escapeParagraphStart(line, format);
  if (escaped === line) return { to: at, insert: "" };
  let shared = 0;
  while (escaped[shared] === line[shared]) shared++;
  return { to: at + shared, insert: escaped.slice(0, shared + 1) };
}

/** Restore the escape that a serialized paragraph's text lost. A start that its source spells without one stays as it is. */
export function restoreParagraphStart(paragraph, text, format) {
  const { raw, leading } = paragraph.attrs || {};
  const first = paragraph.content?.[0];
  // Typst keeps its escapes as objects, so prose without source has none to restore.
  if (typeof raw !== "string" && format === "typst" || first?.type !== "text" || first.marks?.length) return text;
  const own = (raw || "").slice((leading || "").length).trimStart();
  // Only punctuation can be escaped; before a letter the backslash belonged to a command.
  if ((format === "markdown" || format === "quarto") && /^[!-/:-@[-`{-~]/.test(text) && own.startsWith(`\\${text.slice(0, 2)}`)) return `\\${text}`;
  const marker = /^\(?\d*\S?[\s\S]?/.exec(text.trimStart())[0];
  return own.startsWith(marker) ? text : escapeParagraphStart(text, format);
}

// Pandoc's all_symbols_escapable extension accepts every ASCII punctuation
// character after a backslash as a literal glyph.
const markdownEscapable = new Set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~");

/** Decode Markdown backslash escapes in prose without normalizing native source. */
export function decodeMarkdownEscapes(value) {
  return value.replace(/\\([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])/g, "$1");
}

/** Decode escaped punctuation and bounded HTML references without a browser DOM. */
export function decodeMarkdownInline(value) {
  if (!value.includes("&")) return decodeMarkdownEscapes(value);
  let result = "";
  for (let at = 0; at < value.length;) {
    if (value[at] === "\\" && at + 1 < value.length) {
      const pair = value.slice(at, at + 2);
      const decoded = decodeMarkdownEscapes(pair);
      if (decoded !== pair) {
        result += decoded;
        at += 2;
        continue;
      }
    }
    const entity = value[at] === "&" ? markdownEntityAt(value, at) : null;
    if (entity) {
      result += entity.value;
      at += entity.raw.length;
    } else result += value[at++];
  }
  return result;
}

/** The first of 32 characters that no text holds. Each can stand for an object whose source is `atoms[n]`. */
export const ATOM_PLACE = 0xfdd0;

/** Map each decoded text boundary to its source offset, or return null if it does not match. */
export function markdownTextSourceOffsets(source, value, from = 0, escapedSpaces = false, decodeEntities = false, atoms = []) {
  const offsets = [0];
  let cursor = from;
  for (const character of value) {
    const entity = decodeEntities && source[cursor] === "&" ? markdownEntityAt(source, cursor) : null;
    const atom = atoms[character.charCodeAt(0) - ATOM_PLACE];
    if (atom && source.startsWith(atom, cursor)) cursor += atom.length;
    else if (entity?.value === character) cursor += entity.raw.length;
    else if (character === " " && escapedSpaces && source[cursor] === "\\" && source[cursor + 1] === " ") cursor += 2;
    else if (character.length === 1 && markdownEscapable.has(character) &&
      source[cursor] === "\\" && source[cursor + 1] === character) cursor += 2;
    else if (source.startsWith(character, cursor)) cursor += character.length;
    else return null;
    // For a surrogate pair, the interior UTF-16 boundary is intentionally
    // unmappable; grapheme boundary validation rejects it in the position map.
    for (let part = 1; part <= character.length; part++) offsets.push(part === character.length ? cursor - from : null);
  }
  return { end: cursor, offsets };
}

export function nativeNewline(source) {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

// Only spaces, tabs and line endings are blank between blocks. Other characters
// that trim() removes, such as a no-break space, are text of a paragraph.
const separates = character => character === " " || character === "\t" || character === "\r" || character === "\n";
export function blankStart(value) {
  let at = 0;
  while (at < value.length && separates(value[at])) at++;
  return value.slice(0, at);
}
export function blankEnd(value) {
  let at = value.length;
  while (at && separates(value[at - 1])) at--;
  return value.slice(at);
}
export const isBlankText = value => blankStart(value).length === value.length;

export function minimalChange(before, after, offset = 0) {
  let prefix = 0;
  const limit = Math.min(before.length, after.length);
  while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  // Do not create a source splice inside a surrogate pair.
  if (prefix > 0 && prefix < before.length && /[\uDC00-\uDFFF]/.test(before[prefix])) prefix--;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix &&
         before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) suffix++;
  if (suffix > 0 && suffix < before.length && /[\uDC00-\uDFFF]/.test(before[before.length - suffix])) suffix--;
  const from = offset + prefix;
  const to = offset + before.length - suffix;
  return { from, to, expected: before.slice(prefix, before.length - suffix), insert: after.slice(prefix, after.length - suffix) };
}

export const replaceSourceRange = (source, from, to, replacement) => source.slice(0, from) + replacement + source.slice(to);

/** Rewrite fixed native ranges from right to left, retaining source on rejection. */
export function rewriteSourceRanges(source, ranges, render = null, validate = null) {
  let result = source;
  for (let index = ranges.length - 1; index >= 0; index--) {
    const range = ranges[index];
    if (validate && !validate(range, index, result)) return source;
    const from = Array.isArray(range) ? range[0] : range.from;
    const to = Array.isArray(range) ? range[1] : range.to;
    const replacement = render ? render(index, result) : range.insert;
    if (replacement == null) return source;
    result = replaceSourceRange(result, from, to, replacement);
  }
  return result;
}
