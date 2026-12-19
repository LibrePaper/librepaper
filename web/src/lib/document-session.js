import { createEditHistory } from "./edit-history.js";
import { readEditSnapshot, submitEditBatch, submitEditTransaction } from "./edit-transactions.js";

/** @typedef {{path: string, revision: number, containerId?: string, source?: string}} EditLocation */
/** @typedef {Omit<Parameters<typeof submitEditTransaction>[1], "readSnapshot" | "history">} SubmitOptions */
/** @typedef {Omit<Parameters<typeof submitEditBatch>[1], "readSnapshot" | "history">} BatchOptions */

/** Own the edit history and bind guarded adapters to one authoritative Loro document.
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {Parameters<typeof createEditHistory>[1]} [historyOptions]
 */
export function createDocumentSession(doc, historyOptions) {
  const history = createEditHistory(doc, historyOptions);
  let disposed = false;

  /** The adapter resolves its current path, revision and write target on each
   * read, including both transaction validation and acknowledgment.
   * @param {(fileId: string) => EditLocation | null} resolveLocation
   */
  function forTarget(resolveLocation) {
    /** @param {string} fileId */
    function readSnapshot(fileId) {
      if (disposed) return null;
      const location = resolveLocation(fileId);
      if (!location) return null;
      const snapshot = readEditSnapshot(doc, fileId, location.path, location.revision);
      if (!snapshot ||
          (location.containerId !== undefined && snapshot.file.containerId !== location.containerId) ||
          (location.source !== undefined && snapshot.source !== location.source)) return null;
      return snapshot;
    }

    return {
      readSnapshot,
      /** @param {Parameters<typeof submitEditTransaction>[0]} plan @param {SubmitOptions} options */
      transact(plan, options) {
        return submitEditTransaction(plan, { ...options, readSnapshot, history });
      },
      /** @param {Parameters<typeof submitEditBatch>[0]} plans @param {BatchOptions} options */
      transactBatch(plans, options) {
        return submitEditBatch(plans, { ...options, readSnapshot, history });
      },
      /** @param {Parameters<typeof submitEditTransaction>[0]} plan @param {SubmitOptions} options */
      transactRpc(plan, options) {
        const write = () => submitEditTransaction(plan, { ...options, readSnapshot });
        // RPC grouping encompasses the transaction's text and review commits.
        return disposed ? write() : history.runRpc(write, plan.file.fileId);
      },
    };
  }

  return {
    history,
    forTarget,
    destroy() {
      if (disposed) return;
      disposed = true;
      history.destroy();
    },
  };
}
