import { Mapping } from "prosemirror-transform";
import { serializeHtmlTable } from "./markdown-html-table.js";
import { longtableCaptionCell, longtableCellInline, parseLongtableRows } from "./latex-longtable.js";
import { Plugin } from "prosemirror-state";
import { TextSelection } from "prosemirror-state";
import { escapeNativeText, fingerprint, markdownTextSourceOffsets, minimalChange } from "./native.js";
import { layoutTypstSpanCells, scanTypstTableSpanCell } from "./typst-table-spans.js";
import { typstRotatedLabel, typstRotatePresentation } from "./typst-rotate-cells.js";
import { fitPandocGridCellLine, parsePandocTable } from "./pandoc-tables.js";
import { parseLatexColumnSpec, parseLatexTableStructure } from "./latex-tables.js";
import { applyTypstGridVlines, parseTypstGridVline } from "./typst-grid-lines.js";
import { controlWordGap } from "./latex-control-word.js";
import { followsRowEnd, guardedLatexCell, opensWithStar } from "./latex-row-guard.js";
import { escapedCharacter } from "./escaped-text.js";

const textNode = text => text ? { type: "text", text } : null;
const cellBreak = (source, at) => {
  const lineEnd = source.indexOf("\n", at);
  return lineEnd < 0 ? source.length : lineEnd;
};
const trimRange = (source, from, to) => {
  let start = from, end = to;
  while (start < end && /[ \t\r\n]/.test(source[start])) start++;
  while (end > start && /[ \t\r\n]/.test(source[end - 1])) end--;
  return { start, end, leading: source.slice(from, start), trailing: source.slice(end, to) };
};
const emptyInline = source => source ? [textNode(source)] : [];
function cellNode(raw, sourceFrom, sourceTo, format, parseInline, extra = {}, mapping = null) {
  const trimmed = trimRange(raw, 0, raw.length);
  const blankPipe = ["markdown", "quarto"].includes(format) && /^[ \t]+$/.test(raw);
  const leading = mapping?.leading ?? (blankPipe ? raw.slice(0, 1) : trimmed.leading);
  const trailing = mapping?.trailing ?? (blankPipe ? raw.slice(1) : trimmed.trailing);
  const visible = mapping?.text ?? raw.slice(trimmed.start, trimmed.end);
  const content = mapping?.content ?? parseInline(visible, format);
  const paragraph = {
    type: "paragraph",
    attrs: { raw, format, leading, trailing },
    content: (content?.length ? content : emptyInline(visible)).filter(Boolean),
  };
  const visibleText = paragraph.content.map(child => child.type === "text" ? child.text : "\ufffc").join("");
  const cell = {
    type: "table_cell",
    attrs: {
      raw, format, sourceFrom, sourceTo,
      visibleText, alignment: "", header: false,
      colspan: null, rowspan: null, coveredByRowspan: null, stroke: null,
      original: fingerprint({ type: "table_cell", attrs: { ...extra }, content: [paragraph] }),
      ...extra,
    },
    content: [paragraph],
  };
  // The fingerprint is computed from the final schema attributes at runtime.
  cell.attrs.original = fingerprint(cell);
  return cell;
}

function rowNode(raw, cells, header = false, ruleAfter = false, extra = {}) {
  return { type: "table_row", attrs: { raw, header, ...(ruleAfter ? { ruleAfter: true } : {}), ...extra }, content: cells };
}

function tableNode(raw, format, rows, attrs = {}) {
  return {
    type: "table",
    attrs: { raw, format, environment: attrs.environment || "", leading: attrs.leading || "", trailing: attrs.trailing || "", original: "", ...attrs },
    content: rows,
  };
}

export { cellNode, rowNode, tableNode };

function typstFillCss(fill) {
  if (typeof fill !== "string") return "";
  const lighten = /^([A-Za-z][\w-]*)\.lighten\(\s*(\d+(?:\.\d+)?)%\s*\)$/.exec(fill);
  if (lighten) return `color-mix(in srgb, ${lighten[1]} ${100 - Number(lighten[2])}%, white)`;
  return /^[A-Za-z][\w-]*$/.test(fill) ? fill : "";
}

function typstCellStrokeCss(stroke) {
  if (typeof stroke !== "string") return "";
  const match = /^\((top|right|bottom|left):\s*((?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px))\s*\+\s*(black|white|red|blue|green|gray|grey)\)$/.exec(stroke);
  return match ? `border-${match[1]}: ${match[2]} solid ${match[3]}` : "";
}

function safeTypstTableOption(value) {
  if (/^(?:gutter|column-gutter|row-gutter)\s*:\s*(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)$/.test(value)) return true;
  if (/^inset\s*:\s*\(\s*x\s*:\s*(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)\s*,\s*y\s*:\s*(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)\s*\)$/.test(value)) return true;
  if (/^stroke\s*:\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)\s*=>\s*if\s+\2\s*==\s*0\s*\{\s*\(bottom:\s*(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)\)\s*\}$/.test(value)) return true;
  const fill = /^fill\s*:\s*\((.*)\)$/.exec(value);
  if (fill) {
    const parts = splitTypstArgs(fill[1], 0, fill[1].length);
    return Boolean(parts?.length && parts.every(part => {
      const item = fill[1].slice(part.from, part.to).trim();
      return /^(?:white|black|red|blue|green|gray|grey|[A-Za-z][\w-]*|luma\(\s*\d{1,3}\s*\))$/.test(item);
    }));
  }
  return false;
}

function splitPipeRow(line, base) {
  const end = line.endsWith("\r") ? line.length - 1 : line.length;
  const indentation = /^[ \t]*/.exec(line)?.[0].length || 0;
  const start = line[indentation] === "|" ? indentation + 1 : 0;
  const cells = [];
  let cellStart = start, escaped = false;
  for (let i = start; i < end; i++) {
    const char = line[i];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char !== "|") continue;
    cells.push({ from: base + cellStart, to: base + i, raw: line.slice(cellStart, i) });
    cellStart = i + 1;
  }
  if (cellStart < end || line[end - 1] !== "|") cells.push({ from: base + cellStart, to: base + end, raw: line.slice(cellStart, end) });
  const singleColumnPipes = line[indentation] === "|" && line[end - 1] === "|" && cells.length === 1;
  return cells.length >= 2 || singleColumnPipes ? cells : null;
}

/** Which outer pipes a row's source line leaves out; a row need not match its header. */
export function missingOuterPipes(line) {
  return { left: !/^[ \t]*\|/.test(line), right: !/(?:^|[^\\])(?:\\\\)*\|\r?$/.test(line) };
}

function parsePipeTable(raw, format, parseInline, base) {
  const trailing = raw.match(/\s*$/)?.[0] || "";
  const bodyEnd = raw.length - trailing.length;
  const lines = [];
  let offset = base;
  while (offset < bodyEnd) {
    const end = cellBreak(raw, offset);
    const line = raw.slice(offset, end);
    if (line.trim()) lines.push({ line, from: offset });
    offset = end < bodyEnd ? end + 1 : bodyEnd;
  }
  if (lines.length < 2) return null;
  const headers = splitPipeRow(lines[0].line, lines[0].from);
  const divider = splitPipeRow(lines[1].line, lines[1].from);
  if (!headers || !divider || !headers.length || divider.length !== headers.length) return null;
  const alignments = divider.map(cell => {
    const value = cell.raw.trim();
    if (!/^:?-{3,}:?$/.test(value)) return null;
    return value.startsWith(":") && value.endsWith(":") ? "center" : value.endsWith(":") ? "right" : value.startsWith(":") ? "left" : "";
  });
  if (alignments.some(value => value == null)) return null;
  const rows = [];
  const buildRow = (line, row, header = false) => {
    if (!row || row.length !== headers.length) return null;
    const cells = row.map((range, index) => {
      const rawCell = range.raw;
      const clean = trimRange(rawCell, 0, rawCell.length);
      return cellNode(rawCell, range.from, range.to, format, parseInline, {
        alignment: alignments[index], leading: clean.leading, trailing: clean.trailing, header,
      });
    });
    return rowNode(line, cells, header);
  };
  const header = buildRow(lines[0].line, headers, true);
  if (!header) return null;
  rows.push(header);
  for (let i = 2; i < lines.length; i++) {
    const parsed = splitPipeRow(lines[i].line, lines[i].from);
    const row = buildRow(lines[i].line, parsed, false);
    if (!row) return null;
    rows.push(row);
  }
  const sepFrom = lines[1].from, sepTo = sepFrom + lines[1].line.length;
  return tableNode(raw, format, rows, {
    separator: raw.slice(sepFrom, sepTo), separatorFrom: sepFrom, separatorTo: sepTo,
    rowEnding: raw.includes("\r\n") ? "\r\n" : "\n", outerPipes: lines[0].line.trimStart().startsWith("|") && lines[0].line.trimEnd().endsWith("|"),
  });
}

