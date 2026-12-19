import { selectionSnapshot, sameVisualSelection } from "./editor-selection.js";

/** Own selection identity while each active surface supplies its live ranges.
 * @param {(containerId: string | undefined) => number} textRevision
 */
export function createEditorController(textRevision) {
  let mountToken = Symbol();
  let activeFile = null;
  let activeTextBinding = null;
  let surface = "source";
  const insertTargets = new Map();

  function invalidateMount() {
    mountToken = Symbol();
    insertTargets.clear();
  }
  const isActiveSurface = (candidate, token = mountToken) =>
    Boolean(activeFile && activeTextBinding && surface === candidate && token === mountToken);
  const isCurrentInsertTarget = ({ surface, file, selectionIdentity }) =>
    Boolean(selectionIdentity?.mountToken && isActiveSurface(surface, selectionIdentity.mountToken)
      && isBound(file, selectionIdentity.textBinding));

  function bindFile(file, textBinding) {
    activeFile = file;
    activeTextBinding = textBinding;
    invalidateMount();
  }
  const isBound = (file, textBinding) =>
    Boolean(file && textBinding && file === activeFile && textBinding === activeTextBinding);
  const isCurrentVisualSelection = (file, textBinding, selection) =>
    isActiveSurface("visual") && isBound(file, textBinding) && selection?.revision === textRevision(textBinding) &&
    (!selection.file || selection.file === file) &&
    Number.isInteger(selection.anchor) && Number.isInteger(selection.head);


  return {
    get mountToken() { return mountToken; },
    bindFile,
    unbindFile() {
      bindFile(null, null);
      surface = "source";
    },
    isBound,
    isCurrentVisualSelection,
    isActiveSurface,
    setSurface(next) {
      if (next === surface) return;
      surface = next;
      invalidateMount();
    },
    sourceSelection(file, textBinding, ranges, primary) {
      if (!isActiveSurface("source") || !isBound(file, textBinding)) return null;
      return selectionSnapshot({ file, textBinding, mountToken, surfaceToken: mountToken, revision: textRevision(textBinding), ranges, primary });
    },
    visualSelection({ file, mountedFile, textBinding, surfaceToken, selection, source, displayedSource }) {
      if (mountedFile !== file || !surfaceToken || source == null || displayedSource !== source
          || !isCurrentVisualSelection(file, textBinding, selection)) return null;
      return selectionSnapshot({
        file, textBinding, mountToken, surfaceToken, revision: textRevision(textBinding),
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
    rememberInsertTarget(target) {
      if (!isCurrentInsertTarget(target) || (target.surface === "visual" && target.selectionIdentity.revision !== textRevision(target.selectionIdentity.textBinding))) return null;
      const id = `insert-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      // Each dialog releases its own target. Bound abandoned entries as well.
      insertTargets.set(id, target);
      if (insertTargets.size > 32) insertTargets.delete(insertTargets.keys().next().value);
      return id;
    },
    insertTarget(id) { return insertTargets.get(id); },
    releaseInsertTarget(id) { insertTargets.delete(id); },
    canApplyInsert(current, target, source) {
      const captured = target.selectionIdentity;
      if (!current || !isCurrentInsertTarget(target) || current.mountToken !== mountToken
          || current.textBinding !== captured.textBinding || current.file !== target.file) return false;
      return target.surface === "source"
        || (current.revision === textRevision(current.textBinding) && sameVisualSelection(current, captured) && target.visualSource === source);
    },
  };
}
