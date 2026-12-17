import { EditorState, Plugin, PluginKey, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { isBlankText } from "./native.js";
import { emptyDivDepth, holdsNothing } from "./empty-div.js";
import { fitPastedBlocks, takesParagraphs } from "./container-split.js";
import { applyProjectionUpdate, sameTextLayout } from "./context-reconcile.js";
import { continuedLine, isAnyTypstList, leavesRow, takesRowBeside } from "./typst-lists.js";

const pendingKey = new PluginKey("librepaper-pending-paragraph");
const META = "pendingParagraph";
const isComposing = (view, event) => Boolean(event.isComposing || event.keyCode === 229 || view.composing);
const isWordChar = value => /[\p{L}\p{N}]/u.test(value || "");
const insideTable = $position => {
  for (let depth = $position.depth; depth > 0; depth--) {
    if (["table", "table_cell", "table_row"].includes($position.node(depth).type.name)) return true;
  }
  return false;
};

function paragraphAt(selection) {
  if (!selection.empty || selection.$from.parent.type.name !== "paragraph" || insideTable(selection.$from)) return null;
  const $from = selection.$from;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === "list_item") return null;
  }
  const depth = $from.depth;
  return {
    node: $from.parent,
    from: $from.before(depth),
    to: $from.after(depth),
    depth,
    offset: $from.parentOffset,
  };
}
function unsupportedEnter(selection, format) {
  const { $from, $to } = selection;
  if (insideTable($from) || insideTable($to)) return true;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === "list_item") return false;
  }
  if ($from.parent.type.name === "metadata_title" || format === "latex" && $from.parent.type.name === "heading") return true;
  if (!$from.sameParent($to)) return false;
  if (format === "typst" && $from.parent.type.name === "paragraph" && $from.parent.attrs.listKind) return false;
  return $from.parent.type.name === "paragraph" && !takesParagraphs($from, $to, format);
}
function setCaret(tr, pos, bias = 1) {
  const safe = Math.max(0, Math.min(pos, tr.doc.content.size));
  try { tr.setSelection(Selection.near(tr.doc.resolve(safe), bias)); }
  catch { tr.setSelection(Selection.atStart(tr.doc)); }
  return tr;
}
const isTypstList = node => Boolean(node?.attrs.environment?.startsWith("typst-list-"));
function emptyPending(view, pending) {
  if (!pending || !Number.isInteger(pending.pos)) return null;
  const node = view.state.doc.nodeAt(pending.pos);
  // The list button has put the paragraph into a list, which has its own keys.
  if (node && view.state.doc.resolve(pending.pos).parent.type.name === "list_item") return null;
  return node?.type.name === "paragraph" && node.content.size === 0 ? node : null;
}
function insertPending(state, paragraph, pending) {
  const tr = state.tr.insert(pending.pos, paragraph);
  return tr.setSelection(TextSelection.create(tr.doc, pending.pos + 1))
    .setMeta(META, pending).setMeta(pendingKey, pending).setMeta("addToHistory", false);
}
function startPending(view, format, block, before = false) {
  const state = view.state;
  // Inside a container the new paragraph takes the native indentation of its neighbour.
  // A list row's indentation belongs to its marker instead.
  const { leading, listKind, listLevel, listMarker } = block.node.attrs;
  const indented = block.depth > 1 && !listKind && /^\s*$/.test(leading);
  // A new Typst list row shows its marker at once; the reparse after typing renumbers the rest.
  const row = format === "typst" && listKind
    ? { listKind, listLevel, listMarker: before ? listMarker : listMarker.replace(/^\d+/, number => String(Number(number) + 1)) } : {};
  const paragraph = state.schema.nodes.paragraph.create({ format, ...(indented ? { leading } : {}), ...row });
  const at = before ? block.from : block.to;
  const pending = { action: "create", ...(before ? { before: true } : {}), format, from: at, pos: at,
    resumePos: at + (before ? 1 : -1) };
  view.dispatch(insertPending(state, paragraph, pending));
  return true;
}
function cancelPending(view, pending) {
  const node = emptyPending(view, pending);
  if (!node) return false;
  const tr = view.state.tr.delete(pending.pos, pending.pos + node.nodeSize);
  setCaret(tr, pending.resumePos, -1);
  tr.setMeta(META, { ...pending, action: "cancel" });
  tr.setMeta(pendingKey, { action: "clear" });
  tr.setMeta("addToHistory", false);
  view.dispatch(tr);
  return true;
}
/** Whether `applied` leaves the empty paragraph at `at` alone, or removes it as part of a larger change. */
function leavesPending(applied, at, depth, doc) {
  let touched = false, gone = false;
  for (const map of applied.flatMap(tr => tr.mapping.maps)) {
    if (gone) break;
    map.forEach((from, to, newFrom, newTo) => {
      if (from === at + 1 || to === at + 1 || from === at && to === at + 2 && newTo > newFrom) touched = true;
    });
    const moved = map.mapResult(at, 1);
    gone = moved.deleted;
    at = moved.pos;
  }
  return !touched && (gone || doc.resolve(at).depth === depth);
}
/**
 * The source cannot hold every empty paragraph that Enter leaves behind. When
 * the user edits elsewhere, take that Enter back and keep the edit: returns the
 * state without the paragraph, and the edit as transactions on `committed`.
 * Null when there is no such paragraph, or when the edit is its first text.
 */
