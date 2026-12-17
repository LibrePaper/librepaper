/** Comparison offsets describe a file diff only. They never establish object identity or write authority. */
export function draftComparison(record, currentSource) {
  const current = typeof currentSource === "string" ? currentSource : "";
  const base = typeof record?.baseSource === "string" ? record.baseSource : "";
  let from = 0;
  while (from < base.length && from < current.length && base[from] === current[from]) from++;
  let oldEnd = base.length, to = current.length;
  while (oldEnd > from && to > from && base[oldEnd - 1] === current[to - 1]) { oldEnd--; to--; }
  return {
    original: typeof record?.originalValue === "string" ? record.originalValue : "",
    saved: String(record?.draft ?? ""), current, from, to,
  };
}
