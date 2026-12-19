import { UndoManager } from "loro-crdt";
import { ANCHORS_ORIGIN } from "./anchors.js";
import { LINE_ENDINGS_ORIGIN } from "./line-endings.js";
import { reviewUndoManager } from "./loro-review-undo.js";
import { DIRECTORY_ORIGIN } from "./directory-origin.js";
import { PRUNE_ORIGIN } from "./track-changes.js";

const MERGE_GROUPED = 1000;
const MERGE_SESSION = Number.MAX_SAFE_INTEGER;

/** @typedef {Pick<UndoManager, "groupStart" | "groupEnd">} GroupManager */

/** @param {Pick<UndoManager, "canUndo" | "undo"> | undefined} manager */
export function undoEditHistory(manager) {
  if (!manager?.canUndo()) return false;
  manager.undo();
  return true;
}

/** @param {Pick<UndoManager, "canRedo" | "redo"> | undefined} manager */
export function redoEditHistory(manager) {
  if (!manager?.canRedo()) return false;
  manager.redo();
  return true;
}

/** @template T
 * @param {GroupManager | null | undefined} manager
 * @param {() => T} write
 * @returns {T}
 */
function withUndoGroup(manager, write) {
  manager?.groupStart();
  try { return write(); } finally { manager?.groupEnd(); }
}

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

/** One history per editing client and document, shared across its file bindings.
 * Destroy the bindings before freeing the manager and its WASM callbacks.
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {{ mergeInterval?: number, ownsVisualCaret?: () => boolean, activeTextId?: () => string | undefined }} [options]
 */
export function createEditHistory(doc, { mergeInterval = MERGE_GROUPED, ownsVisualCaret, activeTextId } = {}) {
  const manager = new UndoManager(doc, {
    mergeInterval,
    excludeOriginPrefixes: [DIRECTORY_ORIGIN, ANCHORS_ORIGIN, LINE_ENDINGS_ORIGIN, PRUNE_ORIGIN],
  });
  const visualGroups = createEditTransactionGroups(manager);
  const reviewManager = reviewUndoManager(doc, manager, ownsVisualCaret, activeTextId);
  // Undo can restore a reviewed file while a code or data file is active.
  // Every binding must capture the same review cursors for redo.
  // A headless client also needs review metadata on redo. The browser binding
  // replaces these callbacks with its selection capture and restoration hooks.
  reviewManager.setOnPush(null);
  reviewManager.setOnPop(null);

  /** @type {boolean | null} */
  let visualMode = null;
  let pendingModeBoundary = false, isolatingModeEdit = false;
  let inserting = false, pendingVimBoundary = false;

  function applyMergeInterval() {
    manager.setMergeInterval(pendingVimBoundary ? 0 : inserting ? MERGE_SESSION : mergeInterval);
  }

  return {
    /** @param {Parameters<typeof reviewManager.attachView>[0]} hooks */
    attachView(hooks) {
      // The next mount starts a new step even if it chooses the same surface.
      if (visualMode !== null) pendingModeBoundary = true;
      return reviewManager.attachView(hooks);
    },
    bindingManager: () => reviewManager,
    runVisualEdit: visualGroups.run,
    isolateNextVisualEdit: visualGroups.isolateNext,
    /** @template T @param {() => T} write @returns {T} */
    runBatch: write => withUndoGroup(manager, write),
    canUndo: () => manager.canUndo(),
    canRedo: () => manager.canRedo(),
    // Review-anchor repair runs in a microtask after Loro finishes undo or redo.
    undo: () => undoEditHistory(reviewManager),
    redo: () => redoEditHistory(reviewManager),
    redoVisual() {
      if (!redoEditHistory(reviewManager)) return false;
      visualGroups.isolateNext();
      return true;
    },
    destroy: () => manager.free(),

    // The callback must submit synchronously so the group covers every commit.
    // With a zero merge interval, each RPC's text and review commits form one
    // step and adjacent RPCs stay separate.
    /** @template T @param {() => T} write @param {string} [fileId] @returns {T} */
    runRpc(write, fileId) { return reviewManager.captureRpc(() => withUndoGroup(manager, write), fileId); },

    /** @param {boolean} visual */
    setVisualMode(visual) {
      const changed = visualMode !== null && visualMode !== visual;
      if (changed) pendingModeBoundary = true;
      visualMode = visual;
      return changed;
    },
    beforeLocalEdit() {
      if (!pendingModeBoundary) return;
      manager.setMergeInterval(0);
      pendingModeBoundary = false;
      isolatingModeEdit = true;
    },
    afterLocalEdit() {
      if (!isolatingModeEdit) return;
      isolatingModeEdit = false;
      // Restore grouping before the review records join the binding's step.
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
