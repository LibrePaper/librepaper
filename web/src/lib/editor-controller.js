import { selectionSnapshot, sameVisualSelection } from "./editor-selection.js";

/** Source offsets are valid only within the exact text used by the surface. */
function validRange(range, length) {
  return Number.isInteger(range?.anchor) && Number.isInteger(range?.head) &&
    range.anchor >= 0 && range.anchor <= length && range.head >= 0 && range.head <= length;
}

/** Capture selections and Insert dialogs against the browser's live binding. */
export function createEditorController({ getBinding, getSurfaceToken, textRevision }) {
  const insertTargets = new Map();

  function isActiveSurface(surface, token) {
    if (!getBinding()) return false;
    const current = getSurfaceToken(surface);
    return Boolean(current && (token === undefined || token === current));
  }

  function isCurrentInsertTarget({ surface, file, selectionIdentity }) {
    const binding = getBinding();
    return Boolean(binding && selectionIdentity?.mountToken === binding.generation &&
      file === binding.editFile.fileId && selectionIdentity.surfaceToken &&
      isActiveSurface(surface, selectionIdentity.surfaceToken));
  }

  function isCurrentVisualSelection(binding, selection, length) {
    return Boolean(binding && validRange(selection, length) &&
      selection.file === binding.editFile.fileId &&
      selection.revision === textRevision(binding.editFile.containerId));
  }

  function snapshot(binding, surfaceToken, ranges, primary = 0) {
    const { fileId: file, containerId: textBinding } = binding.editFile;
    return selectionSnapshot({
      file, textBinding, mountToken: binding.generation, surfaceToken,
      revision: textRevision(textBinding), ranges, primary,
    });
  }

  return {
    isActiveSurface,
    isCurrentVisualSelection,
    clearInsertTargets: () => insertTargets.clear(),
    sourceSelection(ranges, primary, length) {
      const binding = getBinding();
      const surfaceToken = getSurfaceToken("source");
      if (!binding || !surfaceToken || !Array.isArray(ranges) || !ranges.every(range => validRange(range, length))) return null;
      return snapshot(binding, surfaceToken, ranges, primary);
    },
    visualSelection({ selection, source, displayedSource }) {
      const binding = getBinding();
      const surfaceToken = getSurfaceToken("visual");
      if (!surfaceToken || source == null || displayedSource !== source ||
          !isCurrentVisualSelection(binding, selection, source.length)) return null;
      return snapshot(binding, surfaceToken, [selection]);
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
    insertTarget(id) {
      const target = insertTargets.get(id);
      return target && isCurrentInsertTarget(target) ? target : undefined;
    },
    releaseInsertTarget(id) { insertTargets.delete(id); },
    canApplyInsert(current, target, source) {
      const captured = target.selectionIdentity;
      if (!current || !isCurrentInsertTarget(target) || current.mountToken !== captured.mountToken ||
          current.surfaceToken !== captured.surfaceToken || current.file !== target.file) return false;
      return target.surface === "source"
        || (current.revision === textRevision(current.textBinding) && sameVisualSelection(current, captured) && target.visualSource === source);
    },
  };
}
