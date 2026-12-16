import { fingerprint, applySourceChanges } from "./native.js";
import { advancePlainMap } from "./positions.js";

const plainText = paragraph => {
  if (paragraph.type?.name !== "paragraph" || paragraph.childCount === 0) return null;
  let value = "";
  for (let index = 0; index < paragraph.childCount; index++) {
    const child = paragraph.child(index);
    if (!child.isText || child.marks.length) return null;
    value += child.text;
  }
  return value;
};

/** Memoizes the authoritative PM document and its native/visual position map. */
export function createSnapshotCache({ parse, map }) {
  const snapshots = new Map();
  const remember = snapshot => {
    snapshots.delete(snapshot.source);
    snapshots.set(snapshot.source, snapshot);
    while (snapshots.size > 3) snapshots.delete(snapshots.keys().next().value);
    return snapshot;
  };
  const get = source => {
    if (snapshots.has(source)) return remember(snapshots.get(source));
    const doc = parse(source);
    return remember({ source, doc, map: map(doc, source) });
  };
  const clear = () => snapshots.clear();

  /**
   * Advance the cache without reparsing a single plain prose edit.
   * Every condition is conservative; callers can simply fall back to get().
   */
  const advancePlainWordEdit = ({ source, plan, beforeDoc, afterDoc, format }) => {
    const base = get(source);
    if (!plan || typeof plan.source !== "string" || plan.changes?.length !== 1 ||
        !beforeDoc || !afterDoc || beforeDoc.childCount !== afterDoc.childCount) return null;
    const start = beforeDoc.content.findDiffStart(afterDoc.content);
    const end = beforeDoc.content.findDiffEnd(afterDoc.content);
    if (start == null || !end || beforeDoc.childCount !== base.doc.childCount) return null;
    const oldStart = beforeDoc.childAfter(start), newStart = afterDoc.childAfter(start);
    const oldEnd = beforeDoc.childAfter(Math.max(start, end.a - 1));
    const newEnd = afterDoc.childAfter(Math.max(start, end.b - 1));
    if (oldStart.index !== newStart.index || oldStart.index !== oldEnd.index || oldStart.index !== newEnd.index || !oldStart.node || !newStart.node) return null;
    const changedIndex = oldStart.index;
    const baseBlock = base.doc.child(changedIndex), oldBlock = oldStart.node, newBlock = newStart.node;
    if (!oldBlock.content.eq(baseBlock.content)) return null;
    const oldText = plainText(baseBlock), liveOldText = plainText(oldBlock), newText = plainText(newBlock);
    if (oldText !== liveOldText) return null;
    // Keep edits on word characters only. In particular, don't cache a
    // trailing space or a character that could start markup, a list prefix,
    // a LaTeX ligature or Typst syntax. Existing plain punctuation is safe
    // context and edits may sit directly beside it.
    const plainAlphabet = /^(?:[A-Za-z0-9 ,.!?]|(?<=[A-Za-z0-9])-(?=[A-Za-z0-9]))+$/;
    const wordChars = /^[A-Za-z0-9]*$/;
    if (oldText == null || newText == null || !plainAlphabet.test(oldText) || !plainAlphabet.test(newText)) return null;
    const attrs = baseBlock.attrs;
    const leading = String(attrs.leading || ""), trailing = String(attrs.trailing || "");
    if ((format === "markdown" || format === "quarto") && /^\s*\d+[.)][ \t]/.test(leading + newText)) return null;
    if (attrs.raw !== leading + oldText + trailing) return null;
    const entry = base.map.blocks[changedIndex];
    if (!entry || entry.node.type.name !== "paragraph" || !entry.node.eq(baseBlock) || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) || source.slice(entry.start, entry.end) !== attrs.raw) return null;
    const change = plan.changes[0];
    const paragraphStart = entry.start + leading.length;
    const from = change.from - paragraphStart, to = change.to - paragraphStart;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to < from || to > oldText.length ||
        change.expected !== oldText.slice(from, to) || !wordChars.test(change.expected) || !wordChars.test(change.insert) ||
        (!change.expected && !change.insert) || oldText.slice(0, from) + change.insert + oldText.slice(to) !== newText ||
        applySourceChanges(source, plan.changes) !== plan.source) return null;
    const before = oldText.slice(0, from), after = oldText.slice(to);
    if (!/[A-Za-z0-9]$/.test(before) && !/^[A-Za-z0-9]/.test(after)) return null;

    const paragraphAttrs = { ...baseBlock.attrs, raw: leading + newText + trailing, original: null };
    let paragraph = baseBlock.type.create(paragraphAttrs, newBlock.content, newBlock.marks);
    paragraph = baseBlock.type.create({ ...paragraph.attrs, original: fingerprint(paragraph.toJSON()) }, paragraph.content, paragraph.marks);
    const content = base.doc.content.replaceChild(changedIndex, paragraph);
    const doc = base.doc.type.create({ ...base.doc.attrs, source: plan.source, original: null }, content);
    const nextMap = advancePlainMap(base.map, changedIndex, paragraph, change) ?? map(doc, plan.source);
    return remember({ source: plan.source, doc, map: nextMap });
  };

  return { get, clear, advancePlainWordEdit };
}
