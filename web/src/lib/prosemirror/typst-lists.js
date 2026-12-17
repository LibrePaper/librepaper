import { balancedGroupEnd } from "./inline-scanner.js";

const node = (type, attrs = {}, content) => ({ type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(content ? { content } : {}) });

function squareGroups(source, from, to) {
  const groups = [];
  for (let at = from; at < to;) {
    while (/[\s,]/.test(source[at] || "")) at++;
    if (at >= to) break;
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

function markupItems(source, kind) {
  const lines = source.match(/[^\n]*(?:\n|$)/g)?.filter(Boolean) || [];
  const rows = [];
  let offset = 0, active = false;
  const orderedCounts = new Map();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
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
        rows.push({ from: offset + content, to: offset + line.length - (item[4]?.length || 0), kind: "paragraph", marker, level });
      }
      active = true;
    } else if (active && (/^[ \t]+\S/.test(line) || !line.trim())) {
      if (line.trim()) rows.push({ from: offset + line.search(/\S/), to: offset + line.replace(/\r?\n$/, "").length, kind: "paragraph", marker: "", level: Math.max(1, Math.floor((line.length - line.trimStart().length) / 2)) });
    } else if (line.trim()) return null;
    offset += line.length;
  }
  return rows.length ? rows : null;
}

/** Parse Typst list-like syntax into editable prose with its native delimiters retained. */
export function parseTypstList(source, { parseInline }) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const tail = source.match(/\s*$/)?.[0].length || 0;
  const trimmedEnd = source.length - tail;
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
    // Preserve the established ProseMirror list projection for ordinary flat
    // bullet/ordered markup lists.
    const rows = source.slice(leading, trimmedEnd).split(/\r?\n/).filter(line => line.trim());
    if (kind === "list" && rows.length && rows.every(line => /^[-+]\s+/.test(line))) return null;
  }

  const content = ranges.map(range => {
    const raw = source.slice(range.from, range.to);
    const displayMath = range.kind !== "code" && /^\$\s+([\s\S]*?)\s+\$$/.exec(raw);
    const child = range.kind === "code"
      ? node("raw_block", { value: raw, format: "typst" })
      : displayMath ? node("math_display", { value: displayMath[1].trim(), originalValue: displayMath[1].trim(), raw, format: "typst" })
      : node("paragraph", { raw, format: "typst", listMarker: range.marker || "", listLevel: range.level ?? null, listKind: range.kind === "term" ? "term" : kind }, parseInline(raw));
    return child;
  });
  const bodyStart = Math.min(...ranges.map(range => range.from));
  const bodyEnd = Math.max(...ranges.map(range => range.to));
  const listRanges = ranges.map(range => ({ from: range.from, to: range.to, kind: range.kind || "paragraph" }));
  return node("container", {
    environment: `typst-list-${kind}`,
    raw: source,
    bodyStart,
    bodyEnd,
    listRanges,
    format: "typst",
  }, content);
}

export function looksLikeTypstList(source) {
  const leading = source.match(/^\s*/)?.[0] || "";
  const content = source.slice(leading.length);
  if (leading && !/^#(?:list|enum|terms)\b/.test(content)) return false;
  return /^(?:#(?:list|enum|terms)\b|(?:[-+]\s+|\d+\.\s+|\/\s+))/.test(content);
}

export function serializeTypstList(block, renderBlock) {
  const raw = block.attrs?.raw;
  const ranges = block.attrs?.listRanges;
  const children = block.content || [];
  if (typeof raw !== "string" || !Array.isArray(ranges) || ranges.length !== children.length) return raw;
  let result = raw;
  for (let index = ranges.length - 1; index >= 0; index--) {
    const { from, to } = ranges[index];
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > raw.length) return raw;
    const child = children[index];
    const replacement = renderBlock(child, "typst");
    result = result.slice(0, from) + replacement + result.slice(to);
  }
  return result;
}