export function withdrawPending(committed, pending, applied, state) {
  const [created] = pending, meta = created?.getMeta(META);
  if (pending.length !== 1 || meta?.action !== "create" || applied.some(tr => tr.getMeta(META)?.action === "cancel")) return null;
  const undo = new Mapping(), transactions = [];
  let doc = committed.doc, selection = state.selection.toJSON();
  if (!sameTextLayout(state.doc, doc)) {
    // An Enter that leaves a list has no `pos`; its caret is in the paragraph.
    const at = meta.pos ?? created.selection.$from.before();
    if (!leavesPending(applied, at, created.doc.resolve(at).depth, state.doc)) return null;
    // Rebase the edit over the inverse of Enter. Each step's own inverse mirrors its new form.
    const steps = applied.flatMap(tr => tr.steps);
    for (const step of [...created.steps, ...steps].reverse()) undo.appendMap(step.getMap().invert());
    let base = EditorState.create({ doc }), index = steps.length;
    for (const edit of applied) {
      const tr = base.tr;
      for (const step of edit.steps) {
        const mapped = step.map(undo.slice(index--));
        if (!mapped || tr.maybeStep(mapped).failed) return null;
        undo.appendMap(mapped.getMap(), index);
      }
      Object.assign(/** @type {any} */ (tr).meta, /** @type {any} */ (edit).meta);
      transactions.push(tr);
      base = base.apply(tr);
    }
    doc = base.doc;
    selection = state.selection.map(doc, undo).toJSON();
    transactions.at(-1)?.setSelection(Selection.fromJSON(doc, selection));
  }
  const tr = applyProjectionUpdate(state.tr, doc);
  tr.setSelection(Selection.fromJSON(tr.doc, selection)).setMeta(META, { action: "cancel" }).setMeta("addToHistory", false);
  // The edit can itself be an Enter elsewhere, whose own empty paragraph goes on.
  const next = transactions.find(edit => edit.getMeta(META)?.action === "create" && Number.isInteger(edit.getMeta(META).pos));
  const moved = next && { ...next.getMeta(META), pos: undo.map(next.getMeta(META).pos, 1), resumePos: undo.map(next.getMeta(META).resumePos, -1) };
  next?.setMeta(META, moved);
  tr.setMeta(pendingKey, moved ?? { action: "clear" });
  return { state: state.apply(tr), transactions };
}
/** A cancelled composition ended the wait for the first text of Enter's paragraph. Wait again. */
export const resumePending = (created, tr) => tr.setMeta(pendingKey, created.getMeta(pendingKey));
/** The state without Enter's paragraph once the user has put the selection elsewhere, where it stays. Null while the caret waits there. */
export function leaveWaiting(committed, pending, state) {
  const [created] = pending, { selection } = state;
  if (pending.length !== 1 || created.getMeta(META)?.action !== "create" || selection.empty && selection.from === created.selection.from) return null;
  const left = withdrawPending(committed, pending, [], state)?.state;
  if (!left || selection.toJSON().type !== "text") return left ?? null;
  // An end of a range in the paragraph itself moves back towards the other end.
  const back = created.mapping.invert(), place = pos => left.doc.resolve(back.map(pos));
  return left.apply(left.tr.setSelection(TextSelection.between(place(selection.anchor), place(selection.head))));
}
/** The state in which Enter waits again, when only spaces were typed or pasted in its paragraph: those are no text yet. */
export function waitAgain(transactions, state) {
  const [created, ...typed] = transactions;
  const { $from } = state.selection, { parent } = $from;
  if (created?.getMeta(META)?.action !== "create" || !typed.length || !parent.inlineContent ||
      parent.textContent.trim() || parent.textContent.length !== parent.content.size) return null;
  const tr = state.tr.delete($from.start(), $from.end());
  return tr.doc.eq(created.doc) ? state.apply(resumePending(created, tr)) : null;
}
/** A drag that moves text into Enter's empty paragraph, as two steps: its first text, then the cut elsewhere. */
/** @param {readonly any[]} transactions */
export function splitPendingDrop(transactions, tr) {
  const [created] = transactions;
  if (created?.getMeta(META)?.action !== "create" || tr.getMeta("uiEvent") !== "drop" || tr.steps.length !== 2) return null;
  const [cut, put] = tr.steps, caret = created.selection.from, text = put.map(cut.getMap().invert());
  if (!text || text.from > caret || text.to < caret) return null;
  // filterTransaction refuses spaces alone in such a row. Kept whole, the drag is refused with its cut.
  const { content } = text.slice;
  if (created.getMeta(META).continues && !content.textBetween(0, content.size, "", "\ufffc").trim()) return null;
  const rest = cut.map(text.getMap());
  return rest && [text, rest];
}
/** A second Enter on an empty last row leaves a top-level Typst list for a paragraph after it. */
function leaveTypstList(view, format, pending) {
  const $row = view.state.doc.resolve(pending.pos);
  if ($row.depth !== 1 || !isTypstList($row.parent) || $row.index() !== $row.parent.childCount - 1) return;
  const from = $row.before();
  // The row goes first, so that the paragraph is an ordinary pending one that stays when the user edits elsewhere.
  if (!cancelPending(view, pending)) return;
  const node = view.state.doc.nodeAt(from);
  if (isTypstList(node)) startPending(view, format, { node, from, to: from + node.nodeSize, depth: 1 });
}
function splitParagraph(view, block) {
  const { state } = view;
  const text = block.node.textBetween(0, block.node.content.size, "", "\ufffc");
  const offset = block.offset;
  const left = text.slice(0, offset);
  const right = text.slice(offset);
  const leftSpace = /[ \t\r\n]+$/.exec(left)?.[0] || "";
  const rightSpace = /^[ \t\r\n]+/.exec(right)?.[0] || "";
  const selectionPos = state.selection.from;
  let splitPos = selectionPos;
  const tr = state.tr;
  if (leftSpace) {
    tr.delete(splitPos - leftSpace.length, splitPos);
    splitPos -= leftSpace.length;
  }
  if (rightSpace) tr.delete(splitPos, splitPos + rightSpace.length);
  try { tr.split(splitPos); }
  catch { return false; }
  setCaret(tr, splitPos + 2, 1);
  tr.setMeta("paragraphSplit", { format: state.doc.attrs.format, from: selectionPos, splitAt: splitPos });
  view.dispatch(tr);
  return true;
}
function parentSiblings(doc, selection) {
  if (!selection.empty) return null;
  const $pos = selection.$from;
  if ($pos.parent.type.name !== "paragraph" || insideTable($pos)) return null;
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === "list_item") return null;
  }
  const depth = $pos.depth;
  if (depth < 1) return null;
  const parent = $pos.node(depth - 1);
  const index = $pos.index(depth - 1);
  const current = $pos.node(depth);
  return { $pos, depth, parent, index, current, from: $pos.before(depth), to: $pos.after(depth) };
}
function joinAt(view, current, direction) {
  const { state } = view;
  const { parent, index, from, to } = current;
  const neighborIndex = direction < 0 ? index - 1 : index + 1;
  if (neighborIndex < 0 || neighborIndex >= parent.childCount) return false;
  // An emptied paragraph between two Typst lists goes, and they read back as one list.
  if (parent.type.name === "doc" && parent.attrs.format === "typst" && !current.current.content.size && [index - 1, index + 1].every(at => isAnyTypstList(parent.maybeChild(at)))) {
    view.dispatch(setCaret(state.tr.delete(from, to), from, direction));
    return true;
  }
  const neighbor = parent.child(neighborIndex);
  if (neighbor.type.name !== "paragraph" || current.current.type.name !== "paragraph") return false;
  // The source of some rows cannot join, for instance one with hand-numbered rows below it.
  if (isTypstList(parent) && !leavesRow(parent, Math.max(index, neighborIndex))) return true;
  const left = direction < 0 ? neighbor : current.current;
  const right = direction < 0 ? current.current : neighbor;
  const leftLast = [...left.textContent].at(-1) || "";
  const rightFirst = [...right.textContent][0] || "";
  const addSpace = isWordChar(leftLast) && isWordChar(rightFirst);
  const joinPos = direction < 0 ? from : to;
  const leftStart = direction < 0 ? from - neighbor.nodeSize : from;
  const seam = leftStart + 1 + left.content.size;
  let tr;
  try { tr = state.tr.join(joinPos); }
  catch { return false; }
  if (addSpace) tr.insertText(" ", seam);
  setCaret(tr, seam + (addSpace && direction < 0 ? 1 : 0), -1);
  tr.setMeta("paragraphJoin", { direction, addSpace, from: joinPos });
  view.dispatch(tr);
  return true;
}

