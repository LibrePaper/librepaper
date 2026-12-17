/** Explicit independent native replacements, keyed by [1-based line, 0-based UTF-16 column]. */
export function manuscriptExpectedReplacements(source, ranges, entries = []) {
  if (!Array.isArray(entries)) throw new Error("expectedReplacements must be an array");
  const lines = source.split("\n");
  const result = new Map();
  for (const entry of entries) {
    const position = entry?.position;
    if (!Array.isArray(position) || position.length !== 2 || !position.every(Number.isInteger)) throw new Error("Invalid replacement position");
    const [lineNo, column] = position;
    const line = lines[lineNo - 1]?.replace(/\r$/, "");
    if (lineNo < 1 || column < 0 || line == null || column >= line.length ||
        column > 0 && /[\uD800-\uDBFF]/.test(line[column - 1]) && /[\uDC00-\uDFFF]/.test(line[column])) throw new Error("Replacement position is outside a codepoint");
    const original = String.fromCodePoint(line.codePointAt(column));
    if (entry.original !== original || typeof entry.replacement !== "string" || !entry.replacement.length) throw new Error("Expected original codepoint and nonempty native replacement");
    if (!ranges.some(range => range.lineNo === lineNo && column >= range.from && column + original.length <= range.to)) throw new Error("Replacement position is not annotated");
    const key = `${lineNo}:${column}`;
    if (result.has(key)) throw new Error("Duplicate replacement position");
    result.set(key, entry.replacement);
  }
  return result;
}
