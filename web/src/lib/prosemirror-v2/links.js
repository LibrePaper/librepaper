import { attributesEnd, markdownInlineAt } from "./markdown-native.js";

/** Extents of the bracketed spans around a field, among the unmarked constructs that parse.js records. */
export const spansOf = (source, item) => (item.calls || []).filter(call => source[call.from] === "[");
/** Whether a Markdown edit leaves each span around it a span with the same attributes, and joins no "]" to a "{...}" to make one. */
export function keepsSpans(source, field, { changes, source: edited }) {
  if (changes.some(change => !change.insert && source[change.from - 1] === "]" && attributesEnd(source, change.to, source.length))) return false;
  const inserted = changes.reduce((length, change) => length + change.insert.length, 0);
  return spansOf(source, field).every(({ from, to, bodyFrom, bodyTo }) => {
    const span = markdownInlineAt(edited, from, to + inserted);
    return changes[0].from >= bodyFrom && span?.bodyFrom === bodyFrom && edited.slice(span.bodyTo, span.to) === source.slice(bodyTo, to);
  });
}
// field.link = { from, to, labelFrom, labelTo } is set by parse.js on every field inside a link label.
// from/to span the whole `[label](target){attributes}`; labelFrom/labelTo span only the label source.
/**
 * Guard an edit plan {changes, source, caret} that touches a link label. Refuses plans that reach outside the
 * label, that leave the label empty, or that leave the closing bracket after an odd run of backslashes.
 * Returns the plan unchanged when it is safe, otherwise null. Depends only on field.link and the plan.
 */
export function guardLinkEdit(field, plan) {
  const link = field?.link;
  if (!link) return plan;
  if (!plan || !Array.isArray(plan.changes) || ![link.labelFrom, link.labelTo].every(Number.isInteger)) return null;
  let delta = 0;
  for (const change of plan.changes) {
    if (change.from < link.labelFrom || change.to > link.labelTo) return null;
    delta += change.insert.length - (change.to - change.from);
  }
  const end = link.labelTo + delta;
  if (end <= link.labelFrom) return null;
  let slashes = 0;
  while (end - 1 - slashes >= link.labelFrom && plan.source[end - 1 - slashes] === "\\") slashes++;
  return slashes % 2 === 0 ? plan : null;
}
