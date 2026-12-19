/** @typedef {{ id?: string, file_id?: string, who?: string }} ReviewRow */
/** @typedef {{ reviewEdits: ReturnType<typeof import("../review-edits.js").createReviewEdits> }} ReviewSession */

/** @param {{ session: ReviewSession | null, mayEdit: boolean, suggestOnly: boolean, ownWho: string }} context */
export function createReviewDecisions(context) {
  /// Accept and reject are plain edits to the shared document, so they need no
  /// answer from the server. They return a resolved promise so the panel can
  /// advance the same way it would after a round trip.
  /** @param {ReviewRow | null | undefined} row */
  function acceptChange(row) {
    if (context.mayEdit && !context.suggestOnly && row?.id) {
      context.session?.reviewEdits.accept({ id: row.id, file_id: row.file_id });
    }
    return Promise.resolve();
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
    if (row?.id && mayReject(row)) context.session?.reviewEdits.reject({ id: row.id, file_id: row.file_id });
    return Promise.resolve();
  }

  /// Rejects several changes in the order given, owners before the changes
  /// they swallowed. Each is settled before the next, since each moves the text
  /// the next one looks at. Resolves to the number rejected.
  /** @param {ReviewRow[]} rows */
  function rejectChanges(rows) {
    let count = 0;
    for (const row of rows) {
      if (row.id && mayReject(row) && context.session?.reviewEdits.reject({ id: row.id, file_id: row.file_id })) count += 1;
    }
    return Promise.resolve(count);
  }

  return { acceptChange, rejectChange, rejectChanges };
}
