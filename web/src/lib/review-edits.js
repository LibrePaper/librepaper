import { accept as acceptTracked, rejectRestoring, reviewTarget } from "./track-changes.js";
import { ANCHORS_ORIGIN, composeEdits, restoreByFragments } from "./anchors.js";

/** @typedef {{ id: string, file_id?: string }} ReviewRow */
/** @typedef {ReturnType<typeof rejectRestoring>} Rejection */

/** @param {import("loro-crdt").LoroDoc} doc
 * @param {import("./anchors.js").AnchorIndex} anchors
 * @param {import("./anchors.js").MoveMemory} anchorMemory
 */
export function createReviewEdits(doc, anchors, anchorMemory) {
  /** @param {ReviewRow} row */
  function accept(row) {
    const target = reviewTarget(doc, row.id);
    if (!target || (row.file_id !== undefined && row.file_id !== target.file) || !acceptTracked(doc, row.id)) return false;
    settleAnchors([target.file]);
    return true;
  }

  // A rejection is planned like an edit. The text it put back goes through the
  // session's planner with its move memory, so a piece that a tracked deletion
  // cut from a passage rejoins that passage. Comments that another session
  // detached are then put back by fragment. Each file the decision went through
  // is read again into the session's anchor cache.
  /** @param {(string | undefined)[]} files @param {Rejection["restored"]} [restored] @param {Rejection["edits"]} [edits] */
  function settleAnchors(files, restored = [], edits = []) {
    const touched = [...new Set([...files, ...restored.map((r) => r.file)].filter((file) => file !== undefined && file !== ""))];
    // A file the index never loaded has no before state to plan from. Its
    // detached records are still put back by fragment below.
    if (edits.length > 0 && files[0] && anchors.has(files[0])) {
      anchors.record([{ fileId: files[0], edits: composeEdits(edits.map((edit) => [edit])), fragments: [] }], anchorMemory);
    }
    for (const file of touched) restoreByFragments(doc, file, restored.filter((r) => r.file === file));
    if (edits.length > 0 || restored.length > 0) doc.commit({ origin: ANCHORS_ORIGIN });
    for (const file of touched) anchors.load(file);
  }

  // One rejection, with the comments on the text it put back settled before
  // anything else moves that text. Returns whether it was rejected.
  /** @param {ReviewRow} row @param {string} [ownWho] restrict rejection to this author */
  function reject(row, ownWho) {
    const target = reviewTarget(doc, row.id);
    if (!target || (row.file_id !== undefined && row.file_id !== target.file) ||
        (ownWho !== undefined && target.who !== ownWho)) return false;
    const { ok, restored, edits } = rejectRestoring(doc, row.id);
    if (!ok) return false;
    settleAnchors([target.file], restored, edits);
    return true;
  }

  return { accept, reject };
}
