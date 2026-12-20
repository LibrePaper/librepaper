import { LoroMap } from "loro-crdt";
import { CHANGES, PRUNE_ORIGIN } from "./track-changes.js";
import { cursorAt, cursorPos, fileText } from "./loro-cursor.js";

const adapters = new WeakMap();
const equalBytes = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((byte, index) => byte === b[index]);

/** Add review anchors alongside the binding's transformed selection cursors.
 * @param {() => string | undefined} [activeTextId]
 */
export function reviewUndoManager(doc, manager, ownsVisualCaret = () => false, activeTextId = undefined) {
  if (adapters.has(manager)) return adapters.get(manager);
  const originalView = { ownsVisualCaret, activeTextId };
  let view = originalView;
  /** @type {{isUndo: boolean, entries: ReturnType<typeof capture>} | undefined} */
  let captured;
  /** @param {string} [fileId] */
  const capture = fileId => {
    const result = [];
    for (const [id, record] of doc.getMap(CHANGES).entries()) {
      if (!(record instanceof LoroMap) || record.get("kind") !== "change") continue;
      const file = record.get("file");
      if (fileId !== undefined && file !== fileId) continue;
      const text = fileText(doc, file);
      if (!text) continue;
      for (const key of ["start", "end"]) {
        const bytes = record.get(key);
        if (!(bytes instanceof Uint8Array)) continue;
        const position = cursorPos(doc, text, bytes);
        // Already stale anchors and deletion gaps retain their own semantics.
        if (!position || position.stale) continue;
        try {
          // Encodings cache offsets: resolving an old ID is not enough after a
          // remote edit. Recreate the cursor at its current native position.
          const cursor = cursorAt(text, position.offset, key === "end" ? 1 : -1);
          if (cursor) result.push({ id, key, bytes: Array.from(bytes), cursor });
        } catch { /* Invalid records cannot provide history evidence. */ }
      }
    }
    return result;
  };
  /** @template T @param {boolean} isUndo @param {() => T} run @param {string} [fileId] @returns {T} */
  const withReviewCursors = (isUndo, run, fileId) => {
    const previous = captured;
    captured = { isUndo, entries: capture(fileId) };
    try { return run(); } finally { captured = previous; }
  };
  const adapter = {
    /** @param {typeof originalView} hooks */
    attachView(hooks) {
      view = hooks;
      return () => {
        if (view === hooks) view = originalView;
      };
    },
    // Each push records the cursors from before the operation changed the text.
    undo: () => withReviewCursors(false, () => manager.undo()),
    redo: () => withReviewCursors(true, () => manager.redo()),
    /** @template T @param {() => T} write @param {string} [fileId] @returns {T} */
    captureRpc: (write, fileId) => withReviewCursors(true, write, fileId),
    free: () => manager.free(),
    usedBytes: () => manager.usedBytes(),
    topRedoValue: () => manager.topRedoValue(),
    topUndoValue: () => manager.topUndoValue(),
    setMaxUndoSteps: steps => manager.setMaxUndoSteps(steps),
    setMaxUndoBytes: bytes => manager.setMaxUndoBytes(bytes),
    addExcludeOriginPrefix: origin => manager.addExcludeOriginPrefix(origin),
    peer: () => manager.peer(),
    clear: () => manager.clear(),
    pause: () => manager.pause(),
    resume: () => manager.resume(),
    isPaused: () => manager.isPaused(),
    clearRedo: () => manager.clearRedo(),
    clearUndo: () => manager.clearUndo(),
    canUndo: () => manager.canUndo(),
    canRedo: () => manager.canRedo(),
    setMergeInterval: interval => manager.setMergeInterval(interval),
    groupStart: () => manager.groupStart(),
    groupEnd: () => manager.groupEnd(),
    setOnPush(listener) {
      manager.setOnPush((isUndo, ...args) => {
        const selected = listener?.(isUndo, ...args) ?? { value: null, cursors: [] };
        const cursors = [...selected.cursors], review = [];
        if (captured?.isUndo === isUndo) for (const { cursor, ...entry } of captured.entries) {
          review.push({ ...entry, index: cursors.length });
          cursors.push(cursor);
        }
        return { value: { selection: selected.value, count: selected.cursors.length, review }, cursors };
      });
    },
    setOnPop(listener) {
      manager.setOnPop((isUndo, item, range) => {
        const metadata = item.value;
        // The binding restores these cursors on a timer. Visual already owns the caret
        // and may have handed it back to Source by the time that timer runs.
        const cursors = item.cursors.slice(0, metadata?.count ?? 0);
        const textId = view.activeTextId?.();
        const wrongFile = view.activeTextId && cursors.some(cursor => cursor.containerId() !== textId);
        listener?.(isUndo, { value: metadata?.selection ?? null, cursors: view.ownsVisualCaret() || wrongFile ? [] : cursors }, range);
        if (!metadata?.review?.length) return;
        // Leave the manager's callback before writing excluded maintenance ops.
        queueMicrotask(() => {
          const replacements = [];
          for (const { id, key, bytes, index } of metadata.review) {
            const record = doc.getMap(CHANGES).get(id), cursor = item.cursors[index];
            if (!(record instanceof LoroMap) || !cursor) continue;
            const old = record.get(key);
            // A peer's newer anchor wins. Live unaffected anchors need no write.
            if (!equalBytes(old, Uint8Array.from(bytes))) continue;
            const text = fileText(doc, record.get("file"));
            if (!text || String(cursor.containerId()) !== String(text.id)) continue;
            const position = cursorPos(doc, text, old);
            if (!position?.stale) continue;
            const replacement = cursor.encode();
            if (equalBytes(old, replacement)) continue;
            replacements.push({ record, key, replacement });
          }
          // Cursor lookup may auto-commit pending operations. Complete every
          // lookup before writing, so all repairs share the excluded origin.
          for (const { record, key, replacement } of replacements) record.set(key, replacement);
          if (replacements.length) doc.commit({ origin: PRUNE_ORIGIN });
        });
      });
    },
  };
  adapters.set(manager, adapter);
  return adapter;
}
