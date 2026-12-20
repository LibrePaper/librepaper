import { createEditHistory, MERGE_GROUPED, withUndoGroup } from "./edit-history.js";

const MERGE_SESSION = Number.MAX_SAFE_INTEGER;

/** @typedef {import("./edit-history.js").GroupManager} GroupManager */

/** Keep the boundary after an isolated Visual edit, including when the next edit is ordinary typing.
 * @param {GroupManager} manager
 */
export function createEditTransactionGroups(manager) {
  let isolateNext = false;
  return {
    isolateNext() { isolateNext = true; },
    /** @template T @param {boolean} isolateUndo @param {() => T} write @returns {T} */
    run(isolateUndo, write) {
      const result = withUndoGroup(isolateUndo || isolateNext ? manager : null, write);
      isolateNext = isolateUndo;
      return result;
    },
  };
}

/** Browser policy for Vim, Visual commands and switching between the editing surfaces.
 * @param {Parameters<typeof createEditHistory>[0]} doc
 * @param {Parameters<typeof createEditHistory>[1]} [options]
 */
export function createBrowserEditHistory(doc, options = {}) {
  const history = createEditHistory(doc, options);
  const mergeInterval = options.mergeInterval ?? MERGE_GROUPED;
  const manager = history.bindingManager();
  const visualGroups = createEditTransactionGroups(manager);

  /** @type {boolean | null} */
  let visualMode = null;
  let pendingLocalBoundary = false, isolatingLocalEdit = false;
  let inserting = false, pendingVimBoundary = false;

  function applyMergeInterval() {
    manager.setMergeInterval(pendingVimBoundary ? 0 : inserting ? MERGE_SESSION : mergeInterval);
  }

  return {
    ...history,
    /** @param {Parameters<typeof history.attachView>[0]} hooks */
    attachView(hooks) {
      // The next mount starts a new step even if it chooses the same surface.
      if (visualMode !== null) pendingLocalBoundary = true;
      return history.attachView(hooks);
    },
    runVisualEdit: visualGroups.run,
    isolateNextVisualEdit: visualGroups.isolateNext,
    redoVisual() {
      if (!history.redo()) return false;
      visualGroups.isolateNext();
      return true;
    },

    /** @param {boolean} visual */
    setVisualMode(visual) {
      const changed = visualMode !== null && visualMode !== visual;
      if (changed) pendingLocalBoundary = true;
      visualMode = visual;
      return changed;
    },
    isolateNextLocalEdit() { pendingLocalBoundary = true; },
    beforeLocalEdit() {
      if (!pendingLocalBoundary) return;
      manager.setMergeInterval(0);
      pendingLocalBoundary = false;
      isolatingLocalEdit = true;
    },
    afterLocalEdit() {
      if (!isolatingLocalEdit) return;
      // Restore grouping before the review records join the binding's step.
      isolatingLocalEdit = false;
      applyMergeInterval();
    },

    /** @param {boolean} inInsertMode */
    startVim(inInsertMode) {
      inserting = inInsertMode;
      pendingVimBoundary = true;
      applyMergeInterval();
    },
    onVimKey() {
      // The key arrives before Vim changes mode. A normal-mode change starts
      // a step that includes the operator and the insert session following it.
      if (inserting) return;
      pendingVimBoundary = true;
      applyMergeInterval();
    },
    /** @param {boolean} inInsertMode */
    onVimMode(inInsertMode) {
      inserting = inInsertMode;
      applyMergeInterval();
    },
    onVimLocalEdit() {
      // The binding has already committed the edit at the pending boundary.
      if (!pendingVimBoundary) return;
      pendingVimBoundary = false;
      applyMergeInterval();
    },
    endVim() {
      pendingVimBoundary = false;
      inserting = false;
      applyMergeInterval();
    },
  };
}
