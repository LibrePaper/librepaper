import { fingerprint } from "../prosemirror-shared/native.js";

const lineRecords = source => {
  const lines = [];
  for (let from = 0; from < source.length;) {
    let end = source.indexOf("\n", from);
    if (end < 0) end = source.length;
    const contentEnd = end > from && source[end - 1] === "\r" ? end - 1 : end;
    lines.push({ from, to: contentEnd, next: end < source.length ? end + 1 : end, text: source.slice(from, contentEnd) });
    from = end < source.length ? end + 1 : source.length;
  }
  return lines;
};

const dashRuns = text => [...text.matchAll(/-{3,}/g)].map(match => ({ from: match.index, to: match.index + match[0].length }));
const isRule = text => /^[ \t-]+$/.test(text) && dashRuns(text).length > 0;
const isFullRule = text => /^[ \t]*-{3,}[ \t]*$/.test(text);
const isMultiColumnRule = text => isRule(text) && dashRuns(text).length >= 2;
const isGridBorder = text => /^\+[=+:\-]+\+$/.test(text);

/**
 * The alignment of each grid column, and the border `rule` that gives it. Null when a colon stands
 * where Pandoc reads none: only the first border and the `=` borders may have them. The first `=`
 * border decides, or the first border in a table without one.
 */
function gridAlignments(lines) {
  const borders = lines.map(line => line.text).filter(isGridBorder);
  if (!borders.some(text => text.includes(":"))) return { rule: "", alignments: [] };
  if (!borders.every((text, index) => (index ? /^\+(?:(?::?=+:?\+)+|[+-]+)$/ : /^\+(?::?-+:?\+)+$/).test(text))) return null;
  const rule = borders.find((text, index) => index && text.includes("=")) || borders[0];
  return { rule, alignments: rule.slice(1, -1).split("+").map(part =>
    part.startsWith(":") ? part.endsWith(":") ? "center" : "left" : part.endsWith(":") ? "right" : "") };
}

// Pandoc finds columns by their position. A row with characters that may not be one column wide is only counted.
const meetsGridRule = (text, rule) => isGridBorder(text)
  ? text.replace(/[^+]/g, "-") === rule.replace(/[^+]/g, "-")
  : /[^ -\u02ff]/.test(text) || [...rule].every((char, at) => char !== "+" || text[at] === "|");

/** Preserve the actual horizontal rule suffix when a spanning cell is shortened. */
export function fitPandocGridCellLine(raw, replacement, fitFallback) {
  const rule = /\+(?:[-=]+\+)+$/.exec(raw)?.[0];
  if (rule && replacement.endsWith(rule)) {
    const difference = raw.length - replacement.length;
    const prefix = replacement.slice(0, -rule.length);
    if (difference > 0) return prefix + " ".repeat(difference) + rule;
    if (difference < 0) {
      const extra = -difference;
      const padding = / *$/.exec(prefix)?.[0].length || 0;
      if (padding >= extra) return prefix.slice(0, prefix.length - extra) + rule;
    }
  }
  return fitFallback(raw, replacement);
}

function makeCell(source, from, to, format, parseInline, header, alignment = "") {
  const left = Math.max(0, Math.min(source.length, from));
  const right = Math.max(left, Math.min(source.length, to));
  const raw = source.slice(left, right);
  const leading = /^[ \t]*/.exec(raw)[0];
  const trailing = /[ \t]*$/.exec(raw.slice(leading.length))[0];
  return { raw, from: left, to: right, header, alignment, leading, trailing, parseInline, format };
}

