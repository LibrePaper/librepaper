/** @typedef {{ id?: string, file_id?: string }} ReviewRow */
/** @typedef {{ reviewEdits: ReturnType<typeof import("../review-edits.js").createReviewEdits> }} ReviewSession */

/** @param {{ session: ReviewSession | null, mayEdit: boolean, suggestOnly: boolean, ownWho: string, onDecided?: (id: string) => void }} context */
export function createReviewDecisions(context) {
  /** @param {ReviewRow | null | undefined} row */
  function acceptChange(row) {
    if (!context.mayEdit || context.suggestOnly || !row?.id) return false;
    const accepted = context.session?.reviewEdits.accept({ id: row.id, file_id: row.file_id }) ?? false;
    if (accepted) context.onDecided?.(row.id);
    return accepted;
  }

  /** @param {ReviewRow | null | undefined} row */
  function rejectChange(row) {
    if (!context.mayEdit || !row?.id) return false;
    const { suggestOnly, ownWho } = context;
    if (suggestOnly && !ownWho) return false;
    const rejected = context.session?.reviewEdits.reject({ id: row.id, file_id: row.file_id }, suggestOnly ? ownWho : undefined) ?? false;
    if (rejected) context.onDecided?.(row.id);
    return rejected;
  }

  // The caller supplies owners before the changes they swallowed. Each
  // rejection settles its anchors before the next one moves the text.
  /** @param {ReviewRow[]} rows */
  function rejectChanges(rows) {
    const session = context.session;
    let count = 0;
    for (const row of rows) {
      if (context.session !== session) break;
      if (rejectChange(row)) count++;
    }
    return count;
  }

  return { acceptChange, rejectChange, rejectChanges };
}
