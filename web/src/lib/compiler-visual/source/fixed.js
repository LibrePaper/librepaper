import { displayWidth } from "../../pipe-tables.js";

const rule = text => /^[ -]+$/.test(text) ? [...text.matchAll(/-{3,}/g)].map(match => match.index) : [];
const border = text => /^\+[-=+:]+\+$/.test(text);
const fullRule = text => /^-{3,}$/.test(text);
const narrowText = text => [...text].every(char => char.length === 1 && !/[\x00-\x1f\x7f-\x9f]/.test(char) && displayWidth(char) === 1);
const lineAt = (source, from, limit) => {
  const newline = source.indexOf("\n", from), to = newline < 0 ? limit : Math.min(limit, newline + 1);
  return { from, to, text: source.slice(from, to).replace(/\r?\n$/, "") };
};

// Geometry owns cells even when every character in a spanning label is cleared.
function gridRows(lines) {
  const rules = lines.map(line => [...line.text.matchAll(/\+[-=:]+(?=\+)/g)]);
  const edges = matches => matches.flatMap(match => [match.index, match.index + match[0].length]);
  const columns = [...new Set(rules.flatMap(edges))].sort((a, b) => a - b);
  if (columns.length < 2 || columns[0] !== 0 || columns.at(-1) !== lines[0].text.length - 1 || !border(lines.at(-1).text)) return null;
  const active = Array(columns.length - 1).fill(null), rows = [{ cells: [] }], used = new Set();
  let row = 0;
  for (let lineIndex = 1; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex], ruleEdges = new Set(edges(rules[lineIndex]));
    if (!/^[|+]/.test(line.text) || !/[|+]$/.test(line.text)) return null;
    const ruled = new Set(), parts = [];
    let start = 0;
    for (let end = 1; end < columns.length; end++) {
      if (line.text[columns[end]] !== "|" && !ruleEdges.has(columns[end])) continue;
      const left = columns[start], right = columns[end], raw = line.text.slice(left + 1, right);
      const rule = line.text[left] === "+" && line.text[right] === "+" && /^[-=:]+$/.test(raw);
      if (rule) for (let column = start; column < end; column++) ruled.add(column);
      else {
        if (!raw.length || /[|]/.test(raw) || line.text[left] !== "|" && line.text[left] !== "+") return null;
        used.add(left); used.add(right);
        parts.push({ start, end, left, right, raw });
      }
      start = end;
    }
    if (start !== columns.length - 1) return null;
    for (const part of parts) {
      let cell = active[part.start];
      if (cell && (cell.column !== part.start || cell.end !== part.end) ||
          active.slice(part.start, part.end).some(item => item !== cell)) return null;
      if (!cell) {
        cell = { column: part.start, end: part.end, row, last: row, lines: [], attrs: { colspan: part.end - part.start } };
        rows[row].cells.push(cell);
        for (let column = part.start; column < part.end; column++) active[column] = cell;
      }
      const begin = line.from + part.left + 1, stop = line.from + part.right;
      const leading = part.raw.trim() ? /^ */.exec(part.raw)[0].length : part.raw.length ? 1 : 0;
      const trailing = / *$/.exec(part.raw)[0].length, textFrom = begin + leading;
      cell.lines.push({ textFrom, textTo: Math.max(textFrom, stop - trailing), mixed: ruled.size > 0,
        fixed: { from: begin, to: stop, bounded: true } });
      cell.last = row;
    }
    if (ruled.size) {
      // A rule may close a whole cell, never just half of a colspan.
      const closing = new Set([...ruled].map(column => active[column]).filter(Boolean));
      for (const cell of closing) for (let column = cell.column; column < cell.end; column++) {
        if (!ruled.has(column)) return null;
      }
      for (const column of ruled) active[column] = null;
      if (line !== lines.at(-1)) rows.push({ cells: [] }), row++;
    }
  }
  if (active.some(Boolean) || rows.some(row => !row.cells.length) || columns.some(column => !used.has(column))) return null;
  for (const row of rows) for (const cell of row.cells) {
    // Outer blank padding is not another paragraph. Mixed-rule positions remain addressable after clearing.
    while (cell.lines.length > 1 && !cell.lines[0].mixed && cell.lines[0].textFrom === cell.lines[0].textTo) cell.lines.shift();
    while (cell.lines.length > 1 && !cell.lines.at(-1).mixed && cell.lines.at(-1).textFrom === cell.lines.at(-1).textTo) cell.lines.pop();
    cell.from = cell.lines[0].fixed.from;
    cell.to = cell.lines.at(-1).fixed.to;
    cell.attrs.rowspan = cell.last - cell.row + 1;
  }
  return rows.map(row => ({ ...row, from: Math.min(...row.cells.map(cell => cell.from)), to: Math.max(...row.cells.map(cell => cell.to)) }));
}

