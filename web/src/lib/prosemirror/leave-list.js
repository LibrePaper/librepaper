import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { mapSourceOffset, sameTextLayout, sourceChangeBetween } from "./context-reconcile.js";
import { planTransaction } from "./planner.js";
import { createPositionMap } from "./positions.js";

// All that the removal may delete: the marker of one item, and the marks of a quote around it.
const MARKER = /^>*(?:[-+*]|\(?[\w#]+[.)]|\\?item\\?)>*$/;

/** Show the empty paragraph at `at`. `leftFrom` is the source from before Enter, which undo brings back. */
const waitAt = (tr, at, paragraph, format, leftFrom) => tr.insert(at, paragraph).setSelection(TextSelection.create(tr.doc, at + 1))
  .setMeta("pendingParagraph", { action: "create", format, leftFrom }).setMeta("addToHistory", false);
/** The source with a first character typed after `tr`, or undefined when the planner declines it. */
function firstText(before, source, map, tr, format) {
  const waiting = before.apply(tr), typed = waiting.tr.insertText("x");
  return planTransaction({ before, after: waiting.apply(typed), source, format, map, transactions: [tr, typed] }).source;
}

/**
 * Enter in the empty last item of a list, as two steps: `removal` takes the item out of the source, and
 * `wait` then shows an empty paragraph that waits for its text. `lifted` does both at once in the view, but
 * the source keeps the item until something is typed. Null where only `lifted` is safe.
 */
export function leaveListPlan({ state, lifted, source, format, map, parse }) {
  const { $from } = state.selection, depth = $from.depth - 1, from = $from.before(depth);
  const list = $from.node(depth - 1), { $from: caret } = lifted.selection, at = caret.before();
  // An item in the middle splits its list, and a nested one moves to the list around it.
  if (list.childCount < 2 || $from.index(depth - 1) !== list.childCount - 1 || at !== from + 1) return null;
  const removal = state.tr.delete(from, $from.after(depth)).setMeta("isolateUndo", true);
  removal.setSelection(Selection.near(removal.doc.resolve(from), -1));
  const wait = ({ tr }) => waitAt(tr, at, caret.parent, format, source);
  try {
    const plan = planTransaction({ before: state, after: state.apply(removal), source, format, map, transactions: [removal] });
    if (plan.changes?.length !== 1 || plan.changes[0].insert || !MARKER.test(plan.changes[0].expected.replace(/\s/g, ""))) return null;
    const next = EditorState.create({ doc: parse(plan.source, removal.doc) });
    if (!sameTextLayout(next.doc, removal.doc)) return null;
    // The first text must still be written as it is after `lifted`.
    const written = firstText(next, plan.source, createPositionMap(next.doc, plan.source, format), wait(next), format);
    return written && written === firstText(state, source, map, lifted, format) ? { removal, wait, source: plan.source } : null;
  } catch { return null; }
}

/**
 * Another source, such as a remote edit, arrives while the paragraph waits. Returns `wait`, which shows it again
 * after the list, or after the paragraph before a list that is gone; or after undo, the `caret` in the item that is back.
 * Null when the paragraph can wait in neither place: keepPendingBlank then tries to keep it as a blank one.
 */
export function resumeAfterList({ pending, map, parseNext, source, next, changes, format }) {
  const [created, ...others] = pending;
  const meta = created?.getMeta("pendingParagraph");
  if (typeof meta?.leftFrom !== "string" || others.length) return null;
  const { $from } = created.selection, at = $from.before(), snapshot = parseNext();
  const offset = map.toSource(Selection.near(created.before.resolve(at), -1).head, -1);
  const moved = changes?.mapPos && offset != null ? changes.mapPos(offset, -1) : mapSourceOffset(offset, sourceChangeBetween(source, next), -1);
  const pos = moved == null ? null : snapshot.map.toVisual(moved, -1);
  if (pos != null) {
    const $pos = snapshot.doc.resolve(pos);
    let end = !$pos.parent.inlineContent ? pos : $pos.parentOffset ? $pos.after() : $pos.before(), inList = false;
    for (let depth = $pos.depth; depth > 0; depth--) {
      if (!["bullet_list", "ordered_list"].includes($pos.node(depth).type.name)) continue;
      end = $pos.after(depth);
      inList = true;
      if ($pos.node(depth - 1).type.name !== "list_item") break;
    }
    if (inList && next === meta.leftFrom) return { snapshot, caret: end - 3 };
    const paragraph = snapshot.doc.resolve(end).depth ? $from.parent : $from.parent.type.create({ format });
    const wait = ({ tr }) => waitAt(tr, end, paragraph, format, meta.leftFrom), before = EditorState.create({ doc: snapshot.doc });
    try { if (firstText(before, next, snapshot.map, wait(before), format)) return { snapshot, wait }; } catch { /* It cannot wait there. */ }
  }
  created.setMeta("pendingParagraph", { ...meta, pos: at });
  return null;
}
