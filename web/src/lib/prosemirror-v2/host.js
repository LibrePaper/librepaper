import { planList } from "./lists.js";
import { planCitation } from "./citations.js";
import { figureAsset } from "./figure.js";
import { planHeading, headingState, maxHeadingLevel } from "./headings.js";
import { createEditor, createNativeMathRenderer } from "./view.js";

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
export function createAppEditor(host, { source, format, onChange, onUndo, onRedo, onSelect, onRejectedDraft, recoveryDraft, initialSourceSelection, review = null, vim = false, onMode, onUnsupported, onSearch, project = null }) {
  const nativeMath = format === "typst" ? createNativeMathRenderer(project, () => editor.getSource()) : null;
  const editor = createEditor(host, { source, format, onChange, onUndo, onRedo, onRejectedDraft, recoveryDraft, review, vim, onMode, onUnsupported, onSearch, renderTypst: nativeMath?.render, resolveImage: path => figureAsset(project, path),
    onSelection(selection) { onSelect?.({ ...selection, ...headingState(host.pmV2?.getSnapshot(), selection), maxHeading: maxHeadingLevel(format) }); } });
  const sync = (next, changes = null) => {
    const selection = mapHostSelection(editor.getSource(), next, editor.getSourceSelection(), changes);
    editor.setSource(next, format, selection);
  };
  if (initialSourceSelection) editor.selectSource(initialSourceSelection.anchor, initialSourceSelection.head, false);
  const initial = editor.getSourceSelection();
  onSelect?.({ ...initial, from: initial && Math.min(initial.anchor, initial.head), to: initial && Math.max(initial.anchor, initial.head), ...headingState(editor.getSnapshot(), initial), maxHeading: maxHeadingLevel(format) });
  return {
    resumeDraft: editor.resumeDraft, discardDraft: editor.discardDraft,
    view: editor.view, focus: editor.focus, setReview: editor.setReview, setVim: editor.setVim, destroy() { editor.destroy(); nativeMath?.destroy(); }, getSource: editor.getSource,
    getSourceSelection: editor.getSourceSelection, selectSource: editor.selectSource, setSource: sync,
    insertCitation(key, target = { source: editor.getSource(), selection: editor.getSourceSelection() }) {
      if (editor.view.composing || !target) return false;
      const accepted = editor.applyPlan(planCitation(editor.getSnapshot(), target.selection, key, target.source));
      if (accepted) editor.focus();
      return accepted;
    },
    find: editor.find,
    getSelectedSource: editor.getSelectedSource,
    command(name) {
      if (name === "displayMath") return editor.insertDisplayMath();
      if (name === "undo") return onUndo() === true;
      if (name === "redo") return onRedo() === true;
      if (name === "bullet" || name === "ordered") {
        const accepted = editor.applyPlan(planList(editor.getSnapshot(), editor.getSourceSelection(), name));
        if (accepted) editor.focus();
        return accepted;
      }
      if (name === "paragraph" || /^h[1-6]$/.test(name)) {
        const accepted = editor.applyPlan(planHeading(editor.getSnapshot(), editor.getSourceSelection(), name === "paragraph" ? 0 : Number(name.slice(1))));
        if (accepted) editor.focus();
        return accepted;
      }
      const mark = { bold: "strong", italic: "em", superscript: "superscript", subscript: "subscript" }[name];
      if (mark) return editor.toggleMark(mark);
      return false;
    },
  };
}
