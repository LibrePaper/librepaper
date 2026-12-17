// Shortcodes are programs: the view keeps each one whole and never shows its source as prose.
const SHORTCODE = String.raw`(?:\{{2,3}<(?:(?!>\}\})[\s\S])*>\}{2,3}|\{\{%(?:(?!%\}\})[\s\S])*%\}\})`;
const onlyShortcodes = new RegExp(`^${SHORTCODE}(?:\\s*${SHORTCODE})*$`);

/** Whether a link's text is nothing but shortcodes, so that none of it is prose to edit. A space at an end is prose. */
export const isShortcodeLabel = label => label.includes("{{") && onlyShortcodes.test(label);

/** Whether an edit leaves a link whose text is only shortcodes, which reads back as one object. */
export function leavesShortcodeLink(doc, pos) {
  const $pos = doc.resolve(pos), { parent } = $pos, index = $pos.index();
  return parent.isTextblock && [index - 1, index].some(at => {
    const node = at < 0 ? null : parent.maybeChild(at);
    return Boolean(node?.isText && node.marks.some(mark => mark.type.name === "link") && isShortcodeLabel(node.text));
  });
}

/**
 * The line that ends a shortcode left open on line `index`, when that line starts with `>}}`, which looks like
 * a quote. Otherwise `index`. `parseTo` reads the paragraph up to a source offset, so code and math keep their text.
 */
export function shortcodeEndLine(lines, index, parseTo) {
  const { value } = lines[index], open = value.lastIndexOf("{{<");
  if (open < 0 || value.includes(">}}", open)) return index;
  let end = index + 1;
  while (end < lines.length && lines[end].value.trim() && !lines[end].value.includes(">}}")) end++;
  if (!/^ {0,3}>\}\}/.test(lines[end]?.value ?? "")) return index;
  const whole = parseTo(lines[end].end).some(({ type, attrs }) => type === "raw_inline" && /^\{\{\{?<[^]*\n/.test(attrs.value));
  return whole ? end : index;
}
