import { UndoManager } from "loro-crdt";
import { ANCHORS_ORIGIN } from "./anchors.js";
import { LINE_ENDINGS_ORIGIN } from "./line-endings.js";
import { reviewUndoManager } from "./loro-review-undo.js";
import { DIRECTORY_ORIGIN } from "./directory-origin.js";
import { PRUNE_ORIGIN } from "./track-changes.js";

export const MERGE_GROUPED = 1000;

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
export function withUndoGroup(manager, write) {
  manager?.groupStart();
  try { return write(); } finally { manager?.groupEnd(); }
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
  const reviewManager = reviewUndoManager(doc, manager, ownsVisualCaret, activeTextId);
  // Undo can restore a reviewed file while a code or data file is active.
  // Every binding must capture the same review cursors for redo.
  // A headless client also needs review metadata on redo. The browser binding
  // replaces these callbacks with its selection capture and restoration hooks.
  reviewManager.setOnPush(null);
  reviewManager.setOnPop(null);

  return {
    /** @param {Parameters<typeof reviewManager.attachView>[0]} hooks */
    attachView: hooks => reviewManager.attachView(hooks),
    bindingManager: () => reviewManager,
    /** @template T @param {() => T} write @returns {T} */
    runBatch: write => withUndoGroup(manager, write),
    canUndo: () => manager.canUndo(),
    canRedo: () => manager.canRedo(),
    // Review-anchor repair runs in a microtask after Loro finishes undo or redo.
    undo: () => undoEditHistory(reviewManager),
    redo: () => redoEditHistory(reviewManager),
    destroy: () => manager.free(),

    // The callback must submit synchronously so the group covers every commit.
    // With a zero merge interval, each RPC's text and review commits form one
    // step and adjacent RPCs stay separate.
    /** @template T @param {() => T} write @param {string} [fileId] @returns {T} */
    runRpc(write, fileId) { return reviewManager.captureRpc(() => withUndoGroup(manager, write), fileId); },
  };
}
