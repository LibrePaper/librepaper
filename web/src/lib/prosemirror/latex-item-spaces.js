import { MapMode } from "@codemirror/state";
import { sourceChangeBetween } from "./context-reconcile.js";
import { refreshOriginal } from "../prosemirror-shared/native.js";

/** Map a character of the new source to the old one; null when the change inserted it. */
function keptOffset(before, after, changes) {
  if (changes?.invertedDesc && changes.length === before.length && changes.newLength === after.length) {
    const inverse = changes.invertedDesc;
    return offset => inverse.mapPos(offset, 1, MapMode.TrackAfter);
  }
  const [{ from, to, insert }] = sourceChangeBetween(before, after);
  return offset => offset < from ? offset : offset < from + insert.length ? null : offset - insert.length + to - from;
}

/** Show the hidden blanks before an item's text that `shown` accepts, nearest to the text first. */
function showItemSpaces({ doc, map, source }, shown) {
  const create = (node, attrs, content) => {
    const next = node.type.create(attrs, content, node.marks);
    const json = { ...next.toJSON(), attrs: { ...next.attrs } };
    refreshOriginal(json);
    return node.type.create(json.attrs, content, node.marks);
  };
  const show = (paragraph, pos) => {
    const leading = String(paragraph.attrs.leading || "");
    const start = /^[ \t]+$/.test(leading) ? map.toSource(pos, 1) : null;
    if (!Number.isInteger(start) || source.slice(start, start + leading.length) !== leading) return paragraph;
    let hidden = leading.length;
    while (hidden && shown(start + hidden - 1, start)) hidden--;
    if (hidden === leading.length) return paragraph;
    const content = [paragraph.type.schema.text(leading.slice(hidden))];
    paragraph.forEach(child => content.push(child));
    return create(paragraph, { ...paragraph.attrs, leading: leading.slice(0, hidden) }, content);
  };
  const walk = (node, start) => {
    if (node.isTextblock || !node.childCount) return node;
    const text = node.type.name !== "list_item" ? -1 : node.attrs.hasLabel ? 1 : 0;
    const content = [];
    let changed = false;
    node.forEach((child, offset, index) => {
      const next = index === text && child.type.name === "paragraph" ? show(child, start + offset) : walk(child, start + offset + 1);
      changed ||= next !== child;
      content.push(next);
    });
    return changed ? create(node, node.attrs, content) : node;
  };
  return walk(doc, 0);
}

/**
 * The snapshot for a LaTeX source that replaces the committed one, as after undo
 * or a remote edit. A blank before an item's text stays visible when the
 * committed view showed that same character as text: with "Middle text" it is the
 * space before "text". A blank inserted into an item that was already there is
 * text too; one that arrives with its own \item, or after a line ending, is layout.
 */
export function latexSourceSnapshot(snapshots, before, after, changes = null) {
  const oldMap = snapshots.get(before).map;
  const snapshot = snapshots.get(after);
  if (before === after) return snapshot;
  const kept = keptOffset(before, after, changes);
  const doc = showItemSpaces(snapshot, (offset, start) => {
    const old = kept(offset);
    if (old == null) return start > 0 && after[start - 1] !== "\n" && kept(start - 1) != null;
    const from = oldMap.toVisual(old, 1);
    return from != null && oldMap.toVisual(old + 1, -1) === from + 1;
  });
  return doc === snapshot.doc ? snapshot : snapshots.set(after, doc);
}