function cellFromSegments(source, lines, rangesByLine, column, format, parseInline, header, helpers) {
  const firstLine = lines[0], lastLine = lines.at(-1);
  const firstRange = rangesByLine[0][column], lastRange = rangesByLine.at(-1)[column];
  const from = firstLine.from + firstRange.from;
  const to = lastLine.from + lastRange.to;
  const raw = source.slice(from, to);
  if (lines.length === 1) {
    const leading = /^[ \t]*/.exec(raw)[0];
    const trailing = /[ \t]*$/.exec(raw.slice(leading.length))[0];
    return helpers.cellNode(raw, from, to, format, parseInline, {
      alignment: firstRange.alignment || "", header,
      ...(leading ? { leading } : {}), ...(trailing ? { trailing } : {}),
    });
  }
  const segments = lines.map((line, index) => {
    const range = rangesByLine[index][column];
    const segment = source.slice(line.from + range.from, line.from + range.to);
    const leading = /^[ \t]*/.exec(segment)[0];
    const trailing = /[ \t]*$/.exec(segment.slice(leading.length))[0];
    return { line, range, segment, leading, trailing,
      visible: segment.slice(leading.length, segment.length - trailing.length || segment.length) };
  });
  const content = [];
  for (let index = 0; index < segments.length; index++) {
    const current = segments[index];
    if (index) {
      const previous = segments[index - 1];
      const bridgeFrom = previous.line.from + previous.range.to - previous.trailing.length;
      const bridgeTo = current.line.from + current.range.from + current.leading.length;
      content.push({ type: "hard_break", attrs: { raw: source.slice(bridgeFrom, bridgeTo), format } });
    }
    content.push(...parseInline(current.visible, format));
  }
  const firstLeading = segments[0].leading;
  const lastTrailing = segments.at(-1).trailing;
  return helpers.cellNode(raw, from, to, format, parseInline, {
    alignment: firstRange.alignment || "", header,
    leading: firstLeading, trailing: lastTrailing,
  }, { leading: firstLeading, trailing: lastTrailing, text: segments[0].visible, content });
}

function rowFromRanges(source, line, ranges, format, parseInline, header, helpers) {
  const cells = ranges.map(range => {
    const cell = makeCell(source, line.from + range.from, line.from + range.to, format, parseInline, header, range.alignment || "");
    return helpers.cellNode(cell.raw, cell.from, cell.to, format, parseInline, {
      alignment: cell.alignment, header,
      ...(cell.leading ? { leading: cell.leading } : {}),
      ...(cell.trailing ? { trailing: cell.trailing } : {}),
    });
  });
  return helpers.rowNode(source.slice(line.from, line.to), cells, header);
}

function isContinuation(source, previous, line, rangesFor) {
  if (!previous?.lines?.length) return -1;
  const ranges = rangesFor(line);
  const nonEmpty = ranges.map((range, index) => source.slice(line.from + range.from, line.from + range.to).trim() ? index : -1).filter(index => index >= 0);
  // A continued cell owns the interstitial source between physical lines.
  // Restrict this bounded mapping to the final column so that it cannot cross
  // another cell's source range.
  if (nonEmpty.length !== 1 || nonEmpty[0] !== ranges.length - 1) return -1;
  const first = previous.lines[0], firstRanges = rangesFor(first);
  const prior = previous.lines.at(-1), priorRanges = rangesFor(prior);
  if (!source.slice(first.from + firstRanges[0].from, first.from + firstRanges[0].to).trim() ||
      !source.slice(prior.from + priorRanges.at(-1).from, prior.from + priorRanges.at(-1).to).trim()) return -1;
  return nonEmpty[0];
}

function groupedRows(source, lines, rangesFor) {
  const groups = [];
  for (const line of lines) {
    if (!line.text.trim()) { groups.push(null); continue; }
    let current = groups.at(-1);
    const column = isContinuation(source, current, line, rangesFor);
    if (current && column >= 1) {
      current.lines.push(line);
      current.continuationColumn = column;
    } else groups.push({ lines: [line], continuationColumn: -1 });
  }
  return groups.filter(Boolean);
}

function buildGroupedRow(source, group, rangesFor, format, parseInline, header, helpers) {
  const lines = group.lines;
  const first = lines[0];
  const firstRanges = rangesFor(first);
  const rangesByLine = lines.map(line => rangesFor(line));
  const cells = firstRanges.map((_, column) => {
    if (lines.length > 1 && column === group.continuationColumn) {
      return cellFromSegments(source, lines, rangesByLine, column, format, parseInline, header, helpers);
    }
    const range = firstRanges[column];
    const from = first.from + range.from, to = first.from + range.to;
    const raw = source.slice(from, to);
    const leading = /^[ \t]*/.exec(raw)[0];
    const trailing = /[ \t]*$/.exec(raw.slice(leading.length))[0];
    return helpers.cellNode(raw, from, to, format, parseInline, {
      alignment: range.alignment || "", header,
      ...(leading ? { leading } : {}), ...(trailing ? { trailing } : {}),
    });
  });
  const end = lines.at(-1).to;
  return helpers.rowNode(source.slice(first.from, end), cells, header);
}

function columnRanges(rule) {
  const runs = dashRuns(rule);
  if (runs.length < 2) return null;
  return runs.map((run, index) => ({ from: run.from, to: runs[index + 1]?.from ?? rule.length }));
}