/** An empty Markdown item, which a list command nests in the item above. The other formats have no source for that. */
const isEmptyMarkdownItem = ({ doc, selection: { $from } }) => ["markdown", "quarto"].includes(doc.attrs.format) &&
  ["bullet_list", "ordered_list"].includes($from.node(1).type.name) && $from.node(-1).type.name === "list_item" && $from.index(-1) === 0;
/** A command that makes other blocks. The title of a LaTeX frame or box is an argument, which can hold none, so it stays. */
export const outsideTitle = command => (state, dispatch, view) => {
  let title = false;
  state.doc.nodesBetween(state.selection.from, state.selection.to, node => { title ||= node.attrs.command === "frame-title"; });
  return !title && command(state, dispatch, view);
};
/** A list or heading command. A container has no source for an empty list or heading, so an empty paragraph there stays. */
export const blockCommand = command => (state, dispatch, view) => {
  const { empty, $from } = state.selection;
  if (empty && emptyDivDepth($from)) return false;
  if (empty && $from.depth > 1 && $from.parent.type.name === "paragraph" && !$from.parent.content.size && !isEmptyMarkdownItem(state)) return false;
  return outsideTitle(command)(state, dispatch, view);
};

/** Backspace or Delete in an empty conditional div, or in text right beside it, removes the div. The default key would lift its paragraph out instead. */
function removeEmptyDiv(view, key) {
  const { $from, empty } = view.state.selection, depth = empty ? emptyDivDepth($from) : 0, back = key === "Backspace";
  if (!empty || $from.parentOffset !== (back ? 0 : $from.parent.content.size)) return false;
  let from = depth ? $from.before(depth) : null;
  // A blank paragraph beside the div has its own keys.
  if (!depth && $from.parent.isTextblock && $from.parent.content.size) {
    const $edge = view.state.doc.resolve(back ? $from.before() : $from.after()), beside = back ? $edge.nodeBefore : $edge.nodeAfter;
    if (beside && holdsNothing(beside)) from = back ? $edge.pos - beside.nodeSize : $edge.pos;
  }
  if (from == null) return false;
  const tr = view.state.tr.delete(from, from + view.state.doc.nodeAt(from).nodeSize);
  if (depth) tr.setSelection(Selection.near(tr.doc.resolve(from), back ? -1 : 1));
  view.dispatch(tr.setMeta("isolateUndo", true).scrollIntoView());
  return true;
}

