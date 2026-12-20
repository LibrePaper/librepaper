import { listChanges } from "../track-changes.js";

/**
 * @typedef {import("loro-crdt").LoroDoc} ChangeDocument
 * @typedef {ReturnType<typeof listChanges>[number]} PendingChange
 * @typedef {Pick<PendingChange, "id" | "file" | "author" | "who" | "run" | "at" | "from" | "deleted" | "inserted">} Change
 */

/** @param {string} text @returns {(offset: number) => number} */
function lineIndex(text) {
  /** @type {number[]} */
  const starts = [0];
  let nextNewline = text.indexOf("\n");
  return (offset) => {
    // Preserve the old behavior for negative offsets: line 1.
    if (offset < 0) return 1;
    while (nextNewline !== -1 && nextNewline < offset) {
      starts.push(nextNewline + 1);
      nextNewline = text.indexOf("\n", nextNewline + 1);
    }
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  };
}

/** @param {Change} change @param {string} path @param {number | undefined} line */
function changeRow(change, path, line) {
  return {
    id: change.id,
    file_id: change.file,
    path,
    author: change.author,
    who: change.who,
    run: change.run || "",
    at: change.at,
    position: change.from,
    line,
    before: change.deleted,
    after: change.inserted,
  };
}

/**
 * @param {{ doc: ChangeDocument, pathOf(file: string): string, textOf(file: string): { toString(): string } | null | undefined }} session
 */
export function liveChangeRows(session) {
  // Several changes can sit in one file, so each file's text is read once.
  /** @type {Map<string, ((offset: number) => number) | null>} */
  const lineAtByFile = new Map();
  return listChanges(session.doc).map((change) => {
    let lineAt = lineAtByFile.get(change.file);
    if (lineAt === undefined) {
      const text = session.textOf(change.file)?.toString() ?? null;
      lineAt = text === null ? null : lineIndex(text);
      lineAtByFile.set(change.file, lineAt);
    }
    const line = lineAt !== null && Number.isFinite(change.from) ? lineAt(change.from) : undefined;
    return changeRow(change, session.pathOf(change.file), line);
  });
}

/**
 * The pending changes a reader or commenter is sent with the current project.
 * @param {unknown} list
 */
export function readerChangeRows(list) {
  const changes = /** @type {(Change & { path: string, line?: number })[]} */ (list || []);
  return changes.map((change) => changeRow(change, change.path, change.line));
}
