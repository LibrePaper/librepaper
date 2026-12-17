import { attributesEnd, markdownInlineAt } from "./markdown-native.js";

/** Extents of the bracketed spans around a field. A link starts with "[" too. */
export const spansOf = (source, item) => (item.extents || []).filter(extent => !extent.mark && !extent.link && (extent.note || source[extent.from] === "["));
/** Whether a Markdown edit leaves each span around it a span with the same attributes, and joins no "]" to a "{...}" to make one. */
export function keepsSpans(source, field, { changes, source: edited }) {
  if (changes.some(change => !change.insert && source[change.from - 1] === "]" && attributesEnd(source, change.to, source.length))) return false;
  const inserted = changes.reduce((length, change) => length + change.insert.length, 0);
  const delta = changes.reduce((length, change) => length + change.insert.length - (change.to - change.from), 0);
  return spansOf(source, field).every(({ from, to, bodyFrom, bodyTo, note }) => {
    const span = markdownInlineAt(edited, from, to + inserted);
    return (!note || span?.note && span.bodyTo === bodyTo + delta && edited.slice(span.bodyFrom, span.bodyTo).trim() &&
      changes.every(change => change.from >= bodyFrom && change.to <= bodyTo)) &&
      changes[0].from >= bodyFrom && span?.bodyFrom === bodyFrom && edited.slice(span.bodyTo, span.to) === source.slice(bodyTo, to);
  });
}
/** The Markdown link around a field. from/to span the whole `[label](target){attributes}`, bodyFrom/bodyTo only the label. */
export const linkExtent = item => item?.extents?.find(extent => extent.link);
/**
 * Guard an edit plan {changes, source, caret} that touches a link label. Refuses plans that reach outside the
 * label, that leave the label empty, or that leave the closing bracket after an odd run of backslashes.
 * Returns the plan unchanged when it is safe, otherwise null. Depends only on the link extent and the plan.
 */
export function guardLinkEdit(field, plan) {
  const link = linkExtent(field);
  if (!link) return plan;
  if (!plan || !Array.isArray(plan.changes) || ![link.bodyFrom, link.bodyTo].every(Number.isInteger)) return null;
  let delta = 0;
  for (const change of plan.changes) {
    if (change.from < link.bodyFrom || change.to > link.bodyTo) return null;
    delta += change.insert.length - (change.to - change.from);
  }
  const end = link.bodyTo + delta;
  if (end <= link.bodyFrom) return null;
  let slashes = 0;
  while (end - 1 - slashes >= link.bodyFrom && plan.source[end - 1 - slashes] === "\\") slashes++;
  return slashes % 2 === 0 ? plan : null;
}