const mathEnvironment = /^\\(begin|end)\s*\{(?:[pbBvV]?matrix|smallmatrix|cases|array|aligned|gathered|split)\*?\}/;

// Deliberately bounded header form: one literal centered column only.
function nestedHeader(source) {
  const match = /^\\begin\{tabular\}\{@\{\}c@\{\}\}((?:\\[%#&_$ {}]|\\\\|[^\\%&{}$#_])*)\\end\{tabular\}/.exec(source);
  if (!match || /\\\\\s*\[/.test(match[1])) return null;
  const opening = String.raw`\begin{tabular}{@{}c@{}}`;
  return { length: match[0].length, opening: opening.length, body: match[1] };
}

/**
 * Whether a table body holds a construct the cells cannot show: an unescaped `%`,
 * a row end with a length, or an environment outside an inline formula. Inside
 * braces or a formula's environment, `\\[2pt]` is not a row end.
 */
function hasUnsupportedTexBody(body) {
  let depth = 0, math = false, environments = false;
  for (let i = 0; i < body.length; i++) {
    const nested = body.startsWith("\\begin{tabular}", i) && nestedHeader(body.slice(i));
    if (nested) { i += nested.length - 1; continue; }
    const char = body[i];
    if (char === "%") return true;
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === "$") {
      if (body[i + 1] === "$") i++;
      else math = !math;
    } else if (char === "\\") {
      if (body[i + 1] === "\\" && depth === 0 && /^\*?\s*\[/.test(body.slice(i + 2))) return true;
      if (/^\\(?:begin|end)\s*\{/.test(body.slice(i, i + 20))) {
        const environment = math && mathEnvironment.exec(body.slice(i));
        if (!environment) return true;
        environments = true;
        depth += environment[1] === "begin" ? 1 : -1;
        i += environment[0].length - 1;
      } else i++;
    }
  }
  // An unclosed formula is not an atom, so its environment would leak out as text.
  return math && environments;
}

function splitTexCells(source, start, end, tabularray = false) {
  const rows = [];
  let rowStart = start, cellStart = start, depth = 0, escaped = false;
  let cells = [], rowHeader = false;
  const skipRules = from => {
    let at = from;
    while (at < end) {
      const whitespace = /^[ \t\r\n]*/.exec(source.slice(at))[0].length;
      const afterSpace = at + whitespace;
      if (tabularray && source.startsWith("\\SetRow{font=\\bfseries}", afterSpace)) {
        rowHeader = true;
        at = afterSpace + "\\SetRow{font=\\bfseries}".length;
        continue;
      }
      const rule = /^\\(?:hline|hdashline|toprule|midrule|bottomrule|addlinespace|cline|cmidrule)\b/.exec(source.slice(afterSpace));
      if (!rule) return afterSpace;
      at = afterSpace + rule[0].length;
      if (["\\addlinespace", "\\hdashline"].includes(rule[0]) && source[at] === "[") {
        const optionEnd = balancedEnd(source, at, "[", "]");
        if (optionEnd == null || optionEnd > end) return afterSpace;
        at = optionEnd;
      }
      // `\cline{...}` and booktabs' `\cmidrule(lr){...}` are structural
      // row separators. Keep them in the untouched source between cells,
      // while accepting their full spelling here so adjacent cells remain
      // editable.
      if (rule[0] === "\\cline" || rule[0] === "\\cmidrule") {
        if (rule[0] === "\\cmidrule" && source[at] === "(") {
          const optionEnd = balancedEnd(source, at, "(", ")");
          if (optionEnd == null || optionEnd > end) return afterSpace;
          at = optionEnd;
        }
        while (/[ \t]/.test(source[at] || "")) at++;
        if (source[at] !== "{") return afterSpace;
        const rangeEnd = balancedEnd(source, at, "{", "}");
        if (rangeEnd == null || rangeEnd > end) return afterSpace;
        at = rangeEnd;
      }
    }
    return at;
  };
  rowStart = cellStart = skipRules(start);
  const finishCell = at => { cells.push({ from: cellStart, to: at, raw: source.slice(cellStart, at) }); cellStart = at + 1; };
  const finishRow = (at, explicit = false) => {
    if (cellStart <= at || cells.length) cells.push({ from: cellStart, to: at, raw: source.slice(cellStart, at) });
    // A row with `&` or a closing `\\` exists even when every cell is empty.
    // skipRules consumes rules, so a blank tail before `\end` is not a row.
    if (explicit || cells.length > 1 || cells.some(cell => cell.raw.trim())) rows.push({ from: rowStart, to: at, raw: source.slice(rowStart, at), cells, header: rowHeader });
    rowHeader = false;
    cells = []; rowStart = at; cellStart = at;
  };
  for (let i = start; i < end; i++) {
    const nested = !escaped && source.startsWith("\\begin{tabular}", i) && nestedHeader(source.slice(i, end));
    if (nested) { i += nested.length - 1; continue; }
    const char = source[i];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") {
      const rowEnd = /^(?:\\\\|\\tabularnewline\b)\*?/.exec(source.slice(i));
      if (rowEnd && depth === 0) {
        finishRow(i, true);
        // The star of `\\*` belongs to the row end, not to the next cell.
        i += rowEnd[0].length - 1;
        rowStart = cellStart = skipRules(i + 1);
        i = rowStart - 1;
      } else {
        // The `&` and `\\` of a formula's own environment belong to the formula.
        const environment = mathEnvironment.exec(source.slice(i, i + 40));
        if (environment) {
          depth += environment[1] === "begin" ? 1 : -1;
          if (depth < 0) return null;
          i += environment[0].length - 1;
        } else escaped = true;
      }
      continue;
    }
    if (char === "{") depth++;
    else if (char === "}") { if (--depth < 0) return null; }
    else if (char === "&" && depth === 0) finishCell(i);
  }
  if (depth !== 0) return null;
  finishRow(end);
  return rows;
}

function parseLatexMulticolumn(raw) {
  let at = /^[ \t]*/.exec(raw)[0].length;
  const command = /^\\multicolumn\b/.exec(raw.slice(at));
  if (!command) return null;
  at += command[0].length;
  const group = () => {
    while (/[ \t\r\n]/.test(raw[at] || "")) at++;
    if (raw[at] !== "{") return null;
    const end = balancedEnd(raw, at, "{", "}");
    if (end == null) return null;
    const result = { from: at, to: end, text: raw.slice(at + 1, end - 1) };
    at = end;
    return result;
  };
  const spanGroup = group();
  const alignmentGroup = group();
  const contentGroup = group();
  if (!spanGroup || !alignmentGroup || !contentGroup || raw.slice(at).trim()) return null;
  const colspan = Number(spanGroup.text.trim());
  const alignmentSpec = alignmentGroup.text.trim();
  if (!Number.isInteger(colspan) || colspan < 1 || !/^\|*[lcr]\|*$/.test(alignmentSpec)) return null;
  const alignmentColumn = [...alignmentSpec].find(char => /[lcr]/.test(char));
  const alignment = ({ l: "left", c: "center", r: "right" })[alignmentColumn];
  const contentLeading = /^[ \t]*/.exec(contentGroup.text)[0];
  const contentTrailing = /[ \t]*$/.exec(contentGroup.text.slice(contentLeading.length))[0];
  const visible = contentGroup.text.slice(contentLeading.length, contentGroup.text.length - contentTrailing.length || contentGroup.text.length);
  return {
    colspan,
    alignment,
    mapping: {
      leading: raw.slice(0, contentGroup.from + 1) + contentLeading,
      text: visible,
      trailing: contentTrailing + raw.slice(contentGroup.to - 1),
    },
  };
}

function parseLatexMultirow(raw) {
  let at = /^[ \t]*/.exec(raw)[0].length;
  const command = /^\\multirow\b/.exec(raw.slice(at));
  if (!command) return null;
  at += command[0].length;
  while (/[ \t]/.test(raw[at] || "")) at++;
  let vertical = "";
  if (raw[at] === "[") {
    const end = balancedEnd(raw, at, "[", "]");
    if (end == null) return null;
    vertical = raw.slice(at, end);
    at = end;
  }
  const group = () => {
    while (/[ \t\r\n]/.test(raw[at] || "")) at++;
    if (raw[at] !== "{") return null;
    const end = balancedEnd(raw, at, "{", "}");
    if (end == null) return null;
    const item = { from: at, to: end, value: raw.slice(at + 1, end - 1) };
    at = end;
    return item;
  };
  const rows = group(), width = group(), content = group();
  if (!rows || !/^\d+$/.test(rows.value.trim()) || Number(rows.value.trim()) < 1 || !width || !(width.value.trim() === "*" || /^\d+(?:\.\d+)?(?:pt|mm|cm|in|em|ex)$/.test(width.value.trim())) || !content || raw.slice(at).trim()) return null;
  const leading = /^[ \t]*/.exec(content.value)[0];
  const trailing = /[ \t]*$/.exec(content.value)[0];
  const visible = content.value.slice(leading.length, content.value.length - trailing.length || content.value.length);
  return {
    rowspan: Number(rows.value.trim()),
    mapping: {
      leading: raw.slice(0, content.from + 1) + leading,
      text: visible,
      trailing: trailing + raw.slice(content.to - 1),
    },
    vertical,
  };
}

function parseLatexCellWrapper(raw, parseInline) {
  const prefix = /^\s*/.exec(raw)[0].length;
  const nested = nestedHeader(raw.slice(prefix));
  if (nested && !raw.slice(prefix + nested.length).trim()) {
    const from = prefix + nested.opening;
    const { start, end } = trimRange(raw, from, from + nested.body.length);
    const text = raw.slice(start, end);
    const content = parseInline(text, "latex");
    if (content.some(item => !["text", "hard_break"].includes(item.type) && escapedCharacter(item, "latex") == null)) return null;
    return { leading: raw.slice(0, start), trailing: raw.slice(end), text, content };
  }
  const leading = /^[ \t]*/.exec(raw)[0];
  let at = leading.length;
  const command = /^\\(makecell|thead)\b/.exec(raw.slice(at));
  if (!command) return null;
  const name = command[1];
  at += command[0].length;
  while (/[ \t]/.test(raw[at] || "")) at++;
  if (raw[at] === "[") {
    if (name !== "makecell") return null;
    const end = balancedEnd(raw, at, "[", "]");
    if (end == null || !/^[clr]$/.test(raw.slice(at + 1, end - 1).trim())) return null;
    at = end;
  }
  while (/[ \t\r\n]/.test(raw[at] || "")) at++;
  if (raw[at] !== "{") return null;
  const bodyEnd = balancedEnd(raw, at, "{", "}");
  if (bodyEnd == null || raw.slice(bodyEnd).trim()) return null;
  const { start, end } = trimRange(raw, at + 1, bodyEnd - 1);
  const visible = raw.slice(start, end);
  const content = parseInline(visible, "latex");
  if (!content.length || content.some(item => !["text", "hard_break", "literal"].includes(item.type) && escapedCharacter(item, "latex") == null)) return null;
  return {
    leading: raw.slice(0, start),
    text: visible,
    trailing: raw.slice(end),
    content,
  };
}

function parseLatexTable(raw, format, parseInline, base) {
  const structure = parseLatexTableStructure(raw);
  if (!structure) return null;
  const longtable = structure.environment === "longtable";
  if (longtable && structure.wrapper) return null;
  if (longtable) parseInline = longtableCellInline(parseInline);
  const tableBody = raw.slice(base || structure.bodyStart, structure.closeStart);
  // The star of a `\\*` row end would otherwise start the next cell.
  if (longtable && /\\\\\s*\*/.test(tableBody)) return null;
  if (hasUnsupportedTexBody(tableBody)) return null;
  const columnAlignments = structure.columnAlignments || parseLatexColumnSpec(structure.columnSpec);
  if (!columnAlignments) return null;
  const rows = longtable ? parseLongtableRows(raw, base || structure.bodyStart, structure.closeStart, splitTexCells) : splitTexCells(raw, structure.bodyStart, structure.closeStart, structure.environment === "tblr");
  if (!rows?.length) return null;
  const parsedRows = [];
  for (const row of rows) {
    // A blank row without a cell for every column, such as a bare `\\`, is
    // only vertical space: it stays in the source between rows.
    if (row.cells.length !== columnAlignments.length && row.cells.every(cell => !cell.raw.trim())) continue;
    const cells = [];
    let column = 0;
    for (let cellIndex = 0; cellIndex < row.cells.length; cellIndex++) {
      const range = row.cells[cellIndex];
      const setCell = structure.environment === "tblr" && /^\s*\\SetCell\[c=([1-9]\d*)\]\{([lcr])\}([ \t]*)/.exec(range.raw);
      let setSpan = null;
      if (setCell) {
        const colspan = Number(setCell[1]);
        if (!Number.isSafeInteger(colspan) || colspan > columnAlignments.length) return null;
        for (let offset = 1; offset < colspan; offset++) {
          if (!row.cells[cellIndex + offset] || row.cells[cellIndex + offset].raw.trim()) return null;
        }
        const body = range.raw.slice(setCell[0].length);
        const trailing = /\s*$/.exec(body)[0];
        setSpan = { colspan, alignment: ({ l: "left", c: "center", r: "right" })[setCell[2]], mapping: { leading: setCell[0], text: body.slice(0, body.length - trailing.length), trailing } };
        cellIndex += colspan - 1;
      }
      const caption = longtable && /^\s*\\caption/.test(range.raw);
      const multicolumn = setSpan || (caption ? longtableCaptionCell(range.raw, columnAlignments.length) : parseLatexMulticolumn(range.raw));
      if (caption && !multicolumn) return null;
      if (/^[ \t]*\\multicolumn\b/.test(range.raw) && !multicolumn) return null;
      const multirow = !multicolumn && parseLatexMultirow(range.raw);
      if (/^[ \t]*\\multirow\b/.test(range.raw) && !multirow) return null;
      const span = multicolumn?.colspan || 1;
      if (column + span > columnAlignments.length) return null;
      const alignment = multicolumn?.alignment || columnAlignments[column];
      const wrapper = !multicolumn && !multirow ? parseLatexCellWrapper(range.raw, parseInline) : null;
      if (/\\begin\{tabular\}/.test(range.raw) && !wrapper) return null;
      cells.push(cellNode(range.raw, range.from - base, range.to - base, format, parseInline, {
        alignment, header: Boolean(row.header), ...(multicolumn ? { colspan: multicolumn.colspan } : {}), ...(multirow ? { rowspan: multirow.rowspan } : {}),
        ...(multicolumn || multirow ? { leading: (multicolumn || multirow).mapping.leading, trailing: (multicolumn || multirow).mapping.trailing } : {}),
      }, (multicolumn || multirow)?.mapping || wrapper || (cells.length ? null : guardedLatexCell(range.raw))));
      column += span;
    }
    // An omitted trailing tblr cell has no source range and must not be editable.
    if (column !== columnAlignments.length && !(structure.environment === "tblr" && cells.some(cell => cell.attrs.colspan > 1))) return null;
    parsedRows.push(rowNode(row.raw, cells, row.header, false, row.footer ? { footer: true } : {}));
  }
  if (!parsedRows.length) return null;
  const coveredUntil = Array(columnAlignments.length).fill(-1);
  for (let rowIndex = 0; rowIndex < parsedRows.length; rowIndex++) {
    let column = 0;
    const cells = parsedRows[rowIndex].content;
    for (const cell of cells) {
      const span = cell.attrs.colspan || 1;
      for (let offset = 0; offset < span; offset++) {
        const covered = coveredUntil[column + offset] >= rowIndex;
        if (covered) {
          if (cell.attrs.raw.trim()) return null;
          cell.attrs.coveredByRowspan = true;
        }
        if (cell.attrs.rowspan > 1) coveredUntil[column + offset] = Math.max(coveredUntil[column + offset], rowIndex + cell.attrs.rowspan - 1);
      }
      cell.attrs.original = fingerprint(cell);
      column += span;
    }
  }
  return tableNode(base ? raw.slice(base, structure.closeStart) : raw, format, parsedRows, {
    environment: structure.environment, columnSpec: structure.columnSpec, openEnd: Math.max(0, structure.openEnd - base), closeStart: structure.closeStart - base,
    ...(structure.spacing?.latexArrayStretch ? { latexArrayStretch: structure.spacing.latexArrayStretch } : {}),
    ...(structure.spacing?.latexTabColSep ? { latexTabColSep: structure.spacing.latexTabColSep } : {}),
  });
}

function balancedEnd(source, start, open, close) {
  let depth = 0, escaped = false;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === open) depth++;
    else if (char === close && --depth === 0) return i + 1;
  }
  return null;
}

export function splitTypstArgs(source, from, to) {
  const result = [];
  let start = from, square = 0, paren = 0, brace = 0, quote = false, escaped = false;
  for (let i = from; i < to; i++) {
    const char = source[i];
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
    else if (char === "," && !square && !paren && !brace) { result.push({ from: start, to: i }); start = i + 1; }
    if (square < 0 || paren < 0 || brace < 0) return null;
  }
  if (quote || square || paren || brace) return null;
  if (source.slice(start, to).trim()) result.push({ from: start, to });
  return result;
}

/** One-line `[...]` cell between trimmed bounds, or null. */
function typstBracketCell(raw, from, to, format, parseInline, base, header = false) {
  const trimmed = trimRange(raw, from, to);
  if (raw[trimmed.start] !== "[") {
    // A code-mode `rotate(...)[...]` is the only other cell with a literal body.
    const content = raw.slice(trimmed.start, trimmed.end);
    const rotated = typstRotatedLabel(content, true, parseInline, format);
    return rotated && cellNode(content, trimmed.start - base, trimmed.end - base, format, parseInline, { alignment: "", header, ...rotated.attrs }, rotated.mapping);
  }
  if (balancedEnd(raw, trimmed.start, "[", "]") !== trimmed.end) return null;
  const innerFrom = trimmed.start + 1, innerTo = trimmed.end - 1;
  const multiline = raw.slice(innerFrom, innerTo);
  if (multiline.includes("\n")) {
    const cell = typstListBracketCell(raw, innerFrom, innerTo, format, parseInline, base, header);
    if (cell) return cell;
    return null;
  }
  const rotated = typstRotatedLabel(multiline, false, parseInline, format);
  return cellNode(raw.slice(innerFrom, innerTo), innerFrom - base, innerTo - base, format, parseInline, { alignment: "", header, ...rotated?.attrs }, rotated?.mapping);
}

// A conservative editable projection for literal bullet lists inside a table
// cell. The marker/indent/newline between items is carried by a hard_break
// atom, so typing in prose never rewrites the native list spelling.
function typstListBracketCell(raw, from, to, format, parseInline, base, header) {
  const content = raw.slice(from, to);
  const lines = [];
  let offset = 0;
  while (offset < content.length) {
    const newline = content.indexOf("\n", offset);
    const carriage = content.indexOf("\r", offset);
    const stop = [newline, carriage].filter(index => index >= 0).reduce((left, right) => Math.min(left, right), content.length);
    let after = stop;
    if (content[stop] === "\r" && content[stop + 1] === "\n") after += 2;
    if (after === stop && stop < content.length) after++;
    lines.push({ start: offset, text: content.slice(offset, stop), end: stop, after });
    offset = after;
  }
  const first = lines.findIndex(line => line.text.trim());
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].text.trim()) last--;
  if (first < 0 || last - first < 1 || lines.slice(first, last + 1).some(line => !line.text.trim())) return null;
  const items = [];
  let continuationIndent = null;
  for (let index = first; index <= last; index++) {
    const line = lines[index];
    const item = /^([ \t]*-[ \t]+)(.+)$/.exec(line.text);
    if (!item) return null;
    if (index > first) {
      const indent = /^([ \t]*)/.exec(line.text)[0];
      continuationIndent ??= indent;
      if (indent !== continuationIndent) return null;
    }
    const text = item[2];
    if (!text.trim()) return null;
    items.push({ text, textFrom: line.start + item[1].length, textTo: line.end });
  }
  const inline = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const parsed = parseInline(item.text, format);
    if (!parsed?.length) return null;
    inline.push(...parsed);
    if (index + 1 < items.length) {
      const next = items[index + 1];
      const rawSeparator = content.slice(item.textTo, next.textFrom);
      if (!rawSeparator || !/^(?:\r\n|\n|\r)[ \t]*-[ \t]+$/.test(rawSeparator)) return null;
      inline.push({ type: "hard_break", attrs: { raw: rawSeparator, format: "typst" } });
    }
  }
  const firstLine = lines[first];
  const firstPrefix = /^([ \t]*-[ \t]+)/.exec(firstLine.text)?.[1];
  if (!firstPrefix) return null;
  const mapping = {
    leading: content.slice(0, firstLine.start) + firstPrefix,
    trailing: content.slice(lines[last].end),
    content: inline,
  };
  return cellNode(content, from - base, to - base, format, parseInline, { alignment: "", header }, mapping);
}

