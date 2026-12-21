const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
// Printable ASCII needs no segmentation. Undefined signals unavailable Unicode support.
export const segments = text => /[^\x20-\x7e]/.test(text) ? segmenter?.segment(text) : null;
export const edge = (text, offset) => Number.isInteger(offset) && offset >= 0 && offset <= text.length && snap(text, offset) === offset;
export function snap(text, offset, side = 1) {
  if (offset === 0 || offset === text.length) return offset;
  const parts = segments(text);
  if (parts === null) return offset;
  const part = parts?.containing(offset);
  if (!part) return side < 0 ? 0 : text.length;
  return part.index === offset || side < 0 ? part.index : part.index + part.segment.length;
}

/** The smallest shared middle whose boundaries are whole clusters in both strings. */
export function changedMiddle(before, after) {
  let from = 0, suffix = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  for (;;) {
    const boundary = Math.min(snap(before, from, -1), snap(after, from, -1));
    if (boundary === from) break;
    from = boundary;
  }
  while (suffix < before.length - from && suffix < after.length - from &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
  for (;;) {
    const shared = Math.min(before.length - snap(before, before.length - suffix), after.length - snap(after, after.length - suffix));
    if (shared === suffix) break;
    suffix = shared;
  }
  return { from, to: before.length - suffix, insert: after.slice(from, after.length - suffix) };
}

// Chromium can delete just the combining accent. Intercept only compound
// graphemes within a single text node, leaving ordinary deletion native.
export function compoundBefore($head) {
  const text = $head.nodeBefore?.text;
  if (!text || text.length < 2 || text.charCodeAt(text.length - 1) < 128) return 0;
  const last = segments(text)?.containing(text.length - 1);
  return last && last.segment.length > 1 ? last.segment.length : 0;
}
