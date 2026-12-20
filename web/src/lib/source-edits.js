/** @typedef {{from: number, to: number, insert: string, expected: string}} SourceEdit */

export function splitsPair(source, offset) {
  const before = source.charCodeAt(offset - 1), after = source.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/** @param {string} base @param {SourceEdit[]} edits */
export function compileSourceEdits(base, edits) {
  if (!Array.isArray(edits)) return null;
  const changes = [...edits];
  if (changes.some(change => !change || !Number.isInteger(change.from) || !Number.isInteger(change.to))) return null;
  changes.sort((a, b) => a.from - b.from);
  const parts = [];
  let end = 0;
  for (const { from, to, insert, expected } of changes) {
    if (from < end || to < from || to > base.length ||
        typeof insert !== "string" || /[\r\ud800-\udfff]/u.test(insert) || splitsPair(base, from) || splitsPair(base, to) ||
        base.slice(from, to) !== expected) return null;
    parts.push(base.slice(end, from), insert);
    end = to;
  }
  parts.push(base.slice(end));
  return { changes, source: parts.join("") };
}
