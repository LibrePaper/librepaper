// Native indentation uses four-column tab stops throughout parsing and editing.
export const columns = text => { let width = 0; for (const char of text) width += char === "\t" ? 4 - width % 4 : 1; return width; };
export function indentation(source, block) {
  const from = source.lastIndexOf("\n", block.from - 1) + 1;
  return columns(/^[ \t]*/.exec(source.slice(from, block.inline?.[0]?.from ?? block.to))[0]);
}
