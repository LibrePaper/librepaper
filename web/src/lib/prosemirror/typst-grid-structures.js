import { balancedGroupEnd, coverTypstLinks } from "../prosemirror-shared/inline-scanner.js";
import { fingerprint } from "../prosemirror-shared/native.js";
import { layoutTypstSpanCells } from "./typst-table-spans.js";
import { splitTypstArgs } from "./tables.js";
import { parseTypstCaptionFigure } from "./typst-figure.js";
import { applyTypstGridVlines, parseTypstGridVline } from "./typst-grid-lines.js";

const trim = (source, from, to) => {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start])) start++;
  while (end > start && /\s/.test(source[end - 1])) end--;
  return { from: start, to: end };
};

function parseGridInline(source, parseInline) {
  const output = [];
  const breaks = /(?<!\\)\\[ \t]+/g;
  let cursor = 0;
  for (const match of source.matchAll(breaks)) {
    if (match.index > cursor) output.push(...(parseInline(source.slice(cursor, match.index)) || []));
    output.push({ type: "hard_break", attrs: { raw: match[0], format: "typst" } });
    cursor = match.index + match[0].length;
  }
  if (cursor < source.length) output.push(...(parseInline(source.slice(cursor)) || []));
  return output;
}

function callParts(source, name) {
  const head = new RegExp(`^\\s*#${name}\\s*\\(`).exec(source);
  if (!head) return null;
  const open = source.indexOf("(", head[0].length - 1);
  const end = balancedGroupEnd(source, open, "(", ")");
  if (end == null || source.slice(end).trim()) return null;
  const args = splitTypstArgs(source, open + 1, end - 1);
  return args ? { open, end, args } : null;
}

function bracketContent(source, from, to, parseInline) {
  const range = trim(source, from, to);
  if (source[range.from] !== "[") return null;
  const end = balancedGroupEnd(source, range.from, "[", "]");
  if (end !== range.to) return null;
  const innerFrom = range.from + 1, innerTo = end - 1;
  const raw = source.slice(innerFrom, innerTo);
  if (/\r?\n[ \t]*\r?\n/.test(raw)) return null;
  return { from: innerFrom, to: innerTo, raw, content: parseGridInline(raw, parseInline) };
}

function cellNode(source, cell, format, header = false, extra = {}) {
  const raw = source.slice(cell.from, cell.to);
  const content = cell.content || [];
  const visibleText = content.map(item => item.type === "text" ? item.text : "\ufffc").join("");
  const node = {
    type: "table_cell",
    attrs: {
      raw, format, sourceFrom: cell.from, sourceTo: cell.to,
      visibleText, alignment: "", header, colspan: null, rowspan: null,
      ...extra,
      original: null,
    },
    content: [{
      type: "paragraph",
      attrs: { raw, format, leading: "", trailing: "" },
      content,
    }],
  };
  node.attrs.original = fingerprint(node);
  return node;
}

function layoutTable(source, format, environment, columns, cells, extra = {}) {
  if (!Number.isInteger(columns) || columns < 1 || !cells.length) return null;
  const nodes = cells.map(cell => cellNode(source, cell, format, Boolean(cell.header), {
    ...(cell.alignment ? { alignment: cell.alignment } : {}),
    ...(cell.colspan ? { colspan: cell.colspan } : {}),
    ...(cell.rowspan ? { rowspan: cell.rowspan } : {}),
  }));
  const rows = layoutTypstSpanCells(nodes, columns, extra.align || null);
  if (!rows) return null;
  if (extra.lines?.length && !applyTypstGridVlines(rows, columns, extra.lines)) return null;
  const table = {
    type: "table",
    attrs: {
      raw: source, format, environment, columns, align: extra.align || [],
      callOpen: extra.callOpen ?? null, callClose: extra.callClose ?? null,
      leading: "", trailing: "", separator: "", separatorFrom: null, separatorTo: null,
      rowEnding: "\n", outerPipes: false, columnSpec: "", openEnd: null, closeStart: null,
      original: null,
    },
    content: rows.map(row => ({ type: "table_row", attrs: { raw: "", header: false }, content: row })),
  };
  table.attrs.original = fingerprint(table);
  return table;
}