const typstTrackSize = /^(?:auto|\d+(?:\.\d+)?(?:fr|pt|em|cm|mm|in|%))$/;
const typstLength = /^\d+(?:\.\d+)?(?:pt|em|cm|mm|in|%)$/;
const typstGridOptions = new Set(["columns", "gutter", "column-gutter", "row-gutter", "align"]);

/** Trimmed item texts of a parenthesized tuple between bounds, or null. Empty items are declined. */
function typstTupleItems(raw, from, to) {
  if (raw[from] !== "(" || balancedEnd(raw, from, "(", ")") !== to) return null;
  const inner = raw.slice(from + 1, to - 1).trim().replace(/,$/, "");
  if (!inner || /(^|,)\s*(?=,|$)/.test(inner)) return null;
  const args = splitTypstArgs(raw, from + 1, to - 1);
  if (!args?.length) return null;
  return args.map(arg => {
    const item = trimRange(raw, arg.from, arg.to);
    return raw.slice(item.start, item.end);
  });
}

/** A plain length or a parenthesized tuple of lengths. */
function typstLengthValue(raw, from, to) {
  if (typstLength.test(raw.slice(from, to))) return true;
  const items = typstTupleItems(raw, from, to);
  return Boolean(items?.length && items.every(item => typstLength.test(item)));
}

