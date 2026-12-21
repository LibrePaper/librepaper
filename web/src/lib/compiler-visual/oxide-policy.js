// Compare the entire accumulated edit with the trusted original. The mask
// indexes the original ASCII phrase even when an edit changes its length.
export const prose = /^[A-Za-z0-9 .,!?':;-]{1,160}$/;

export function allowedProse({ phrase, allowed }, value) {
  if (!prose.test(value)) return false;
  if (phrase === value) return true;
  let a = 0, b = phrase.length, end = value.length;
  while (a < b && phrase[a] === value[a]) a++;
  while (b > a && end > a && phrase[b - 1] === value[end - 1]) { b--; end--; }
  if (a === b) return Boolean(allowed[a - 1] || allowed[a]);
  return allowed.slice(a, b).every(Boolean);
}

// Return the next immutable ranges. Commit them only after the source accepts the edit.
export function oxideEdit(ranges, source, { file, from, to, insert }) {
  const slot = ranges.find(r => r.file === file && r.from <= from && to <= r.to);
  if (!slot || !allowedProse(slot, source.slice(slot.from, from) + insert + source.slice(to, slot.to))) return null;
  const shift = insert.length - (to - from);
  return ranges.map(r => {
    if (r === slot) return { ...r, to: r.to + shift };
    if (r.file === file && r.from >= slot.to) return { ...r, from: r.from + shift, to: r.to + shift };
    return r;
  });
}
