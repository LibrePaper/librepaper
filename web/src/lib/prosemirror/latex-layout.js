import { balancedGroupEnd } from "./inline-scanner.js";
import { latexEnvironment } from "./advanced.js";
import { fingerprint } from "./native.js";
import { parseLatexHeading } from "./headings.js";

const trimRange = (source, from, to) => {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start])) start++;
  const layoutTail = /(?:\r?\n[ \t]*)+$/.exec(source.slice(start, end))?.[0] || "";
  end -= layoutTail.length;
  return [start, end];
};

const safeProse = source => !/\\(?:begin|includegraphics|input|include|write18|verb|lstinline)\b|\\(?:includegraphics|input)\s*\{/.test(source);

function paragraph(source, from, to, parseInline, parseHeading = false) {
  const [start, end] = trimRange(source, from, to);
  const raw = source.slice(start, end);
  const heading = parseHeading ? parseLatexHeading(raw) : null;
  const attrs = heading ? {
    raw, format: "latex", level: heading.level, command: heading.command,
    optional: heading.shortTitle, shortTitle: heading.shortTitle, label: heading.label,
    ...(heading.bookLike ? { bookLike: true } : {}), original: "",
  } : { raw, format: "latex", leading: "", trailing: "", original: "" };
  const visible = heading ? raw.slice(heading.titleStart, heading.titleEnd) : raw;
  const node = { type: heading ? "heading" : "paragraph", attrs, content: parseInline(visible) || [] };
  node.attrs.original = fingerprint(node);
  return { node, range: [start, end] };
}

function paragraphs(source, from, to, parseInline, parseHeadings = false) {
  const ranges = [];
  const body = source.slice(from, to);
  if (parseHeadings) {
    const blankPrefix = /^(?:[ \t]*\r?\n)+/.exec(body)?.[0].length || 0;
    const lineStart = from + blankPrefix;
    const lineEnd = source.indexOf("\n", lineStart);
    if (lineEnd >= 0 && lineEnd < to) {
      const first = paragraph(source, lineStart, lineEnd, parseInline, true);
      if (first.node.type === "heading") {
        ranges.push(first);
        return [...ranges, ...paragraphs(source, lineEnd + 1, to, parseInline)];
      }
    }
  }
  const separator = /\r?\n[ \t]*\r?\n+/g;
  let cursor = 0;
  for (const match of body.matchAll(separator)) {
    const item = paragraph(source, from + cursor, from + match.index, parseInline, parseHeadings);
    if (item.node.attrs.raw.trim()) ranges.push(item);
    cursor = match.index + match[0].length;
  }
  const last = paragraph(source, from + cursor, to, parseInline, parseHeadings);
  if (last.node.attrs.raw.trim()) ranges.push(last);
  return ranges;
}

function layout(source, environment, ranges, content) {
  return {
    type: "container",
    attrs: { environment: `latex-layout-${environment}`, raw: source, format: "latex", sourceRanges: ranges },
    content,
  };
}

function parseMinipagePair(source, parseInline) {
  const start = source.match(/^\s*/)?.[0].length || 0;
  const first = latexEnvironment(source, start);
  if (!first || first.environment !== "minipage") return null;
  const open = /^\\begin\{minipage\}(?:\[[tcb]\])?\{(?:\d+(?:\.\d+)?\\(?:textwidth|linewidth|columnwidth))\}/.exec(source.slice(first.start));
  if (!open || first.openEnd > first.start + open[0].length) return null;
  const between = source.slice(first.end);
  const sep = /^\s*\\hfill\s*/.exec(between);
  if (!sep) return null;
  const secondStart = first.end + sep[0].length;
  const second = latexEnvironment(source, secondStart);
  if (!second || second.environment !== "minipage" || source.slice(second.end).trim()) return null;
  const secondOpen = /^\\begin\{minipage\}(?:\[[tcb]\])?\{(?:\d+(?:\.\d+)?\\(?:textwidth|linewidth|columnwidth))\}/.exec(source.slice(second.start));
  if (!secondOpen || second.openEnd > second.start + secondOpen[0].length) return null;
  const left = paragraph(source, first.start + open[0].length, first.closeStart, parseInline);
  const right = paragraph(source, second.start + secondOpen[0].length, second.closeStart, parseInline);
  if (!safeProse(left.node.attrs.raw) || !safeProse(right.node.attrs.raw)) return null;
  return layout(source, "minipage-pair", [left.range, right.range], [left.node, right.node]);
}

function parseDescription(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "description" || source.slice(range.end).trim()) return null;
  const items = [];
  const pattern = /\\item\s*\[/g;
  pattern.lastIndex = range.openEnd;
  while (true) {
    const match = pattern.exec(source);
    if (!match || match.index >= range.closeStart) break;
    const labelOpen = match.index + match[0].lastIndexOf("[");
    const labelEnd = balancedGroupEnd(source, labelOpen, "[", "]");
    if (labelEnd == null || labelEnd > range.closeStart) return null;
    const nextItem = /\\item\s*\[/.exec(source.slice(labelEnd, range.closeStart));
    const itemEnd = nextItem ? labelEnd + nextItem.index : range.closeStart;
    const term = paragraph(source, labelOpen + 1, labelEnd - 1, parseInline);
    const body = paragraph(source, labelEnd, itemEnd, parseInline);
    if (!term.node.attrs.raw || !body.node.attrs.raw || !safeProse(term.node.attrs.raw) || !safeProse(body.node.attrs.raw)) return null;
    items.push(term, body);
    pattern.lastIndex = itemEnd;
  }
  if (!items.length) return null;
  return layout(source, "description", items.map(item => item.range), items.map(item => item.node));
}

export function parseLatexLayout(source, parseInline) {
  const minipages = parseMinipagePair(source, parseInline);
  if (minipages) return minipages;
  const description = parseDescription(source, parseInline);
  if (description) return description;

  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading) ?? ( /\\begin\{(?:enumerate\*|inparaenum)\}/.exec(source) ? latexEnvironment(source, /\\begin\{(?:enumerate\*|inparaenum)\}/.exec(source).index) : null);
  // Inline enumitem lists retain their native separators in layout gaps. Only
  // literal items and the bounded alphabetic label option are editable here.
  if (range && !source.slice(range.end).trim() && ["enumerate*", "inparaenum"].includes(range.environment)) {
    const body = source.slice(range.openEnd, range.closeStart);
    const opening = /^\s*(?:\[label=\(\\alph\*\)\]\s*)?/.exec(body)[0];
    const text = body.slice(opening.length);
    const markers = [...text.matchAll(/\\item(?![A-Za-z@])/g)];
    if (!markers.length || text.slice(0, markers[0].index).trim()) return null;
    const items = markers.map((marker, index) => paragraph(source,
      range.openEnd + opening.length + marker.index + marker[0].length,
      range.openEnd + opening.length + (markers[index + 1]?.index ?? text.length), parseInline));
    if (items.some(item => !item.node.attrs.raw || !safeProse(item.node.attrs.raw) || /^\s*\[/.test(item.node.attrs.raw))) return null;
    if (range.start > 0 && source.slice(0, range.start).trim()) {
      const prefix = paragraph(source, 0, range.start, parseInline);
      if (!safeProse(prefix.node.attrs.raw)) return null;
      items.unshift(prefix);
    }
    return layout(source, "enumerate-inline", items.map(item => item.range), items.map(item => item.node));
  }
  if (range && source.slice(range.end).trim() === "" && range.environment === "otherlanguage") {
    const language = /^\s*\{\s*([A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*)\s*\}/.exec(source.slice(range.openEnd, range.closeStart));
    if (!language) return null;
    const bodyStart = range.openEnd + language[0].length;
    const body = paragraphs(source, bodyStart, range.closeStart, parseInline);
    if (!body.length || body.some(item => !item.node.attrs.raw || !safeProse(item.node.attrs.raw))) return null;
    return layout(source, `otherlanguage-${language[1]}`, body.map(item => item.range), body.map(item => item.node));
  }
  if (range && source.slice(range.end).trim() === "" && ["center", "flushleft", "flushright", "quote", "quotation", "acknowledgments", "multicols", "spacing", "landscape", "verse"].includes(range.environment)) {
    let bodyStart = range.openEnd;
    if (range.environment === "multicols") {
      const columns = /^\{\s*2\s*\}/.exec(source.slice(bodyStart));
      if (!columns) return null;
      bodyStart += columns[0].length;
    }
    if (range.environment === "spacing") {
      const factor = /^\{(?:\d+(?:\.\d+)?|\.\d+)\}/.exec(source.slice(bodyStart, range.closeStart));
      if (!factor) return null;
      bodyStart += factor[0].length;
    }
    const body = paragraphs(source, bodyStart, range.closeStart, parseInline, range.environment === "landscape");
    if (!body.length || body.some(item => !item.node.attrs.raw || !safeProse(item.node.attrs.raw))) return null;
    return layout(source, range.environment, body.map(item => item.range), body.map(item => item.node));
  }

  const centering = /^\s*\{\\centering\b/.exec(source);
  if (centering) {
    const close = /\\par\s*\}\s*$/.exec(source);
    if (!close) return null;
    const body = paragraph(source, centering[0].length, close.index, parseInline);
    if (!body.node.attrs.raw || !safeProse(body.node.attrs.raw)) return null;
    return layout(source, "centering", [body.range], [body.node]);
  }
  return null;
}
