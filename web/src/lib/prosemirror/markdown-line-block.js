/** Parse Pandoc line blocks into one editable paragraph with source-owned separators. */
export function parseMarkdownLineBlock(source, format, parseInline) {
  if (format !== "markdown" && format !== "quarto") return null;
  const lines = source.match(/[^\n]*(?:\n|$)/g)?.filter(Boolean) || [];
  if (lines.length < 2) return null;
  const rows = lines.map(line => {
    const ending = /\r?\n$/.exec(line)?.[0] || "";
    const content = ending ? line.slice(0, -ending.length) : line;
    const match = /^([ \t]{0,3}\|)([ \t]?)(.*)$/.exec(content);
    if (!match || (match[3].length > 0 && match[2].length === 0)) return null;
    return { prefix: match[1] + match[2], text: match[3], ending };
  });
  if (rows.some(row => !row)) return null;
  const content = [];
  for (let index = 0; index < rows.length; index++) {
    if (index) content.push({ type: "hard_break", attrs: { raw: rows[index - 1].ending + rows[index].prefix, format } });
    content.push(...parseInline(rows[index].text, format));
  }
  if (!content.some(item => item.type === "text" || item.type === "raw_inline" || item.type === "math_inline")) return null;
  return { type: "paragraph", attrs: { format, leading: rows[0].prefix }, content };
}
