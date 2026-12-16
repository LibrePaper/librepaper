import { fingerprint } from "./native.js";

/** @type {import("prosemirror-model").NodeSpec} */
export const blockquoteNodeSpec = {
  group: "block",
  content: "paragraph+",
  defining: true,
  attrs: {
    raw: { default: null }, format: { default: null }, original: { default: null },
    leading: { default: "" }, trailing: { default: "" },
  },
  parseDOM: [{ tag: "blockquote" }],
  toDOM: () => ["blockquote", { class: "pm-blockquote" }, 0],
};

/** Split exact quoted source lines, retaining each prefix and line ending. */
export function blockquoteSourceLines(source) {
  const lines = [];
  let from = 0;
  while (from < source.length) {
    const newline = source.indexOf("\n", from);
    const to = newline < 0 ? source.length : newline + 1;
    const raw = source.slice(from, to);
    const prefix = /^[ \t]{0,3}>[ \t]?/.exec(raw)?.[0];
    if (prefix == null) return null;
    const ending = /\r?\n$/.exec(raw)?.[0] || "";
    lines.push({ from, to, prefix, ending, text: raw.slice(prefix.length, raw.length - ending.length) });
    from = to;
  }
  return lines.length ? lines : null;
}

/** Parse only fully marked Markdown-family quotes; lazy continuation is opaque. */
export function parseBlockquote(raw, format, parseInline, trailing = "") {
  if (!["markdown", "quarto"].includes(format)) return null;
  const quoteSource = raw.slice(0, raw.length - trailing.length);
  const lines = blockquoteSourceLines(quoteSource);
  if (!lines) return null;
  const content = lines.map(line => {
    const lineRaw = quoteSource.slice(line.from, line.to);
    const paragraph = {
      type: "paragraph",
      attrs: {
        raw: lineRaw,
        original: null,
        format,
        leading: line.prefix,
        trailing: line.ending,
      },
      content: parseInline(line.text, format),
    };
    paragraph.attrs.original = fingerprint(paragraph);
    return paragraph;
  });
  const block = {
    type: "blockquote",
    attrs: { raw, format, original: null, leading: "", trailing },
    content,
  };
  block.attrs.original = fingerprint(block);
  return block;
}

export function serializeBlockquote(block, renderInline) {
  const attrs = block.attrs || {};
  return `${attrs.leading || ""}${(block.content || []).map(paragraph => {
    const paragraphAttrs = paragraph.attrs || {};
    if (paragraphAttrs.raw && paragraphAttrs.original === fingerprint(paragraph)) return paragraphAttrs.raw;
    return `${paragraphAttrs.leading || ""}${renderInline(paragraph.content || [])}${paragraphAttrs.trailing || ""}`;
  }).join("")}${attrs.trailing || ""}`;
}
