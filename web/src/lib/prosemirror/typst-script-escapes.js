import { escapedCharacter } from "./escaped-text.js";
import { escapeNativeText } from "../prosemirror-shared/native.js";

// Significance stars such as `#super[\*\*]`: each escape is one styled atom,
// and text and escapes share the one native wrapper. Wrappers carry no
// identity, so they stay distinguishable only by their source positions.
const scripts = new Set(["superscript", "subscript"]);
const nameOf = value => typeof value.type === "string" ? value.type : value.type.name;
export const inScript = item => (item.marks || []).some(mark => scripts.has(nameOf(mark)));

export const isTypstEscape = item => item.attrs?.format === "typst" && escapedCharacter(item, "typst") != null;
export const isScriptEscape = item => Boolean(item) && isTypstEscape(item) && inScript(item);

export const holdsTypstEscapes = (type, inner) => scripts.has(type) && inner.some(isTypstEscape);

/**
 * `#super[\*]#super[\*]`: a second identical wrapper would read as part of the
 * first, so it stays one source atom when either of them holds escapes.
 * Bold or italic around the first one already keeps them apart.
 */
export function repeatsTypstScript(out, candidate, escapes) {
  const same = item => item?.marks?.length === 1 && item.marks[0].type === candidate.type && item.marks[0].attrs?.sourceOpen === candidate.open;
  if (!scripts.has(candidate.type) || !same(out.at(-1))) return false;
  for (let i = out.length - 1; !escapes && same(out[i]); i--) escapes = isTypstEscape(out[i]);
  return escapes;
}

/** Typed escapes become atoms and an emptied wrapper disappears only once the source is parsed again. */
export function changesTypstScript(step, doc) {
  if (!step.slice || !Number.isInteger(step.from)) return false;
  const $from = doc.resolve(step.from), $to = doc.resolve(step.to);
  if (!$from.sameParent($to) || !$from.parent.inlineContent) return false;
  let changed = false;
  if (step.to > step.from) doc.nodesBetween(step.from, step.to, node => { if (isScriptEscape(node)) changed = true; });
  const beside = isScriptEscape($from.nodeBefore) || isScriptEscape($to.nodeAfter);
  step.slice.content.forEach(node => {
    if (node.isText && inScript(node) && (beside || escapeNativeText(node.text, "typst") !== node.text)) changed = true;
  });
  return changed;
}
