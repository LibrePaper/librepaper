import { displayWidth } from "../pipe-tables.js";

const rule = text => /^[ -]+$/.test(text) ? [...text.matchAll(/-{3,}/g)].map(match => match.index) : [];
const border = text => /^\+[-=+:]+\+$/.test(text);
const fullRule = text => /^-{3,}$/.test(text);
const lineAt = (source, from, limit) => {
  const newline = source.indexOf("\n", from), to = newline < 0 ? limit : Math.min(limit, newline + 1);
  return { from, to, text: source.slice(from, to).replace(/\r?\n$/, "") };
};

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
  let columns;
  if (grid) {
    columns = [...first.text.matchAll(/\+/g)].map(match => match.index);
    if (columns.length < 2 || !border(lines.at(-1).text)) return opaque();
    if (lines.some(line => border(line.text) ? line.text.length !== first.text.length ||
        [...line.text.matchAll(/\+/g)].some((match, index) => match.index !== columns[index])
      : line.text.length !== first.text.length || line.text[0] !== "|" ||
        [...line.text.matchAll(/\|/g)].map(match => match.index).join(",") !== columns.join(","))) return opaque();
  } else {
    const columnRule = headed ? second : lines.find(line => rule(line.text).length >= 2);
    if (!columnRule) return opaque();
    columns = rule(columnRule.text);
    if (columns.length < 2 || top && !fullRule(lines.at(-1).text)) return opaque();
  }
  const rows = [];
  for (const line of lines) {
    if (!line.text.trim() || border(line.text) || rule(line.text).length) continue;
    if (/\t|[^\x20-\x7e]/.test(line.text)) return opaque();
    const cells = [];
    for (let index = 0; index < columns.length - (grid ? 1 : 0); index++) {
      const a = columns[index] + (grid ? 1 : 0), b = grid ? columns[index + 1] : columns[index + 1] ?? line.text.length;
      if (a > line.text.length || b > line.text.length && index < columns.length - 1) return opaque();
      const raw = line.text.slice(a, b), leading = raw.trim() ? /^ */.exec(raw)[0].length : grid && raw.length ? 1 : 0, trailing = / *$/.exec(raw)[0].length;
      const textFrom = line.from + a + leading, textTo = Math.max(textFrom, line.from + b - trailing);
      const paddingTo = line.from + b;
      cells.push({ from: line.from + a, to: line.from + b, textFrom, textTo,
        fixed: { from: line.from + a, to: paddingTo, bounded: grid || index < columns.length - 1 } });
    }
    rows.push({ from: line.from, to: line.to, cells });
  }
  return rows.length ? { from, to: end, rows } : opaque();
}

/** Fit a local replacement without moving a following column or grid border. */
export function fitFixedEdit(source, field, encoded) {
  const fixed = field.fixed;
  if (/[|\t\r\n]|[^\x20-\x7e]/.test(encoded.insert)) return null;
  if (!fixed?.bounded) return encoded;
  if (![fixed.from, fixed.to].every(Number.isInteger) || field.from < fixed.from || field.to > fixed.to ||
      encoded.from < field.from || encoded.to > field.to || fixed.to > source.length || /[\r\n\t]/.test(encoded.insert)) return null;
  const to = fixed.to, tail = source.slice(encoded.to, to).replace(/ *$/, "");
  const width = displayWidth(source.slice(encoded.from, to)), inserted = displayWidth(encoded.insert + tail);
  if (inserted > width) return null;
  return { ...encoded, to, insert: encoded.insert + tail + " ".repeat(width - inserted) };
}
