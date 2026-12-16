import { fingerprint, joinBlocks } from "./native.js";
// Lossless Markdown-family projection for the ProseMirror prototype. Anything
// outside the small supported subset stays as an opaque native source block.
const node = (type, attrs = {}, content) => ({
  type,
  ...(Object.keys(attrs).length ? { attrs } : {}),
  ...(content?.length ? { content } : {}),
});

const withSource = (value, raw, format, leading = "", trailing = "") => {
  value.attrs ||= {};
  Object.assign(value.attrs, { raw, format, leading, trailing });
  value.attrs.original = fingerprint(value);
  return value;
};
const text = value => value ? { type: "text", text: value } : null;

function inline(source, format) {
  const pattern = format === "org"
    ? /\$([^$\n]+)\$|\*\*([^*]+)\*\*|\*([^*\n]+)\*|\/([^/\n]+)\//g
    : /\$([^$\n]+)\$|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\n]+)\*|_([^_\n]+)_/g;
  const result = [];
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    const start = match.index;
    if (start > cursor) result.push(text(source.slice(cursor, start)));
    if (match[1] !== undefined) {
      result.push(node("math_inline", { value: match[1], originalValue: match[1], format }));
    } else {
      const slots = format === "org" ? [2, 3, 4] : [2, 3, 4, 5];
      const slot = slots.find(index => match[index] !== undefined);
      const strong = format === "org" ? slot !== 4 : slot === 2 || slot === 3;
      result.push({ type: "text", text: match[slot], marks: [{ type: strong ? "strong" : "em", attrs: {sourceOpen: match[0].slice(0, (match[0].length - match[slot].length)/2)} }] });
    }
    cursor = start + match[0].length;
  }
  if (cursor < source.length) result.push(text(source.slice(cursor)));
  return result.filter(Boolean);
}

function linesWithOffsets(source) {
  const lines = [];
  let start = 0;
  while (start < source.length) {
    let end = source.indexOf("\n", start);
    end = end < 0 ? source.length : end + 1;
    lines.push({ value: source.slice(start, end), start, end });
    start = end;
  }
  return lines;
}

function splitBlocks(source, format) {
  const lines = linesWithOffsets(source);
  const result = [];
  let start = 0, fence = null, math = false, inList = false;
  const push = end => {
    if (end > start) result.push(source.slice(start, end));
    start = end;
  };
  const isHeading = value => format === "org" ? /^\*+\s/.test(value) : /^#{1,6}[ \t]+/.test(value);
  const isList = value => format === "org" ? /^[-+]\s+/.test(value) : /^(?:[-+*]|\d+[.)])[ \t]+/.test(value);
  for (let i = 0; i < lines.length; i++) {
    const { value, start: lineStart, end } = lines[i];
    const trimmed = value.trim();
    const fenceMark = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (fence) {
      if (fenceMark?.[0] === fence[0] && fenceMark.length >= fence.length && trimmed === fenceMark) { fence = null; push(end); }
      continue;
    }
    if (fenceMark) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      inList = false;
      fence = fenceMark;
      continue;
    }
    if (/^\$\$\s*$/.test(trimmed)) {
      if (!math && lineStart > start && source.slice(start, lineStart).trim()) push(lineStart);
      math = !math;
      if (!math) push(end);
      continue;
    }
    if (math) continue;
    if (!trimmed) {
      if (source.slice(start, lineStart).trim()) push(end);
      else if (result.length) { result[result.length - 1] += value; start = end; }
      inList = false;
      continue;
    }
    if (isHeading(trimmed) || /^\$\$[\s\S]+\$\$$/.test(trimmed)) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      push(end);
      continue;
    }
    if (isList(trimmed)) {
      if (source.slice(start, lineStart).trim() && !inList) push(lineStart);
      inList = true;
      continue;
    }
    if (inList) { push(lineStart); inList = false; }
  }
  if (start < source.length) push(source.length);
  // Leading blank lines are retained before the first block, trailing blank
  // lines after the last block, and inter-block separators on the prior block.
  return result.filter(raw => raw.length > 0);
}

