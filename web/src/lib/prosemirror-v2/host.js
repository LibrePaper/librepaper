import { orgTreeReady } from "../source-trees.js";
import { createImeHost } from "./ime.js";
import { listFormat } from "./list-actions.js";
import { planCitation } from "./citations.js";
import { figureAsset } from "./figure.js";
import { planHeading, headingState, maxHeadingLevel } from "./headings.js";
import { richClipboardType } from "./clipboard.js";
import { createEditor, createNativeMathRenderer } from "./view.js";
import { createLatexBlockRenderer } from "../prosemirror-shared/latex-blocks-engine.js";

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

/** Prepare the parser before the app gives the host its first snapshot. */
export async function prepareAppEditor(format, source) {
  return format !== "org" || Boolean(await orgTreeReady(source));
}

/** Adapt only actual V2 capabilities to the app's native source/undo host. */
export function createAppEditor(host, { source, format, onChange, onUndo, onRedo, onSelect, onRejectedDraft, recoveryDraft, initialSourceSelection, review = null, vim = false, onMode, onUnsupported, onSearch, project = null, subscribeProject = null, quartoResults = null, labels = {}, resolved = null }) {
  const nativeMath = format === "typst" ? createNativeMathRenderer(project, () => editor.getSource()) : null;
  const latexBlocks = format === "latex" ? createLatexBlockRenderer(project) : null;
  let editor;
  const ime = createImeHost({ source, format, editor: () => editor, accept: onChange, reject: (record, reason) => editor.retainDraft(record, reason), mapSelection: mapHostSelection });
  editor = createEditor(host, { source, format, onChange: ime.change, onUndo, onRedo, onRejectedDraft, recoveryDraft, review, vim, onMode, onUnsupported, onSearch, renderTypst: nativeMath?.render, renderTypstBlock: nativeMath?.renderBlock, renderLatexBlock: latexBlocks?.render, resolveImage: path => figureAsset(project, path, format), includeProject: project, cellOutputOptions: format === "quarto" ? { results: quartoResults, project, labels } : null, resolved,
    onSelection(selection) { if (!ime.active) onSelect?.({ ...selection, ...headingState(host.pmV2?.getSnapshot(), selection), maxHeading: maxHeadingLevel(format) }); } });
  host.pmV2.getSource = ime.getSource;
  const detachProject = subscribeProject?.(editor.refreshProject);
  const detachIme = ime.attach(editor.view.dom);
  if (initialSourceSelection) editor.selectSource(initialSourceSelection.anchor, initialSourceSelection.head, false);
  const initial = editor.getSourceSelection();
  onSelect?.({ ...initial, activeMarks: editor.getActiveMarks(), mixedMarks: editor.getMixedMarks(), from: initial && Math.min(initial.anchor, initial.head), to: initial && Math.max(initial.anchor, initial.head), ...headingState(editor.getSnapshot(), initial), maxHeading: maxHeadingLevel(format) });
  return {
    resumeDraft: editor.resumeDraft, discardDraft: editor.discardDraft,
    view: editor.view, focus: editor.focus, setQuartoResults: editor.setQuartoResults, setResolved: editor.setResolved, setReview: ime.setReview, setPresence: editor.setPresence, setVim: editor.setVim, destroy() { detachProject?.(); detachIme(); editor.destroy(); nativeMath?.destroy(); latexBlocks?.destroy(); }, getSource: ime.getSource,
    refreshGeneratedFigures: editor.refreshGeneratedFigures,
    getSourceSelection: ime.getSourceSelection, selectSource: editor.selectSource, setSource: ime.sync,
    insertCitation(key, target = { source: editor.getSource(), selection: editor.getSourceSelection() }) {
      if (ime.active || editor.view.composing || !target) return false;
      const accepted = editor.applyPlan(planCitation(editor.getSnapshot(), target.selection, key, target.source));
      if (accepted) editor.focus();
      return accepted;
    },
    find: editor.find,
    getSelectedSource: editor.getSelectedSource,
    canRunCommands: () => !ime.active && !editor.view.composing,
    clipboardType: `web ${richClipboardType}`,
    clipboardSelection: editor.clipboardSelection,
    prepareCut: editor.prepareCut,
    pasteClipboard: editor.pasteClipboard,
    command(name) {
      if (ime.active) return false;
      if (name === "select-all") return editor.selectAll();
      if (name === "displayMath") return editor.insertDisplayMath();
      if (name === "undo") return onUndo() === true;
      if (name === "redo") return onRedo() === true;
      const mark = { bold: "strong", italic: "em", superscript: "superscript", subscript: "subscript" }[name];
      if (mark) return editor.toggleMark(mark);
      if (name === "bullet" || name === "ordered") return editor.formatPlan(listFormat(editor.getSnapshot(), editor.getSourceSelection(), name));
      if (name === "paragraph" || /^h[1-6]$/.test(name)) return editor.formatPlan(
        planHeading(editor.getSnapshot(), editor.getSourceSelection(), name === "paragraph" ? 0 : Number(name.slice(1))));
      return false;
    },
  };
}
