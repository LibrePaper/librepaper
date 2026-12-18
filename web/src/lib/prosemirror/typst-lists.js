import { balancedGroupEnd, coverTypstLinks } from "../prosemirror-shared/inline-scanner.js";
import { blankEnd } from "../prosemirror-shared/native.js";
import { parseTypstCaptionFigure } from "./typst-figure.js";

const node = (type, attrs = {}, content) => ({ type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(content ? { content } : {}) });

function squareGroups(source, from, to) {
  const groups = [];
  for (let at = from; at < to;) {
    while (/[\s,]/.test(source[at] || "")) at++;
    if (at >= to) break;
    const tight = /^tight\s*:\s*(?:true|false)\s*,/.exec(source.slice(at, to));
    if (tight && groups.length === 0) { at += tight[0].length; continue; }
    let start = at;
    if (source.startsWith("list.item", at)) {
      at += "list.item".length;
      while (/\s/.test(source[at] || "")) at++;
    }
    if (source[at] !== "[") return null;
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null || end > to) return null;
    groups.push({ from: at + 1, to: end - 1, wrapperFrom: start, wrapperTo: end });
    at = end;
  }
  return groups.length ? groups : null;
}

function termItems(source, from, to) {
  const ranges = [];
  for (let at = from; at < to;) {
    while (/[\s,]/.test(source[at] || "")) at++;
    if (at >= to) break;
    if (!source.startsWith("terms.item", at)) return null;
    at += "terms.item".length;
    while (/\s/.test(source[at] || "")) at++;
    const termStart = at;
    if (source[at] !== "[") return null;
    const termEnd = balancedGroupEnd(source, at, "[", "]");
    if (termEnd == null || termEnd > to) return null;
    ranges.push({ from: termStart + 1, to: termEnd - 1, kind: "term", level: 0 });
    at = termEnd;
    while (/\s/.test(source[at] || "")) at++;
    const definitionStart = at;
    if (source[at] !== "[") return null;
    const definitionEnd = balancedGroupEnd(source, at, "[", "]");
    if (definitionEnd == null || definitionEnd > to) return null;
    ranges.push({ from: definitionStart + 1, to: definitionEnd - 1, kind: "paragraph", level: 0 });
    at = definitionEnd;
  }
  return ranges.length && ranges.length % 2 === 0 ? ranges : null;
}

function enumArguments(source, from, to) {
  const parts = [];
  let start = from, square = 0, paren = 0, brace = 0, quote = false, escaped = false;
  for (let at = from; at < to; at++) {
    const char = source[at];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === '"') { quote = !quote; continue; }
    if (quote) continue;
    if (char === "[") square++;
    else if (char === "]") square--;
    else if (char === "(") paren++;
    else if (char === ")") paren--;
    else if (char === "{") brace++;
    else if (char === "}") brace--;
    else if (char === "," && square === 0 && paren === 0 && brace === 0) {
      parts.push({ from: start, to: at });
      start = at + 1;
    }
    if (square < 0 || paren < 0 || brace < 0) return null;
  }
  if (quote || square || paren || brace) return null;
  if (source.slice(start, to).trim()) parts.push({ from: start, to });
  let startNumber = 1;
  const items = [];
  for (const part of parts) {
    let left = part.from;
    while (/\s/.test(source[left] || "")) left++;
    let right = part.to;
    while (right > left && /\s/.test(source[right - 1])) right--;
    const value = source.slice(left, right);
    if (!value) continue;
    const option = /^start\s*:\s*(\d+)$/.exec(value);
    if (option) {
      startNumber = Number(option[1]);
      if (!Number.isSafeInteger(startNumber) || startNumber < 1) return null;
      continue;
    }
    let cursor = left, number = null;
    const item = /^enum\.item\s*\(\s*(\d+)\s*\)\s*/.exec(value);
    if (item) {
      number = Number(item[1]);
      if (!Number.isSafeInteger(number) || number < 1) return null;
      cursor += item[0].length;
    }
    while (/\s/.test(source[cursor] || "")) cursor++;
    if (source[cursor] !== "[") return null;
    const end = balancedGroupEnd(source, cursor, "[", "]");
    if (end == null || source.slice(end, right).trim()) return null;
    items.push({ from: cursor + 1, to: end - 1, number, marker: "" });
  }
  if (!items.length) return null;
  let next = startNumber;
  for (const item of items) {
    if (item.number != null) next = item.number;
    item.marker = `${next}.`;
    next++;
  }
  return items;
}

