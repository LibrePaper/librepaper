import { createEditor } from "./view.js";

// Map positions by explicit remote changes, or one guarded textual delta.
// Equal text elsewhere never establishes identity.
export function mapHostSelection(before, after, selection, changes = null) {
  if (!selection) return null;
  if (changes?.mapPos) {
    const forward = selection.anchor <= selection.head, empty = selection.anchor === selection.head;
    return { anchor: changes.mapPos(selection.anchor, empty || !forward ? 1 : -1),
      head: changes.mapPos(selection.head, empty || forward ? 1 : -1) };
  }
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let oldTo = before.length, newTo = after.length;
  while (oldTo > from && newTo > from && before[oldTo - 1] === after[newTo - 1]) { oldTo--; newTo--; }
  const map = (offset, assoc) => {
    if (offset < from || offset === from && assoc < 0) return offset;
    if (offset > oldTo || offset === oldTo && assoc > 0) return offset + newTo - oldTo;
    return assoc < 0 ? from : newTo;
  };
  const forward = selection.anchor <= selection.head, empty = selection.anchor === selection.head;
  return { anchor: map(selection.anchor, empty || !forward ? 1 : -1), head: map(selection.head, empty || forward ? 1 : -1) };
}

/** Adapt only actual V2 capabilities to the app's native source/undo host. */
export function createAppEditor(host, { source, format, onChange, onUndo, onRedo, onSelect, initialSourceSelection }) {
  const editor = createEditor(host, { source, format, onChange, onUndo, onRedo,
    onSelection(selection) { onSelect?.({ ...selection, level: 0, maxHeading: 6 }); } });
  const sync = (next, changes = null) => {
    const selection = mapHostSelection(editor.getSource(), next, editor.getSourceSelection(), changes);
    editor.setSource(next, format, selection);
  };
  if (initialSourceSelection) editor.selectSource(initialSourceSelection.anchor, initialSourceSelection.head, false);
  return {
    view: editor.view, focus: editor.focus, destroy: editor.destroy, getSource: editor.getSource,
    getSourceSelection: editor.getSourceSelection, selectSource: editor.selectSource, setSource: sync,
    command(name) {
      if (name === "undo") return onUndo() === true;
      if (name === "redo") return onRedo() === true;
      if (name === "bold" || name === "italic") return editor.toggleMark(name === "bold" ? "strong" : "em");
      return false;
    },
  };
}
