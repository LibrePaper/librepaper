import { listChanges } from "../track-changes.js";

/**
 * @typedef {import("loro-crdt").LoroDoc} ChangeDocument
 * @typedef {ReturnType<typeof listChanges>[number]} PendingChange
 * @typedef {Pick<PendingChange, "id" | "file" | "author" | "who" | "run" | "at" | "from" | "deleted" | "inserted">} Change
 */

/**
 * The 1-based line a character offset falls on. Counting newlines with
 * indexOf avoids building an array of lines for every change.
 * @param {string} text
 * @param {number} offset
 */
function lineAt(text, offset) {
  let line = 1;
  let at = text.indexOf("\n");
  while (at !== -1 && at < offset) {
    line += 1;
    at = text.indexOf("\n", at + 1);
  }
  return line;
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
 * @param {{ doc: ChangeDocument, paths?: { get(file: string): string | undefined }, textOf(file: string): { toString(): string } | null | undefined }} session
 */
export function liveChangeRows(session) {
  // Several changes can sit in one file, so each file's text is read once.
  /** @type {Map<string, string | null>} */
  const texts = new Map();
  return listChanges(session.doc).map((change) => {
    let text = texts.get(change.file);
    if (text === undefined) {
      text = session.textOf(change.file)?.toString() ?? null;
      texts.set(change.file, text);
    }
    const line = text !== null && Number.isFinite(change.from) ? lineAt(text, change.from) : undefined;
    return changeRow(change, session.paths?.get(change.file) || "", line);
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
