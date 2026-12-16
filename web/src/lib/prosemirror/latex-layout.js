import { balancedGroupEnd } from "./inline-scanner.js";
import { latexEnvironment } from "./advanced.js";
import { fingerprint } from "./native.js";

const trimRange = (source, from, to) => {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start])) start++;
  const layoutTail = /(?:\r?\n[ \t]*)+$/.exec(source.slice(start, end))?.[0] || "";
  end -= layoutTail.length;
  return [start, end];
};

const safeProse = source => !/\\(?:begin|includegraphics|input|include|write18|verb|lstinline)\b|\\(?:includegraphics|input)\s*\{/.test(source);

function paragraph(source, from, to, parseInline) {
  const [start, end] = trimRange(source, from, to);
  const raw = source.slice(start, end);
  const content = parseInline(raw) || [];
  const node = { type: "paragraph", attrs: { raw, format: "latex", leading: "", trailing: "", original: "" }, content };
  node.attrs.original = fingerprint(node);
  return { node, range: [start, end] };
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
  const range = latexEnvironment(source, leading);
  if (range && source.slice(range.end).trim() === "" && ["center", "flushleft", "quote", "multicols"].includes(range.environment)) {
    let bodyStart = range.openEnd;
    if (range.environment === "multicols") {
      const columns = /^\{\s*2\s*\}/.exec(source.slice(bodyStart));
      if (!columns) return null;
      bodyStart += columns[0].length;
    }
    const body = paragraph(source, bodyStart, range.closeStart, parseInline);
    if (!body.node.attrs.raw || !safeProse(body.node.attrs.raw)) return null;
    return layout(source, range.environment, [body.range], [body.node]);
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
