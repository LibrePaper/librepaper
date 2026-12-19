import { splitsPair } from "./edit-transactions.js";

// Source can rebase an edit strictly inside the unchanged prefix or suffix.
// An edit touching or crossing the changed span could overwrite newer text.
export function mapAdditionalInsertEdit(edit, snapshot, current) {
  const { from, to, insert } = edit;
  if (!Number.isInteger(from) || !Number.isInteger(to) || typeof insert !== "string"
      || typeof snapshot !== "string" || from < 0 || to < from || to > snapshot.length
      || splitsPair(snapshot, from) || splitsPair(snapshot, to)) return null;
  if (snapshot === current) return { from, to, insert };
  let prefix = 0;
  while (prefix < snapshot.length && prefix < current.length && snapshot[prefix] === current[prefix]) prefix++;
  let end = snapshot.length;
  let currentEnd = current.length;
  while (end > prefix && currentEnd > prefix && snapshot[end - 1] === current[currentEnd - 1]) {
    end--;
    currentEnd--;
  }
  if (to < prefix) return { from, to, insert };
  if (from > end) {
    const shift = currentEnd - end;
    return { from: from + shift, to: to + shift, insert };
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
