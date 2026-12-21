import { encode, literalGaps } from "./encode.js";

// Restrict a structural replacement to complete, plain paragraphs. The
// caller supplies the source bounds of every paragraph from verified runs.
export function paragraphSplice(project, rows, from, to, text) {
  const file = project.active || project.main;
  const source = project.texts[file];
  const first = rows[0], last = rows.at(-1);
  if (!first || from < first.from || to > last.to || from > to ||
      [from, to].some(pos => /[\uDC00-\uDFFF]/.test(source[pos] ?? ""))) return null;
  const html = /\.html?$/i.test(file);
  const separator = html ? "</p><p>" : source.includes("\r\n") ? "\r\n\r\n" : "\n\n";
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (html) {
      if (source.slice(row.from - 3, row.from) !== "<p>" || !source.startsWith("</p>", row.to)) return null;
    } else if ((row.from && source[row.from - 1] !== "\n") ||
        (row.to !== source.length && !/[\r\n]/.test(source[row.to]))) return null;
    if (i) {
      const gap = source.slice(rows[i - 1].to, row.from);
      if (html ? !/^<\/p>\s*<p>$/.test(gap) : !/^\r?\n(?:[ \t]*\r?\n)+$/.test(gap)) return null;
    }
  }

  const before = source.slice(first.from, from), after = source.slice(to, last.to);
  const lines = text.split(/(?:\r\n?|\n)+/);
  const parts = [];
  let start = first.from;
  for (const [i, line] of lines.entries()) {
    const left = i ? "" : before, right = i === lines.length - 1 ? after : "";
    const context = { ...project, texts: { [file]: left + right } };
    const native = encode(context, file, left.length, left.length, line, null);
    if (native == null) return null;
    const visible = left + line + right, raw = left + native + right;
    const gaps = raw === visible ? [] : literalGaps(project, file, visible, raw);
    if (!gaps) return null;
    parts.push({ text: visible, from: start, to: start + raw.length, native, gaps });
    start += raw.length + separator.length;
  }
  const insert = parts.map(part => part.native).join(separator);
  return { file, from, to, insert, parts, caret: from + insert.length };
}
