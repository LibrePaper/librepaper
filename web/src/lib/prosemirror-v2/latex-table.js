// Source-backed cells only: no width evaluation, span expansion or TeX execution.
const widths = new Set(["tabular*", "tabularx", "tabulary"]);
const families = new Set(["tabular", ...widths, "longtable"]);
export function latexTableRows(source, env, { split, endGroup, comments }) {
  if (!families.has(env.environment)) return undefined;
  let cursor = env.openEnd, limit = env.closeStart;
  const gap = () => {
    while (cursor < env.closeStart) {
      if (/\s/.test(source[cursor])) cursor++;
      else if (comments.has(cursor)) cursor = comments.get(cursor);
      else break;
    }
  };
  const argument = open => {
    gap();
    if (source[cursor] !== open) return false;
    const end = endGroup(cursor);
    if (end == null || end > limit) return false;
    cursor = end;
    return true;
  };
  gap();
  if (source[cursor] === "[" && !argument("[")) return null;
  if (widths.has(env.environment) && !argument("{")) return null;
  if (!argument("{")) return null;
  // Nested environments require their own row scanner; never split their rows here.
  if (/\\begin\s*\{/.test(source.slice(cursor, env.closeStart))) return null;
  const bodyFrom = cursor;
  const rows = split(cursor, env.closeStart, "\\\\");
  if (!rows) return null;
  const result = [];
  for (const [from, to] of rows) {
    cursor = from; limit = to;
    // After \\ TeX looks past blanks and line ends for a star, then for a vertical space.
    // Both belong to the separator, so the first cell may not start with an opener still looked for.
    let bracket = "";
    if (from !== bodyFrom) {
      gap();
      bracket = source[cursor] === "*" ? "[" : "*[";
      if (bracket === "[") { cursor++; gap(); }
      if (source[cursor] === "[") { if (!argument("[")) return null; bracket = ""; }
    }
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
    result.push(cells.map(([a, b], index) => {
      while (a < b && /\s/.test(source[a])) a++;
      while (b > a && /\s/.test(source[b - 1])) b--;
      // A complete grouping brace in a cell is a literal text envelope (e.g. S headers).
      const grouped = source[a] === "{" && endGroup(a) === b;
      return { from: a, to: b, bodyFrom: a + (grouped ? 1 : 0), bodyTo: b - (grouped ? 1 : 0), bracket: index || grouped ? "" : bracket };
    }));
  }
  return result.length ? result : null;
}
