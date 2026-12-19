import { ViewPlugin } from "@codemirror/view";
import { LoroSyncPluginValue, loroSyncAnnotation } from "../../vendor/loro-codemirror/sync.ts";

/** @param {import("@codemirror/state").Transaction} transaction */
export function sourceSplices(transaction) {
  /** @type {import("./edit-transactions.js").TextEdits} */
  const edits = [];
  transaction.changes.iterChanges((from, to, _fromB, _toB, insert) => {
    edits.push({ from, to, insert: insert.sliceString(0, insert.length, "\n") });
  });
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

/**
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {ConstructorParameters<typeof SourceSyncPluginValue>[2]} getText
 * @param {ConstructorParameters<typeof SourceSyncPluginValue>[3]} write
 */
export const sourceSync = (doc, getText, write) =>
  ViewPlugin.define(view => new SourceSyncPluginValue(view, doc, getText, write));
