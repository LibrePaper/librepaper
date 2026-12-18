import { fingerprint } from "../prosemirror-shared/native.js";
import { advancePlainMap, safePlainEdit, styledWordEdit } from "./positions.js";

// Verify one splice against the supplied result without constructing another
// whole-document string (which would then also need hashing for equality).
const matchesSourceChange = (source, next, change) => {
  if (!change || !Number.isInteger(change.from) || !Number.isInteger(change.to) ||
      change.from < 0 || change.to < change.from || change.to > source.length ||
      typeof change.insert !== "string" || typeof change.expected !== "string" ||
      source.slice(change.from, change.to) !== change.expected) return false;
  const {from, to, insert} = change;
  return next.length === source.length - (to - from) + insert.length &&
    next.startsWith(insert, from) &&
    next.slice(0, from) === source.slice(0, from) &&
    next.slice(from + insert.length) === source.slice(to);
};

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

// Use a single real transaction step to locate the touched top-level child
// without recursively diffing both complete documents. Identity proves the
// supplied documents are exactly the step's before/after pair.
const replaceStepWindow = (transactions, beforeDoc, afterDoc) => {
  if (!Array.isArray(transactions) || transactions.length !== 1 || !beforeDoc || !afterDoc) return null;
  const transaction = transactions[0];
  if (transaction.before !== beforeDoc || transaction.doc !== afterDoc || transaction.steps?.length !== 1) return null;
  const step = transaction.steps[0];
  if (step?.jsonID !== "replace" || !Number.isInteger(step.from) || !Number.isInteger(step.to) ||
      step.to < step.from || !step.slice || step.slice.openStart !== 0 || step.slice.openEnd !== 0) return null;
  const oldEndPos = Math.max(step.from, step.to - 1);
  const newEndPos = Math.max(step.from, step.from + step.slice.size - 1);
  if (oldEndPos > beforeDoc.content.size || newEndPos > afterDoc.content.size) return null;
  const oldStart = beforeDoc.childAfter(step.from), newStart = afterDoc.childAfter(step.from);
  const oldEnd = beforeDoc.childAfter(oldEndPos), newEnd = afterDoc.childAfter(newEndPos);
  if (oldStart.index !== newStart.index || oldStart.index !== oldEnd.index || oldStart.index !== newEnd.index ||
      !oldStart.node || !newStart.node) return null;
  return { start: oldStart, end: oldEnd, newStart, newEnd };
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
  /** Replace the document of a source, for instance to show spaces that the parser hides. */
  const set = (source, doc) => remember({ source, doc, map: map(doc, source) });
  const clear = () => snapshots.clear();

  /**
   * Advance the cache without reparsing a single plain prose edit.
   * Every condition is conservative; callers can simply fall back to get().
   */
  const advancePlainWordEdit = ({ source, plan, beforeDoc, afterDoc, format, transactions = null }) => {
    const base = get(source);
    // The same source can be shown with or without a blank paragraph. Keep only what the view shows.
    if (plan?.source !== source && afterDoc && snapshots.get(plan?.source)?.doc.content.size !== afterDoc.content.size) snapshots.delete(plan?.source);
    if (!plan || typeof plan.source !== "string" || plan.changes?.length !== 1 ||
        !beforeDoc || !afterDoc || beforeDoc.childCount !== afterDoc.childCount) return null;
    let window = replaceStepWindow(transactions, beforeDoc, afterDoc);
    if (!window) {
      const start = beforeDoc.content.findDiffStart(afterDoc.content);
      const end = beforeDoc.content.findDiffEnd(afterDoc.content);
      if (start == null || !end) return null;
      window = {
        start: beforeDoc.childAfter(start),
        end: beforeDoc.childAfter(Math.max(start, end.a - 1)),
        newStart: afterDoc.childAfter(start),
        newEnd: afterDoc.childAfter(Math.max(start, end.b - 1)),
      };
    }
    if (beforeDoc.childCount !== base.doc.childCount) return null;
    const { start: oldStart, end: oldEnd, newStart, newEnd } = window;
    if (oldStart.index !== newStart.index || oldStart.index !== oldEnd.index || oldStart.index !== newEnd.index || !oldStart.node || !newStart.node) return null;
    const changedIndex = oldStart.index;
    const baseBlock = base.doc.child(changedIndex), oldBlock = oldStart.node, newBlock = newStart.node;
    if (!oldBlock.content.eq(baseBlock.content)) return null;
    const attrs = baseBlock.attrs;
    const entry = base.map.blocks[changedIndex], change = plan.changes[0];
    if (!change || !entry || entry.node.type.name !== "paragraph" || !entry.node.eq(baseBlock) ||
        !Number.isInteger(entry.start) || !Number.isInteger(entry.end) ||
        source.slice(entry.start, entry.end) !== attrs.raw) return null;
    let marked = false;
    baseBlock.forEach(child => { if (child.marks.length) marked = true; });
    let raw;
    if (marked) {
      if (!styledWordEdit(baseBlock, newBlock, change, entry.start, format)) return null;
      raw = attrs.raw.slice(0, change.from - entry.start) + change.insert + attrs.raw.slice(change.to - entry.start);
    } else {
      const oldText = plainText(baseBlock), newText = plainText(newBlock);
      if (oldText == null || newText == null) return null;
      const leading = String(attrs.leading || ""), trailing = String(attrs.trailing || "");
      if ((format === "markdown" || format === "quarto") && /^\s*\d+[.)][ \t]/.test(leading + newText)) return null;
      if (attrs.raw !== leading + oldText + trailing) return null;
      const from = change.from - entry.start - leading.length, to = change.to - entry.start - leading.length;
      if (!Number.isInteger(from) || !Number.isInteger(to) ||
          !safePlainEdit(oldText, newText, change, from, to)) return null;
      raw = leading + newText + trailing;
    }
    if (!matchesSourceChange(source, plan.source, change)) return null;
    let paragraph = baseBlock.type.create({ ...attrs, raw, original: null }, newBlock.content, newBlock.marks);
    paragraph = baseBlock.type.create({ ...paragraph.attrs, original: fingerprint(paragraph.toJSON()) }, paragraph.content, paragraph.marks);
    const content = base.doc.content.replaceChild(changedIndex, paragraph);
    const doc = base.doc.type.create({ ...base.doc.attrs, source: plan.source, original: null }, content);
    const fastMap = advancePlainMap(base.map, changedIndex, paragraph, change, plan.source);
    if (marked && !fastMap) return null;
    const nextMap = fastMap ?? map(doc, plan.source);
    return remember({ source: plan.source, doc, map: nextMap });
  };

  return { get, set, clear, advancePlainWordEdit, peek: source => snapshots.get(source) };
}
