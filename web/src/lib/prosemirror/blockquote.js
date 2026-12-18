import { fingerprint, restoreParagraphStart } from "../prosemirror-shared/native.js";

const QUOTED_LIST_ROW = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)(.*)$/;

/** @type {import("prosemirror-model").NodeSpec} */
export const blockquoteNodeSpec = {
  group: "block",
  content: "(paragraph | blockquote | ordered_list | bullet_list | raw_block)+",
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
  let from = 0, previousDepth = 0, fence = null, fenceDepth = 0;
  while (from < source.length) {
    const newline = source.indexOf("\n", from);
    const to = newline < 0 ? source.length : newline + 1;
    const raw = source.slice(from, to);
    const ending = /\r?\n$/.exec(raw)?.[0] || "";
    const content = raw.slice(0, raw.length - ending.length);
    const prefixPattern = fence
      ? new RegExp(`^[ \\t]{0,3}>[ \\t]?${">[ \\t]?".repeat(Math.max(0, fenceDepth - 1))}`)
      : /^[ \t]{0,3}>[ \t]?(?:>[ \t]?)*/;
    const prefix = prefixPattern.exec(content)?.[0] ?? "";
    const depth = (prefix.match(/>/g) || []).length;
    if (!depth) {
      if (!previousDepth || !content.trim()) return null;
      lines.push({ from, to, prefix: "", ending, text: content, depth: previousDepth, lazy: true });
    } else {
      lines.push({ from, to, prefix, ending, text: content.slice(prefix.length), depth, lazy: false });
      previousDepth = depth;
    }
    if (!fence && depth) {
      fence = /^(`{3,}|~{3,})/.exec(lines.at(-1).text)?.[1] || null;
      if (fence) fenceDepth = depth;
    } else if (fence && depth) {
      const close = new RegExp(`^${fence[0]}{${fence.length},}[ \t]*$`).test(lines.at(-1).text);
      if (close) fence = null;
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
  const listBlock = group => {
    const rows = group.map(line => {
      const match = QUOTED_LIST_ROW.exec(line.text);
      if (!match) return null;
      const markerLength = match[1].length + match[2].length + match[3].length;
      return {
        line, match, indent: match[1].length, marker: line.prefix + match[1] + match[2] + match[3],
        text: match[4], textFrom: line.from + line.prefix.length + markerLength,
      };
    });
    if (!rows.length || rows.some(row => !row)) return null;
    const levels = [{ indent: 0, ordered: /^\d/.test(rows[0].match[2]), items: [] }];
    let parent = null;
    for (const row of rows) {
      let level = levels.findLast(item => item.indent === row.indent);
      if (!level) {
        if (!parent || row.indent <= parent.row.indent || row.indent > parent.row.indent + 4) return null;
        level = { indent: row.indent, ordered: /^\d/.test(row.match[2]), items: [] };
        parent.child = level;
        levels.push(level);
      } else {
        levels.length = levels.indexOf(level) + 1;
      }
      if (level.ordered !== /^\d/.test(row.match[2])) return null;
      const item = { row, child: null };
      level.items.push(item);
      parent = item;
    }
    const build = level => ({
      type: level.ordered ? "ordered_list" : "bullet_list",
      attrs: { format },
      content: level.items.map(({ row, child }) => ({
        type: "list_item",
        attrs: { raw: row.marker, trailing: row.line.ending },
        content: [
          { type: "paragraph", attrs: { raw: row.text, format, leading: "", trailing: "" }, content: parseInline(row.text, format) },
          ...(child ? [build(child)] : []),
        ],
      })),
    });
    const list = build(levels[0]);
    list.attrs.raw = group.map(line => quoteSource.slice(line.from, line.to)).join("");
    list.attrs.original = fingerprint(list);
    return list;
  };
  const nested = (group, level) => {
    const content = [];
    for (let index = 0; index < group.length;) {
      const line = group[index];
      if (line.depth < level) { index++; continue; }
      if (line.depth === level) {
        const openingFence = /^(`{3,}|~{3,})/.exec(line.text)?.[1];
        if (openingFence) {
          let end = index + 1;
          while (end < group.length && group[end].depth === level) {
            const close = new RegExp(`^${openingFence[0]}{${openingFence.length},}[ \\t]*$`).test(group[end].text);
            end++;
            if (close) break;
          }
          const closingFence = new RegExp(`^${openingFence[0]}{${openingFence.length},}[ \\t]*$`).test(group[end - 1]?.text || "");
          if (closingFence) {
            const codeLines = group.slice(index, end);
            const rawCode = quoteSource.slice(codeLines[0].from, codeLines.at(-1).to);
            content.push({ type: "raw_block", attrs: { value: rawCode, format } });
            index = end;
            continue;
          }
        }
        if (QUOTED_LIST_ROW.test(line.text)) {
          let end = index + 1;
          while (end < group.length && group[end].depth === level && QUOTED_LIST_ROW.test(group[end].text)) end++;
          const list = listBlock(group.slice(index, end));
          if (list) { content.push(list); index = end; continue; }
        }
        // A bare marker line after prose is the paragraph break, not a paragraph.
        const previous = content.at(-1);
        if (previous?.type === "paragraph" && !line.text.trim()) {
          const separator = quoteSource.slice(line.from, line.to);
          previous.attrs.raw += separator;
          previous.attrs.trailing += separator;
        } else content.push(paragraph(line));
        index++; continue;
      }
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
  const children = block.content || [];
  const prose = paragraph => restoreParagraphStart(paragraph, renderInline(paragraph.content || []), "markdown");
  const rendered = children.map(child => {
    if (child.type === "blockquote") return serializeBlockquote(child, renderInline, renderBlock);
    if (child.type === "ordered_list" || child.type === "bullet_list") {
      const renderList = list => (list.content || []).map(item => {
        const itemChildren = item.content || [];
        const paragraph = itemChildren[0]?.type === "paragraph" ? itemChildren[0] : null;
        const text = paragraph ? prose(paragraph) : "";
        const marker = item.attrs?.raw || "- ";
        const continuation = itemChildren.slice(paragraph ? 1 : 0).map(nested => {
          if (nested.type === "ordered_list" || nested.type === "bullet_list") return renderList(nested);
          if (nested.type === "paragraph") return `${marker}${prose(nested)}${item.attrs?.trailing || ""}`;
          return renderBlock ? renderBlock(nested) : "";
        }).join("");
        return `${marker}${text}${item.attrs?.trailing || ""}${continuation}`;
      }).join("");
      return renderList(child);
    }
    if (renderBlock && child.type !== "paragraph") return renderBlock(child);
    const paragraph = child;
    const paragraphAttrs = paragraph.attrs || {};
    if (paragraphAttrs.raw && paragraphAttrs.original === fingerprint(paragraph)) return paragraphAttrs.raw;
    return `${paragraphAttrs.leading || ""}${prose(paragraph)}${paragraphAttrs.trailing || ""}`;
  });
  const trailing = attrs.trailing || "";
  const originalBody = (attrs.raw || "").slice(0, (attrs.raw || "").length - trailing.length);
  // After removing a final child, its predecessor still owns the separator.
  // Keep the block's original trailing whitespace, including CRLF and EOF.
  const body = rendered.join("");
  const value = attrs.raw && !originalBody.endsWith("\n") ? body.replace(/\r?\n$/, "") : body;
  return `${attrs.leading || ""}${value}${trailing}`;
}
