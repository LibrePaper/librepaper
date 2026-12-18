import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { parseLatexTableStructure } from "./latex-tables.js";

// LaTeX longtable bodies: head, foot and last-foot blocks closed by
// \endfirsthead, \endhead, \endfoot and \endlastfoot, then the body rows.
// Every row keeps its own source range, so each copy of a repeated header is
// editable on its own. Markers and rules stay in the untouched source between
// rows. A leading caption row becomes a paragraph above the table; any later
// caption is a full-width row. Anything unexpected returns null.

const markerOrder = ["endfirsthead", "endhead", "endfoot", "endlastfoot"];
const headMarkers = new Set(["endfirsthead", "endhead"]);
const footMarkers = new Set(["endfoot", "endlastfoot"]);
const controlWord = /\\[A-Za-z@]+/y;
const trailingRule = /\\(?:hline|toprule|midrule|bottomrule)$/;
const leadingRule = /^(?:\s|\\(?:hline|toprule|midrule|bottomrule)(?![A-Za-z@]))*/;
const onlyLabels = /^(?:\s|\\label\s*\{[^{}]*\})*$/;
const captionRowEnd = /^(?:\s|\\label\s*\{[^{}]*\})*\\\\(?!\s*[*[])/;

/** The `\caption[short]{text}` that opens exactly at `at`, or null. */
function captionAt(source, at, end) {
  const head = /^\\caption(?:\[[^\]\r\n]*\])?\s*\{/.exec(source.slice(at, end));
  if (!head) return null;
  const textFrom = at + head[0].length;
  const to = balancedGroupEnd(source, textFrom - 1, "{", "}");
  return to == null || to > end ? null : { from: at, to, textFrom, textTo: to - 1 };
}

/** Whether source[from, to) ends with a row break, ignoring trailing simple rules. */
function endsWithRowBreak(source, from, to) {
  let end = to;
  for (;;) {
    while (end > from && /\s/.test(source[end - 1])) end--;
    const rule = trailingRule.exec(source.slice(from, end));
    if (!rule) break;
    end -= rule[0].length;
  }
  return end === from || source.slice(from, end).endsWith("\\\\");
}

/** Top-level section markers in source order, or null when braces do not balance. */
function sectionMarkers(source, start, end) {
  const markers = [];
  let depth = 0;
  for (let i = start; i < end; i++) {
    const char = source[i];
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === "\\") {
      controlWord.lastIndex = i;
      const word = controlWord.exec(source);
      if (word) {
        const name = word[0].slice(1);
        if (depth === 0 && markerOrder.includes(name)) markers.push({ name, from: i, to: i + word[0].length });
        i += word[0].length - 1;
      } else i++;
    }
  }
  return depth === 0 ? markers : null;
}

/**
 * Rows of a longtable body in source order, each tagged `header` (head copies)
 * or `footer` (foot and last-foot copies). `splitRows(source, from, to)` is the
 * caller's cell splitter. Returns null for an unterminated, misordered, duplicated
 * or otherwise unrecognised body.
 */
export function parseLongtableRows(source, start, end, splitRows) {
  const markers = sectionMarkers(source, start, end);
  if (!markers) return null;
  for (let i = 1; i < markers.length; i++) {
    if (markerOrder.indexOf(markers[i].name) <= markerOrder.indexOf(markers[i - 1].name)) return null;
  }
  if (markers.length && !markers.some(marker => marker.name === "endhead")) return null;
  const sections = [];
  let segmentStart = start;
  for (const marker of markers) {
    if (!endsWithRowBreak(source, segmentStart, marker.from)) return null;
    sections.push({ from: segmentStart, to: marker.from, header: headMarkers.has(marker.name), footer: footMarkers.has(marker.name) });
    segmentStart = marker.to;
  }
  sections.push({ from: segmentStart, to: end, header: false, footer: false });
  const rows = [];
  for (const section of sections) {
    const split = splitRows(source, section.from, section.to);
    if (!split) return null;
    for (const row of split) rows.push({ ...row, header: section.header, footer: section.footer });
  }
  return rows;
}

/**
 * Inline content of a cell, as in a tabular. The cell stays one exact atom only
 * where the inline parser would show a command as prose (`\centering`, `\label`,
 * arguments spanning lines) or drop an empty `{\bf }` group.
 */
export function longtableCellInline(parseInline) {
  return (text, format) => {
    const content = parseInline(text, format);
    const leaked = content.some(item => item.type === "text" && /\\[A-Za-z@]/.test(item.text));
    return leaked || /\{\\(?:bf|it|em|bfseries|itshape)\s+\}/.test(text)
      ? [{ type: "raw_inline", attrs: { value: text, format } }]
      : content;
  };
}

/** A caption row inside the table, such as the `\caption[]{(continued)}` of a continuation head, as one full-width cell. */
export function longtableCaptionCell(raw, colspan) {
  const at = /^\s*/.exec(raw)[0].length;
  const caption = captionAt(raw, at, raw.length);
  if (!caption || !onlyLabels.test(raw.slice(caption.to))) return null;
  return {
    colspan, alignment: "center",
    mapping: {
      leading: raw.slice(0, caption.textFrom),
      text: raw.slice(caption.textFrom, caption.textTo),
      trailing: raw.slice(caption.textTo),
    },
  };
}

/** A longtable that opens with a caption row, as a caption paragraph and a table of the remaining rows. */
export function parseLatexLongtable(source, { parseTable, parseInline }) {
  if (!/^\s*\\begin\{longtable\}/.test(source)) return null;
  const structure = parseLatexTableStructure(source);
  if (!structure) return null;
  const { bodyStart, closeStart } = structure;
  const at = bodyStart + leadingRule.exec(source.slice(bodyStart, closeStart))[0].length;
  const caption = captionAt(source, at, closeStart);
  if (!caption || /\\(?:begin|end)\s*\{/.test(source.slice(caption.textFrom, caption.textTo))) return null;
  const rowEnd = captionRowEnd.exec(source.slice(caption.to, closeStart));
  if (!rowEnd) return null;
  const tableFrom = caption.to + rowEnd[0].length;
  const table = parseTable(source, "latex", { parseInline: text => parseInline(text), bodyFrom: tableFrom });
  if (!table) return null;
  return {
    type: "container",
    attrs: { environment: "longtable", raw: source, format: "latex", sourceRanges: [[caption.from, caption.to], [tableFrom, closeStart]] },
    content: [{
      type: "paragraph",
      attrs: { raw: source.slice(caption.from, caption.to), format: "latex", leading: source.slice(caption.from, caption.textFrom), trailing: "}" },
      content: parseInline(source.slice(caption.textFrom, caption.textTo)),
    }, table],
  };
}