/** The end of the prose above a Typst list row that starts at `pos`. A figure's caption is not the item's own text. */
function proseAbove(list, index, pos) {
  while (--index >= 0) {
    const above = list.child(index);
    pos -= above.nodeSize;
    if (above.type.name === "paragraph") return pos + 1 + above.content.size;
  }
  return pos;
}
/** Whether a position is in a row that continues a Typst list item and has lost its text. */
function inEmptiedRow($pos) {
  const row = $pos.parent, { listKind, listMarker, raw } = row.attrs;
  return $pos.depth > 1 && row.type.name === "paragraph" && isTypstList($pos.node(-1)) && listKind === "list" && !listMarker && raw != null &&
    row.content.size === row.textContent.length && !row.textContent.trim();
}
/**
 * The source cannot hold a line without text that continues a Typst list item. Returns the transaction that removes
 * the rows which `transactions` emptied, or null. When the caret was in such a row, `place` is where emptyRowAt
 * shows an empty one again once the removal is saved.
 */
export function dropEmptiedRows(state, transactions) {
  const maps = transactions.flatMap(tr => tr.mapping.maps), rows = new Set();
  maps.forEach((map, at) => map.forEach((_from, _to, from, to) => {
    const rest = new Mapping(maps.slice(at + 1));
    for (const pos of [rest.map(from, 1), rest.map(to, -1)]) {
      const $pos = state.doc.resolve(pos);
      if (inEmptiedRow($pos)) rows.add($pos.before());
    }
  }));
  if (!rows.size) return null;
  const tr = state.tr, { $from, empty } = state.selection;
  for (const pos of [...rows].sort((a, b) => b - a)) tr.delete(pos, pos + state.doc.nodeAt(pos).nodeSize);
  if (!empty || !$from.depth || !rows.has($from.before())) return { tr, place: null };
  const list = $from.node(-1), index = $from.index(-1);
  setCaret(tr, tr.mapping.map(proseAbove(list, index, $from.before()), -1), -1);
  const line = rows.size === 1 ? continuedLine(list, index) : null;
  return { tr, place: line && { ...line, path: Array.from({ length: $from.depth - 1 }, (_, depth) => $from.index(depth)), listLevel: $from.parent.attrs.listLevel } };
}
/** The transaction that shows an empty row in the `place` of a dropped one. Like Enter's, it waits for its text. */
export function emptyRowAt(state, { path, at, leading, listLevel }) {
  let list = state.doc, pos = 0;
  const pass = count => { for (let index = 0; index < count; index++) pos += list.child(index).nodeSize; };
  for (const index of path) {
    if (index >= list.childCount) return null;
    pass(index);
    list = list.child(index);
    pos++;
  }
  if (!isTypstList(list) || at > list.childCount) return null;
  pass(at);
  const paragraph = state.schema.nodes.paragraph.create({ format: "typst", leading, listKind: "list", listLevel });
  return insertPending(state, paragraph, { action: "create", continues: true, format: "typst", from: pos, pos, resumePos: proseAbove(list, at, pos) });
}

