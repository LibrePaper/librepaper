// Only explicit deltas can establish that a rendered run still owns the
// same source bytes. In particular, a replacement by identical text is
// still a lost owner, and either endpoint may belong to an insertion.
export function remoteRanges(before, after, changes) {
  if (!changes?.iterChanges || changes.length !== before.length || changes.newLength !== after.length) return null;
  let old = 0, next = 0, valid = true;
  changes.iterChanges((a, b, start, end, inserted) => {
    if (before.slice(old, a) !== after.slice(next, start) ||
        inserted.toString() !== after.slice(start, end)) valid = false;
    old = b;
    next = end;
  });
  if (!valid || before.slice(old) !== after.slice(next)) return null;
  return (from, to) => {
    if (changes.touchesRange(from, to)) return null;
    const start = changes.mapPos(from, 1);
    return { from: start, to: start + to - from };
  };
}