function markupItems(source, kind, active = false) {
  const lines = source.match(/[^\n]*(?:\n|$)/g)?.filter(Boolean) || [];
  const rows = [];
  let offset = 0, skipTo = 0;
  const orderedCounts = new Map();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    // Lines of a multi-line figure were consumed by its row.
    if (offset < skipTo) { offset += line.length; continue; }
    const fence = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (active && fence) {
      const closeIndex = lines.findIndex((candidate, candidateIndex) => candidateIndex > index && new RegExp(`^[ \\t]*${fence[1][0]}{${fence[1].length},}[ \\t]*(?:\\r?\\n)?$`).test(candidate));
      if (closeIndex < 0) return null;
      const from = offset + (line.match(/^[ \t]*/)?.[0].length || 0);
      let end = offset;
      for (let cursor = index; cursor <= closeIndex; cursor++) end += lines[cursor].length;
      const closing = lines[closeIndex].replace(/\r?\n$/, "");
      end -= lines[closeIndex].length - closing.length;
      rows.push({ from, to: end, kind: "code" });
      for (let cursor = index; cursor <= closeIndex; cursor++) offset += lines[cursor].length;
      index = closeIndex;
      continue;
    }
    const item = kind === "terms"
      ? /^([ \t]*)\/([ \t]+)([^:\r\n]+):([ \t]*)(.*?)(\r?\n)?$/.exec(line)
      : /^([ \t]*)([-+]\s+|\d+\.\s+)(.*?)(\r?\n)?$/.exec(line);
    if (item) {
      const content = kind === "terms" ? item[1].length + 1 + item[2].length + item[3].length + 1 + item[4].length : item[1].length + item[2].length;
      const termEnd = kind === "terms" ? item[1].length + 1 + item[2].length + item[3].length : content;
      if (kind === "terms") rows.push({ from: offset + item[1].length + 1 + item[2].length, to: offset + termEnd, kind: "term", marker: "", level: Math.floor(item[1].length / 2) });
      if (kind === "terms") rows.push({ from: offset + content, to: offset + line.length - (item[6]?.length || 0), kind: "paragraph", marker: "", level: Math.floor(item[1].length / 2) });
      else {
        const level = Math.floor(item[1].length / 2);
        const explicit = /^(\d+)\./.exec(item[2].trim());
        let marker = "•";
        if (item[2].trim().startsWith("+") || explicit) {
          const number = explicit ? Number(explicit[1]) : (orderedCounts.get(level) || 0) + 1;
          orderedCounts.set(level, number);
          marker = `${number}.`;
        }
        // The marker pattern can take an empty item's line ending with it.
        const end = line.replace(/\r?\n$/, "").length;
        rows.push({ from: offset + Math.min(content, end), to: offset + end, kind: "paragraph", marker, level });
      }
      active = true;
    } else if (/^[ \t]+#figure\s*\(/.test(line)) {
      // An indented figure continues the item above it. Its call may span lines, so one row covers them all.
      if (!active || kind === "terms") return null;
      const start = offset + line.search(/\S/);
      const close = balancedGroupEnd(source, offset + line.indexOf("("), "(", ")");
      if (close == null) return null;
      const lineEnd = source.indexOf("\n", close) < 0 ? source.length : source.indexOf("\n", close);
      const tail = source.slice(close, lineEnd).replace(/\r$/, "");
      if (!/^[ \t]*(?:<[^<>\s]+>)?[ \t]*$/.test(tail)) return null;
      rows.push({ from: start, to: close + tail.trimEnd().length, kind: "figure" });
      skipTo = lineEnd + 1;
    } else if (active && (/^[ \t]+\S/.test(line) || !line.trim())) {
      if (line.trim()) rows.push({ from: offset + line.search(/\S/), to: offset + line.replace(/\r?\n$/, "").length, kind: "paragraph", marker: "", level: Math.max(1, Math.floor((line.length - line.trimStart().length) / 2)) });
    } else if (line.trim()) return null;
    offset += line.length;
  }
  return rows.length ? rows : null;
}

/** Where a markup list ends. Spaces on its last line belong to the row, or to the marker of a row without text. */
export function typstListEnd(source) {
  const end = source.length - blankEnd(source).length;
  return end + /^[ \t]*/.exec(source.slice(end))[0].length;
}

const nestedFigure = /^(?:[ \t]*\r?\n)*[ \t]+#figure\s*\(/;

