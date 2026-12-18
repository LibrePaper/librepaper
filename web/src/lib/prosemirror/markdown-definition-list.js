import { fingerprint } from "../prosemirror-shared/native.js";

const lineRows = source => {
  const rows = [];
  let start = 0;
  while (start < source.length) {
    const at = source.indexOf("\n", start);
    const end = at < 0 ? source.length : at + 1;
    rows.push({ start, end, text: source.slice(start, end).replace(/\r?\n$/, "") });
    start = end;
  }
  return rows;
};

const blank = line => !line?.text.trim();
const marker = line => /^([ \t]*)(:|~)[ \t]+(.*)$/.exec(line?.text || "");
const termLine = line => Boolean(line?.text.trim()) && !/^[ \t]/.test(line.text) && !marker(line);

/** Parse bounded Pandoc description lists into editable paragraphs with mapped native text runs. */
export function parseMarkdownDefinitionList(raw, format, parseInline) {
  if (format !== "markdown" && format !== "quarto") return null;
  const lines = lineRows(raw);
  let index = lines.findIndex(line => !blank(line));
  if (index < 0) return null;
  const content = [];
  const sourceRanges = [];
  let lastUsed = index;
  while (index < lines.length) {
    while (index < lines.length && blank(lines[index])) index++;
    const term = lines[index];
    if (!termLine(term)) break;
    const termStart = term.start;
    const termEnd = term.start + term.text.length;
    content.push({ type: "paragraph", attrs: { raw: term.text, format, listKind: "description-term" }, content: parseInline(term.text, format) });
    sourceRanges.push([termStart, termEnd]);
    index++;
    while (index < lines.length && blank(lines[index])) index++;
    let foundDefinition = false;
    while (index < lines.length && marker(lines[index])) {
      foundDefinition = true;
      const opening = lines[index];
      const match = marker(opening);
      const firstText = match[3];
      const prefixLength = match[0].length - firstText.length;
      if (firstText.length) {
        const from = opening.start + prefixLength;
        const to = from + firstText.length;
        content.push({ type: "paragraph", attrs: { raw: firstText, format, listKind: "description-definition" }, content: parseInline(firstText, format) });
        sourceRanges.push([from, to]);
      }
      index++;
      while (index < lines.length) {
        const line = lines[index];
        if (blank(line)) { index++; continue; }
        if (marker(line) || termLine(line)) break;
        const indentation = /^( {4,}|\t)/.exec(line.text);
        if (!indentation) break;
        const indent = indentation[1].startsWith("\t") ? 1 : 4;
        const text = line.text.slice(indent);
        const listItem = /^([-+*][ \t]+)(.*)$/.exec(text);
        const visible = listItem ? listItem[2] : text;
        const from = line.start + indent + (listItem?.[1].length || 0);
        const to = from + visible.length;
        content.push({ type: "paragraph", attrs: {
          raw: visible, format,
          ...(listItem ? { listKind: "description-list-item", listMarker: listItem[1] } : { listKind: "description-definition" }),
        }, content: parseInline(visible, format) });
        sourceRanges.push([from, to]);
        index++;
      }
      lastUsed = Math.max(lastUsed, index - 1);
      while (index < lines.length && blank(lines[index])) index++;
      if (!marker(lines[index])) break;
    }
    if (!foundDefinition) return null;
    lastUsed = Math.max(lastUsed, index - 1);
    if (!termLine(lines[index])) break;
  }
  if (!content.length || lines.slice(lastUsed + 1).some(line => !blank(line))) return null;
  const value = {
    type: "container",
    attrs: { format, environment: "markdown-description-list", sourceRanges },
    content,
  };
  value.attrs.original = fingerprint(value);
  return value;
}

export function serializeMarkdownDefinitionList(value, format, renderParagraph) {
  const attrs = value.attrs || {};
  const raw = attrs.raw;
  if (typeof raw !== "string" || attrs.format !== format || attrs.environment !== "markdown-description-list") return raw || "";
  if (attrs.original === fingerprint(value)) return raw;
  const paragraphs = value.content || [];
  // Text editing is supported; structural changes stay with the original native block.
  if (!Array.isArray(attrs.sourceRanges) || paragraphs.length !== attrs.sourceRanges.length || paragraphs.some(child => child.type !== "paragraph")) return raw;
  const replacements = paragraphs.map((child, index) => ({
    from: attrs.sourceRanges[index]?.[0],
    to: attrs.sourceRanges[index]?.[1],
    value: renderParagraph(child),
  }));
  if (replacements.some(range => !Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to < range.from || range.to > raw.length)) return raw;
  replacements.sort((a, b) => b.from - a.from);
  let output = raw, previous = raw.length;
  for (const range of replacements) {
    if (range.to > previous) return raw;
    output = output.slice(0, range.from) + range.value + output.slice(range.to);
    previous = range.from;
  }
  return output;
}
