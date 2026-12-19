import { ANCHORS_ORIGIN, fragmentRangesFor } from "./anchors.js";
import { toLf } from "./line-endings.js";
import { CHANGES, resolveFile, trackedSplices, untrackedSplices } from "./track-changes.js";
import { createEditHistory } from "./edit-history.js";
import { applyTextSplices, editTextOf, readEditSnapshot, submitEditBatch, submitEditTransaction } from "./edit-transactions.js";

/** @typedef {{path: string, revision?: number, containerId?: string, source?: string}} EditLocation */
/** @typedef {Parameters<import("loro-crdt").LoroDoc["subscribe"]>[0]} DocumentObserver */
/** @typedef {Omit<Parameters<typeof submitEditTransaction>[1], "readSnapshot" | "history" | keyof AnchorState>} SubmitOptions */
/** @typedef {Omit<Parameters<typeof submitEditBatch>[1], "readSnapshot" | "history" | keyof AnchorState>} BatchOptions */

/** @typedef {Pick<Parameters<typeof submitEditTransaction>[1], "anchors" | "anchorMemory">} AnchorState */

/** Own the edit history and bind guarded adapters to one authoritative Loro document.
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {AnchorState & {history?: Parameters<typeof createEditHistory>[1], keepRevisions?: boolean}} [options]
 */
export function createDocumentSession(doc, { anchors, anchorMemory, history: historyOptions, keepRevisions = false } = {}) {
  const history = createEditHistory(doc, historyOptions);
  const anchorState = { anchors, anchorMemory };
  const textRevisions = new Map();
  let disposed = false;
  /** @type {DocumentObserver | undefined} */
  let notify;
  /** @type {(() => void) | undefined} */
  let stopTracking;

  function trackChanges() {
    return doc.subscribe(batch => {
      for (const event of batch.events) {
        if (event.diff.type === "text") {
          textRevisions.set(event.target, textRevision(event.target) + 1);
        }
      }
      notify?.(batch);
    });
  }
  if (keepRevisions) stopTracking = trackChanges();

  /** Replace any previous view observer. The browser keeps tracking revisions
   * across view mounts, even when there is no view to notify.
   * @param {DocumentObserver} onChange
   */
  function observeChanges(onChange) {
    if (disposed) return () => {};
    /** @type {DocumentObserver} */
    const listener = batch => onChange(batch);
    notify = listener;
    stopTracking ||= trackChanges();
    return () => {
      if (notify !== listener) return;
      notify = undefined;
      if (keepRevisions) return;
      stopTracking?.();
      stopTracking = undefined;
    };
  }

  /** @param {string | undefined} containerId */
  function textRevision(containerId) {
    return textRevisions.get(containerId) ?? 0;
  }

  function canWriteOffscreen() {
    return !disposed && Boolean(anchors && anchorMemory);
  }

  /** Apply offscreen edits in the file's original coordinates. Text and review
   * records share one commit. Comment anchors follow in their excluded origin.
   * @param {string} fileId
   * @param {string} containerId
   * @param {Parameters<typeof untrackedSplices>[2]} edits
   * @param {{tracked: boolean, me: Parameters<typeof trackedSplices>[3]}} review
   */
  function writeOffscreen(fileId, containerId, edits, { tracked, me }) {
    if (!canWriteOffscreen()) return false;
    const text = editTextOf(doc, fileId);
    if (!text || text.id !== containerId) return false;
    const ascending = edits.map(({ from, to, insert }) => ({ from, to, insert: toLf(insert) })).sort((a, b) => a.from - b.from);
    const before = text.toString();
    anchors.get(fileId);
    const known = new Set(doc.getMap(CHANGES).size ? resolveFile(doc, fileId).gaps.flatMap(gap => gap.fragments.map(fragment => fragment.id)) : []);
    if (tracked) trackedSplices(doc, fileId, ascending, me);
    else untrackedSplices(doc, fileId, ascending);
    doc.commit();
    let fragments = [];
    if (ascending.some(edit => edit.to > edit.from) && doc.getMap(CHANGES).size) {
      const created = resolveFile(doc, fileId).gaps.flatMap(gap => gap.fragments
        .filter(fragment => !known.has(fragment.id))
        .map(({ id, text }) => ({ id, text, at: gap.at })));
      fragments = fragmentRangesFor(before, ascending, created);
    }
    anchors.record([{ fileId, edits: ascending, fragments }], anchorMemory);
    doc.commit({ origin: ANCHORS_ORIGIN });
    return true;
  }

  /** The adapter resolves its current path, revision and write target on each
   * read, including validation and acknowledgment. Without a revision override,
   * use the observed revision of the same binding that supplies the source.
   * Targets without a revision override require an active observer.
   * @param {(fileId: string) => EditLocation | null} resolveLocation
   */
  function forTarget(resolveLocation) {
    /** @param {string} fileId */
    function readSnapshot(fileId) {
      if (disposed) return null;
      const location = resolveLocation(fileId);
      if (!location || (location.revision === undefined && !stopTracking)) return null;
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
    canWriteOffscreen,
    writeOffscreen,
    /** @param {string} fileId */
    textOf: fileId => editTextOf(doc, fileId),
    /** Source's binding supplies local batches in CodeMirror transaction order.
     * @param {string} fileId
     * @param {string} containerId
     * @param {import("./edit-transactions.js").TextEdits[]} batches
     */
    writeSourceUpdate(fileId, containerId, batches) {
      if (disposed || !batches.length) return;
      const text = editTextOf(doc, fileId);
      if (!text || text.id !== containerId) return;
      for (const edits of batches) applyTextSplices(text, edits);
      doc.commit();
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      notify = undefined;
      stopTracking?.();
      stopTracking = undefined;
      textRevisions.clear();
      history.destroy();
    },
  };
}
