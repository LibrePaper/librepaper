import { createEditHistory } from "./edit-history.js";
import { editTextOf, readEditSnapshot, submitEditBatch, submitEditTransaction } from "./edit-transactions.js";

/** @typedef {{path: string, revision?: number, containerId?: string, source?: string}} EditLocation */
/** @typedef {Omit<Parameters<typeof submitEditTransaction>[1], "readSnapshot" | "history" | keyof AnchorState>} SubmitOptions */
/** @typedef {Omit<Parameters<typeof submitEditBatch>[1], "readSnapshot" | "history" | keyof AnchorState>} BatchOptions */

/** @typedef {Pick<Parameters<typeof submitEditTransaction>[1], "anchors" | "anchorMemory">} AnchorState */

/** Own the edit history and bind guarded adapters to one authoritative Loro document.
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {AnchorState & {history?: Parameters<typeof createEditHistory>[1]}} [options]
 */
export function createDocumentSession(doc, { anchors, anchorMemory, history: historyOptions } = {}) {
  const history = createEditHistory(doc, historyOptions);
  const anchorState = { anchors, anchorMemory };
  const textRevisions = new Map();
  let disposed = false;
  /** @type {(() => void) | undefined} */
  let stopObserving;

  /** Replace any previous observer. Update text revisions before notifying the adapter.
   * @param {Parameters<typeof doc.subscribe>[0]} onChange
   */
  function observeChanges(onChange) {
    stopObserving?.();
    if (disposed) return () => {};
    const unsubscribe = doc.subscribe((batch) => {
      for (const event of batch.events) {
        if (event.diff.type === "text") {
          textRevisions.set(event.target, textRevision(event.target) + 1);
        }
      }
      onChange(batch);
    });
    const stop = () => {
      if (stopObserving !== stop) return;
      stopObserving = undefined;
      unsubscribe();
    };
    stopObserving = stop;
    return stop;
  }

  /** @param {string | undefined} containerId */
  function textRevision(containerId) {
    return textRevisions.get(containerId) ?? 0;
  }

  /** The adapter resolves its current path, revision and write target on each
   * read, including validation and acknowledgment. Without a revision override,
   * use the observed revision of the same binding that supplies the source.
   * @param {(fileId: string) => EditLocation | null} resolveLocation
   */
  function forTarget(resolveLocation) {
    /** @param {string} fileId */
    function readSnapshot(fileId) {
      if (disposed) return null;
      const location = resolveLocation(fileId);
      if (!location) return null;
      const snapshot = readEditSnapshot(doc, fileId, location.path, location.revision === undefined ? textRevision : location.revision);
      if (!snapshot ||
          (location.containerId !== undefined && snapshot.file.containerId !== location.containerId) ||
          (location.source !== undefined && snapshot.source !== location.source)) return null;
      return snapshot;
    }

    return {
      readSnapshot,
      /** @param {Parameters<typeof submitEditTransaction>[0]} plan @param {SubmitOptions} options */
      transact(plan, options) {
        return submitEditTransaction(plan, { ...options, ...anchorState, readSnapshot, history });
      },
      /** @param {Parameters<typeof submitEditBatch>[0]} plans @param {BatchOptions} options */
      transactBatch(plans, options) {
        return submitEditBatch(plans, { ...options, ...anchorState, readSnapshot, history });
      },
      /** @param {Parameters<typeof submitEditTransaction>[0]} plan
       * @param {SubmitOptions} options
       * @returns {ReturnType<typeof submitEditTransaction>}
       */
      transactRpc(plan, options) {
        if (disposed) return { accepted: false, reason: "stale-or-invalid-plan" };
        // RPC grouping encompasses the transaction's text and review commits.
        return history.runRpc(() => submitEditTransaction(plan, { ...options, ...anchorState, readSnapshot }), plan.file.fileId);
      },
    };
  }

  return {
    history,
    forTarget,
    observeChanges,
    textRevision,
    /** @param {string} fileId */
    textOf: fileId => editTextOf(doc, fileId),
    destroy() {
      if (disposed) return;
      disposed = true;
      stopObserving?.();
      textRevisions.clear();
      history.destroy();
    },
  };
}