/** `#grid(columns: ..., [cell], ...)` with only one-line bracket cells; unknown forms return null. */
function parseTypstGrid(raw, format, parseInline, base, callIndex) {
  const open = raw.indexOf("(", callIndex);
  const end = balancedEnd(raw, open, "(", ")");
  if (end == null || raw.slice(end).trim()) return null;
  const args = splitTypstArgs(raw, open + 1, end - 1);
  if (!args?.length) return null;
  const options = new Map();
  const cells = [];
  const lines = [];
  const horizontalRules = [];
  for (const arg of args) {
    const trimmed = trimRange(raw, arg.from, arg.to);
    if (raw[trimmed.start] === "[") {
      const cell = typstBracketCell(raw, trimmed.start, trimmed.end, format, parseInline, base);
      if (!cell) return null;
      cells.push(cell);
      continue;
    }
    if (/^grid\.hline\(\s*\)$/.test(raw.slice(trimmed.start, trimmed.end))) { horizontalRules.push(cells.length); continue; }
    if (/^stroke\s*:\s*none$/.test(raw.slice(trimmed.start, trimmed.end))) continue;
    const vline = parseTypstGridVline(raw, trimmed.start, trimmed.end);
    if (vline) { lines.push(vline); continue; }
    const match = /^([A-Za-z][\w-]*)\s*:/.exec(raw.slice(trimmed.start, trimmed.end));
    if (!match || !typstGridOptions.has(match[1]) || options.has(match[1])) return null;
    options.set(match[1], trimRange(raw, trimmed.start + match[0].length, trimmed.end));
  }
  const columnsValue = options.get("columns");
  if (!columnsValue) return null;
  let columns;
  if (/^\d+$/.test(raw.slice(columnsValue.start, columnsValue.end))) columns = Number(raw.slice(columnsValue.start, columnsValue.end));
  else {
    const tracks = typstTupleItems(raw, columnsValue.start, columnsValue.end);
    if (!tracks?.length || !tracks.every(track => typstTrackSize.test(track))) return null;
    columns = tracks.length;
  }
  if (!Number.isInteger(columns) || columns < 1 || !cells.length || cells.length % columns !== 0) return null;
  for (const name of ["gutter", "column-gutter", "row-gutter"]) {
    const value = options.get(name);
    if (value && !typstLengthValue(raw, value.start, value.end)) return null;
  }
  let alignment = [];
  const alignValue = options.get("align");
  if (alignValue) {
    const match = /^\(([^()]*)\)$/.exec(raw.slice(alignValue.start, alignValue.end));
    if (!match) return null;
    alignment = match[1].split(",").map(item => item.trim());
    if (alignment.length !== columns || alignment.some(item => !["left", "center", "right", "auto"].includes(item))) return null;
  }
  if (alignment.length) {
    cells.forEach((cell, index) => {
      cell.attrs.alignment = alignment[index % columns];
      cell.attrs.original = fingerprint(cell);
    });
  }
  const rows = [];
  for (let i = 0; i < cells.length; i += columns) rows.push(rowNode("", cells.slice(i, i + columns)));
  for (const boundary of horizontalRules) {
    if (!boundary || boundary % columns || boundary > cells.length) return null;
    rows[boundary / columns - 1].attrs.ruleAfter = true;
  }
  if (!applyTypstGridVlines(rows.map(row => row.content), columns, lines)) return null;
  return tableNode(raw, format, rows, { environment: "typst-grid", columns, align: alignment, callOpen: open, callClose: end });
}

