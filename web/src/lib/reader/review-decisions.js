import { accept, rejectRestoring } from "../track-changes.js";
import { ANCHORS_ORIGIN, composeEdits, restoreByFragments } from "../anchors.js";

/**
 * @typedef {{ id?: string, file_id?: string, who?: string }} ReviewRow
 * @typedef {{ doc: import("loro-crdt").LoroDoc, anchors: import("../anchors.js").AnchorIndex, anchorMemory: import("../anchors.js").MoveMemory }} ReviewSession
 * @typedef {ReturnType<typeof rejectRestoring>} Rejection
 */

/** @param {{ session: ReviewSession, mayEdit: boolean, suggestOnly: boolean, ownWho: string }} context */
export function createReviewDecisions(context) {
  /// Accept and reject are plain edits to the shared document, so they need no
  /// answer from the server. They return a resolved promise so the panel can
  /// advance the same way it would after a round trip.
  /** @param {ReviewRow | null | undefined} row */
  function acceptChange(row) {
    if (context.mayEdit && !context.suggestOnly && row?.id && accept(context.session.doc, row.id)) settleAnchors([row.file_id]);
    return Promise.resolve();
  }

  // A rejection is planned like an edit. The text it put back goes through the
  // session's planner with its move memory, so a piece that a tracked deletion
  // cut from a passage rejoins that passage. Comments that another session
  // detached are then put back by fragment. Each file the decision went through
  // is read again into the session's anchor cache.
  /** @param {string[]} files @param {Rejection["restored"]} [restored] @param {Rejection["edits"]} [edits] */
  function settleAnchors(files, restored = [], edits = []) {
    const { session } = context;
    const touched = [...new Set([...files, ...restored.map((r) => r.file)].filter(Boolean))];
    // A file the index never loaded has no before state to plan from. Its
    // detached records are still put back by fragment below.
    if (edits.length > 0 && session.anchors.has(files[0])) {
      session.anchors.record([{ fileId: files[0], edits: composeEdits(edits.map((edit) => [edit])), fragments: [] }], session.anchorMemory);
    }
    for (const file of touched) restoreByFragments(session.doc, file, restored.filter((r) => r.file === file));
    if (edits.length > 0 || restored.length > 0) session.doc.commit({ origin: ANCHORS_ORIGIN });
    for (const file of touched) session.anchors.load(file);
  }

  // One rejection, with the comments on the text it put back settled before
  // anything else moves that text. Returns whether it was rejected.
  /** @param {ReviewRow | null | undefined} row */
  function rejectSettled(row) {
    const { ok, restored, edits } = rejectRestoring(context.session.doc, row.id);
    settleAnchors([row.file_id], restored, edits);
    return ok;
  }

  // Whether this browser may reject a change: any change for an editor, and
  // for a suggester only their own.
  /** @param {ReviewRow | null | undefined} row */
  function mayReject(row) {
    if (!context.mayEdit || !row?.id) return false;
    if (!context.suggestOnly) return true;
    const { ownWho } = context;
    return Boolean(ownWho) && row.who === ownWho;
  }

  /** @param {ReviewRow | null | undefined} row */
  function rejectChange(row) {
    if (mayReject(row)) rejectSettled(row);
    return Promise.resolve();
  }

  /// Rejects several changes in the order given, owners before the changes
  /// they swallowed. Each is settled before the next, since each moves the text
  /// the next one looks at. Resolves to the number rejected.
  /** @param {ReviewRow[]} rows */
  function rejectChanges(rows) {
    let count = 0;
    for (const row of rows) if (mayReject(row) && rejectSettled(row)) count += 1;
    return Promise.resolve(count);
  }

  return { acceptChange, rejectChange, rejectChanges };
}
