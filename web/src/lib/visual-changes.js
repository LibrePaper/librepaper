import { ChangeSet } from "@codemirror/state";
import { editsFromDelta } from "./anchors.js";

/**
 * Map Loro text deltas in the visual editor's previous source
 * coordinates. The caller can fall back to comparing the source strings when
 * the event batch does not describe the transition. Without a previous
 * source snapshot, infer its length from the delta and the current source.
 *
 * @param {readonly import("loro-crdt").LoroEvent[]} events
 * @param {string | null | undefined} activeTextId
 * @param {string | null | undefined} before
 * @param {string} after
 * @returns {ChangeSet | null}
 */
export function visualChangeSet(events, activeTextId, before, after) {
  /** @type {import("loro-crdt").TextDiff["diff"] | undefined} */
  let delta;
  for (const event of events) {
    if (event.target !== activeTextId || event.diff.type !== "text") continue;
    delta ??= [];
    for (const op of event.diff.diff) delta.push(op);
  }
  if (delta === undefined) return null;

  const edits = editsFromDelta(delta);
  const beforeLength = before?.length ?? edits.reduce(
    (length, { from, to, insert }) => length + to - from - insert.length,
    after.length,
  );
  if (beforeLength < 0) return null;

  let beforePos = 0;
  let afterPos = 0;
  for (const { from, to, insert } of edits) {
    if (to > beforeLength) return null;
    if (before != null && !after.startsWith(before.slice(beforePos, from), afterPos)) return null;
    afterPos += from - beforePos;
    if (!after.startsWith(insert, afterPos)) return null;
    afterPos += insert.length;
    beforePos = to;
  }
  if (before != null && before.slice(beforePos) !== after.slice(afterPos)) return null;
  return ChangeSet.of(edits, beforeLength, "\n");
}
