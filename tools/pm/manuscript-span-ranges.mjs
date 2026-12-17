/** Expand 1-based inclusive line ranges or [line,line,from,to] UTF-16 slices.
 * Returned offsets refer to the untouched source; line endings are excluded.
 */
export function manuscriptSpanRanges(source, spans) {
  if (!Array.isArray(spans) || !spans.length) throw new Error("Expected nonempty spans");
  const lines = source.split("\n");
  const offsets = [];
  let offset = 0;
  for (const line of lines) { offsets.push(offset); offset += line.length + 1; }
  const ranges = [];
  const splitsPair = (line, at) => at > 0 && at < line.length &&
    /[\uD800-\uDBFF]/.test(line[at - 1]) && /[\uDC00-\uDFFF]/.test(line[at]);
  for (const span of spans) {
    if (!Array.isArray(span) || ![2, 4].includes(span.length) || !span.every(Number.isInteger)) throw new Error(`Invalid span ${JSON.stringify(span)}`);
    const [first, last] = span;
    if (first < 1 || last < first || last > lines.length || span.length === 4 && first !== last) throw new Error(`Invalid lines ${JSON.stringify(span)}`);
    let count = 0;
    for (let lineNo = first; lineNo <= last; lineNo++) {
      const line = lines[lineNo - 1].replace(/\r$/, "");
      const from = span.length === 4 ? span[2] : 0;
      const to = span.length === 4 ? span[3] : line.length;
      if (from < 0 || to > line.length || to < from || span.length === 4 && from === to || splitsPair(line, from) || splitsPair(line, to)) throw new Error(`Invalid UTF-16 range ${JSON.stringify(span)}`);
      if (to > from) {
        ranges.push({ lineNo, from, to, offset: offsets[lineNo - 1], line });
        count += to - from;
      }
    }
    if (!count) throw new Error(`Empty span ${JSON.stringify(span)}`);
  }
  ranges.sort((a, b) => a.lineNo - b.lineNo || a.from - b.from);
  for (let i = 1; i < ranges.length; i++) {
    const previous = ranges[i - 1], current = ranges[i];
    if (previous.lineNo === current.lineNo && current.from < previous.to) throw new Error(`Overlapping spans on line ${current.lineNo}`);
  }
  return ranges;
}
