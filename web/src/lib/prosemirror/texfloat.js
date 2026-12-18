import { latexEnvironment } from "../prosemirror-shared/advanced.js";
import { parseTable } from "./tables.js";

import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

export function captionSpan(source, from, to) {
  const match = /\\caption(?:\[[^\]\r\n]*\])?\s*\{/g;
  match.lastIndex = from;
  const found = match.exec(source);
  if (!found || found.index >= to) return null;
  const open = found.index + found[0].lastIndexOf("{");
  const end = balancedGroupEnd(source, open, "{", "}");
  if (end == null || end > to) return null;
  return {
    from: found.index, to: end, kind: "caption",
    prefix: source.slice(found.index, open + 1), suffix: "}",
    contentFrom: open + 1, contentTo: end - 1,
  };
}

function tableSpan(source, from, to) {
  if (source[from] === "{") {
    const end = balancedGroupEnd(source, from, "{", "}");
    return end != null && end <= to ? { start: from, end } : null;
  }
  const resizebox = /^\\resizebox\b/.exec(source.slice(from, to));
  if (resizebox) {
    let at = from + resizebox[0].length;
    for (let index = 0; index < 3; index++) {
      while (/[ \t\r\n]/.test(source[at] || "")) at++;
      if (source[at] !== "{") return null;
      const end = balancedGroupEnd(source, at, "{", "}");
      if (end == null) return null;
      at = end;
    }
    return { start: from, end: at };
  }
  const match = /\\begin\{(?:tabularx?|tabular\*)\}/.exec(source.slice(from, to));
  if (!match) return null;
  const start = from + match.index;
  const range = latexEnvironment(source, start);
  if (!range || range.end > to) return null;
  return { start: range.start, end: range.end };
}

/** Parse the deliberately common table-float subset without rewriting wrapper bytes. */
export function parseLatexTableFloat(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const environment = /^\\begin\{(table\*?)\}/.exec(source.slice(leading));
  if (!environment) return null;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== environment[1] || source.slice(range.end).trim()) return null;
  const bodyStart = range.openEnd + (/^\[[^\]\r\n]*\]/.exec(source.slice(range.openEnd))?.[0].length || 0);
  const bodyEnd = range.closeStart;
  const body = source.slice(bodyStart, bodyEnd);
  const tabularMatch = /\{\s*\\(?:renewcommand|setlength)\b|\\resizebox\b|\\begin\{(?:tabularx?|tabular\*)\}/.exec(body);
  if (!tabularMatch) return null;
  const tabularStart = bodyStart + tabularMatch.index;
  const tabularRange = tableSpan(source, tabularStart, bodyEnd);
  if (!tabularRange) return null;
  const tableRaw = source.slice(tabularRange.start, tabularRange.end);
  const table = parseTable(tableRaw, "latex", { parseInline: text => parseInline(text) });
  if (!table) return null;

  const spans = [{ from: tabularRange.start, to: tabularRange.end, kind: "table" }];
  const caption = captionSpan(source, bodyStart, bodyEnd);
  if (caption) spans.push(caption);
  for (const match of source.slice(bodyStart, bodyEnd).matchAll(/\\label\s*\{[^{}]*\}|\\centering\b|\\(?:small|footnotesize|scriptsize)\b/g)) {
    const from = bodyStart + match.index;
    if (caption && from >= caption.from && from < caption.to || from >= tabularRange.start && from < tabularRange.end) continue;
    spans.push({ from, to: from + match[0].length, kind: "raw" });
  }
  // Out-of-caption note definitions remain source atoms while surrounding prose edits.
  for (const match of body.matchAll(/\\(?:footnotetext|tablefootnote)(?![A-Za-z@])(?:\[\d+\])?\s*\{/g)) {
    const from = bodyStart + match.index;
    if (caption && from >= caption.from && from < caption.to || from >= tabularRange.start && from < tabularRange.end) continue;
    const end = balancedGroupEnd(source, from + match[0].lastIndexOf("{"), "{", "}");
    if (end == null || end > bodyEnd) return null;
    spans.push({ from, to: end, kind: "note" });
  }
  spans.sort((a, b) => a.from - b.from);
  let cursor = bodyStart;
  const content = [];
  for (const span of spans) {
    if (span.from < cursor) return null;
    const gap = source.slice(cursor, span.from);
    if (gap.trim()) return null;
    if (span.kind === "table") content.push(table);
    else if (span.kind === "note") content.push({
      type: "paragraph", attrs: { raw: source.slice(span.from, span.to), format: "latex" },
      content: [{ type: "raw_inline", attrs: { value: source.slice(span.from, span.to), format: "latex" } }],
    });
    else if (span.kind === "caption") {
      const raw = source.slice(span.from, span.to);
      content.push({
        type: "paragraph",
        attrs: { raw, format: "latex", leading: caption.prefix, trailing: caption.suffix },
        content: parseInline(source.slice(caption.contentFrom, caption.contentTo)),
      });
    }
    cursor = span.to;
  }
  if (source.slice(cursor, bodyEnd).trim()) return null;
  if (!content.some(child => child.type === "paragraph") || !content.some(child => child.type === "table")) return null;
  return {
    type: "container",
    attrs: { environment: environment[1], raw: source, format: "latex", bodyStart, bodyEnd },
    content,
  };
}
