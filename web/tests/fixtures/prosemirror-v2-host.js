import { createImeHost } from "../../src/lib/prosemirror-shared/ime.js";
import { listFormat } from "../../src/lib/prosemirror-v2/list-actions.js";
import { planCitation } from "../../src/lib/prosemirror-v2/citations.js";
import { figureAsset } from "../../src/lib/prosemirror-v2/figure.js";
import { planHeading, headingState, maxHeadingLevel } from "../../src/lib/prosemirror-v2/headings.js";
import { richClipboardType } from "../../src/lib/prosemirror-v2/clipboard.js";
import { createEditor } from "../../src/lib/prosemirror-v2/view.js";
import { mapHostSelection } from "../../src/lib/prosemirror-shared/host-selection.js";

/** Adapt only actual V2 capabilities to the app's native source/undo host. */
export function createCompilerEditor(host, { source, format, onChange, onUndo, onRedo, onSelect, onRejectedDraft, recoveryDraft, initialSourceSelection, review = null, vim = false, onMode, onUnsupported, onSearch, project = null, subscribeProject = null, quartoResults = null, labels = {}, resolved = null }) {
  let editor;
  const ime = createImeHost({ source, format, editor: () => editor, accept: onChange, reject: (record, reason) => editor.retainDraft(record, reason), mapSelection: mapHostSelection });
  editor = createEditor(host, { source, format, onChange: ime.change, onUndo, onRedo, onRejectedDraft, recoveryDraft, review, vim, onMode, onUnsupported, onSearch, resolveImage: path => figureAsset(project, path, format), includeProject: project, cellOutputOptions: format === "quarto" ? { results: quartoResults, project, labels } : null, resolved,
    onSelection(selection) { if (!ime.active) onSelect?.({ ...selection, ...headingState(host.pmV2?.getSnapshot(), selection), maxHeading: maxHeadingLevel(format) }); } });
  host.pmV2.getSource = ime.getSource;
  const detachProject = subscribeProject?.(editor.refreshProject);
  const detachIme = ime.attach(editor.view.dom);
  if (initialSourceSelection) editor.selectSource(initialSourceSelection.anchor, initialSourceSelection.head, false);
  const initial = editor.getSourceSelection();
  onSelect?.({ ...initial, activeMarks: editor.getActiveMarks(), mixedMarks: editor.getMixedMarks(), from: initial && Math.min(initial.anchor, initial.head), to: initial && Math.max(initial.anchor, initial.head), ...headingState(editor.getSnapshot(), initial), maxHeading: maxHeadingLevel(format) });
  return {
    resumeDraft: editor.resumeDraft, discardDraft: editor.discardDraft,
    view: editor.view, focus: editor.focus, setQuartoResults: editor.setQuartoResults, setResolved: editor.setResolved, setReview: ime.setReview, setPresence: editor.setPresence, setVim: editor.setVim, destroy() { detachProject?.(); detachIme(); editor.destroy(); }, getSource: ime.getSource,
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