function gridCell(source, from, to, parseInline) {
  const part = trim(source, from, to);
  if (source.slice(part.from, part.to).startsWith("[")) return bracketContent(source, part.from, part.to, parseInline);
  if (!/^grid\.cell\s*\(/.test(source.slice(part.from, part.to))) return null;
  const open = source.indexOf("(", part.from);
  const argsEnd = balancedGroupEnd(source, open, "(", ")");
  if (argsEnd == null || argsEnd > part.to) return null;
  const args = splitTypstArgs(source, open + 1, argsEnd - 1);
  if (!args?.length) return null;
  let colspan = null, rowspan = null, alignment = "";
  for (const arg of args) {
    const value = source.slice(arg.from, arg.to).trim();
    const span = /^(colspan|rowspan)\s*:\s*([1-9]\d*)$/.exec(value);
    if (span) {
      if (span[1] === "colspan" && colspan == null) colspan = Number(span[2]);
      else if (span[1] === "rowspan" && rowspan == null) rowspan = Number(span[2]);
      else return null;
    } else if (/^align\s*:\s*(left|center|right)$/.test(value)) alignment = value.split(":")[1].trim();
    else if (!/^fill\s*:\s*(?:[A-Za-z_][\w.]*|luma\(\s*\d+(?:\.\d+)?%?\s*\))$/.test(value)) return null;
  }
  let body = argsEnd;
  while (/\s/.test(source[body] || "")) body++;
  if (source[body] !== "[") return null;
  const end = balancedGroupEnd(source, body, "[", "]");
  if (end == null || source.slice(end, part.to).trim()) return null;
  const contentFrom = body + 1, contentTo = end - 1;
  const raw = source.slice(contentFrom, contentTo);
  if (/\r?\n[ \t]*\r?\n/.test(raw)) return null;
  return { from: contentFrom, to: contentTo, raw, content: parseGridInline(raw, parseInline), colspan, rowspan, alignment };
}

function parseGridStructure(source, parseInline) {
  const call = callParts(source, "grid");
  if (!call) return null;
  const cells = [], options = new Map(), lines = [];
  for (const arg of call.args) {
    const part = trim(source, arg.from, arg.to);
    const raw = source.slice(part.from, part.to);
    const vline = parseTypstGridVline(source, part.from, part.to);
    if (vline) { lines.push(vline); continue; }
    if (/^(?:\[|grid\.cell\s*\()/.test(raw)) {
      const cell = gridCell(source, part.from, part.to, parseInline);
      if (!cell) return null;
      cells.push(cell);
      continue;
    }
    const option = /^([A-Za-z][\w-]*)\s*:\s*([\s\S]*)$/.exec(raw);
    if (!option || !["columns", "gutter", "column-gutter", "row-gutter", "align"].includes(option[1]) || options.has(option[1])) return null;
    options.set(option[1], { from: part.from + option[0].length - option[2].length, to: part.to, value: option[2].trim() });
  }
  const columnValue = options.get("columns")?.value;
  let columns = /^\d+$/.test(columnValue || "") ? Number(columnValue) : 0;
  if (!columns && /^\([^()]+\)$/.test(columnValue || "")) columns = columnValue.slice(1, -1).split(",").length;
  if (!Number.isInteger(columns) || columns < 1 || columns > 32 || !cells.length) return null;
  const alignValue = options.get("align")?.value;
  const align = alignValue === "center" ? Array(columns).fill("center") : [];
  if (alignValue && !align.length) return null;
  const table = layoutTable(source, "typst", "typst-grid", columns, cells, { align, callOpen: call.open, callClose: call.end, lines });
  if (table) for (const row of table.content) for (const cell of row.content) {
    const original = cells.find(item => item.from === cell.attrs.sourceFrom && item.to === cell.attrs.sourceTo);
    if (original?.alignment) cell.attrs.alignment = original.alignment;
    cell.attrs.original = fingerprint(cell);
  }
  return table;
}

export function parseTypstGridCells(source, parseInline) {
  if (!/^\s*#grid\s*\(/.test(source) || !(/grid\.cell\s*\(/.test(source) || /\balign\s*:\s*center\b/.test(source))) return null;
  return parseGridStructure(source, parseInline);
}

export function parseTypstStackHorizontal(source, parseInline) {
  const call = callParts(source, "stack");
  if (!call) return null;
  let direction = "", spacing = false;
  const cells = [];
  for (const arg of call.args) {
    const part = trim(source, arg.from, arg.to);
    const raw = source.slice(part.from, part.to);
    const content = bracketContent(source, part.from, part.to, parseInline);
    if (content) { cells.push(content); continue; }
    const option = /^([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(raw);
    if (!option) return null;
    if (option[1] === "dir" && !direction) direction = option[2];
    else if (option[1] === "spacing" && !spacing && /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px|%|fr)$/.test(option[2])) spacing = true;
    else return null;
  }
  if (direction !== "ltr" || !spacing || cells.length < 2) return null;
  return layoutTable(source, "typst", "typst-grid", cells.length, cells, { callOpen: call.open, callClose: call.end });
}

export function parseTypstTitleBlock(source, parseInline) {
  const match = /^\s*#align\(\s*center\s*\)\s*\[\s*#text\(\s*size\s*:\s*(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)\s*\)\s*\[/.exec(source);
  if (!match) return null;
  const innerFrom = match[0].length - 1;
  const innerEnd = balancedGroupEnd(source, innerFrom, "[", "]");
  if (innerEnd == null || !/^\]\s*$/.test(source.slice(innerEnd))) return null;
  const title = source.slice(innerFrom + 1, innerEnd - 1);
  if (!title.trim() || /[#@$`]|\/\/|\/\*/.test(coverTypstLinks(title))) return null;
  const leading = source.slice(0, innerFrom + 1);
  const trailing = source.slice(innerEnd - 1);
  const paragraph = {
    type: "paragraph",
    attrs: { raw: source, format: "typst", leading, trailing, original: "" },
    content: parseInline(title) || [],
  };
  paragraph.attrs.original = fingerprint(paragraph);
  return paragraph;
}

export function parseTypstSubfiguresGrid(source, parseInline) {
  const call = callParts(source, "grid");
  if (!call) return null;
  const cells = [];
  let columns = null;
  for (const arg of call.args) {
    const part = trim(source, arg.from, arg.to);
    const raw = source.slice(part.from, part.to);
    const option = /^([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(raw);
    if (option) {
      if (option[1] === "columns" && columns == null && option[2] === "2") columns = 2;
      else if (option[1] === "gutter" && /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px|%)$/.test(option[2])) continue;
      else return null;
      continue;
    }
    if (source[part.from] !== "[") return null;
    const end = balancedGroupEnd(source, part.from, "[", "]");
    if (end !== part.to) return null;
    const insideFrom = part.from + 1, insideTo = end - 1;
    const inside = source.slice(insideFrom, insideTo);
    const figureAt = inside.indexOf("#figure(");
    if (figureAt < 0) {
      if (inside.trim()) return null;
      cells.push({ ...part, figureFrom: null, figureTo: null, figure: null });
      continue;
    }
    const figureFrom = insideFrom + figureAt;
    if (inside.slice(0, figureAt).trim()) return null;
    const figureSource = inside.slice(figureAt).trimEnd();
    const figureTo = figureFrom + figureSource.length;
    const figure = parseTypstCaptionFigure(figureSource, parseInline);
    if (!figure) return null;
    figure.attrs.src = /image\(\s*"([^"\r\n]+)"/.exec(figureSource)?.[1] || "";
    cells.push({ ...part, figureFrom, figureTo, figure });
  }
  if (columns !== 2 || cells.length !== 2 || cells.every(cell => !cell.figure)) return null;
  const container = {
    type: "container",
    attrs: { environment: "typst-subfigures-grid", raw: source, format: "typst", figureRanges: cells.map(({ figureFrom, figureTo }) => figureFrom == null ? null : [figureFrom, figureTo]), original: "" },
    content: cells.flatMap(cell => cell.figure ? [cell.figure] : []),
  };
  container.attrs.original = fingerprint(container);
  return container;
}
