import { liveChangeRows, readerChangeRows } from "./review-rows.js";

const REVIEW_COALESCE_MS = 200;

/**
 * @typedef {Parameters<typeof liveChangeRows>[0]} ReviewSession
 * @param {{
 *   session: () => ReviewSession | null | undefined,
 *   mayEdit: () => boolean,
 *   setTimer?: typeof setTimeout,
 *   clearTimer?: typeof clearTimeout,
 * }} options
 */
export function createReviewState({ session, mayEdit, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const state = $state({
    rows: /** @type {ReturnType<typeof liveChangeRows>} */ ([]),
    selected: /** @type {string | null} */ (null),
  });
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {(() => void) | undefined} */
  let unsubscribe;
  let disposed = false;

  /** @param {ReturnType<typeof liveChangeRows>} rows */
  function replaceRows(rows) {
    state.rows = rows;
    if (state.selected && !rows.some((row) => row.id === state.selected)) state.selected = null;
  }

  /** @param {string} id */
  function remove(id) {
    replaceRows(state.rows.filter(row => row.id !== id));
  }

  function refresh() {
    if (disposed) return;
    // Recomputing reads every change, so let a batch of keystrokes settle.
    clearTimer(timer);
    timer = setTimer(() => {
      timer = undefined;
      const active = session();
      if (active) replaceRows(liveChangeRows(active));
      // Readers and commenters keep the rows from the published project.
      else if (mayEdit()) state.rows = [];
    }, REVIEW_COALESCE_MS);
  }

  /** @param {ReviewSession | null | undefined} active */
  function attach(active) {
    if (disposed) return;
    unsubscribe?.();
    // Accepts, rejects and remote imports can change the rows without a text event.
    unsubscribe = active?.doc.subscribe(refresh);
    refresh();
  }

  /** @param {Parameters<typeof readerChangeRows>[0]} changes */
  function publish(changes) {
    replaceRows(readerChangeRows(changes));
  }

  function dispose() {
    disposed = true;
    clearTimer(timer);
    timer = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
  }

  return { state, remove, refresh, attach, publish, dispose };
}
