import { toLf } from "./line-endings.js";
import { createEditHistory } from "./edit-history.js";
import { applyTextSplices, captureBoundTracking, commitBoundAnchors, commitBoundTracking, editTextOf, planSourceEdits, readEditBinding, submitEditBatch, submitEditTransaction, submitOffscreenEdit } from "./edit-transactions.js";

/** @typedef {{path: string, revision?: number, containerId?: string, source?: string}} EditLocation */
/** @typedef {Parameters<import("loro-crdt").LoroDoc["subscribe"]>[0]} DocumentObserver */
/** @typedef {Omit<Parameters<typeof submitEditTransaction>[1], "readSnapshot" | "readBinding" | "history" | keyof AnchorState>} SubmitOptions */
/** @typedef {Omit<Parameters<typeof submitEditBatch>[1], "readSnapshot" | "readBinding" | "history" | keyof AnchorState>} BatchOptions */

/** @typedef {Pick<Parameters<typeof submitEditTransaction>[1], "anchors" | "anchorMemory">} AnchorState */

/** Own the edit history and bind guarded adapters to one authoritative Loro document.
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {AnchorState & {history?: Parameters<typeof createEditHistory>[1], editHistory?: ReturnType<typeof createEditHistory> & import("./edit-transactions.js").LocalEditHistory}} [options]
 */
