const clean = n => {
  if (Array.isArray(n)) return n.map(clean);
  if (!n || typeof n !== "object") return n;
  const out = { type: n.type };
  if (n.type === "text") { out.text = n.text; if (n.marks?.length) out.marks = n.marks.map(m => ({ type: m.type })); return out; }
  const attrs = { ...(n.attrs || {}) };
  for (const key of ["raw", "original", "format", "source", "originalValue", "leading", "trailing"]) delete attrs[key];
  for (const [key, value] of Object.entries(attrs)) if (value == null || value === "") delete attrs[key];
  for (const [key, value] of Object.entries(attrs)) if (key === "level" && value === 1 || key === "environment" && value === "figure") delete attrs[key];
  if (Object.keys(attrs).length) out.attrs = Object.fromEntries(Object.entries(attrs).sort(([a], [b]) => a.localeCompare(b)));
  if (n.content?.length) out.content = n.content.map(clean);
  return out;
};
export const fingerprint = n => JSON.stringify(clean(n));
// Native blocks retain their separators. PM-created blocks have none.
export function joinBlocks(renderBlock, nodes, fmt, newline = "\n") {
  let result = "";
  for (let i = 0; i < nodes.length; i++) {
    const part = renderBlock(nodes[i], fmt);
    if (i) {
      const prev = nodes[i - 1];
      // A wrapped Markdown list may follow prose without a blank line.
      // Keep its original boundary. New paragraphs need a blank line.
      const listStart = (fmt === "markdown" || fmt === "quarto") &&
        prev.attrs?.raw && /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(nodes[i].attrs?.raw ?? "");
      const need = !listStart && prev.type === "paragraph" && nodes[i].type === "paragraph" ? 2 : 1;
      const boundary = (result.match(/\s*$/)?.[0] || "") + (part.match(/^\s*/)?.[0] || "");
      result += newline.repeat(Math.max(0, need - (boundary.match(/\n/g)?.length || 0)));
    }
    result += part;
  }
  return result;
}
