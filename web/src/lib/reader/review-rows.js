import { listChanges } from "../track-changes.js";

/**
 * @typedef {import("loro-crdt").LoroDoc} ChangeDocument
 * @typedef {ReturnType<typeof listChanges>[number]} PendingChange
 * @typedef {Pick<PendingChange, "id" | "file" | "author" | "who" | "run" | "at" | "from" | "deleted" | "inserted">} Change
 */

/** @param {string} text @returns {(offset: number) => number} */
function lineCounter(text) {
  let line = 1;
  let nextNewline = text.indexOf("\n");
  let lastOffset = -1;
  return (offset) => {
    // resolveFile usually orders changes by offset. Adopted changes can violate
    // that ordering, so restart the scan if an offset moves backwards.
    if (offset < lastOffset) {
      line = 1;
      nextNewline = text.indexOf("\n");
    }
    lastOffset = offset;
    while (nextNewline !== -1 && nextNewline < offset) {
      line += 1;
      nextNewline = text.indexOf("\n", nextNewline + 1);
    }
    return line;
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
      lineAt = text === null ? null : lineCounter(text);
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
