import { latexEnvironment } from "../prosemirror-shared/advanced.js";
import { captionSpan } from "./texfloat.js";
import { parseTable } from "./tables.js";

// Only whitespace, comments, labels and size or centering commands may sit between the editable parts.
const layoutGap = /^(?:\s|%[^\r\n]*|\\label\s*\{[^{}]*\}|\\(?:centering|tiny|scriptsize|footnotesize|small|normalsize)(?![A-Za-z@]))*$/;

// The marker must end in an option, a blank or a line break. Text typed straight after a bare \item would join its name.
const itemMarker = /^\\item(?:[ \t]*\[[^\[\]\r\n]*\][ \t]*|[ \t]+|\r?\n[ \t]*)/;

const inside = (span, range) => span.from >= range.start && span.from < range.end;

/** @typedef {{from: number, to: number, node: Record<string, any>, skip?: false} | {from: number, to: number, skip: true, node?: never}} ThreeParttableSegment
 * Ordered source segment: editable segments carry `node`; skipped layout gaps carry `skip: true` and no node.
 */

function notesItems(source, notes, parseInline) {
  const limit = notes.closeStart;
  let from = notes.openEnd;
  const option = /^[ \t]*\[[^\[\]\r\n]*\]/.exec(source.slice(from, limit));
  if (option) from += option[0].length;
  const starts = [...source.slice(from, limit).matchAll(/\\item(?![A-Za-z@])/g)].map(match => from + match.index);
  if (!starts.length) return null;
  const items = [];
  for (let index = 0; index < starts.length; index++) {
    const start = starts[index];
    const next = starts[index + 1] ?? limit;
    const marker = itemMarker.exec(source.slice(start, next));
    if (!marker) return null;
    const rest = source.slice(start + marker[0].length, next);
    // An empty note with nothing between its marker and the next command has no source position of its own.
    if (!rest) return null;
    const empty = !rest.trim();
    const markerEnd = start + marker[0].length + (empty ? 0 : /^\s*/.exec(rest)[0].length);
    // An empty note owns the whitespace after it. Otherwise only the closing line layout is hidden, as in lists.
    const trailing = empty ? rest : /(?:\r?\n[ \t]*)+$/.exec(rest)?.[0] || "";
    const end = next - trailing.length;
    const to = empty ? next : end;
    const prose = source.slice(markerEnd, end);
    if (/\\(?:begin|end|item)(?![A-Za-z@])/.test(prose) || /(?:^|[^\\])%/.test(prose)) return null;
    items.push({
      from: start, to,
      node: {
        type: "paragraph",
        attrs: { raw: source.slice(start, to), format: "latex", leading: source.slice(start, markerEnd), trailing: source.slice(end, to) },
        content: parseInline(prose),
      },
    });
  }
  return { from, items };
}

/** Split a threeparttable body into the tabular, caption and note items, each with its exact source range. */
function threeParttableParts(source, from, to, parseInline) {
  const body = source.slice(from, to);
  const tabulars = [...body.matchAll(/\\begin\{tabular/g)];
  if (tabulars.length !== 1) return null;
  const tabularStart = from + tabulars[0].index;
  const tabular = latexEnvironment(source, tabularStart);
  if (!tabular || !/^tabular(?:x|\*)?$/.test(tabular.environment) || tabular.end > to) return null;
  const table = parseTable(source.slice(tabular.start, tabular.end), "latex", { parseInline: text => parseInline(text) });
  if (!table) return null;

  /** @type {ThreeParttableSegment[]} */
  const ordered = [{ from: tabular.start, to: tabular.end, node: table }];
  const notesStarts = [...body.matchAll(/\\begin\{tablenotes\}/g)];
  if (notesStarts.length > 1) return null;
  let notes = null;
  if (notesStarts.length) {
    notes = latexEnvironment(source, from + notesStarts[0].index);
    if (!notes || notes.environment !== "tablenotes" || notes.end > to || notes.start < tabular.end) return null;
    const items = notesItems(source, notes, parseInline);
    if (!items) return null;
    // The notes header and footer are skipped: their bytes stay in the hidden gaps around the items.
    ordered.push({ from: notes.start, to: items.from, skip: true }, ...items.items);
    ordered.push({ from: notes.closeStart, to: notes.end, skip: true });
  }

  const captions = [...body.matchAll(/\\caption\b/g)];
  if (captions.length > 1) return null;
  if (captions.length) {
    const caption = captionSpan(source, from, to);
    if (!caption || caption.from !== from + captions[0].index || inside(caption, tabular) || (notes && inside(caption, notes))) return null;
    ordered.push({
      from: caption.from, to: caption.to,
      node: {
        type: "paragraph",
        attrs: { raw: source.slice(caption.from, caption.to), format: "latex", leading: caption.prefix, trailing: caption.suffix },
        content: parseInline(source.slice(caption.contentFrom, caption.contentTo)),
      },
    });
  }

  ordered.sort((a, b) => a.from - b.from);
  const parts = [];
  let cursor = from;
  for (const part of ordered) {
    if (part.from < cursor || !layoutGap.test(source.slice(cursor, part.from))) return null;
    if (!part.skip) parts.push(part);
    cursor = part.to;
  }
  if (!layoutGap.test(source.slice(cursor, to))) return null;
  return parts;
}

/**
 * Parse a standalone threeparttable, or a table float whose body is one threeparttable.
 * Cells, the caption and each note item are editable; every other byte stays in hidden source gaps.
 */
export function parseLatexThreeParttable(source, parseInline) {
  if (typeof source !== "string") return null;
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const head = /^\\begin\{(threeparttable|table\*?)\}/.exec(source.slice(leading));
  if (!head) return null;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== head[1] || source.slice(range.end).trim()) return null;

  let parts;
  if (head[1] === "threeparttable") {
    parts = threeParttableParts(source, range.openEnd, range.closeStart, parseInline);
  } else {
    const bodyStart = range.openEnd + (/^\[[^\]\r\n]*\]/.exec(source.slice(range.openEnd))?.[0].length || 0);
    const bodyEnd = range.closeStart;
    const starts = [...source.slice(bodyStart, bodyEnd).matchAll(/\\begin\{threeparttable\}/g)];
    if (starts.length !== 1) return null;
    const start = bodyStart + starts[0].index;
    const inner = latexEnvironment(source, start);
    if (!inner || inner.environment !== "threeparttable" || inner.end > bodyEnd) return null;
    if (!layoutGap.test(source.slice(bodyStart, start)) || !layoutGap.test(source.slice(inner.end, bodyEnd))) return null;
    parts = threeParttableParts(source, inner.openEnd, inner.closeStart, parseInline);
  }
  if (!parts?.length) return null;
  return {
    type: "container",
    attrs: { environment: head[1], raw: source, format: "latex", sourceRanges: parts.map(part => [part.from, part.to]) },
    content: parts.map(part => part.node),
  };
}