function parseTypstTable(raw, format, parseInline, base, tableImports = false) {
  const call = /#?(table|grid)\s*\(/.exec(raw);
  if (!call || raw.slice(0, call.index).trim()) return null;
  if (call[1] === "grid") return parseTypstGrid(raw, format, parseInline, base, call.index);
  const open = raw.indexOf("(", call.index);
  const end = balancedEnd(raw, open, "(", ")");
  if (end == null) return null;
  const args = splitTypstArgs(raw, open + 1, end - 1);
  if (!args?.length) return null;
  const columnsValue = /^\s*columns\s*:\s*/.exec(raw.slice(args[0].from, args[0].to));
  if (!columnsValue) return null;
  const columnsRaw = raw.slice(args[0].from + columnsValue[0].length, args[0].to).trim();
  let columns;
  if (/^\d+$/.test(columnsRaw)) columns = Number(columnsRaw);
  else {
    const tracks = typstTupleItems(columnsRaw, 0, columnsRaw.length);
    if (!tracks?.length || !tracks.every(track => typstTrackSize.test(track))) return null;
    columns = tracks.length;
  }
  if (!Number.isInteger(columns) || columns < 1) return null;
  let headerCells = null;
  const cells = [];
  const ruleBoundaries = new Map();
  let outerTopRule = "", outerBottomRule = "", footerCells = null;
  let alignment = null;
  const makeBracketCell = (from, to, header = false) => typstBracketCell(raw, from, to, format, parseInline, base, header);
  const makeBodyCell = (from, to, header = false) => {
    const trimmed = trimRange(raw, from, to);
    const span = scanTypstTableSpanCell(raw, trimmed.start, trimmed.end, tableImports);
    if (span === undefined) return makeBracketCell(trimmed.start, trimmed.end, header);
    if (!span || header && (span.colspan != null || span.rowspan != null)) return null;
    const content = raw.slice(span.contentFrom, span.contentTo);
    const rotated = typstRotatedLabel(content, span.code, parseInline, format);
    if (span.code && !rotated) return null;
    return cellNode(content, span.contentFrom - base, span.contentTo - base, format, parseInline, {
      alignment: "", header,
      ...(span.colspan != null ? { colspan: span.colspan } : {}),
      ...(span.rowspan != null ? { rowspan: span.rowspan } : {}),
      ...(span.fill ? { fill: span.fill } : {}),
      ...(span.inset ? { inset: span.inset } : {}),
      ...(span.stroke ? { stroke: span.stroke } : {}),
      ...(span.alignment ? { alignment: span.alignment } : {}),
      ...rotated?.attrs,
    }, rotated?.mapping);
  };
  for (const arg of args.slice(1)) {
    const trimmed = trimRange(raw, arg.from, arg.to);
    const value = raw.slice(trimmed.start, trimmed.end);
    const hline = /^table\.hline\(\s*(?:stroke\s*:\s*((?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|mm|cm|in|em)))?\s*\)$/.exec(value);
    if (hline) {
      const width = hline[1] || "1pt";
      if (!outerTopRule && !headerCells && !cells.length) { outerTopRule = width; continue; }
      if (arg === args.at(-1) && (headerCells || cells.length || footerCells)) { outerBottomRule = width; continue; }
      const rowIndex = (headerCells ? 1 : 0) + cells.length / columns - 1;
      if (rowIndex < 0 || !Number.isInteger(rowIndex) || ruleBoundaries.has(rowIndex)) return null;
      ruleBoundaries.set(rowIndex, width);
      continue;
    }
    if (/^align\s*:\s*(?:left|center|right|auto)$/.test(value)) { alignment = Array(columns).fill(value.split(":")[1].trim()); continue; }
    if (/^align\s*:/.test(value)) {
      const match = /^align\s*:\s*\(([^()]*)\)$/.exec(value);
      if (!match) return null;
      alignment = match[1].split(",").map(item => item.trim());
      if (alignment.length !== columns || alignment.some(item => !["left", "center", "right", "auto"].includes(item))) return null;
      continue;
    }
    // Preserve ordinary table styling options such as `stroke: none` around
    // directly editable cells. Their values remain part of the raw table.
    if (/^stroke\s*:\s*none$/.test(value)) continue;
    if (safeTypstTableOption(value)) continue;

    const partialHline = /^table\.hline\(\s*start\s*:\s*(\d+)(?:\s*,\s*end\s*:\s*(\d+))?\s*\)$/.exec(value);
    if (partialHline) {
      const start = Number(partialHline[1]);
      const finish = partialHline[2] == null ? columns : Number(partialHline[2]);
      if (start >= columns || finish <= start || finish > columns || cells.length % columns !== 0) return null;
      const rowIndex = (headerCells ? 1 : 0) + cells.length / columns - 1;
      if (rowIndex < 0 || ruleBoundaries.has(rowIndex)) return null;
      const boundaryCells = headerCells && cells.length === 0 ? headerCells : cells.slice(-columns);
      for (let column = start; column < finish; column++) {
        if (boundaryCells[column].attrs.stroke) return null;
        boundaryCells[column].attrs.stroke = "(bottom: 1pt + black)";
      }
      continue;
    }

    const headerName = tableImports && /^header\s*\(/.test(value) ? "header" : "table.header";
    if (value.startsWith(headerName)) {
      if (headerCells) return null;
      const found = [];
      let at = trimmed.start + headerName.length;
      while (/[ \t\r\n]/.test(raw[at] || "")) at++;
      // Typst's function-call form (`table.header([A], [B])`) is common in
      // authored source; retain support for the adjacent-call form too.
      if (raw[at] === "(") {
        const callEnd = balancedEnd(raw, at, "(", ")");
        if (callEnd == null || callEnd > trimmed.end) return null;
        const headerArgs = splitTypstArgs(raw, at + 1, callEnd - 1);
        if (!headerArgs?.length) return null;
        const optionOnly = headerArgs.every(argument => /^(?:repeat\s*:\s*true|level\s*:\s*[1-9]\d*)$/.test(raw.slice(argument.from, argument.to).trim()));
        if (optionOnly) {
          at = callEnd;
        } else {
          if (callEnd !== trimmed.end) return null;
          for (const argument of headerArgs) {
            const cellRange = trimRange(raw, argument.from, argument.to);
            const cell = makeBodyCell(cellRange.start, cellRange.end, true);
            if (!cell) return null;
            found.push(cell);
          }
          at = callEnd;
        }
      }
      while (at < trimmed.end) {
        while (/[ \t\r\n]/.test(raw[at] || "")) at++;
        if (at >= trimmed.end) break;
        if (raw[at] !== "[") return null;
        const bracketEnd = balancedEnd(raw, at, "[", "]");
        if (bracketEnd == null || bracketEnd > trimmed.end) return null;
        const cell = makeBracketCell(at, bracketEnd, true);
        if (!cell) return null;
        found.push(cell);
        at = bracketEnd;
      }
      if (found.length !== columns) return null;
      headerCells = found;
      continue;
    }
    if (value.startsWith("table.footer")) {
      if (footerCells) return null;
      let at = trimmed.start + "table.footer".length;
      while (/[ \t\r\n]/.test(raw[at] || "")) at++;
      if (raw[at] === "(") {
        const callEnd = balancedEnd(raw, at, "(", ")");
        if (callEnd == null || !/^\s*repeat\s*:\s*true\s*$/.test(raw.slice(at + 1, callEnd - 1))) return null;
        at = callEnd;
      }
      const found = [];
      while (at < trimmed.end) {
        while (/[ \t\r\n]/.test(raw[at] || "")) at++;
        if (at >= trimmed.end) break;
        if (raw[at] !== "[") return null;
        const bracketEnd = balancedEnd(raw, at, "[", "]");
        if (bracketEnd == null || bracketEnd > trimmed.end) return null;
        const cell = makeBracketCell(at, bracketEnd);
        if (!cell) return null;
        found.push(cell);
        at = bracketEnd;
      }
      if (found.length !== columns) return null;
      footerCells = found;
      continue;
    }
    if (footerCells) return null;
    const cell = makeBodyCell(trimmed.start, trimmed.end);
    if (!cell) return null;
    cells.push(cell);
  }
  // Typst also permits cells as trailing content after the function call:
  // `table(columns: 2)[A][B][C][D]`. Keep each bracket group as its own cell.
  let suffixAt = end;
  const suffixCells = [];
  while (suffixAt < raw.length) {
    if (!raw.slice(suffixAt).trim()) break;
    if (raw[suffixAt] !== "[") return null;
    const bracketEnd = balancedEnd(raw, suffixAt, "[", "]");
    if (bracketEnd == null) return null;
    const cell = makeBracketCell(suffixAt, bracketEnd);
    if (!cell) return null;
    suffixCells.push(cell);
    suffixAt = bracketEnd;
  }
  cells.push(...suffixCells);
  if (cells.length === 0) return null;
  if (headerCells && headerCells.length !== columns) return null;
  if (alignment && headerCells) {
    for (const [index, cell] of headerCells.entries()) cell.attrs.alignment ||= alignment[index];
  }
  const bodyRows = layoutTypstSpanCells(cells, columns, alignment);
  if (!bodyRows) return null;
  if (ruleBoundaries.size) {
    if (cells.length % columns !== 0 || cells.some(cell => cell.attrs.colspan != null || cell.attrs.rowspan != null)) return null;

  }
  if (alignment) {
    for (const cell of [...(headerCells || []), ...bodyRows.flat()]) cell.attrs.original = fingerprint(cell);
  }
  const rows = [];
  if (headerCells) rows.push(rowNode("", headerCells, true, ruleBoundaries.has(0), {
    ...(outerTopRule ? { ruleBefore: true, ruleBeforeWidth: outerTopRule } : {}),
    ...(ruleBoundaries.has(0) ? { ruleAfterWidth: ruleBoundaries.get(0) } : {}),
  }));
  for (let i = 0; i < bodyRows.length; i++) {
    const rowIndex = i + (headerCells ? 1 : 0);
    rows.push(rowNode("", bodyRows[i], false, ruleBoundaries.has(rowIndex), {
      ...(!headerCells && i === 0 && outerTopRule ? { ruleBefore: true, ruleBeforeWidth: outerTopRule } : {}),
      ...(ruleBoundaries.has(rowIndex) ? { ruleAfterWidth: ruleBoundaries.get(rowIndex) } : {}),
    }));
  }
  if (footerCells) rows.push(rowNode("", footerCells, false, false, { footer: true }));
  if (outerBottomRule && rows.length) {
    const last = rows.length - 1;
    rows[last] = rowNode(rows[last].attrs.raw, rows[last].content, rows[last].attrs.header, true, {
      ...rows[last].attrs, ruleAfter: true, ruleAfterWidth: outerBottomRule,
    });
  }
  return tableNode(raw, format, rows, { environment: "typst-table", columns, align: alignment || [], callOpen: open, callClose: end });
}

/**
 * Parse a deliberately small, lossless table subset; unknown grids return null.
 *
 * @param {string} raw Native table source, including its boundary whitespace.
 * @param {string} format Source format.
 * @param {{parseInline?: (source: string, format: string) => any[], serializeInline?: (node: any, format: string) => string, bodyFrom?: number, tableImports?: boolean}} [options]
 *   Inline parser used for editable cell content. `serializeInline` is accepted
 *   by the matching serializer and is documented here to keep the shared table
 *   options contract consistent for core.js and markdown.js.
 *   `bodyFrom` limits a LaTeX longtable to the rows after that offset; the
 *   node's source and cell offsets then start there.
 */
export function parseTable(raw, format, { parseInline = (text) => emptyInline(text), bodyFrom = 0, tableImports = false } = {}) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const leading = raw.match(/^\s*/)?.[0] || "";
  const trailing = raw.match(/\s*$/)?.[0] || "";
  const base = leading.length;
  let result = null;
  if (format === "markdown" || format === "quarto") {
    const helpers = { cellNode, rowNode, tableNode };
    result = parsePandocTable(raw, format, parseInline, helpers) || parsePipeTable(raw, format, parseInline, base);
  }
  else if (format === "latex") result = parseLatexTable(raw, format, parseInline, bodyFrom);
  else if (format === "typst") result = parseTypstTable(raw, format, parseInline, 0, tableImports);
  if (!result) return null;
  result.attrs.leading = leading;
  result.attrs.trailing = trailing;
  result.attrs.original = fingerprint(result);
  return result;
}

