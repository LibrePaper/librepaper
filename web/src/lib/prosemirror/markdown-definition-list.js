/** Parse the bounded two-line colon form of a Markdown/Pandoc definition list. */
export function parseColonDefinition(raw, format, parseInline) {
  if (format !== "markdown" && format !== "quarto") return null;
  const leading = raw.match(/^\s*/)?.[0] || "";
  const trailing = raw.match(/\s*$/)?.[0] || "";
  const body = raw.slice(leading.length, raw.length - trailing.length || raw.length);
  const match = /^([^\r\n]+)(\r?\n)([ \t]*:[ \t]+)([^\r\n]*)$/.exec(body);
  if (!match || !match[1].trim()) return null;
  const content = [
    ...parseInline(match[1], format),
    { type: "hard_break", attrs: { raw: match[2] + match[3], format } },
    ...parseInline(match[4], format),
  ];
  return {
    type: "paragraph",
    attrs: { format, leading, trailing },
    content,
  };
}
