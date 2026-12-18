import { fingerprint } from "../prosemirror-shared/native.js";
import { cellNode, rowNode, tableNode } from "./tables.js";

// Quarto list tables: a `.list-table` div whose body is nested bullets. Each
// top-level bullet is a row and each nested bullet is a cell. Only that bounded
// shape, with one line per cell, becomes a table. Anything else returns null so
// the caller keeps the exact source as a raw block.
const OPENING = /^[ \t]*(:{3,})[ \t]+\{([^{}\r\n]*)\}[ \t]*$/;
const CLOSING = /^[ \t]*(:{3,})[ \t]*$/;
// A marker must be followed by one space. The cell's source span starts at that
// space, so extra spaces and empty cells are cell content, as in pipe tables.
const ROW = /^([-*+])([ \t]+)([-*+]) /;
const CELL = /^([-*+]) /;
const ATTRIBUTE_TOKEN = /^(?:\.[\w-]+|#[\w:.-]+|[\w-]+=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'{}]+))$/;
const HEADER_ROWS = /^header-rows=(?:"(\d+)"|'(\d+)'|(\d+))$/;

function lineRecords(source) {
  const lines = [];
  for (let from = 0; from < source.length;) {
    let end = source.indexOf("\n", from);
    if (end < 0) end = source.length;
    const to = end > from && source[end - 1] === "\r" ? end - 1 : end;
    lines.push({ from, to, text: source.slice(from, to) });
    from = end + 1;
  }
  return lines;
}

// Returns the header-row count (default 1, as in Quarto), or null for an
// attribute set this parser does not recognise. Other attributes are kept
// exactly in the source and are not interpreted.
function listTableOptions(attributes) {
  const tokens = attributes.match(/(?:[\w-]+=)?(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|[^\s]+/g) || [];
  if (tokens.join(" ") !== attributes.trim() || !tokens.includes(".list-table")) return null;
  if (!tokens.every(token => ATTRIBUTE_TOKEN.test(token))) return null;
  const headers = tokens.filter(token => token.startsWith("header-rows="));
  if (headers.length > 1) return null;
  if (!headers.length) return { headerRows: 1 };
  const match = HEADER_ROWS.exec(headers[0]);
  if (!match) return null;
  return { headerRows: Number(match[1] ?? match[2] ?? match[3]) };
}

// `offset` is the separator space after the cell marker. Four or more extra
// spaces would make an indented code block in Pandoc, so that shape declines.
function cellSpan(line, offset) {
  const extra = /^[ \t]*/.exec(line.text.slice(offset + 1))[0];
  if (extra.length >= 4 || extra.includes("\t")) return null;
  return { from: line.from + offset, to: line.to };
}

/**
 * Parse a Quarto `.list-table` div as an editable table. Cells keep exact
 * source offsets relative to `raw`; fences, bullets, indentation and blank
 * lines stay in the preserved source around them.
 *
 * @param {string} raw Native block source, including its boundary whitespace.
 * @param {(text: string, format: string) => any[]} parseInline Inline parser for cell text.
 */
export function parseQuartoListTable(raw, parseInline) {
  if (typeof raw !== "string" || !OPENING.test(raw.trimStart().split(/\r?\n/, 1)[0])) return null;
  const lines = lineRecords(raw);
  const first = lines.findIndex(line => line.text.trim());
  const head = OPENING.exec(lines[first].text);
  const options = head && listTableOptions(head[2]);
  if (!options) return null;
  const fence = head[1].length;
  let close = -1;
  for (let i = first + 1; i < lines.length; i++) {
    const match = CLOSING.exec(lines[i].text);
    if (match && match[1].length >= fence) { close = i; break; }
  }
  if (close < 0 || lines.slice(close + 1).some(line => line.text.trim())) return null;
  const rows = [];
  let bullet = null, row = null;
  for (const line of lines.slice(first + 1, close)) {
    // A blank line ends the current row. Rows may follow one another with or
    // without blank lines, but a cell must sit directly under its row.
    if (!line.text.trim()) { row = null; continue; }
    const top = ROW.exec(line.text);
    if (top) {
      if (top[1] !== top[3]) return null;
      bullet ??= top[1];
      if (top[1] !== bullet) return null;
      const firstCell = cellSpan(line, top[0].length - 1);
      if (!firstCell) return null;
      row = { lines: [line], contentColumn: 1 + top[2].length, cells: [firstCell] };
      rows.push(row);
      continue;
    }
    if (!row || !line.text.startsWith(" ".repeat(row.contentColumn))) return null;
    const cell = CELL.exec(line.text.slice(row.contentColumn));
    if (!cell || cell[1] !== bullet) return null;
    row.lines.push(line);
    const span = cellSpan(line, row.contentColumn + cell[0].length - 1);
    if (!span) return null;
    row.cells.push(span);
  }
  if (!rows.length) return null;
  const columns = rows[0].cells.length;
  if (columns < 2 || rows.some(item => item.cells.length !== columns)) return null;
  if (options.headerRows > rows.length) return null;
  const tableRows = rows.map((item, index) => {
    const header = index < options.headerRows;
    const cells = item.cells.map(span => cellNode(raw.slice(span.from, span.to), span.from, span.to, "quarto", parseInline, { alignment: "", header }));
    return rowNode(raw.slice(item.lines[0].from, item.lines.at(-1).to), cells, header);
  });
  const table = tableNode(raw, "quarto", tableRows, {
    environment: "quarto-list-table",
    leading: raw.match(/^\s*/)?.[0] || "",
    trailing: raw.match(/\s*$/)?.[0] || "",
  });
  table.attrs.original = fingerprint(table);
  return table;
}