const typeName = node => node.type?.name || node.type;
const nodeChildren = node => typeof node.childCount === "number" && typeof node.child === "function"
  ? Array.from({ length: node.childCount }, (_, i) => node.child(i))
  : node.content || [];
/** Whether an edited cell is rendered inline by inline, taking its text as native source. */
export function cellHasComplexInline(cell) {
  const paragraph = nodeChildren(cell)[0];
  // A formerly present atom can be deleted, leaving only plain text children.
  // The visibleText placeholder still proves this cell needs bounded inline
  // serialization rather than the plain-text diff path.
  return nodeChildren(paragraph).some(child => typeName(child) !== "text" || child.marks?.length) ||
    /\\(?:(?:makecell|thead)\b|begin\{tabular\})/.test(paragraph.attrs?.leading || "") ||
    Boolean(cell.attrs?.visibleText?.includes("\ufffc"));
}
/**
 * Escape what was typed into a LaTeX cell since it was parsed, in this step or an earlier one. This is
 * the only place that does so; the planner hands such cells over with their live text. Text that the
 * parsed cell already showed may be source, such as a group's braces, and stays as it is.
 */
function escapeTypedCellText(children, parsed) {
  const shown = child => typeName(child) === "text" ? child.text : "\ufffc";
  const { from, expected, insert } = minimalChange(parsed, children.map(shown).join(""));
  let start = 0;
  return children.map(child => {
    const offset = start - from;
    start += shown(child).length;
    return typeName(child) !== "text" ? child : { ...child, text: child.text.replace(/[\\{}%#&_$~^]/g, (char, index) =>
      offset + index >= 0 && offset + index < insert.length && !expected.includes(char) ? escapeNativeText(char, "latex") : char) };
  });
}

/** Native source for one cell, preserving its spelling until it is edited. */
export function serializeCell(cell, format, { serializeInline = null, serializeRun = null } = {}) {
  if (cell.attrs?.original && fingerprint(cell.toJSON ? cell.toJSON() : cell) === cell.attrs.original) return cell.attrs.raw;
  const paragraph = nodeChildren(cell)[0];
  if (!paragraph || typeName(paragraph) !== "paragraph") return null;
  const children = nodeChildren(paragraph);
  if (cellHasComplexInline(cell)) {
    if (typeof serializeInline !== "function") return null;
    const raw = cell.attrs?.raw;
    if (typeof raw !== "string") return null;
    const leading = paragraph.attrs?.leading || "";
    const trailing = paragraph.attrs?.trailing || "";
    const contentEnd = raw.length - trailing.length;
    let rendered;
    try {
      const native = format === "latex" ? escapeTypedCellText(children, cell.attrs.visibleText || "") : children;
      // Per-child rendering repeats a wrapper shared by several children, and drops it from an atom.
      rendered = serializeRun && native.some(child => child.marks?.length) ? serializeRun(native) : native.reduce((result, child, index) => {
        const part = serializeInline(child, format);
        return result + (format === "latex" && index && typeName(native[index - 1]) !== "text" ? controlWordGap(result, part) : "") + part;
      }, "");
    } catch {
      return null;
    }
    if (typeof rendered !== "string") return null;
    return raw.slice(0, leading.length) + rendered + raw.slice(contentEnd);
  }
  const visible = children.map(child => child.text || "").join("");
  const original = cell.attrs?.visibleText;
  const raw = cell.attrs?.raw;
  if (typeof original !== "string" || typeof raw !== "string" || original.includes("\ufffc")) return null;
  const leading = paragraph.attrs?.leading || "";
  const trailing = paragraph.attrs?.trailing || "";
  const contentEnd = raw.length - trailing.length;
  const change = minimalChange(original, visible);
  let from = leading.length + change.from;
  let to = leading.length + change.to;
  if (raw.slice(leading.length, contentEnd) !== original) {
    const mapped = format === "markdown" || format === "quarto" ? markdownTextSourceOffsets(raw, original, leading.length) : null;
    if (mapped?.end !== contentEnd) {
      // The cell's markup was deleted and only plain text, or nothing, is left.
      return escapeNativeText(visible, format) === visible ? raw.slice(0, leading.length) + visible + raw.slice(contentEnd) : null;
    }
    if (!Number.isInteger(mapped.offsets[change.from]) || !Number.isInteger(mapped.offsets[change.to])) return null;
    from = leading.length + mapped.offsets[change.from];
    to = leading.length + mapped.offsets[change.to];
  }
  const insert = escapeNativeText(change.insert, format, raw.slice(0, from));
  return raw.slice(0, from) + insert + raw.slice(to);
}

/** Cell ownership ranges relative to table.attrs.raw, including cell nodes in row-major order. */
export function tableCellRanges(table) {
  const result = [];
  const rows = nodeChildren(table);
  for (let r = 0; r < rows.length; r++) {
    const cells = nodeChildren(rows[r]);
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      result.push({ row: r, column: c, from: cell.attrs.sourceFrom, to: cell.attrs.sourceTo, raw: cell.attrs.raw, node: cell });
    }
  }
  return result;
}

