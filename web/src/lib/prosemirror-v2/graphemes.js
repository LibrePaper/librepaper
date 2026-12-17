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
