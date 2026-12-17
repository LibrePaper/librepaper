function balancedEnd(source, start, open, close) {
  if (source[start] !== open) return null;
  let depth = 0, quote = null;
  for (let at = start; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") { at++; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === '"') { quote = char; continue; }
    if (char === open) depth++;
    else if (char === close) {
      depth--;
      if (depth === 0) return at + 1;
    }
  }
  return null;
}

function splitArgs(source) {
  const args = [];
  let start = 0, square = 0, paren = 0, brace = 0, quote = null;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") { at++; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === '"') { quote = char; continue; }
    if (char === "[") square++;
    else if (char === "]") square--;
    else if (char === "(") paren++;
    else if (char === ")") paren--;
    else if (char === "{") brace++;
    else if (char === "}") brace--;
    else if (char === "," && !square && !paren && !brace) {
      args.push(source.slice(start, at).trim());
      start = at + 1;
    }
    if (square < 0 || paren < 0 || brace < 0) return null;
  }
  if (quote || square || paren || brace) return null;
  const last = source.slice(start).trim();
  if (last) args.push(last);
  return args;
}

/** Scan a Typst table.cell span wrapper, returning its exact inner source range. */
export function scanTypstTableSpanCell(source, from, to) {
  const raw = source.slice(from, to);
  if (!/^\s*table\.cell\b/.test(raw)) return undefined;
  const start = raw.search(/table\.cell\b/) + "table.cell".length;
  let at = start;
  while (/[ \t]/.test(raw[at] || "")) at++;
  if (raw[at] !== "(") return null;
  const argsEnd = balancedEnd(raw, at, "(", ")");
  if (argsEnd == null) return null;
  const values = splitArgs(raw.slice(at + 1, argsEnd - 1));
  if (!values?.length) return null;
  let colspan = null, rowspan = null, fill = "", inset = "", stroke = "", alignment = "";
  for (const arg of values) {
    const match = /^(colspan|rowspan)\s*:\s*([1-9]\d*)$/.exec(arg);
    if (match) {
      const value = Number(match[2]);
      if (!Number.isSafeInteger(value)) return null;
      if (match[1] === "colspan") {
        if (colspan != null) return null;
        colspan = value;
      } else {
        if (rowspan != null) return null;
        rowspan = value;
      }
      continue;
    }
    const fillArg = /^fill\s*:\s*((?:[A-Za-z_][\w-]*)(?:\.[A-Za-z_][\w-]*(?:\(\s*\d+(?:\.\d+)?%?\s*\))?)*)$/.exec(arg);
    if (fillArg && !fill) { fill = fillArg[1]; continue; }
    const insetArg = /^inset\s*:\s*((?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px))$/.exec(arg);
    if (insetArg && !inset) { inset = insetArg[1]; continue; }
    const strokeArg = /^stroke\s*:\s*\((top|right|bottom|left)\s*:\s*((?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px))\s*\+\s*(black|white|red|blue|green|gray|grey)\)$/.exec(arg);
    if (strokeArg && !stroke) { stroke = `(${strokeArg[1]}: ${strokeArg[2]} + ${strokeArg[3]})`; continue; }
    const alignArg = /^align\s*:\s*(left|center|right)$/.exec(arg);
    if (alignArg && !alignment) { alignment = alignArg[1]; continue; }
    return null;
  }
  at = argsEnd;
  while (/[ \t\r\n]/.test(raw[at] || "")) at++;
  if (raw[at] !== "[") return null;
  const bodyEnd = balancedEnd(raw, at, "[", "]");
  if (bodyEnd == null || raw.slice(bodyEnd).trim()) return null;
  return {
    contentFrom: from + at + 1,
    contentTo: from + bodyEnd - 1,
    colspan,
    rowspan,
    fill,
    inset,
    stroke,
    alignment,
  };
}

/** Arrange Typst cells in visual rows, accounting for outstanding row spans. */
export function layoutTypstSpanCells(cells, columns, alignment = null) {
  const rows = [];
  const occupied = [];
  let rowIndex = 0, cursor = 0, row = [];
  for (const cell of cells) {
    const colspan = cell.attrs.colspan || 1;
    const rowspan = cell.attrs.rowspan || 1;
    if (colspan > columns || rowspan > cells.length + 1) return null;
    let placed = false;
    while (!placed) {
      occupied[rowIndex] ||= Array(columns).fill(false);
      while (cursor < columns && occupied[rowIndex][cursor]) cursor++;
      if (cursor >= columns) {
        if (!occupied[rowIndex].every(Boolean)) return null;
        if (!row.length) return null;
        rows.push(row);
        row = [];
        rowIndex++;
        cursor = 0;
        continue;
      }
      if (cursor + colspan > columns || occupied[rowIndex].slice(cursor, cursor + colspan).some(Boolean)) {
        cursor++;
        continue;
      }
      for (let r = rowIndex; r < rowIndex + rowspan; r++) {
        occupied[r] ||= Array(columns).fill(false);
        for (let c = cursor; c < cursor + colspan; c++) occupied[r][c] = true;
      }
      if (alignment && !cell.attrs.alignment) cell.attrs.alignment = alignment[cursor] || "";
      row.push(cell);
      cursor += colspan;
      placed = true;
      if (occupied[rowIndex].every(Boolean)) {
        rows.push(row);
        row = [];
        rowIndex++;
        cursor = 0;
      }
    }
  }
  if (row.length || occupied[rowIndex]?.some(Boolean)) {
    if (!occupied[rowIndex]?.every(Boolean) || !row.length) return null;
    rows.push(row);
  }
  return rows.length ? rows : null;
}
