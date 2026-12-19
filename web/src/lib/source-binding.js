import { EditorState, Prec } from "@codemirror/state";
import { ViewPlugin } from "@codemirror/view";
import { LoroEphemeralPlugin, LoroUndoPlugin } from "../../vendor/loro-codemirror/index.ts";
import { LoroSyncPluginValue, loroSyncAnnotation } from "../../vendor/loro-codemirror/sync.ts";
import { captureBoundTracking, commitBoundAnchors, commitBoundTracking } from "./edit-transactions.js";

/** @typedef {import("@codemirror/state").Transaction} Transaction */
/** @typedef {import("@codemirror/view").ViewUpdate} ViewUpdate */
/** @typedef {import("./edit-transactions.js").TextEdits} TextEdits */

/** @type {WeakMap<Transaction, TextEdits>} */
const parsedSplices = new WeakMap();

/** @param {Transaction} transaction */
function sourceSplices(transaction) {
  const cached = parsedSplices.get(transaction);
  if (cached) return cached;
  /** @type {TextEdits} */
  const edits = [];
  transaction.changes.iterChanges((from, to, _fromB, _toB, insert) => {
    edits.push({ from, to, insert: insert.sliceString(0, insert.length, "\n") });
  });
  parsedSplices.set(transaction, edits);
  return edits;
}

export class SourceSyncPluginValue extends LoroSyncPluginValue {
  /**
   * @param {import("@codemirror/view").EditorView} view
   * @param {import("loro-crdt").LoroDoc} doc
   * @param {(doc: import("loro-crdt").LoroDoc) => import("loro-crdt").LoroText} getText
   * @param {(batches: import("./edit-transactions.js").TextEdits[]) => void} write
   */
  constructor(view, doc, getText, write) {
    super(view, doc, getText);
    this.write = write;
  }

  /** @param {import("@codemirror/view").ViewUpdate} update */
  update(update) {
    if (!update.docChanged) return;
    const batches = [];
    for (const transaction of update.transactions) {
      const mark = transaction.annotation(loroSyncAnnotation);
      if (!transaction.docChanged || mark === this || mark === "undo") continue;
      batches.push(sourceSplices(transaction));
    }
    if (batches.length) this.write(batches);
  }
}

/** A binding annotation marks an edit already in Loro. Keep the null entry
 * in a mixed update so review does not take its shift-only path.
 * @param {ViewUpdate} update
 */
function reviewBatches(update) {
  return update.transactions.filter(transaction => transaction.docChanged).map(transaction =>
    transaction.annotation(loroSyncAnnotation) === undefined
      ? { edits: sourceSplices(transaction), before: () => transaction.startState.doc.toString() }
      : { edits: null }
  );
}

/** @typedef {ReturnType<typeof import("./document-session.js").createDocumentSession>} DocumentSession */
/**
 * @param {{
 *   doc: import("loro-crdt").LoroDoc,
 *   fileId: string,
 *   text: import("loro-crdt").LoroText,
 *   owner: DocumentSession,
 *   isCurrent: () => boolean,
 *   anchors: import("./anchors.js").AnchorIndex,
 *   anchorMemory: import("./anchors.js").MoveMemory,
 *   presence?: {store: Parameters<typeof LoroEphemeralPlugin>[1], user: Parameters<typeof LoroEphemeralPlugin>[2]},
 *   readReview: () => Pick<Parameters<typeof commitBoundTracking>[0], "tracked" | "me">,
 *   schedulePrune: () => void,
 *   onLocalEdit: () => void,
 * }} options
 */
export function sourceBinding({
  doc, fileId, text, owner, isCurrent, anchors, anchorMemory, presence, readReview, schedulePrune, onLocalEdit,
}) {
  const history = owner.history;
  const getText = () => text;
  const isBound = () => isCurrent() && owner.textOf(fileId)?.id === text.id;
  /** @type {WeakMap<ViewUpdate, ReturnType<typeof captureBoundTracking>>} */
  const snapshots = new WeakMap();

  // Read review coordinates before the binding commits and Loro moves their cursors.
  const before = ViewPlugin.define(() => ({
    update(update) {
      if (!update.docChanged || !update.transactions.some(transaction =>
        transaction.docChanged && transaction.annotation(loroSyncAnnotation) === undefined) || !isBound()) return;
      history.beforeLocalEdit();
      snapshots.set(update, captureBoundTracking(doc, fileId));
    },
  }));

  const sync = ViewPlugin.define(view => new SourceSyncPluginValue(view, doc, getText, batches =>
    owner.writeSourceUpdate(fileId, text.id, batches)
  ));

  // Run after the text commit and Vim's undo boundary. The review commit
  // creates deletion fragments that the following anchor commit may use.
  const after = Prec.lowest(ViewPlugin.define(() => {
    anchors.load(fileId);
    return {
      update(update) {
        const snapshot = snapshots.get(update);
        if (!snapshot) return;
        snapshots.delete(update);
        history.afterLocalEdit();
        if (!isBound()) return;
        let batches;
        const readBatches = () => batches ??= reviewBatches(update);
        const createdFragments = commitBoundTracking({
          doc, fileId, snapshot, readBatches, ...readReview(), schedulePrune,
        });
        onLocalEdit();
        commitBoundAnchors({ doc, fileId, anchors, anchorMemory, batches: readBatches(), createdFragments });
      },
    };
  }));

  return [
    EditorState.changeFilter.of(transaction =>
      !transaction.docChanged || transaction.annotation(loroSyncAnnotation) !== undefined || isBound()
    ),
    before,
    sync,
    LoroUndoPlugin(doc, history.bindingManager(), getText),
    presence ? LoroEphemeralPlugin(doc, presence.store, presence.user, getText) : [],
    after,
  ];
}