// A grid's vertical bars and a simple table's later columns stay at their
// original offsets. Never truncate content to make it fit.
export function fitFixedColumnCell(raw, replacement) {
  if (raw.endsWith("|") && replacement.endsWith("|")) {
    const fitted = fitFixedColumnCell(raw.slice(0, -1), replacement.slice(0, -1));
    return fitted == null ? null : fitted + "|";
  }
  const difference = raw.length - replacement.length;
  if (!difference) return replacement;
  if (difference > 0) return replacement + " ".repeat(difference);
  const end = raw.length;
  if (replacement.slice(end).trim() || !replacement.slice(0, end).endsWith(" ")) return null;
  return replacement.slice(0, end);
}

/** Replace changed cell interiors while retaining every original delimiter and option. */
export function serializeTable(table, format = table.attrs?.format, options = {}) {
  const source = table.attrs?.raw;
  if (typeof source !== "string" || !["latex", "typst", "markdown", "quarto"].includes(format)) return null;
  if (table.attrs?.original && fingerprint(table.toJSON ? table.toJSON() : table) === table.attrs.original) return source;
  if (table.attrs?.environment === "markdown-html-table") return serializeHtmlTable(table);
  const edits = [];
  const rows = nodeChildren(table);
  for (const range of tableCellRanges(table).sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to < range.from || range.to > source.length) return null;
    const cell = range.node;
    let replacement = serializeCell(cell, format, options);
    if (replacement == null) return null;
    const fixedGrid = table.attrs?.environment === "markdown-grid-table";
    const fixedEarlierColumn = ["markdown-simple-table", "markdown-multiline-table"].includes(table.attrs?.environment) &&
      range.column < nodeChildren(rows[range.row]).length - 1;
    if ((fixedGrid || fixedEarlierColumn) && fingerprint(cell.toJSON ? cell.toJSON() : cell) !== cell.attrs.original) {
      const lines = range.raw.split("\n");
      const edited = replacement.split("\n");
      if (lines.length !== edited.length) return null;
      for (let i = 0; i < lines.length; i++) {
        const ending = lines[i].endsWith("\r") ? "\r" : "";
        const originalLine = lines[i].slice(0, lines[i].length - ending.length);
        const replacementLine = edited[i].slice(0, edited[i].length - ending.length);
        const fit = fixedGrid
          ? fitPandocGridCellLine(originalLine, replacementLine, fitFixedColumnCell)
          : fitFixedColumnCell(originalLine, replacementLine);
        if (fit == null) return null;
        edited[i] = fit + ending;
      }
      replacement = edited.join("\n");
    }
    if (table.attrs.separator && replacement !== range.raw && !nodeChildren(nodeChildren(cell)[0]).length) {
      // A cleared first or last cell needs the outer pipe its row leaves out, or it stops counting as a column.
      if (!range.from || source[range.from - 1] === "\n") replacement = "|" + replacement;
      if (/^[ \t]*\r?(?:\n|$)/.test(source.slice(range.to))) replacement += "|";
    }
    // An emptied wrapper no longer separates new text from a rule command before the cell.
    if (format === "latex") replacement = controlWordGap(source, replacement, range.from) + replacement;
    const expected = source.slice(range.from, range.to);
    if (format === "latex" && !range.column && expected !== replacement && opensWithStar(replacement) && !opensWithStar(expected) &&
        followsRowEnd(source, range.from)) replacement = `{}${replacement}`;
    if (expected !== replacement) edits.push({ from: range.from, to: range.to, expected, insert: replacement });
  }
  for (let i = 1; i < edits.length; i++) if (edits[i - 1].to > edits[i].from) return null;
  let result = source;
  for (const edit of [...edits].reverse()) {
    if (result.slice(edit.from, edit.to) !== edit.expected) return null;
    result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  }
  return result;
}

function findCell($position) {
  for (let depth = $position.depth; depth > 0; depth--) {
    const node = $position.node(depth);
    if (node.type.name === "table_cell") return { node, pos: $position.before(depth), depth };
  }
  return null;
}

function tableCells(doc, tablePos, table) {
  const cells = [];
  let rowOffset = 0;
  for (let r = 0; r < table.childCount; r++) {
    const row = table.child(r);
    let cellOffset = 0;
    for (let c = 0; c < row.childCount; c++) {
      const cell = row.child(c);
      const pos = tablePos + 1 + rowOffset + 1 + cellOffset;
      if (!cell.attrs.coveredByRowspan) cells.push({ node: cell, pos });
      cellOffset += cell.nodeSize;
    }
    rowOffset += row.nodeSize;
  }
  return cells;
}

// A Quarto list-table cell may start with at most three spaces, and no tab,
// after its separator space. Keep this in step with `cellSpan` in
// quarto-list-table.js, which otherwise declines the whole table. The live
// padding counts too, since it is in the source but not in the visible text.
const LIST_TABLE_SPACES = 3;
const visibleCellText = cell => cell.firstChild.textBetween(0, cell.firstChild.content.size, "", "\ufffc");
// `removed` counts visible characters to leave out at the start of the cell.
function listTableCellIndent(cell, removed = 0) {
  const { leading, trailing } = cell.firstChild.attrs;
  const indent = /^[ \t]*/.exec(((leading || "") + visibleCellText(cell).slice(removed) + (trailing || "")).slice(1))[0];
  return indent.includes("\t") ? Infinity : indent.length;
}
// How many visible leading spaces and tabs must go for the cell to fit. When
// hidden padding alone is too wide this is all of them, and never any text.
function extraListTableSpaces(cell) {
  const visible = /^[ \t]*/.exec(visibleCellText(cell))[0].length;
  let count = 0;
  while (count < visible && listTableCellIndent(cell, count) > LIST_TABLE_SPACES) count++;
  return count;
}

// Visit only the list-table cells inside the ranges the steps changed.
export function changedListTableCells(doc, maps, visit) {
  const mapping = new Mapping(maps);
  maps.forEach((map, index) => map.forEach((_oldFrom, _oldTo, from, to) => {
    const rest = mapping.slice(index + 1);
    doc.nodesBetween(rest.map(from, -1), rest.map(to, 1), (node, pos) => {
      if (node.type.name === "table") return node.attrs.environment === "quarto-list-table";
      if (node.type.name === "table_cell") {
        if (node.firstChild?.type.name === "paragraph") visit(node, pos);
        return false;
      }
      return !node.isTextblock;
    });
  }));
}

// Source projections and undo are never touched. Nor is composition: changing
// an intermediate step would redraw the text the input method is still editing.
const leavesListTableAlone = tr => tr.getMeta("addToHistory") === false || tr.getMeta("history$") ||
  tr.getMeta("contextReconcile") || tr.getMeta("composition");

// Refuse an insertion that widens a cell past the limit. Deletions always
// pass; `trimListTableCell` and the planner remove the spaces they bring together.
function keepsListTableCells(tr) {
  if (!tr.docChanged || leavesListTableAlone(tr) || tr.steps.every(step => step.slice?.size === 0)) return true;
  let keeps = true;
  changedListTableCells(tr.doc, tr.mapping.maps, (cell, pos) => {
    const indent = listTableCellIndent(cell);
    if (indent <= LIST_TABLE_SPACES) return;
    const old = findCell(tr.before.resolve(tr.mapping.invert().map(pos + 2, -1)))?.node;
    if (!old || indent > listTableCellIndent(old)) keeps = false;
  });
  return keeps;
}

