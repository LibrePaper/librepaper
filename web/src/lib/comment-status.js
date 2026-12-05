// Whether the comment pane's status filter lists a comment. The list and the
// marks drawn in the text share this rule, so the text shows what the list
// shows: a comment whose mark is drawn is one the pane would list.

/**
 * @param {{ id?: unknown, resolved?: boolean }} comment
 * @param {string} status The pane's status filter: "all", "open" or "resolved".
 * @param {unknown} selected The id of the annotation the page singled out.
 * @returns {boolean}
 */
export function shownByStatus(comment, status, selected) {
  // The singled-out annotation is always shown, so a click on a settled
  // comment's passage still has a mark to show for it. Ids are compared as
  // strings because the page keeps the selection as a string while a comment
  // may carry a number.
  if (String(comment.id) === String(selected)) return true;
  if (status === "all") return true;
  if (status === "resolved") return Boolean(comment.resolved);
  return !comment.resolved;
}