/** Handle paragraph split, pending end Enter, and safe same-parent joins. */
export function paragraphKeys({ format }) {
  return new Plugin({
    key: pendingKey,
    state: {
      init: () => null,
      apply(tr, value) {
        const meta = tr.getMeta(pendingKey);
        if (meta?.action === "clear") return null;
        if (meta?.action === "create") return meta;
        if (value && tr.docChanged) return { ...value, pos: tr.mapping.map(value.pos, 1), resumePos: tr.mapping.map(value.resumePos, -1) };
        return value;
      },
    },
    // Spaces alone are no text for a row without a marker: the source would read them as a blank line.
    filterTransaction(tr, state) {
      const pending = tr.docChanged && !tr.getMeta(META) ? pendingKey.getState(state) : null;
      const row = pending?.continues ? tr.doc.nodeAt(tr.mapping.map(pending.pos, 1)) : null;
      return row?.type.name !== "paragraph" || !row.content.size || row.content.size !== row.textContent.length || Boolean(row.textContent.trim());
    },
    appendTransaction(transactions, oldState, newState) {
      const { $head } = newState.selection, title = $head.parent;
      const heading = title.type.name === "heading" && $head.depth === 1, list = $head.depth === 3 ? $head.node(1) : null;
      // A list without source of its own, which the list button made or undo kept.
      const item = ["bullet_list", "ordered_list"].includes(list?.type.name) && isBlankText(list.attrs.raw ?? "") && list.childCount === 1 && $head.node(2).childCount === 1;
      const spaces = title.content.size === title.textContent.length ? /^\s*/.exec(title.textContent)[0].length : 0;
      const only = spaces === title.content.size;
      // Spaces are no title and no item. Without this, they would stay in the view only and block other edits.
      if (spaces && (heading && only || item && (only || !oldState.selection.$head.parent.content.size)) &&
          transactions.some(tr => tr.docChanged) && !transactions.some(tr => tr.getMeta("addToHistory") === false)) {
        return newState.tr.delete($head.start(), $head.start() + spaces);
      }
      const pending = pendingKey.getState(oldState);
      if (!pending || transactions.some(tr => tr.getMeta(META))) return null;
      if (!transactions.some(tr => tr.docChanged)) return null;
      const pos = pendingKey.getState(newState)?.pos;
      if (!Number.isInteger(pos)) return null;
      const node = newState.doc.nodeAt(pos);
      if (node?.type.name !== "paragraph" || node.content.size === 0) return null;
      const commit = { ...pending, pos, action: "commit" };
      return newState.tr.setMeta(META, commit).setMeta(pendingKey, { action: "clear" }).setMeta("addToHistory", false);
    },
    props: {
      // Each remaining line becomes a paragraph. Blank lines, when there are any,
      // mark the paragraphs, so the other line endings are only hard wrapping.
      transformPastedText(text, _plain, view) {
        if (!view.state.selection.$from.parent.inlineContent || !/[\r\n]/.test(text)) return text;
        const lines = text.split(/\r\n?|\n/).map(line => line.trim()).join("\n").replace(/^\n+|\n+$/g, "");
        if (!lines.includes("\n\n")) return lines || text;
        return lines.split(/\n{2,}|\n(?=(?:[-+*•]|\d+[.)])\s)/).map(part => part.replaceAll("\n", " ")).join("\n");
      },
      transformPasted(slice, view) {
        return view.dragging ? slice : fitPastedBlocks(slice, view.state, format);
      },
      // Nothing is left of blocks that a title cannot hold, so its selected words stay.
      handlePaste(view, _event, slice) {
        const { $from, empty } = view.state.selection;
        return !empty && !slice.size && $from.parent.attrs.command === "frame-title";
      },
      handleKeyDown(view, event) {
        if (isComposing(view, event)) return false;
        if ((event.key === "Backspace" || event.key === "Delete" && !event.shiftKey) && removeEmptyDiv(view, event.key)) return true;
        const pending = pendingKey.getState(view.state);
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const empty = emptyPending(view, pending);
          if (empty && view.state.selection.empty && view.state.selection.from === pending.pos + 1) { leaveTypstList(view, format, pending); return true; }
          if (unsupportedEnter(view.state.selection, format)) return true;
          const block = paragraphAt(view.state.selection);
          if (!block) return false;
          if (!block.node.content.size && !block.node.attrs.listKind) return true;
          const atStart = block.offset === 0 && block.node.content.size > 0;
          const { $from } = view.state.selection, list = $from.depth > 1 ? $from.node(-1) : null;
          // The source cannot take a new row here, so neither does the view.
          if (isTypstList(list) && !takesRowBeside(list, $from.index(-1), atStart)) return true;
          if (atStart) return startPending(view, format, block, true);
          if (block.offset === block.node.content.size) { startPending(view, format, block); return true; }
          if (view.state.selection.empty) return splitParagraph(view, block);
          return false;
        }
        if (event.key === "Backspace" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (emptyPending(view, pending) && view.state.selection.empty && view.state.selection.from === pending.pos + 1) return cancelPending(view, pending);
          const current = parentSiblings(view.state.doc, view.state.selection);
          if (current && current.$pos.parentOffset === 0) return joinAt(view, current, -1);
        }
        if (event.key === "Delete" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const current = parentSiblings(view.state.doc, view.state.selection);
          if (current && current.$pos.parentOffset === current.current.content.size) return joinAt(view, current, 1);
        }
        return false;
      },
    },
  });
}
