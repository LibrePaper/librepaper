import { shadowed, latexLiteralBody, skipLatexGap } from "./latex.js";

// Source-backed cells only: no width evaluation, span expansion or TeX execution.
const widths = new Set(["tabular*", "tabularx", "tabulary"]);
const families = new Set(["tabular", ...widths, "longtable"]);
export function latexTableRows(source, env, { split, endGroup, comments, macros, caretPaddingEnd }) {
  if (!families.has(env.environment)) return undefined;
  let cursor = env.openEnd, limit = env.closeStart;
  const gap = () => { cursor = skipLatexGap(source, cursor, env.closeStart, comments); };
  const argument = open => {
    gap();
    if (source[cursor] !== open) return false;
    const end = endGroup(cursor);
    if (end == null || end > limit) return false;
    cursor = end;
    return true;
  };
  // After \\ TeX looks past blanks and line ends for a star, then for a vertical space. Both belong to
  // the separator, so the text after it may not start with an opener still looked for. Null when unclosed.
  const separator = () => {
    gap();
    const star = source[cursor] === "*";
    if (star) { cursor++; gap(); }
    if (source[cursor] !== "[") return star ? "[" : "*[";
    return argument("[") ? "" : null;
  };
  /** The lines of a cell that is exactly one \makecell or \thead, or null. */
  const stacked = (a, b) => {
    const call = /^\\(makecell|thead)\*?(?:\[[A-Za-z]*\])?\{/.exec(source.slice(a, b)), bodyFrom = a + (call?.[0].length ?? 0), bodyTo = b - 1;
    if (!call || endGroup(bodyFrom - 1) !== b || shadowed(source, "\\" + call[1], macros) ||
        /\n[ \t]*\r?\n/.test(source.slice(bodyFrom, bodyTo)) || split(bodyFrom, bodyTo, "&")?.length !== 1) return null;
    const lines = [];
    for (const [from, to] of split(bodyFrom, bodyTo, "\\\\")) {
      cursor = from; limit = to;
      const bracket = lines.length ? separator() : "";
      if (bracket == null) return null;
      gap();
      // Blanks before the next separator stay text, but a line end and its indentation are layout.
      const layout = /\s*\n\s*$/.exec(source.slice(cursor, to))?.[0].length ?? 0;
      lines.push({ from: cursor, to: to - layout, bracket, after: from - 2 });
    }
    return { from: a, to: b, lines, extents: [{ from: a, to: b, bodyFrom, bodyTo }] };
  };
  let customColumns;
  const spanning = (a, b) => {
    const call = /^\\multicolumn\{([1-9]\d{0,2})\}\{\|*[lcr]\|*\}\{/.exec(source.slice(a, b));
    if (!call || shadowed(source, "\\multicolumn", macros) || (customColumns ??= /\\(?:new|renew)columntype\s*\{[lcr]\}/.test(source))) return null;
    let bodyFrom = a + call[0].length, bodyTo = b - 1;
    if (endGroup(bodyFrom - 1) !== b) return null;
    while (source[bodyFrom] === "{" && endGroup(bodyFrom) === bodyTo) { bodyFrom++; bodyTo--; }
    if (!latexLiteralBody(source, bodyFrom, bodyTo, "_")) return null;
    return { from: a, to: b, colspan: Number(call[1]), extents: [{ from: a, to: b, bodyFrom, bodyTo }],
      lines: [{ from: bodyFrom, to: bodyTo, bracket: "" }] };
  };
  gap();
  if (source[cursor] === "[" && !argument("[")) return null;
  if (widths.has(env.environment) && !argument("{")) return null;
  gap();
  const columnsFrom = cursor;
  if (!argument("{")) return null;
  const columns = source.slice(columnsFrom + 1, cursor - 1), fixedColumns = /^[lcr| \t]+$/.test(columns) ? (columns.match(/[lcr]/g) || []).length : 0;
  // Nested environments require their own row scanner; never split their rows here.
  if (/\\begin\s*\{/.test(source.slice(cursor, env.closeStart))) return null;
  const bodyFrom = cursor;
  const rows = split(cursor, env.closeStart, "\\\\");
  if (!rows) return null;
  const result = [];
  for (const [from, to] of rows) {
    cursor = from; limit = to;
    let bracket = from === bodyFrom ? "" : separator();
    if (bracket == null) return null;
    // Rules and longtable page-boundary markers are hidden structural prefixes.
    for (;;) {
      gap();
      if (cursor >= to) break;
      const rule = /^\\(hline|toprule|midrule|bottomrule|addlinespace|endfirsthead|endhead|endfoot|endlastfoot|cline|cmidrule)(?![A-Za-z@])/.exec(source.slice(cursor, to));
      if (!rule) break;
      cursor += rule[0].length;
      gap();
      // Only the booktabs commands take an optional width.
      bracket = /rule$|space$/.test(rule[1]) ? "[" : "";
      if (bracket && source[cursor] === "[") { if (!argument("[")) return null; bracket = ""; }
      if (!/^c/.test(rule[1])) continue;
      bracket = "";
      // Partial rules also name their trim and columns, as in \cmidrule(lr){2-3}.
      gap();
      if (source[cursor] === "(" && !argument("(") || !argument("{")) return null;
    }
    if (cursor >= to || !source.slice(cursor, to).trim()) continue;
    const cells = split(cursor, to, "&");
    if (!cells) return null;
    const row = cells.map(([a, b], index) => {
      const cellEnd = b;
      while (a < b && /\s/.test(source[a])) a++;
      while (b > a && /\s/.test(source[b - 1])) b--;
      // A complete grouping brace in a cell is a literal text envelope (e.g. S headers).
      const grouped = source[a] === "{" && endGroup(a) === b;
      const textEnd = grouped ? b : caretPaddingEnd(b, cellEnd);
      return { span: fixedColumns ? spanning(a, b) : null, cell: stacked(a, b) ?? { from: a, to: textEnd, extents: [],
        lines: [{ from: a + (grouped ? 1 : 0), to: textEnd - (grouped ? 1 : 0), bracket: index || grouped ? "" : bracket }] } };
    });
    const proven = row.some(({ span }) => span) && row.reduce((sum, { span }) => sum + (span?.colspan || 1), 0) === fixedColumns &&
      row.every(({ span, cell }) => span || latexLiteralBody(source, cell.from, cell.to, "_"));
    result.push(row.map(({ span, cell }) => proven && span ? span : cell));
  }
  return result.length ? result : null;
}
