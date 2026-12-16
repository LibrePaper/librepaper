import { fingerprint, minimalChange, applySourceChanges } from "./native.js";

const children = doc => Array.from({ length: doc.childCount }, (_, index) => doc.child(index));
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
   * Advance the cache without reparsing a single plain ASCII word edit.
   * Every condition is conservative; callers can simply fall back to get().
   */
  const advancePlainWordEdit = ({ source, plan, beforeDoc, afterDoc, format }) => {
    const base = get(source);
    if (!plan || typeof plan.source !== "string" || plan.changes?.length !== 1 ||
        !beforeDoc || !afterDoc || beforeDoc.childCount !== afterDoc.childCount) return null;
    const oldBlocks = children(beforeDoc), newBlocks = children(afterDoc), baseBlocks = children(base.doc);
    if (baseBlocks.length !== oldBlocks.length) return null;
    let changedIndex = -1;
    for (let index = 0; index < oldBlocks.length; index++) {
      if (oldBlocks[index].eq(newBlocks[index])) continue;
      if (changedIndex >= 0) return null;
      changedIndex = index;
    }
    if (changedIndex < 0) return null;
    const baseBlock = baseBlocks[changedIndex], newBlock = newBlocks[changedIndex];
    const oldText = plainText(baseBlock), liveOldText = plainText(oldBlocks[changedIndex]), newText = plainText(newBlock);
    if (oldText !== liveOldText) return null;
    const plainAlphabet = /^[A-Za-z0-9 ,.!?]+$/;
    if (oldText == null || newText == null || !plainAlphabet.test(oldText) || !plainAlphabet.test(newText)) return null;
    const textChange = minimalChange(oldText, newText);
    const isWord = value => value === "" || /^[A-Za-z0-9]+$/.test(value);
    if (textChange.from <= 0 || textChange.to >= oldText.length ||
        !isWord(textChange.expected) || !isWord(textChange.insert) || (!textChange.expected && !textChange.insert) ||
        !/[A-Za-z0-9]$/.test(oldText.slice(0, textChange.from)) || !/^[A-Za-z0-9]/.test(oldText.slice(textChange.to))) return null;

    const attrs = baseBlock.attrs;
    const leading = String(attrs.leading || ""), trailing = String(attrs.trailing || "");
    if (attrs.raw !== leading + oldText + trailing) return null;
    let pmStart = 0;
    for (let index = 0; index < changedIndex; index++) pmStart += baseBlocks[index].nodeSize;
    const entry = base.map.blocks[changedIndex];
    if (!entry || entry.from !== pmStart || entry.node.type.name !== "paragraph" || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) || source.slice(entry.start, entry.end) !== attrs.raw) return null;
    const from = entry.start + leading.length + textChange.from;
    const to = entry.start + leading.length + textChange.to;
    const change = plan.changes[0];
    if (change.from !== from || change.to !== to || change.expected !== textChange.expected || change.insert !== textChange.insert ||
        applySourceChanges(source, plan.changes) !== plan.source) return null;

    const paragraphAttrs = { ...baseBlock.attrs, raw: leading + newText + trailing, original: null };
    let paragraph = baseBlock.type.create(paragraphAttrs, newBlock.content, newBlock.marks);
    paragraph = baseBlock.type.create({ ...paragraph.attrs, original: fingerprint(paragraph.toJSON()) }, paragraph.content, paragraph.marks);
    const content = base.doc.content.replaceChild(changedIndex, paragraph);
    const doc = base.doc.type.create({ ...base.doc.attrs, source: plan.source, original: null }, content);
    return remember({ source: plan.source, doc, map: map(doc, plan.source) });
  };

  return { get, clear, advancePlainWordEdit };
}