/** Bounded, literal fixed-width tables. Unknown table shapes stay one object. */
export function fixedTableAt(source, from, limit = source.length) {
  const first = lineAt(source, from, limit), second = first.to < limit ? lineAt(source, first.to, limit) : null;
  const grid = border(first.text), top = fullRule(first.text), starts = rule(first.text);
  const headed = !grid && !starts.length && second && rule(second.text).length >= 2;
  if (top) {
    const evidence = []; let cursor = first.to;
    while (cursor < limit && evidence.length < 2) {
      const line = lineAt(source, cursor, limit);
      if (line.text.trim()) evidence.push(line);
      cursor = line.to;
    }
    if (!evidence.some(line => rule(line.text).length >= 2)) return null;
  }
  if (!grid && !top && starts.length < 2 && !headed) return null;
  const lines = [first]; let end = first.to;
  while (end < limit) {
    const line = lineAt(source, end, limit);
    if (grid ? !/^[+|]/.test(line.text) : !line.text.trim() && !top) break;
    lines.push(line); end = line.to;
    if (!grid && top && lines.length > 2 && fullRule(line.text)) break;
    if (!grid && !top && starts.length >= 2 && lines.length > 1 && rule(line.text).length >= 2) break;
    if (!grid && top && !line.text.trim() && lines.at(-2)?.text.trim() === "") break;
  }
  const opaque = () => ({ from, to: end, opaque: true });
  if (grid) {
    if (lines.some(line => !narrowText(line.text) || line.text.length !== first.text.length)) return opaque();
    const rows = gridRows(lines);
    if (!rows?.length) return opaque();
    return { from, to: end, rows };
  }
  const columnRule = headed ? second : lines.find(line => rule(line.text).length >= 2);
  if (!columnRule) return opaque();
  const columns = rule(columnRule.text);
  if (columns.length < 2 || top && !fullRule(lines.at(-1).text)) return opaque();
  const rows = [];
  for (const line of lines) {
    if (!line.text.trim() || border(line.text) || rule(line.text).length) continue;
    if (!narrowText(line.text)) return opaque();
    const cells = [];
    for (let index = 0; index < columns.length; index++) {
      const a = columns[index], b = columns[index + 1] ?? line.text.length;
      if (a > line.text.length || b > line.text.length && index < columns.length - 1) return opaque();
      const raw = line.text.slice(a, b), leading = raw.trim() ? /^ */.exec(raw)[0].length : 0, trailing = / *$/.exec(raw)[0].length;
      const textFrom = line.from + a + leading, textTo = Math.max(textFrom, line.from + b - trailing);
      const paddingTo = line.from + b;
      cells.push({ from: line.from + a, to: line.from + b, textFrom, textTo,
        fixed: { from: line.from + a, to: paddingTo, bounded: index < columns.length - 1 } });
    }
    rows.push({ from: line.from, to: line.to, cells });
  }
  return rows.length ? { from, to: end, rows } : opaque();
}

/** Fit a local replacement without moving a following column or grid border. */
export function fitFixedEdit(source, field, encoded) {
  const fixed = field.fixed;
  if (encoded.insert.includes("|") || !narrowText(encoded.insert)) return null;
  if (!fixed?.bounded) return encoded;
  if (![fixed.from, fixed.to].every(Number.isInteger) || field.from < fixed.from || field.to > fixed.to ||
      encoded.from < field.from || encoded.to > field.to || fixed.to > source.length || /[\r\n\t]/.test(encoded.insert)) return null;
  const to = fixed.to, tail = source.slice(encoded.to, to).replace(/ *$/, "");
  const width = displayWidth(source.slice(encoded.from, to)), inserted = displayWidth(encoded.insert + tail);
  if (inserted > width) return null;
  return { ...encoded, to, insert: encoded.insert + tail + " ".repeat(width - inserted) };
}
