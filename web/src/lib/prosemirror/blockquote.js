import { fingerprint } from "./native.js";

/** @type {import("prosemirror-model").NodeSpec} */
export const blockquoteNodeSpec = {
  group: "block",
  content: "(paragraph | blockquote)+",
  defining: true,
  attrs: {
    raw: { default: null }, format: { default: null }, original: { default: null },
    leading: { default: "" }, trailing: { default: "" },
  },
  parseDOM: [{ tag: "blockquote" }],
  toDOM: () => ["blockquote", { class: "pm-blockquote" }, 0],
};

/** Split quote lines, retaining exact repeated markers, lazy text and line endings. */
export function blockquoteSourceLines(source) {
  const lines = [];
  let from = 0, previousDepth = 0;
  while (from < source.length) {
    const newline = source.indexOf("\n", from);
    const to = newline < 0 ? source.length : newline + 1;
    const raw = source.slice(from, to);
    const ending = /\r?\n$/.exec(raw)?.[0] || "";
    const content = raw.slice(0, raw.length - ending.length);
    const prefix = /^[ \t]{0,3}>[ \t]?(?:>[ \t]?)*/.exec(content)?.[0] ?? "";
    const depth = (prefix.match(/>/g) || []).length;
    if (!depth) {
      if (!previousDepth || !content.trim()) return null;
      lines.push({ from, to, prefix: "", ending, text: content, depth: previousDepth, lazy: true });
    } else {
      lines.push({ from, to, prefix, ending, text: content.slice(prefix.length), depth, lazy: false });
      previousDepth = depth;
    }
    from = to;
  }
  return lines.length && lines[0].depth > 0 ? lines : null;
}

/** Parse bounded block quotes with lazy paragraph lines and nested quote levels. */
export function parseBlockquote(raw, format, parseInline, trailing = "") {
  if (!["markdown", "quarto"].includes(format)) return null;
  const quoteSource = raw.slice(0, raw.length - trailing.length);
  const lines = blockquoteSourceLines(quoteSource);
  if (!lines) return null;
  const paragraph = line => {
    const lineRaw = quoteSource.slice(line.from, line.to);
    const result = {
      type: "paragraph",
      attrs: { raw: lineRaw, original: null, format, leading: line.prefix, trailing: line.ending },
      content: parseInline(line.text, format),
    };
    result.attrs.original = fingerprint(result);
    return result;
  };
  const nested = (group, level) => {
    const content = [];
    for (let index = 0; index < group.length;) {
      const line = group[index];
      if (line.depth < level) { index++; continue; }
      if (line.depth === level) { content.push(paragraph(line)); index++; continue; }
      const start = index;
      while (index < group.length && group[index].depth > level) index++;
      const childLines = group.slice(start, index);
      const childRaw = quoteSource.slice(childLines[0].from, childLines.at(-1).to);
      const child = { type: "blockquote", attrs: { raw: childRaw, format, original: null, leading: "", trailing: "" }, content: nested(childLines, level + 1) };
      child.attrs.original = fingerprint(child);
      content.push(child);
    }
    return content;
  };
  const content = nested(lines, 1);
  const block = {
    type: "blockquote",
    attrs: { raw, format, original: null, leading: "", trailing },
    content,
  };
  block.attrs.original = fingerprint(block);
  return block;
}

export function serializeBlockquote(block, renderInline, renderBlock = null) {
  const attrs = block.attrs || {};
  return `${attrs.leading || ""}${(block.content || []).map(child => {
    if (child.type === "blockquote") return serializeBlockquote(child, renderInline, renderBlock);
    if (renderBlock && child.type !== "paragraph") return renderBlock(child);
    const paragraph = child;
    const paragraphAttrs = paragraph.attrs || {};
    if (paragraphAttrs.raw && paragraphAttrs.original === fingerprint(paragraph)) return paragraphAttrs.raw;
    return `${paragraphAttrs.leading || ""}${renderInline(paragraph.content || [])}${paragraphAttrs.trailing || ""}`;
  }).join("")}${attrs.trailing || ""}`;
}