export function createDocumentSession(doc, { anchors, anchorMemory, history: historyOptions, editHistory } = {}) {
  /** @type {ReturnType<typeof createEditHistory> & import("./edit-transactions.js").LocalEditHistory} */
  const history = editHistory ?? createEditHistory(doc, historyOptions);
  const anchorState = { anchors, anchorMemory };
  const textRevisions = new Map();
  let disposed = false;
  /** @type {DocumentObserver | undefined} */
  let notify;
  const stopTracking = doc.subscribe(batch => {
    for (const event of batch.events) {
      if (event.diff.type === "text") {
        textRevisions.set(event.target, textRevision(event.target) + 1);
      }
    }
    notify?.(batch);
  });

  /** Attach a view observer while the session keeps tracking revisions.
   * @param {DocumentObserver} onChange
   */
  function observeChanges(onChange) {
    if (disposed) return () => {};
    /** @type {DocumentObserver} */
    const listener = batch => onChange(batch);
    notify = listener;
    return () => {
      if (notify === listener) notify = undefined;
    };
  }

  /** @param {string | undefined} containerId */
  function textRevision(containerId) {
    return textRevisions.get(containerId) ?? 0;
  }

  function canWriteOffscreen() {
    return !disposed && Boolean(anchors && anchorMemory);
  }

  /** @type {(() => void)[] | undefined} */
  let sourceAnchorWrites;

  /** Source commands can span an active view and offscreen files. Keep their
   * text and review commits contiguous, then apply excluded anchor work.
   * @template T @param {() => T} write @returns {T}
   */
  function runSourceBatch(write) {
    /** @type {(() => void)[]} */
    const pending = [];
    sourceAnchorWrites = pending;
    try {
      return history.runBatch(write);
    } finally {
      sourceAnchorWrites = undefined;
      for (const follow of pending) follow();
    }
  }

  /** @param {() => void} write */
  function followSourceAnchors(write) {
    if (sourceAnchorWrites) sourceAnchorWrites.push(write);
    else write();
  }

  /** Prepare edits in the file's original coordinates. The returned writer
   * revalidates the plan, then commits text and review together before anchors.
   * @param {string} fileId
   * @param {string} containerId
   * @param {import("./edit-transactions.js").TextEdits} edits
   * @param {{tracked: boolean, me: {who: string, author: string}, readPath: () => string}} options
   */
  function prepareOffscreen(fileId, containerId, edits, { tracked, me, readPath }) {
    const readBinding = () => {
      if (!canWriteOffscreen()) return null;
      const binding = readEditBinding(doc, fileId, readPath(), textRevision);
      return binding?.snapshot.file.containerId === containerId ? binding : null;
    };
    const readSnapshot = () => readBinding()?.snapshot ?? null;
    const snapshot = readSnapshot();
    if (!snapshot) return null;
    const plan = planSourceEdits(snapshot, edits.map(({ from, to, insert }) => ({
      from, to, insert: toLf(insert), expected: snapshot.source.slice(from, to),
    })));
    if (!plan || (tracked && (typeof me?.who !== "string" || typeof me?.author !== "string"))) return null;
    return () => submitOffscreenEdit(plan, {
      ...anchorState, tracked, me, readSnapshot, readBinding, deferAnchors: followSourceAnchors,
    }).accepted;
  }

  /** The adapter resolves its current path, revision and write target on each
   * read, including validation and acknowledgment. Without a revision override,
   * use the observed revision of the same binding that supplies the source.
   * @param {(fileId: string) => EditLocation | null} resolveLocation
   */
  function forTarget(resolveLocation) {
    /** @param {string} fileId */
    function readBinding(fileId) {
      if (disposed) return null;
      const location = resolveLocation(fileId);
      if (!location) return null;
      const binding = readEditBinding(doc, fileId, location.path, location.revision === undefined ? textRevision : location.revision);
      const snapshot = binding?.snapshot;
      if (!snapshot ||
          (location.containerId !== undefined && snapshot.file.containerId !== location.containerId) ||
          (location.source !== undefined && snapshot.source !== location.source)) return null;
      return binding;
    }
    /** @param {string} fileId */
    const readSnapshot = fileId => readBinding(fileId)?.snapshot ?? null;

    return {
      readSnapshot,
      /** @param {Parameters<typeof submitEditTransaction>[0]} plan @param {SubmitOptions} options */
      transact(plan, options) {
        return submitEditTransaction(plan, { ...options, ...anchorState, readSnapshot, readBinding, history });
      },
      /** @param {Parameters<typeof submitEditBatch>[0]} plans @param {BatchOptions} options */
      transactBatch(plans, options) {
        return submitEditBatch(plans, { ...options, ...anchorState, readSnapshot, readBinding, history });
      },
      /** @param {Parameters<typeof submitEditTransaction>[0]} plan
       * @param {SubmitOptions} options
       * @returns {ReturnType<typeof submitEditTransaction>}
       */
      transactRpc(plan, options) {
        if (disposed) return { accepted: false, reason: "stale-or-invalid-plan" };
        // RPC grouping encompasses the transaction's text and review commits.
        return history.runRpc(() => submitEditTransaction(plan, { ...options, ...anchorState, readSnapshot, readBinding }), plan.file.fileId);
      },
    };
  }

  /** Bind the ordered native write phases to a single Source container.
   * @param {string} fileId
   * @param {string} containerId
   * @param {() => boolean} [isCurrent]
   */
  function forSource(fileId, containerId, isCurrent = () => true) {
    const currentText = () => {
      if (disposed || !isCurrent()) return null;
      const text = editTextOf(doc, fileId);
      return text?.id === containerId ? text : null;
    };
    return {
      isBound: () => Boolean(currentText()),
      undoManager: history.bindingManager(),
      loadAnchors: () => anchors?.load(fileId),
      /** @param {import("./edit-transactions.js").TextEdits[]} batches */
      write(batches) {
        const text = currentText();
        if (!text || !batches.length) return;
        for (const edits of batches) applyTextSplices(text, edits);
        doc.commit();
      },
      begin() {
        if (!currentText()) return null;
        history.beforeLocalEdit?.();
        const snapshot = captureBoundTracking(doc, fileId);
        /** @param {() => import("./edit-transactions.js").BoundBatch[]} readBatches
         * @param {() => Pick<Parameters<typeof commitBoundTracking>[0], "tracked" | "me">} readReview
         * @param {() => void} schedulePrune
         * @param {() => void} onLocalEdit
         */
        function finish(readBatches, readReview, schedulePrune, onLocalEdit) {
          history.afterLocalEdit?.();
          if (!currentText()) return;
          const createdFragments = commitBoundTracking({
            doc, fileId, snapshot, readBatches, ...readReview(), schedulePrune,
          });
          onLocalEdit();
          if (anchors && anchorMemory) {
            const batches = readBatches();
            followSourceAnchors(() => commitBoundAnchors({ doc, fileId, anchors, anchorMemory, batches, createdFragments }));
          }
        }
        return finish;
      },
    };
  }

  return {
    history,
    forTarget,
    forSource,
    runSourceBatch,
    observeChanges,
    textRevision,
    canWriteOffscreen,
    prepareOffscreen,
    /** @param {string} fileId */
    textOf: fileId => editTextOf(doc, fileId),
    destroy() {
      if (disposed) return;
      disposed = true;
      notify = undefined;
      stopTracking();
      textRevisions.clear();
      history.destroy();
    },
  };
}
