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