function fixedLineRanges(line, columns) {
  return columns.map((column, index) => ({
    from: Math.min(column.from, line.text.length),
    to: Math.min(index + 1 < columns.length ? columns[index + 1].from : line.text.length, line.text.length),
  }));
}

function parseSimple(raw, format, parseInline, helpers) {
  const lines = lineRecords(raw);
  const first = lines.findIndex(line => line.text.trim());
  const lastNonblank = lines.findLastIndex(line => line.text.trim());
  const headerless = first >= 0 && isMultiColumnRule(lines[first].text) && lastNonblank > first + 1 &&
    isMultiColumnRule(lines[lastNonblank].text) && lines.slice(first + 1, lastNonblank).every(line => line.text.trim() && !isRule(line.text));
  if (headerless) {
    const columns = columnRanges(lines[first].text);
    if (!columns || columns.length < 2) return null;
    const rangesFor = line => fixedLineRanges(line, columns);
    const bodyLines = lines.slice(first + 1, lastNonblank);
    if (bodyLines.some(line => rangesFor(line).every(range => !raw.slice(line.from + range.from, line.from + range.to).trim()))) return null;
    const rows = bodyLines.map(line => rowFromRanges(raw, line, rangesFor(line), format, parseInline, false, helpers));
    return helpers.tableNode(raw, format, rows, { environment: "markdown-simple-table", rowEnding: raw.includes("\r\n") ? "\r\n" : "\n" });
  }
  const multiline = first >= 0 && isFullRule(lines[first]?.text || "") && lines[first + 1]?.text.trim() && isRule(lines[first + 2]?.text || "");
  let headerLine, ruleLine, bodyLines, environment;
  if (multiline) {
    headerLine = lines[first + 1];
    ruleLine = lines[first + 2];
    const last = lines.findLastIndex(line => line.text.trim());
    const footer = last > first + 2 && isFullRule(lines[last].text) ? last : last + 1;
    if (lines.slice(0, first).some(line => line.text.trim())) return null;
    bodyLines = lines.slice(first + 3, footer);
    environment = "markdown-multiline-table";
  } else {
    const separator = lines.findIndex((line, index) => index > 0 && isRule(line.text));
    if (separator < 1) return null;
    headerLine = lines[separator - 1];
    ruleLine = lines[separator];
    if (lines.slice(0, separator - 1).some(line => line.text.trim())) return null;
    const last = lines.findLastIndex(line => line.text.trim());
    bodyLines = lines.slice(separator + 1, last + 1);
    environment = "markdown-simple-table";
  }
  const columns = columnRanges(ruleLine.text);
  if (!columns || columns.length < 2) return null;
  const rangesFor = line => fixedLineRanges(line, columns);
  if (rangesFor(headerLine).some(range => !raw.slice(headerLine.from + range.from, headerLine.from + range.to).trim())) return null;
  const dataLines = bodyLines.filter(line => line.text.trim());
  if (!dataLines.length || dataLines.some(line => rangesFor(line).every(range => !raw.slice(line.from + range.from, line.from + range.to).trim()))) return null;
  const rows = [rowFromRanges(raw, headerLine, rangesFor(headerLine), format, parseInline, true, helpers)];
  for (const group of groupedRows(raw, bodyLines, rangesFor)) {
    rows.push(buildGroupedRow(raw, group, rangesFor, format, parseInline, false, helpers));
  }
  return helpers.tableNode(raw, format, rows, {
    environment, rowEnding: raw.includes("\r\n") ? "\r\n" : "\n",
  });
}

function splitGridRow(line, alignments = []) {
  if (!line.text.startsWith("|") || !line.text.endsWith("|")) return null;
  const ranges = [];
  let from = 1;
  for (let at = 1; at < line.text.length; at++) {
    if (line.text[at] !== "|") continue;
    ranges.push({ from, to: at, alignment: alignments[ranges.length] });
    if (at === line.text.length - 1) break;
    from = at + 1;
  }
  return ranges.length ? ranges : null;
}

