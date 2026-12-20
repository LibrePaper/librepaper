/** Build the source addressed selection snapshot shared by editor surfaces. */
export function selectionSnapshot({ file, textBinding, mountToken, surfaceToken, revision, ranges, primary = 0 }) {
  if (!Array.isArray(ranges) || !ranges.length) return null;
  const normalized = ranges.map(({ anchor, head }) => ({
    anchor, head, from: Math.min(anchor, head), to: Math.max(anchor, head),
  }));
  const index = Number.isInteger(primary) && primary >= 0 && primary < normalized.length ? primary : 0;
  const main = normalized[index];
  return {
    file, textBinding, mountToken, surfaceToken, revision, ranges: normalized, primary: index,
    ...main, direction: main.head < main.anchor ? "backward" : "forward",
  };
}

/** Visual plans are valid only for the parse and exact text they captured. */
export function sameVisualSelection(current, captured) {
  return Boolean(current && captured && current.mountToken === captured.mountToken &&
    current.surfaceToken === captured.surfaceToken && current.textBinding === captured.textBinding && current.anchor === captured.anchor &&
    current.head === captured.head && current.revision === captured.revision);
}
