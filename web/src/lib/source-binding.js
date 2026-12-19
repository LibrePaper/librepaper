import { EditorState, Prec } from "@codemirror/state";
import { ViewPlugin } from "@codemirror/view";
import { LoroEphemeralPlugin, LoroUndoPlugin } from "../../vendor/loro-codemirror/index.ts";
import { LoroSyncPluginValue, loroSyncAnnotation } from "../../vendor/loro-codemirror/sync.ts";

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
/** @typedef {NonNullable<ReturnType<ReturnType<DocumentSession["forSource"]>["begin"]>>} FinishSourceEdit */
/**
 * @param {{
 *   doc: import("loro-crdt").LoroDoc,
 *   fileId: string,
 *   text: import("loro-crdt").LoroText,
 *   owner: DocumentSession,
 *   isCurrent: () => boolean,
 *   presence?: {store: Parameters<typeof LoroEphemeralPlugin>[1], user: Parameters<typeof LoroEphemeralPlugin>[2]},
 *   readReview: Parameters<FinishSourceEdit>[1],
 *   schedulePrune: () => void,
 *   onLocalEdit: () => void,
 * }} options
 */
export function sourceBinding({
  doc, fileId, text, owner, isCurrent, presence, readReview, schedulePrune, onLocalEdit,
}) {
  const binding = owner.forSource(fileId, text.id, isCurrent);
  const getText = () => text;
  /** @type {WeakMap<ViewUpdate, FinishSourceEdit>} */
  const pending = new WeakMap();

  // Capture before the native text commit moves review cursors.
  const before = ViewPlugin.define(() => ({
    update(update) {
      if (!update.docChanged || !update.transactions.some(transaction =>
        transaction.docChanged && transaction.annotation(loroSyncAnnotation) === undefined)) return;
      const finish = binding.begin();
      if (finish) pending.set(update, finish);
    },
  }));

  const sync = ViewPlugin.define(view => new SourceSyncPluginValue(view, doc, getText, binding.write));

  // Preserve native ordering: text, undo boundary, review, then anchors.
  const after = Prec.lowest(ViewPlugin.define(() => {
    binding.loadAnchors();
    return {
      update(update) {
        const finish = pending.get(update);
        if (!finish) return;
        pending.delete(update);
        let batches;
        finish(() => batches ??= reviewBatches(update), readReview, schedulePrune, onLocalEdit);
      },
    };
  }));

  return [
    EditorState.changeFilter.of(transaction =>
      !transaction.docChanged || transaction.annotation(loroSyncAnnotation) !== undefined || binding.isBound()
    ),
    before,
    sync,
    LoroUndoPlugin(doc, binding.undoManager, getText),
    presence ? LoroEphemeralPlugin(doc, presence.store, presence.user, getText) : [],
    after,
  ];
}