// The position map finds a caption by this exact spelling.
const listFigure = (raw, parseInline) => /caption:\s*\[/.test(raw) ? parseTypstCaptionFigure(raw, parseInline) : null;

function acceptsRows(chunk, active) {
  const rows = markupItems(chunk.slice(0, typstListEnd(chunk)), "list", active);
  return Boolean(rows?.every(row => row.kind !== "figure" || listFigure(chunk.slice(row.from, row.to), () => [])));
}

// An indented line that starts one of these keeps its own block.
const ownBlock = /^(?:=+\s|\/\s|#(?:set|show|let|import|include|for|while|if|list|enum|terms|stack|align|block|columns|par|quote|heading|assumption|theorem|proof|lemma|proposition|corollary|definition|example|remark|figure|table|grid|page|pad|rect|square|circle)(?![\w-]))/;

/** A line without its links, escapes, raw text and calls, whose characters are no markup. Null when a call or code block goes on after it. */
function markupOf(line) {
  let text = coverTypstLinks(line).replace(/\\.|(`{3,}).*?\1|`[^`]*`/g, " ");
  for (let call; (call = /#(?:[\w.-]+\(|(?:(?:if|for|while|let|context)\b[^{]*)?\{)/.exec(text));) {
    const open = call.index + call[0].length - 1;
    const end = balancedGroupEnd(text, open, text[open], text[open] === "(" ? ")" : "}");
    if (end == null) return null;
    text = `${text.slice(0, call.index)} ${text.slice(end)}`;
  }
  // Display math is a row only when it has the line to itself.
  return text.replace(/\$[^$]*\$/g, math => /^\$\s.*\s\$$/.test(math) ? "$" : " ");
}

/** Whether a line can be a list row by itself: no bracket, call or formula goes on after it. */
function wholeRow(line) {
  const text = markupOf(line);
  return text != null && !ownBlock.test(line) && text.split("[").length === text.split("]").length &&
    (!text.includes("$") || text === "$" && line !== "$");
}

/** The raw text, bold and emphasis that a line opens or closes without the other end. Inside a word, `*` and `_` are text. */
function unpaired(line) {
  const text = markupOf(line) ?? "";
  return [/`/g, /(?<![\p{L}\p{N}])\*|\*(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu]
    .flatMap((mark, kind) => (text.match(mark)?.length ?? 0) % 2 ? [kind] : []);
}

/**
 * The indented prose at the start of a chunk, which continues the item above it. Typst ends the item at the first line
 * without indentation. Prose with markup that goes on over several lines keeps its own block; a sign that no later
 * line pairs, such as a backtick being typed, does not.
 */
function itemProse(chunk) {
  const opened = new Set();
  let end = 0, prose = false, inside = true;
  for (const line of chunk.match(/[^\n]*\n|[^\n]+$/g) || []) {
    const marks = unpaired(line.trim());
    if (marks.some(mark => opened.has(mark))) return "";
    if (line.trim() && !/^[ \t]/.test(line)) inside = false;
    if (!inside) continue;
    if (line.trim()) {
      if (!wholeRow(line.trim())) return "";
      prose = true;
      for (const mark of marks) opened.add(mark);
    }
    end += line.length;
  }
  return prose ? chunk.slice(0, end) : "";
}

/**
 * Rejoin a markup list that was split at an indented figure. Only chunks that the list parser accepts are
 * joined, so every other figure and list keeps its own block.
 */
export function joinTypstListFigures(chunks) {
  const joined = [];
  for (let index = 0; index < chunks.length; index++) {
    let chunk = chunks[index];
    const marker = /^(?:[ \t]*\r?\n)*([-+]|\d+\.)[ \t]/.exec(chunk)?.[1];
    if (marker && nestedFigure.test(chunks[index + 1] || "") && acceptsRows(chunk, false)) {
      const continuation = next => {
        if (nestedFigure.test(next)) return next;
        const item = /^(?:[ \t]*\r?\n)*([ \t]*)([-+]|\d+\.)[ \t]/.exec(next);
        if (item) return item[1] || (item[2] === "-") === (marker === "-") ? next : "";
        return itemProse(next);
      };
      while (index + 1 < chunks.length) {
        const next = chunks[index + 1], own = continuation(next);
        if (!own || !acceptsRows(own, true)) break;
        chunk += own;
        if (own.length < next.length) {
          // The prose after the list keeps its own chunk.
          chunks[index + 1] = next.slice(own.length);
          break;
        }
        index++;
      }
    }
    joined.push(chunk);
  }
  return joined;
}

/** Parse Typst list-like syntax into editable prose with its native delimiters retained. */
export function parseTypstList(source, { parseInline, withOriginal }) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const trimmedEnd = source[leading] === "#" ? source.trimEnd().length : typstListEnd(source);
  const body = source.slice(leading, trimmedEnd);
  let kind, ranges;
  const call = /^#(list|enum|terms)\s*\(/.exec(body);
  if (call) {
    const open = leading + call[0].lastIndexOf("(");
    const close = balancedGroupEnd(source, open, "(", ")");
    if (close !== trimmedEnd) return null;
    kind = call[1];
    ranges = kind === "terms" ? termItems(source, open + 1, close - 1) : kind === "enum"
      ? enumArguments(source, open + 1, close - 1)
      : squareGroups(source, open + 1, close - 1);
    if (!ranges) return null;
    if (kind !== "terms") ranges = ranges.map((range, index) => ({ ...range, marker: kind === "enum" ? range.marker : "•" }));
  } else if (/^#enum\s*\[/.test(body)) {
    kind = "enum";
    const start = leading + body.indexOf("[");
    ranges = squareGroups(source, start, trimmedEnd);
    if (!ranges) return null;
    ranges = ranges.map((range, index) => ({ ...range, marker: `${index + 1}.` }));
  } else {
    kind = /^\s*\//.test(source) ? "terms" : "list";
    ranges = markupItems(source.slice(leading, trimmedEnd), kind)?.map(range => ({ ...range, from: range.from + leading, to: range.to + leading }));
    if (!ranges) return null;
    // Display math ends at its dollar sign.
    const last = ranges.at(-1), math = /^(\$\s+[\s\S]*?\s+\$)[ \t]+$/.exec(source.slice(last.from, last.to));
    if (math && last.kind !== "code") last.to = last.from + math[1].length;
    // Preserve the established ProseMirror list projection for ordinary flat
    // bullet/ordered markup lists.
    const rows = source.slice(leading, trimmedEnd).split(/\r?\n/).filter(line => line.trim());
    if (kind === "list" && rows.length && rows.every(line => /^[-+]\s+/.test(line))) return null;
  }

  const content = ranges.map(range => {
    const raw = source.slice(range.from, range.to);
    if (range.kind === "figure") {
      const figure = listFigure(raw, parseInline);
      return figure && withOriginal(figure, raw, "typst");
    }
    const displayMath = range.kind !== "code" && /^\$\s+([\s\S]*?)\s+\$$/.exec(raw);
    const child = range.kind === "code"
      ? node("raw_block", { value: raw, format: "typst" })
      : displayMath ? node("math_display", { value: displayMath[1].trim(), originalValue: displayMath[1].trim(), raw, format: "typst" })
      : node("paragraph", { raw, format: "typst", listMarker: range.marker || "", listLevel: range.level ?? null, listKind: range.kind === "term" ? "term" : kind }, parseInline(raw));
    if (child.type === "paragraph") {
      const label = /([ \t]+<[A-Za-z_][\w:.-]*>)[ \t]*$/.exec(raw);
      if (label) {
        child.attrs.trailing = raw.slice(label.index);
        child.content = parseInline(raw.slice(0, label.index));
      }
    }
    return child;
  });
  if (content.some(child => !child)) return null;
  const bodyStart = Math.min(...ranges.map(range => range.from));
  const bodyEnd = Math.max(...ranges.map(range => range.to));
  const listRanges = ranges.map(range => ({ from: range.from, to: range.to, kind: range.kind || "paragraph", level: range.level ?? null, marker: range.marker || "" }));
  return node("container", {
    environment: `typst-list-${kind}`,
    raw: source,
    bodyStart,
    bodyEnd,
    listRanges,
    format: "typst",
  }, content);
}

/** `below` says that a blank line ends the source above, so that a line ending in front does not start a container's body. */
export function looksLikeTypstList(source, below = false) {
  const leading = source.match(/^\s*/)?.[0] || "";
  const content = source.slice(leading.length);
  // Blank lines may lead a list that joinTypstListFigures put back together; no other list chunk holds a figure line.
  const joinedList = /\n$/.test(leading) && /^[ \t]+#figure\s*\(/m.test(content);
  // An emptied paragraph above a list leaves blank lines in front of it. A container's body starts with one line ending.
  const apart = (below ? /\n$/ : /\n[ \t]*\r?\n$/).test(leading);
  if (leading && !joinedList && !apart && !/^#(?:list|enum|terms)\b/.test(content)) return false;
  return /^(?:#(?:list|enum|terms)\b|(?:[-+]\s+|\d+\.\s+|\/\s+))/.test(content);
}

/** An empty row that stands in for a dropped one, or its first text. `leading` is the source between it and the row above. */
const continuesItem = child => child.type === "paragraph" && child.attrs?.raw == null && child.attrs?.listKind === "list" && /\n/.test(child.attrs.leading || "");

/** A Typst list in either form: plain list nodes, or the container for nested rows, numbers and other content. */
export const isAnyTypstList = node => ["bullet_list", "ordered_list"].includes(node?.type?.name ?? node?.type) || Boolean(node?.attrs?.environment?.startsWith("typst-list-"));

/** Pair each source range with its child, or null for a removed row, plus the paragraphs added before and after it. */
function alignRows(raw, ranges, children) {
  const rows = [];
  let before = [];
  const push = child => { rows.push({ child, before, after: [] }); before = []; };
  for (const child of children) {
    const at = rows.length, range = ranges[at];
    const native = child.attrs?.raw ?? child.attrs?.value ?? null;
    const owns = item => Boolean(item) && native === raw.slice(item.from, item.to) &&
      (child.type !== "paragraph" || (child.attrs?.listLevel ?? null) === item.level && (child.attrs?.listMarker || "") === item.marker);
    if (owns(range)) { push(child); continue; }
    if (at && continuesItem(child)) { rows[at - 1].after.push(child); continue; }
    // Enter at the start of an item adds a row like it, which the row above may not match.
    const sibling = item => Boolean(item?.marker) && (child.attrs?.listLevel ?? null) === item.level &&
      /\d/.test(item.marker) === /\d/.test(child.attrs?.listMarker || "");
    if (child.type === "paragraph" && native == null && sibling(range) && !sibling(ranges[at - 1])) { before.push(child); continue; }
    // Enter copies the split row's attributes; a row typed after Enter has no source yet.
    if (at && child.type === "paragraph" && (native == null || owns(ranges[at - 1]))) { rows[at - 1].after.push(child); continue; }
    const later = ranges.findIndex((item, index) => index > at && owns(item));
    if (later > at) {
      while (rows.length < later) push(null);
      push(child);
      continue;
    }
    // An object replaced from its dialog carries its new source.
    const replaced = range && child.type !== "paragraph" && (children.length === ranges.length ||
      child.type === "figure" && range.kind === "figure" || child.type === "raw_block" && range.kind === "code");
    if (!replaced) return null;
    push(child);
  }
  while (rows.length < ranges.length) push(null);
  return rows[0]?.child && rows.every(row => row.child || !row.before.length) ? rows : null;
}

/** The indentation and marker in front of a range. */
const linePrefix = (raw, { from }) => raw.slice(raw.lastIndexOf("\n", from - 1) + 1, from);

/** Whether a row numbered by hand has another one after it in the same list, which a change would have to renumber. */
function numberedAfter(raw, ranges, index, gone = _at => false) {
  const width = /^[ \t]*/.exec(linePrefix(raw, ranges[index]))[0].length;
  for (let at = index + 1; at < ranges.length; at++) {
    const [, indent, number] = /^([ \t]*)(\d+\.)?/.exec(linePrefix(raw, ranges[at]));
    if (indent.length < width) return false;
    if (indent.length === width && number && !gone(at)) return true;
  }
  return false;
}

/** Remove the whole lines of one row, or null when the row shares its lines or the rows below would need new numbers. */
function removeRow(result, raw, ranges, index, gone) {
  const { from, to } = ranges[index];
  const prefix = linePrefix(raw, ranges[index]), lineFrom = from - prefix.length;
  if (!/^[ \t]*(?:(?:[-+]|\d+\.)[ \t]+)?$/.test(prefix) || /\d/.test(prefix) && numberedAfter(raw, ranges, index, gone)) return null;
  const newline = result.indexOf("\n", to);
  if (result.slice(to, newline < 0 ? result.length : newline).trim()) return null;
  // The last line has no line ending of its own, so the one before it goes.
  return newline < 0 ? result.slice(0, lineFrom).replace(/\r?\n$/, "") : result.slice(0, lineFrom) + result.slice(newline + 1);
}

/** The indentation and marker of the item that owns a range, or null when no item can follow it without renumbering. */
function itemPrefix(raw, ranges, index) {
  let indent = Infinity;
  for (let at = index; at >= 0; at--) {
    const prefix = linePrefix(raw, ranges[at]);
    const width = /^[ \t]*/.exec(prefix)[0].length;
    if (width >= indent) continue;
    if (/^[ \t]*[-+][ \t]+$/.test(prefix)) return prefix;
    if (/^[ \t]*\d+\.[ \t]+$/.test(prefix)) return numberedAfter(raw, ranges, at) ? null : prefix;
    if (prefix.length !== width) return null;
    indent = width;
  }
  return null;
}

/** The source range of a live row. An empty row that Enter just added has none. */
function rangeIndex(list, index) {
  let at = 0;
  for (let i = 0; i < index; i++) if (list.child(i).type.name !== "paragraph" || list.child(i).attrs.raw != null) at++;
  return list.attrs.listRanges?.[at] ? at : -1;
}
/** The index of a row's source range and the source between it and the row above, or null for a row without a line of its own. */
export function continuedLine(list, index) {
  const { raw, listRanges } = list.attrs, at = rangeIndex(list, index), range = listRanges?.[at];
  if (at < 1 || raw.slice(range.from, range.to) !== list.child(index).attrs.raw) return null;
  const leading = raw.slice(listRanges[at - 1].to, range.from);
  return /^\s*\n[ \t]*$/.test(leading) ? { at, leading } : null;
}
/** Whether a new row before or after this one can be saved without renumbering the rows below it. */
export function takesRowBeside(list, index, before = false) {
  const at = rangeIndex(list, index), prefix = at < 0 ? null : itemPrefix(list.attrs.raw, list.attrs.listRanges, at);
  return prefix != null && !(before && /\d/.test(prefix));
}
/** Whether this row can join the one above it without renumbering the rows below it. */
export function leavesRow(list, index) {
  const at = rangeIndex(list, index);
  return at >= 0 && removeRow(list.attrs.raw, list.attrs.raw, list.attrs.listRanges, at) != null;
}

/**
 * Write the live rows into the list's source. An edited list that cannot be written throws: its `raw` is
 * the last parsed source, so returning that would undo earlier edits.
 */
export function serializeTypstList(block, renderBlock) {
  const refuse = () => { throw new Error("Cannot safely update Typst list rows"); };
  const raw = block.attrs?.raw;
  const ranges = block.attrs?.listRanges;
  if (typeof raw !== "string" || !Array.isArray(ranges) ||
      ranges.some(({ from, to }) => !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > raw.length)) refuse();
  const rows = alignRows(raw, ranges, block.content || []);
  if (!rows) return refuse();
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  let result = raw;
  for (let index = ranges.length - 1; index >= 0; index--) {
    const { child, before, after } = rows[index];
    if (!child) {
      result = removeRow(result, raw, ranges, index, at => !rows[at].child) ?? refuse();
      continue;
    }
    let replacement = renderBlock(child, "typst");
    // A new row without text has nothing to save yet.
    const write = added => added.filter(item => item.content?.length).map(item => renderBlock(item, "typst"));
    const own = after.length && continuesItem(after[0]) ? after[0] : null;
    const above = write(before), below = write(own ? after.slice(1) : after);
    let rest = result.slice(ranges[index].to);
    if (own?.content?.length) {
      const { leading } = own.attrs, gap = leading.slice(0, leading.lastIndexOf("\n") + 1), line = renderBlock(own, "typst");
      if (/[\r\n]/.test(line.slice(leading.length))) refuse();
      replacement += line;
      // The blank lines above the dropped row can still be there.
      if (rest.startsWith(gap)) rest = newline + rest.slice(gap.length);
    }
    if (above.length || below.length) {
      const prefix = itemPrefix(raw, ranges, index);
      if (prefix == null || above.length && /\d/.test(prefix) || [...above, ...below].some(item => /[\r\n]/.test(item))) refuse();
      const numbered = step => prefix.replace(/\d+/, number => String(Number(number) + step));
      replacement = above.map(item => item + newline + prefix).join("") + replacement + below.map((item, step) => newline + numbered(step + 1) + item).join("");
    }
    result = result.slice(0, ranges[index].from) + replacement + rest;
  }
  return result;
}
