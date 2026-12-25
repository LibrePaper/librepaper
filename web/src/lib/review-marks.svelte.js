// Review marks over the file on screen, in Source (CodeMirror effects) and in
// Visual (values the pane reads), and the pruning of the tracked records behind
// them. `host` is read through getters, so reads stay reactive.
import { CHANGES, PRUNE_ORIGIN, resolveFileCached, prune } from "./track-changes.js";
import { changeMarksField, setChangeMarks } from "./change-marks.js";
import { commentMarksField, setCommentMarks } from "./source-comment-marks.js";
import { authorshipRuns, summarize, markSpans } from "./authorship.js";
import { setAuthorshipMarks } from "./authorship-marks.js";

// Prune runs 4 s after the last edit, and at most 30 s after the first edit of
// a continuous run of typing. Authorship waits 400 ms for a pause in the edits.
const PRUNE_QUIET_MS = 4000;
const PRUNE_MAX_WAIT_MS = 30000;
const AUTHORSHIP_QUIET_MS = 400;

/** @param {{ view: any, doc: any, file: string, me: any, selected: string | null, authorship: any, textOf: (id: string) => any, onauthorship: (summary: any) => void }} host */
export function createReviewMarks(host) {
  // Every file's comment marks, as the reader sent them. Only the file on
  // screen is drawn.
  /** @type {Array<import("./source-comment-marks.js").CommentMark & { file: string }>} */
  let list = [];
  let shownComments = $state.raw([]);
  let shownAuthors = $state.raw(null);
  let shownChanges = $state.raw({ changes: [], gaps: [], orphans: [] });

  function commentsFor(file) {
    return list.filter((entry) => entry.file === file).map(({ file: _file, ...mark }) => mark);
  }

  function drawComments() {
    if (!host.file) return;
    const marks = commentsFor(host.file);
    shownComments = marks;
    host.view?.dispatch({ effects: setCommentMarks.of(marks) });
  }

  // CodeMirror maps these decorations through every edit. Publish the mapped
  // ranges before the Visual sync can redraw review from the new source.
  function mapFromSource(state, file) {
    if (!list.some((entry) => entry.file === file)) return;
    const marks = state.field(commentMarksField, false);
    if (!marks) return;
    const byId = new Map(list.filter((entry) => entry.file === file).map((entry) => [String(entry.id), entry]));
    const mapped = [];
    marks.between(0, state.doc.length, (from, to, decoration) => {
      const entry = byId.get(decoration.spec.attributes?.["data-comment-id"]);
      if (entry) mapped.push({ ...entry, from, to });
    });
    list = [...list.filter((entry) => entry.file !== file), ...mapped];
    shownComments = commentsFor(file);
  }

  /** @param {string} file @param {{ length: number, mapPos: (pos: number, assoc: number) => number }} map */
  function mapFromVisual(file, map) {
    if (file !== host.file || !list.some((entry) => entry.file === file)) return;
    list = list.flatMap((entry) => {
      if (entry.file !== file) return [entry];
      const start = Math.max(0, entry.from);
      const end = Math.min(map.length, entry.to);
      if (!(start < end)) return [];
      const from = map.mapPos(start, 1);
      const to = map.mapPos(end, -1);
      return from < to ? [{ ...entry, from, to }] : [];
    });
    shownComments = commentsFor(file);
  }

  // A state carries no decorations until something puts them there, so this
  // runs when a file is shown, after every document change, and when the
  // selection or the viewer changes.
  function drawChanges() {
    if (!host.file || !host.doc) return;
    const doc = host.doc;
    const none = !doc.getMap(CHANGES).size;
    const resolved = none ? { changes: [], gaps: [], orphans: [] } : resolveFileCached(doc, host.file);
    shownChanges = resolved;
    const view = host.view;
    // With no changes, a view whose marks are already empty needs no dispatch.
    if (!view || (none && view.state.field(changeMarksField, false)?.size === 0)) return;
    view.dispatch({ effects: setChangeMarks.of({ ...resolved, me: host.me, selected: host.selected }) });
  }

  // One redraw per tick, however many commits and transactions asked for it.
  let drawQueued = false;
  function scheduleDraw() {
    if (drawQueued) return;
    drawQueued = true;
    queueMicrotask(() => {
      drawQueued = false;
      drawChanges();
    });
  }

  // Clears any pending authorship timer, since this draw is the newer one.
  let authorshipTimer = 0;
  function drawAuthorship() {
    clearTimeout(authorshipTimer);
    authorshipTimer = 0;
    if (!host.file || !host.doc) return;
    const { authorship } = host;
    if (!authorship) {
      shownAuthors = null;
      host.view?.dispatch({ effects: setAuthorshipMarks.of(null) });
      host.onauthorship(null);
      return;
    }
    const text = host.textOf(host.file);
    if (!text) return host.onauthorship(null);
    const runs = authorshipRuns(host.doc, text);
    const { rows, since, missing } = summarize(runs, authorship.authors);
    shownAuthors = { spans: markSpans(runs, authorship.authors, rows), only: authorship.only };
    host.view?.dispatch({ effects: setAuthorshipMarks.of(shownAuthors) });
    host.onauthorship({ rows, since, missing });
  }

  function scheduleAuthorship() {
    if (!host.authorship) return;
    clearTimeout(authorshipTimer);
    authorshipTimer = setTimeout(drawAuthorship, AUTHORSHIP_QUIET_MS);
  }

  let pruneTimer = null;
  let pruneWaitingSince = 0;
  let cancelPending = null; // cancels a prune waiting for an idle moment
  function pruneDoc(doc) {
    if (!doc?.getMap(CHANGES).size) return;
    prune(doc);
    doc.commit({ origin: PRUNE_ORIGIN });
  }
  function schedulePrune() {
    const now = Date.now();
    if (!pruneWaitingSince) pruneWaitingSince = now;
    clearTimeout(pruneTimer);
    pruneTimer = setTimeout(runIdlePrune, Math.max(0, Math.min(PRUNE_QUIET_MS, pruneWaitingSince + PRUNE_MAX_WAIT_MS - now)));
  }
  function runIdlePrune() {
    pruneTimer = null;
    pruneWaitingSince = 0;
    const run = () => { cancelPending = null; pruneDoc(host.doc); };
    if (typeof globalThis.requestIdleCallback === "function") {
      const idle = globalThis.requestIdleCallback(run, { timeout: 5000 });
      cancelPending = () => globalThis.cancelIdleCallback?.(idle);
    } else {
      const timer = setTimeout(run, 0);
      cancelPending = () => clearTimeout(timer);
    }
  }

  return {
    get comments() { return shownComments; },
    get authors() { return shownAuthors; },
    get changes() { return shownChanges; },
    /** Sets every file's comment marks, and draws the one on screen. */
    setComments(next) {
      list = next;
      drawComments();
    },
    hasComments: (file) => list.some((entry) => entry.file === file),
    mapFromSource,
    mapFromVisual,
    /** Draws the file on screen: changes, then comments, then authorship. */
    draw() {
      drawChanges();
      drawComments();
      drawAuthorship();
    },
    drawChanges,
    drawAuthorship,
    /** After a document change: the changes redraw is queued, authorship waits for a pause. */
    changed() {
      scheduleDraw();
      scheduleAuthorship();
    },
    schedulePrune,
    prune: pruneDoc,
    /** Cancels the pending authorship redraw and prune. */
    stop() {
      clearTimeout(authorshipTimer);
      authorshipTimer = 0;
      clearTimeout(pruneTimer);
      pruneWaitingSince = 0;
      cancelPending?.();
      cancelPending = null;
    },
  };
}