function parseGrid(raw, format, parseInline, helpers) {
  const lines = lineRecords(raw);
  const first = lines.findIndex(line => line.text.trim());
  const last = lines.findLastIndex(line => line.text.trim());
  if (first < 0 || !isGridBorder(lines[first]?.text || "") || !isGridBorder(lines[last]?.text || "") ||
      lines.slice(0, first).some(line => line.text.trim())) return null;
  const table = lines.slice(first, last + 1), aligned = gridAlignments(table);
  if (!aligned || aligned.rule && !table.every(line => meetsGridRule(line.text, aligned.rule))) return null;
  const rows = [];
  const hasHeader = lines.slice(first + 1, last).some(line => isGridBorder(line.text) && line.text.includes("="));
  let header = hasHeader, columns = aligned.rule ? aligned.alignments.length : null;
  let physicalRows = [];
  const flushRows = () => {
    if (!physicalRows.length) return;
    const rangesFor = line => splitGridRow(line, aligned.alignments);
    for (const group of groupedRows(raw, physicalRows, rangesFor)) {
      rows.push(buildGroupedRow(raw, group, rangesFor, format, parseInline, header, helpers));
    }
    physicalRows = [];
  };
  for (const line of lines.slice(first + 1, last)) {
    if (isGridBorder(line.text)) {
      flushRows();
      if (line.text.includes("=")) header = false;
      continue;
    }
    const ranges = splitGridRow(line);
    if (!ranges) return null;
    if (columns == null) columns = ranges.length;
    if (ranges.length !== columns) return null;
    physicalRows.push(line);
  }
  flushRows();
  if (!rows.length || header) return null;
  return helpers.tableNode(raw, format, rows, {
    environment: "markdown-grid-table", rowEnding: raw.includes("\r\n") ? "\r\n" : "\n",
  });
}

