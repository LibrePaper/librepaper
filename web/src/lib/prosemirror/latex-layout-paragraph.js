/** Trim leading layout and closing lines, retaining same-line trailing spaces. */
export function latexLayoutRange(source, from, to) {
  while (from < to && /\s/.test(source[from])) from++;
  to -= /(?:\r?\n[ \t]*)+$/.exec(source.slice(from, to))?.[0].length || 0;
  return { from, to };
}

/** Keep the native paragraph owner separate from its editable inline body. */
export function latexLayoutParagraph(raw, parseInline, attrs = {}) {
  const visible = raw.slice(attrs.leading?.length || 0, raw.length - (attrs.trailing?.length || 0));
  return { type: "paragraph", attrs: { raw, format: "latex", ...attrs }, content: parseInline(visible) };
}