const markdownImage = /^!\[([^\]]*)\]\(([^\s)]+)([ \t]+"[^"]*")?\)(\{[^{}]*\})?$/;
function parseBlock(raw, format) {
  const lead = raw.match(/^\s*/)?.[0] || "";
  const trail = raw.match(/\s*$/)?.[0] || "";
  const body = raw.slice(lead.length, raw.length - trail.length || raw.length);
  if (!body) return null;
  if (/^(?:```|~~~)/.test(body) || /^<!--/.test(body)) {
    return node("raw_block", { value: raw, format });
  }
  if (format !== "org") {
    const image = markdownImage.exec(body);
    if (image) return withSource(node("figure", { src: image[2], options: image[3] || "", graphicsOptions: image[4] || "", format }, [
      node("paragraph", {}, inline(image[1], format)),
    ]), raw, format, lead, trail);
    const heading = /^(#{1,6})[ \t]+([\s\S]*?)(?:[ \t]+#+)?$/.exec(body);
    if (heading) return withSource(node("heading", { level: heading[1].length, format }, inline(heading[2], format)), raw, format, lead, trail);
  } else {
    const heading = /^(\*{1,6})[ \t]+([\s\S]*)$/.exec(body);
    if (heading) return withSource(node("heading", { level: heading[1].length, format }, inline(heading[2], format)), raw, format, lead, trail);
  }
  if (/^\$\$[\s\S]*\$\$$/.test(body)) {
    const value = body.slice(2, -2).replace(/^\r?\n|\r?\n$/g, "");
    return withSource(node("math_display", { value, originalValue: value, format }), raw, format, lead, trail);
  }
  const listRows = body.split(/\r?\n/);
  const listItem = format === "org" ? /^[-+]\s+(.*)$/ : /^([-+*]|\d+[.)])[ \t]+(.*)$/;
  if (listRows.length && listRows.every(row => listItem.test(row))) {
    const first = listItem.exec(listRows[0]);
    const ordered = format !== "org" && /^\d/.test(first[1]);
    const items = listRows.map(row => {
      const m = listItem.exec(row);
      return node("list_item", {}, [node("paragraph", {}, inline(m[format === "org" ? 1 : 2], format))]);
    });
    return withSource(node(ordered ? "ordered_list" : "bullet_list", { format }, items), raw, format, lead, trail);
  }
  // Blockquotes, tables, references, link syntax, inline images and code remain
  // literal text because their source structures are not represented by schema.
  return withSource(node("paragraph", { format }, inline(body, format)), raw, format, lead, trail);
}

export function parseMarkdown(source, format = "markdown") {
  if (!["markdown", "quarto", "org"].includes(format)) throw new Error(`Unsupported format ${format}`);
  let prefix = "";
  let body = source;
  if (format !== "org") {
    const frontmatter = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
    if (frontmatter && frontmatter.index === 0) {
      prefix = frontmatter[0];
      body = source.slice(prefix.length);
    }
  }
  const leading = body.match(/^(?:[ \t]*\r?\n)+/)?.[0] || "";
  prefix += leading;
  body = body.slice(leading.length);
  const blocks = splitBlocks(body, format).map(raw => parseBlock(raw, format)).filter(Boolean);
  if (!blocks.length) { prefix += body; blocks.push(node("paragraph")); }
  const doc = node("doc", { prefix, suffix: "", source, original: null, format }, blocks);
  doc.attrs.original = fingerprint(doc);
  return doc;
}

function inlineOut(value, format) {
  if (value.type === "text") {
    let result = value.text;
    for (const mark of value.marks || []) {
      const strong = mark.type === "strong";
      if (mark.attrs?.sourceOpen) result = mark.attrs.sourceOpen + result + mark.attrs.sourceOpen;
      else if (format === "org") result = `${strong ? "*" : "/"}${result}${strong ? "*" : "/"}`;
      else result = `${strong ? "**" : "*"}${result}${strong ? "**" : "*"}`;
    }
    return result;
  }
  if (value.type === "math_inline") return `$${value.attrs.value}$`;
  if (value.type === "math_display") return `$$${value.attrs.value}$$`;
  return (value.content || []).map(child => inlineOut(child, format)).join("");
}

function renderBlock(value, format) {
  const attrs = value.attrs || {};
  if (attrs.raw && attrs.original === fingerprint(value)) return attrs.raw;
  const children = value.content || [];
  let rendered;
  if (value.type === "raw_block") return attrs.value;
  if (value.type === "heading") rendered = format === "org"
    ? `${"*".repeat(attrs.level || 1)} ${children.map(x => inlineOut(x, format)).join("")}`
    : `${"#".repeat(attrs.level || 1)} ${children.map(x => inlineOut(x, format)).join("")}`;
  else if (value.type === "paragraph") rendered = children.map(x => inlineOut(x, format)).join("");
  else if (value.type === "figure") {
    const caption = children[0]?.content?.map(x => inlineOut(x, format)).join("") || "";
    rendered = `![${caption}](${attrs.src}${attrs.options || ""})${attrs.graphicsOptions || ""}`;
  } else if (value.type === "math_display") rendered = `$$\n${attrs.value}\n$$`;
  else if (value.type === "ordered_list" || value.type === "bullet_list") {
    rendered = children.map((item, index) => {
      const marker = value.type === "ordered_list" ? `${index + 1}.` : "-";
      return `${marker} ${(item.content || []).map(block => (block.content || []).map(x => inlineOut(x, format)).join("")).join("\n")}`;
    }).join("\n");
  } else rendered = children.map(child => renderBlock(child, format)).join("\n\n");
  return `${attrs.leading ?? attrs.raw?.match(/^\s*/)?.[0] ?? ""}${rendered}${attrs.trailing ?? attrs.raw?.match(/\s*$/)?.[0] ?? ""}`;
}

export function serializeMarkdown(doc, format = doc.attrs?.format || "markdown") {
  if (!["markdown", "quarto", "org"].includes(format)) throw new Error(`Unsupported format ${format}`);
  const attrs = doc.attrs || {};
  if (attrs.source != null && attrs.original === fingerprint(doc)) return attrs.source;
  const body = joinBlocks(renderBlock, doc.content || [], format, attrs.source?.includes("\r\n") ? "\r\n" : "\n");
  return `${attrs.prefix || ""}${body}${attrs.suffix || ""}`;
}