// Bounded Pandoc grid parser for rows whose plus signs and vertical bars do
// not align at every column boundary. A missing vertical separator joins
// adjacent base columns into one editable cell; separator characters remain
// outside the cell's native source range.
function parseSpannedGrid(raw, format, parseInline, helpers) {
  const lines = lineRecords(raw);
  const first = lines.findIndex(line => line.text.trim());
  const last = lines.findLastIndex(line => line.text.trim());
  if (first < 0 || !isGridBorder(lines[first]?.text || "") || !isGridBorder(lines[last]?.text || "") ||
      lines.slice(0, first).some(line => line.text.trim())) return null;
  const table = lines.slice(first, last + 1), aligned = gridAlignments(table);
  if (!aligned) return null;
  const width = lines[first].text.length;
  const boundaries = [...new Set(lines.slice(first, last + 1).flatMap(line => {
    if (isGridBorder(line.text)) return [...line.text.matchAll(/\+/g)].map(match => match.index);
    return [...line.text.matchAll(/\+/g)].filter(match =>
      line.text.slice(Math.max(0, match.index - 2), match.index).endsWith("--") ||
      line.text.slice(match.index + 1, match.index + 3).startsWith("--"))
      .map(match => match.index);
  }))].sort((a, b) => a - b);
  if (boundaries.length < 3 || boundaries[0] !== 0 || boundaries.at(-1) !== width - 1 ||
      lines.slice(first, last + 1).some(line => line.text.length !== width)) return null;
  // Pandoc versions differ on an alignment that stands over several columns.
  if (aligned.rule && boundaries.length !== aligned.alignments.length + 1) return null;
  const parsedRows = [];
  const firstColumnRule = line => {
    const segment = line.text.slice(boundaries[0] + 1, boundaries[1]);
    return /^[ \t=-]+$/.test(segment) && /[-=]/.test(segment);
  };
  let header = !aligned.rule || table.slice(1, -1).some(line => isGridBorder(line.text) && line.text.includes("="));
  for (let lineIndex = first + 1; lineIndex < last; lineIndex++) {
    const line = lines[lineIndex];
    if (isGridBorder(line.text)) {
      if (line.text.includes("=")) header = false;
      continue;
    }
    if (line.text[0] !== "|" || !/[|+]$/.test(line.text)) return null;
    const cells = [];
    let lineHasContent = false;
    let hasMixedRule = false;
    let startIndex = boundaries.findIndex(position => line.text[position] === "|");
    if (startIndex < 0) return null;
    let start = startIndex;
    for (let boundaryIndex = startIndex + 1; boundaryIndex < boundaries.length; boundaryIndex++) {
      const position = boundaries[boundaryIndex];
      if (line.text[position] !== "|" && line.text[position] !== "+") continue;
      const from = line.from + boundaries[start] + 1;
      const to = line.from + position;
      const segment = raw.slice(from, to);
      const ruleSegment = /^[ \t-]+$/.test(segment) && segment.includes("-") &&
        line.text[boundaries[start]] === "+" && line.text[position] === "+";
      hasMixedRule ||= ruleSegment;
      if (!ruleSegment) {
        lineHasContent ||= Boolean(segment.trim());
        cells.push({ column: start, span: boundaryIndex - start, from, to, raw: segment,
          range: { from: boundaries[start] + 1, to: position, alignment: aligned.alignments[start] } });
      }
      start = boundaryIndex;
    }
    if (cells.length && lineHasContent) parsedRows.push({ line, lineIndex, cells, header, hasMixedRule });
  }
  if (!parsedRows.length) return null;
  const rows = [];
  const makeCells = (items, isHeader) => items.map(item => helpers.cellNode(item.raw, item.from, item.to, format, parseInline, {
    alignment: item.range.alignment || "", header: isHeader, ...(item.span > 1 ? { colspan: item.span } : {}),
  }));
  for (let rowIndex = 0; rowIndex < parsedRows.length; rowIndex++) {
    const current = parsedRows[rowIndex];
    const mixed = parsedRows[rowIndex + 1];
    const continuation = parsedRows[rowIndex + 2];
    const spanCell = mixed?.cells[0], continuationCell = continuation?.cells[0];
    const mergeFirstColumn = !current.header && current.cells.length >= 2 && !current.cells[0].raw.trim() &&
      mixed?.hasMixedRule && mixed.cells.length === 1 && mixed.cells[0].column === 0 && mixed.cells[0].raw.trim() &&
      continuation && !continuation.header && continuation.cells.length >= 2 && continuationCell.column === 0 &&
      current.cells.slice(1).every(cell => cell.raw.trim());
    if (mergeFirstColumn) {
      const closingLine = lines.findIndex((line, index) => index > current.lineIndex && firstColumnRule(line));
      if (closingLine < 0) return null;
      const spanGroupRows = parsedRows.filter(row => row.lineIndex >= current.lineIndex && row.lineIndex < closingLine && !row.header);
      const spanRows = spanGroupRows.filter(row => !row.hasMixedRule).length;
      if (spanRows < 2) return null;
      const unexpectedFirstColumnText = spanGroupRows.some(row => row !== current && row !== mixed && row !== continuation &&
        row.cells.some(cell => cell.column === 0 && cell.raw.trim()));
      if (unexpectedFirstColumnText) {
        rows.push(helpers.rowNode(current.line.text, makeCells(current.cells, false), false));
        continue;
      }
      const rangesByLine = [[], []];
      rangesByLine[0][0] = spanCell.range;
      rangesByLine[1][0] = continuationCell.range;
      const merged = cellFromSegments(raw, [mixed.line, continuation.line], rangesByLine, 0, format, parseInline, false, helpers);
      merged.attrs.rowspan = spanRows;
      merged.attrs.original = fingerprint(merged);
      const firstRow = [merged, ...makeCells(current.cells.slice(1), false)];
      rows.push(helpers.rowNode(current.line.text, firstRow, false));
      for (let nextIndex = rowIndex + 1; nextIndex < parsedRows.length && parsedRows[nextIndex].lineIndex < closingLine; nextIndex++) {
        const row = parsedRows[nextIndex];
        if (row.hasMixedRule) continue;
        const remaining = row.cells.filter(cell => cell.column > 0);
        if (!remaining.length) continue;
        rows.push(helpers.rowNode(row.line.text, makeCells(remaining, false), false));
      }
      const lastConsumed = parsedRows.findLastIndex(row => row.lineIndex < closingLine);
      if (lastConsumed < rowIndex) return null;
      rowIndex = lastConsumed;
      continue;
    }
    rows.push(helpers.rowNode(current.line.text, makeCells(current.cells, current.header), current.header));
  }
  return helpers.tableNode(raw, format, rows, {
    environment: "markdown-grid-table", rowEnding: raw.includes("\r\n") ? "\r\n" : "\n",
  });
}

/** Parse the bounded simple, multiline and grid forms of Pandoc tables. */
export function parsePandocTable(raw, format, parseInline, helpers) {
  if (format !== "markdown" && format !== "quarto") return null;
  const grid = parseGrid(raw, format, parseInline, helpers);
  if (grid) return grid;
  const spanned = parseSpannedGrid(raw, format, parseInline, helpers);
  if (spanned) return spanned;
  return parseSimple(raw, format, parseInline, helpers);
}
