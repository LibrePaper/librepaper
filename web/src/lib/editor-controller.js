import { selectionSnapshot, sameVisualSelection } from "./editor-selection.js";

/** Own source selection identity while each active surface supplies its live ranges. */
export function createEditorController() {
  let mountToken = Symbol();
  let revision = 0;
  let activeFile = null;
  let activeTextBinding = null;

  function bindFile(file, textBinding) {
    activeFile = file;
    activeTextBinding = textBinding;
    mountToken = Symbol();
    revision = 0;
  }
  const isBound = (file, textBinding) =>
    Boolean(file && textBinding && file === activeFile && textBinding === activeTextBinding);
  const isCurrentVisualSelection = (file, textBinding, selection) =>
    isBound(file, textBinding) && selection?.revision === revision &&
    (!selection.file || selection.file === file) &&
    Number.isInteger(selection.anchor) && Number.isInteger(selection.head);


  return {
    get mountToken() { return mountToken; },
    get revision() { return revision; },
    bindFile,
    unbindFile() { bindFile(null, null); },
    isBound,
    isCurrentVisualSelection,
    switchSurface() {
      mountToken = Symbol();
    },
    sourceChanged() {
      revision += 1;
    },
    sourceSelection(file, textBinding, ranges, primary) {
      if (!isBound(file, textBinding)) return null;
      return selectionSnapshot({ file, textBinding, mountToken, surfaceToken: mountToken, revision, ranges, primary });
    },
    visualSelection({ file, mountedFile, textBinding, surfaceToken, selection, source, displayedSource }) {
      if (mountedFile !== file || !surfaceToken || source == null || displayedSource !== source
          || !isCurrentVisualSelection(file, textBinding, selection)) return null;
      return selectionSnapshot({
        file, textBinding, mountToken, surfaceToken, revision,
        ranges: [{ anchor: selection.anchor, head: selection.head }],
      });
    },
    editAvailability({ history, editable, selection, pasteReadable, annotating }) {
      const selected = Boolean(selection && selection.from < selection.to);
      const paste = editable && Boolean(selection) && pasteReadable;
      return {
        undo: editable && (history?.canUndo() ?? false),
        redo: editable && (history?.canRedo() ?? false),
        cut: editable && selected,
        copy: selected,
        paste,
        "paste-plain": paste,
        "select-all": true,
        find: true,
        comment: Boolean(annotating) && editable && selected,
      };
    },
    canApplyInsert(current, target, source) {
      const captured = target.selectionIdentity;
      if (!current || !isBound(current.file, current.textBinding) || current.mountToken !== mountToken || current.mountToken !== captured?.mountToken
          || current.textBinding !== captured.textBinding || current.file !== target.file) return false;
      return target.surface === "source"
        || (sameVisualSelection(current, captured) && target.visualSource === source);
    },
  };
}
