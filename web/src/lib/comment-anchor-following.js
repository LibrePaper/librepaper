import { composeEdits, fragmentRangesFor } from "./anchors.js";

/**
 * Prepare the single anchor-index operation for a CodeMirror update.
 * `steps` are in transaction order and contain only document-changing edits
 * that the established writer considers anchor-recording edits.
 */
export function planCommentAnchorFollowing(steps, beforeSource, createdFragments) {
  if (!steps.length) return null;
  const edits = composeEdits(steps.map(({ edits }) => edits));
  const deletes = edits.some((edit) => edit.to > edit.from);
  const fragments = deletes
    ? fragmentRangesFor(beforeSource(), edits, createdFragments())
    : [];
  return { edits, fragments };
}