// Marks the trim's own transaction, so the planner maps its steps one by one.
export const LIST_TABLE_TRIM = "listTableTrim";

// Remove the extra visible spaces of every changed cell in one transaction.
// ProseMirror does not call this again for its own transaction; if another
// plugin appends one, the cells already fit. Each space is its own step: one
// step over the deleted text's place would have no exact source range.
function trimListTableCell(transactions, _oldState, state) {
  if (!transactions.some(tr => tr.docChanged) || transactions.some(leavesListTableAlone)) return null;
  const extra = new Map();
  changedListTableCells(state.doc, transactions.flatMap(tr => tr.mapping.maps), (cell, pos) => {
    const count = extraListTableSpaces(cell);
    if (count) extra.set(pos + 2, count);
  });
  if (!extra.size) return null;
  const tr = state.tr.setMeta(LIST_TABLE_TRIM, true);
  // From the last cell to the first, so earlier positions stay valid.
  for (const [at, count] of [...extra].sort((a, b) => b[0] - a[0])) {
    for (let i = 0; i < count; i++) tr.delete(at, at + 1);
  }
  return tr;
}

// Pasted text loses its indentation at the start of a list-table cell.
function trimListTablePaste(text, _plain, view) {
  const { $from } = view.state.selection;
  const cell = findCell($from);
  if (!cell || $from.node(cell.depth - 2).attrs.environment !== "quarto-list-table" ||
      $from.parent.textBetween(0, $from.parentOffset, "", "\ufffc").trim()) return text;
  return text.replace(/^[ \t]+(?=\S)/, "");
}

/** Navigate cells with Tab and Shift-Tab without inserting literal tab characters. */
export function tableNavigationPlugin() {
  return new Plugin({ filterTransaction: keepsListTableCells, appendTransaction: trimListTableCell, props: { transformPastedText: trimListTablePaste, handleKeyDown(view, event) {
    if (event.isComposing || event.keyCode === 229 || view.composing) return false;
    const current = findCell(view.state.selection.$head);
    if (!current) return false;
    if ((event.key === "Home" || event.key === "End") && !event.altKey && !event.ctrlKey && !event.metaKey &&
        current.node.attrs.rotateReflow === true && typstRotatePresentation(current.node.attrs.rotate, current.node.attrs.rotateReflow)) {
      const selection = view.state.selection;
      const edge = event.key === "Home" ? selection.$head.start() : selection.$head.end();
      const anchor = event.shiftKey ? selection.anchor : edge;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, edge)).scrollIntoView());
      event.preventDefault();
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      return true;
    }
    if (event.key !== "Tab") return false;
    let tableDepth = current.depth - 1;
    while (tableDepth > 0 && view.state.selection.$head.node(tableDepth).type.name !== "table") tableDepth--;
    if (!tableDepth) return false;
    const tablePos = view.state.selection.$head.before(tableDepth);
    const table = view.state.selection.$head.node(tableDepth);
    const cells = tableCells(view.state.doc, tablePos, table);
    const index = cells.findIndex(cell => cell.pos === current.pos);
    const nextIndex = index + (event.shiftKey ? -1 : 1);
    if (nextIndex < 0 || nextIndex >= cells.length) return false;
    const target = cells[nextIndex];
    const start = target.pos + 2;
    const end = target.pos + target.node.nodeSize - 1;
    const selection = TextSelection.near(view.state.doc.resolve(Math.min(start, end)), event.shiftKey ? -1 : 1);
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
    event.preventDefault();
    return true;
  } } });
}

/** @type {Record<string, import("prosemirror-model").NodeSpec>} */
export const tableNodeSpecs = {
  table: {
    group: "block", content: "table_row+", isolating: true,
    attrs: {
      raw: { default: null }, format: { default: null }, environment: { default: "" },
      leading: { default: "" }, trailing: { default: "" }, original: { default: null },
      separator: { default: "" }, separatorFrom: { default: null }, separatorTo: { default: null },
      rowEnding: { default: "\n" }, outerPipes: { default: false }, columnSpec: { default: "" },
      openEnd: { default: null }, closeStart: { default: null }, columns: { default: null },
      latexArrayStretch: { default: null }, latexTabColSep: { default: null },
      align: { default: [] }, callOpen: { default: null }, callClose: { default: null },
    },
    toDOM: node => {
      const settings = {
        ...(node.attrs.latexArrayStretch || node.attrs.latexTabColSep ? { style: [
          ...(node.attrs.latexArrayStretch ? [`--pm-array-stretch:${node.attrs.latexArrayStretch}`] : []),
          ...(node.attrs.latexTabColSep ? [`--pm-tab-col-sep:${node.attrs.latexTabColSep}`] : []),
        ].join(";") } : {}),
      };
      return node.attrs.environment === "typst-grid"
        ? ["table", { class: "pm-table-grid pm-layout-grid", role: "presentation", ...settings }, ["tbody", 0]]
        : ["table", { class: "pm-table-grid", ...settings }, ["tbody", 0]];
    },
  },
  table_row: {
    content: "table_cell+", attrs: { raw: { default: "" }, header: { default: false }, ruleAfter: { default: null }, ruleBefore: { default: null }, ruleAfterWidth: { default: null }, ruleBeforeWidth: { default: null }, footer: { default: null } },
    toDOM: node => ["tr", {
      ...(node.attrs.header ? { class: "pm-table-header-row" } : {}),
      ...(node.attrs.ruleAfter ? { "data-rule-after": "true" } : {}),
      ...(node.attrs.ruleBefore ? { "data-rule-before": "true" } : {}),
      ...(node.attrs.footer ? { "data-footer": "true" } : {}),
      ...((node.attrs.ruleAfterWidth || node.attrs.ruleBeforeWidth) ? { style: [
        ...(node.attrs.ruleAfterWidth ? [`--pm-rule-after: ${node.attrs.ruleAfterWidth}`] : []),
        ...(node.attrs.ruleBeforeWidth ? [`--pm-rule-before: ${node.attrs.ruleBeforeWidth}`] : []),
      ].join("; ") } : {}),
    }, 0],
  },
  table_cell: {
    content: "paragraph",
    attrs: {
      raw: { default: "" }, format: { default: null }, sourceFrom: { default: null }, sourceTo: { default: null },
      rotate: { default: null },
      rotateReflow: { default: null },
      alignment: { default: "" }, leading: { default: "" }, trailing: { default: "" }, header: { default: false }, original: { default: null },
      visibleText: { default: "" },
      colspan: { default: null }, rowspan: { default: null }, coveredByRowspan: { default: null },
      fill: { default: null }, inset: { default: null }, stroke: { default: null },
      ruleLeft: { default: null }, ruleRight: { default: null },
    },
    toDOM: node => [node.attrs.header ? "th" : "td", {
      ...(node.attrs.coveredByRowspan ? { hidden: "hidden" } : {}),
      ...(node.attrs.alignment ? { "data-align": node.attrs.alignment } : {}),
      ...(node.attrs.colspan ? { colspan: node.attrs.colspan } : {}),
      ...(node.attrs.rowspan ? { rowspan: node.attrs.rowspan } : {}),
      ...((typstFillCss(node.attrs.fill) || /^\d+(?:\.\d+)?(?:pt|pc|in|cm|mm|em|rem|px)$/.test(node.attrs.inset || "") || typstCellStrokeCss(node.attrs.stroke) || node.attrs.ruleLeft || node.attrs.ruleRight) ? { style: [
        ...(typstFillCss(node.attrs.fill) ? [`background-color: ${typstFillCss(node.attrs.fill)}`] : []),
        ...(node.attrs.inset ? [`padding: ${node.attrs.inset}`] : []),
        ...(typstCellStrokeCss(node.attrs.stroke) ? [typstCellStrokeCss(node.attrs.stroke)] : []),
        ...(node.attrs.ruleLeft ? [`border-left: ${node.attrs.ruleLeft} solid currentColor`] : []),
        ...(node.attrs.ruleRight ? [`border-right: ${node.attrs.ruleRight} solid currentColor`] : []),
      ].join("; ") } : {}),
    }, node.attrs.rotate ? (() => {
      const presentation = typstRotatePresentation(node.attrs.rotate, node.attrs.rotateReflow);
      return ["div", {
        class: `pm-typst-rotate${presentation ? " pm-typst-rotate-vertical" : ""}`,
        ...(presentation ? { "data-reverse": presentation.reverse ? "true" : "false" } : { style: `display:inline-block;transform:rotate(${node.attrs.rotate})` }),
      }, 0];
    })() : 0],
  },
};
