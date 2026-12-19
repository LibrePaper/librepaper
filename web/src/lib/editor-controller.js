import { selectionSnapshot, sameVisualSelection } from "./editor-selection.js";

/** Own source selection identity while each active surface supplies its live ranges. */
export function createEditorController() {
  let mountToken = Symbol();
  let revision = 0;

  return {
    get mountToken() { return mountToken; },
    get revision() { return revision; },
    bindFile() {
      mountToken = Symbol();
      revision = 0;
    },
    switchSurface() {
      mountToken = Symbol();
    },
    sourceChanged() {
      revision += 1;
    },
    sourceSelection(file, textBinding, ranges, primary) {
      if (!file || !textBinding) return null;
      return selectionSnapshot({ file, textBinding, mountToken, surfaceToken: mountToken, revision, ranges, primary });
    },
    visualSelection({ file, mountedFile, textBinding, surfaceToken, selection, source, displayedSource }) {
      if (!file || !textBinding || mountedFile !== file || !surfaceToken || source == null
          || displayedSource !== source || selection?.revision !== revision
          || (selection.file && selection.file !== file)
          || !Number.isInteger(selection.anchor) || !Number.isInteger(selection.head)) return null;
      return selectionSnapshot({
        file, textBinding, mountToken, surfaceToken, revision,
        ranges: [{ anchor: selection.anchor, head: selection.head }],
      });
    },
    canApplyInsert(current, target, source) {
      const captured = target.selectionIdentity;
      if (!current || current.mountToken !== mountToken || current.mountToken !== captured?.mountToken
          || current.textBinding !== captured.textBinding || current.file !== target.file) return false;
      return target.surface === "source"
        || (sameVisualSelection(current, captured) && target.visualSource === source);
    },
  };
}
