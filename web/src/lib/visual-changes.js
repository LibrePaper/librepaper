import { ChangeSet } from "@codemirror/state";
import { editsFromDelta } from "./anchors.js";

/**
 * Map a single Loro text delta in the visual editor's previous source
 * coordinates. The caller can fall back to comparing the source strings when
 * the event batch does not describe the transition.
 *
 * @param {readonly import("loro-crdt").LoroEvent[]} events
 * @param {string | null | undefined} activeTextId
 * @param {string | null | undefined} before
 * @param {string} after
 * @returns {ChangeSet | null}
 */
export function visualChangeSet(events, activeTextId, before, after) {
  if (before == null) return null;

  let delta;
  for (const event of events) {
    if (event.target !== activeTextId || event.diff.type !== "text") continue;
    if (delta !== undefined) return null;
    delta = event.diff.diff;
  }
  if (delta === undefined) return null;

  const edits = editsFromDelta(delta);
  let beforePos = 0;
  let afterPos = 0;
  for (const { from, to, insert } of edits) {
    if (to > before.length) return null;
    const retained = before.slice(beforePos, from);
    if (!after.startsWith(retained, afterPos)) return null;
    afterPos += retained.length;
    if (!after.startsWith(insert, afterPos)) return null;
    afterPos += insert.length;
    beforePos = to;
  }
  if (before.slice(beforePos) !== after.slice(afterPos)) return null;
  return ChangeSet.of(edits, before.length, "\n");
}
