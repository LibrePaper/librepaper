import { splitsPair } from "./edit-transactions.js";

// Source can rebase an edit strictly inside the unchanged prefix or suffix.
// An edit touching or crossing the changed span could overwrite newer text.
export function mapAdditionalInsertEdit(edit, snapshot, current) {
  const { from, to, insert } = edit;
  if (!Number.isInteger(from) || !Number.isInteger(to) || typeof insert !== "string"
      || typeof snapshot !== "string" || from < 0 || to < from || to > snapshot.length
      || splitsPair(snapshot, from) || splitsPair(snapshot, to)) return null;
  if (snapshot === current) return { from, to, insert };
  const sharedLength = Math.min(snapshot.length, current.length);
  let prefix = 0;
  while (prefix < sharedLength && snapshot[prefix] === current[prefix]) prefix++;
  let suffix = 0;
  while (suffix < sharedLength && snapshot[snapshot.length - 1 - suffix] === current[current.length - 1 - suffix]) suffix++;

  // When the matches overlap, repeated text lets the changed span slide.
  // Keep only the context that survives every equally short placement.
  const stablePrefix = Math.min(prefix, sharedLength - suffix);
  const stableSuffix = Math.min(suffix, sharedLength - prefix);
  if (to < stablePrefix) return { from, to, insert };
  if (from > snapshot.length - stableSuffix) {
    const shift = current.length - snapshot.length;
    if (!splitsPair(current, from + shift) && !splitsPair(current, to + shift)) {
      return { from: from + shift, to: to + shift, insert };
    }
  }
  return null;
}

export function insertStartAfterEdits(from, edits) {
  let start = from;
  for (const edit of edits) {
    if (edit.to <= from) start += edit.insert.length - (edit.to - edit.from);
  }
  return start;
}

export function insertResultSelection(start, text, selection, normalize = (value) => value) {
  const offset = (value) => start + normalize(Number.isInteger(value)
    ? text.slice(0, Math.max(0, value))
    : text).length;
  return { anchor: offset(selection?.anchor), head: offset(selection?.head) };
}
