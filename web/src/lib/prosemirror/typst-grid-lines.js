import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { fingerprint } from "../prosemirror-shared/native.js";

const stroke = /^(?:none|(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|mm|cm|in|em))$/;
const vlineOptions = new Map([["x", /^\d+$/], ["start", /^\d+$/], ["end", /^\d+$/], ["stroke", stroke]]);

/**
 * Parse the argument at [from, to) as a literal `grid.vline(...)`. Returns
 * `{ x, start, end, stroke }` with null for omitted values, or null when the
 * argument is anything else. Computed, positional, duplicated or unterminated
 * calls return null, so the grid falls back to source.
 */
export function parseTypstGridVline(source, from, to) {
  const head = /^grid\.vline\s*\(/.exec(source.slice(from, to));
  if (!head) return null;
  const open = from + head[0].length - 1;
  if (balancedGroupEnd(source, open, "(", ")") !== to) return null;
  const line = { x: null, start: null, end: null, stroke: null };
  let inner = source.slice(open + 1, to - 1).trim();
  if (inner.endsWith(",")) inner = inner.slice(0, -1).trimEnd();
  if (!inner) return line;
  for (const piece of inner.split(",")) {
    const match = /^([a-z]+)\s*:\s*(\S+)$/.exec(piece.trim());
    const pattern = match && vlineOptions.get(match[1]);
    if (!pattern || line[match[1]] !== null || !pattern.test(match[2])) return null;
    line[match[1]] = match[1] === "stroke" ? match[2] : Number(match[2]);
  }
  return line;
}

/**
 * Mark the table_cell nodes that a vertical grid line borders. `rows` holds the
 * laid-out cells of each row (a spanning cell appears once, in its first row).
 * Each cell's column comes from the occupancy of earlier spans. A line at `x`
 * borders the cell that starts at column `x` (ruleLeft) and the cells that end
 * at column `x` (ruleRight). A cell is marked only when the line's row range
 * covers all of its rows, and a colspan that crosses the line is left alone.
 * Returns false when a line cannot be placed; the caller then falls back to source.
 */
export function applyTypstGridVlines(rows, columns, lines) {
  if (!lines.length) return true;
  const occupied = rows.map(() => Array(columns).fill(false));
  const placed = [];
  for (const [r, row] of rows.entries()) {
    let column = 0;
    for (const cell of row) {
      while (column < columns && occupied[r][column]) column++;
      const colspan = cell.attrs.colspan || 1, rowspan = cell.attrs.rowspan || 1;
      if (column + colspan > columns || r + rowspan > rows.length) return false;
      for (let rr = r; rr < r + rowspan; rr++) {
        for (let cc = column; cc < column + colspan; cc++) {
          if (occupied[rr][cc]) return false;
          occupied[rr][cc] = true;
        }
      }
      placed.push({ cell, row: r, column, colspan, rowspan });
      column += colspan;
    }
  }
  const marked = new Set();
  for (const line of lines) {
    if (line.x == null) continue;
    if (line.x > columns) return false;
    const start = line.start ?? 0, end = line.end ?? rows.length;
    if (end > rows.length || start >= end) return false;
    if (line.stroke === "none") continue;
    const width = line.stroke ?? "1pt";
    for (const item of placed) {
      if (item.row < start || item.row + item.rowspan > end) continue;
      if (item.column === line.x) item.cell.attrs.ruleLeft = width;
      else if (item.column + item.colspan === line.x) item.cell.attrs.ruleRight = width;
      else continue;
      marked.add(item.cell);
    }
  }
  for (const cell of marked) cell.attrs.original = fingerprint(cell);
  return true;
}
