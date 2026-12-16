import { fingerprint, joinBlocks, nativeNewline } from "./native.js";

const CALLOUT_TYPES = new Set(["note", "warning", "important", "tip", "caution", "danger", "success", "question", "quote", "example"]);
function lines(source) {
  const result = [];
  let start = 0;
  while (start < source.length) {
    const breakAt = source.indexOf("\n", start);
    const end = breakAt < 0 ? source.length : breakAt + 1;
    result.push({ start, end, text: source.slice(start, end).replace(/\r?\n$/, "") });
    start = end;
  }
  return result;
}

function openLine(line) {
  const match = /^([ \t]*)(:{3,})[ \t]*\{([^{}\r\n]*)\}[ \t]*$/.exec(line);
  if (!match) return null;
  const typeMatch = /(?:^|\s)\.callout-([a-z][a-z0-9-]*)(?=\s|$)/.exec(match[3]);
  if (!typeMatch || !CALLOUT_TYPES.has(typeMatch[1])) return null;
  return { indent: match[1], fence: match[2], attributes: match[3], type: typeMatch[1] };
}

function titleAttribute(rawLine, offset, attributes) {
  const pattern = /(?:^|\s)title\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;
  const match = pattern.exec(attributes);
  if (!match) return null;
  const token = match[1], quote = token[0], valueStart = offset + match.index + match[0].lastIndexOf(token) + 1;
  const valueEnd = valueStart + token.length - 2;
  const decode = value => value.replace(/\\([\\"'])/g, "$1");
  return { value: decode(token.slice(1, -1)), from: valueStart, to: valueEnd, attributeFrom: offset + match.index, attributeTo: valueEnd + 1, quote };
}

function headingTitle(raw, start, end) {
  const body = raw.slice(start, end);
  const bodyLines = lines(body);
  const first = bodyLines.find(row => row.text.trim());
  if (!first) return null;
  const match = /^([ \t]*)(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(first.text);
  if (!match) return null;
  const from = start + first.start + match[1].length + match[2].length + (first.text.slice(match[1].length + match[2].length).match(/^[ \t]*/)?.[0].length || 0);
  const value = match[3];
  return { value, from, to: from + value.length, lineStart: start + first.start, lineEnd: start + first.end, level: match[2].length };
}

/** Locate a standalone, non-nested Quarto callout while keeping the full wrapper source. */
export function parseQuartoCallout(raw) {
  if (typeof raw !== "string") return null;
  const rows = lines(raw);
  if (rows.length < 2) return null;
  const first = rows.findIndex(row => row.text.trim());
  if (first < 0 || first >= rows.length - 1) return null;
  const opening = openLine(rows[first].text);
  if (!opening) return null;
  const fences = [opening.fence.length];
  let last = -1;
  for (let i = first + 1; i < rows.length; i++) {
    const nested = /^[ \t]*(:{3,})[ \t]+\{/.exec(rows[i].text);
    const close = /^[ \t]*(:{3,})[ \t]*$/.exec(rows[i].text);
    if (nested) fences.push(nested[1].length);
    else if (close && close[1].length >= fences.at(-1)) {
      fences.pop();
      if (!fences.length) { last = i; break; }
    }
  }
  if (last < 0 || rows.slice(last + 1).some(row => row.text.trim())) return null;
  const openingOffset = rows[first].start + opening.indent.length;
  const attributesAt = rows[first].text.indexOf("{") + 1;
  const title = titleAttribute(rows[first].text, rows[first].start + attributesAt, opening.attributes);
  const bodyTitle = title ? null : headingTitle(raw, rows[first].end, rows[last].start);
  return {
    type: opening.type,
    fence: opening.fence,
    openStart: rows[first].start,
    openEnd: rows[first].end,
    closeStart: rows[last].start,
    closeEnd: rows[last].end,
    bodyStart: rows[first].end,
    bodyEnd: rows[last].start,
    title,
    bodyTitle,
    openingOffset,
  };
}

export function isQuartoCalloutOpening(line) {
  return Boolean(openLine(line));
}

export function calloutNode(raw, parseBody, parseInline) {
  const parts = parseQuartoCallout(raw);
  if (!parts) return null;
  const body = raw.slice(parts.bodyStart, parts.bodyEnd);
  const bodyLeading = body.match(/^\s*/)?.[0] || "";
  const bodyTrailing = body.match(/\s*$/)?.[0] || "";
  const inner = body.slice(bodyLeading.length, body.length - bodyTrailing.length || body.length);
  const parsedBody = inner ? parseBody(inner) : [];
  const content = [];
  if (parts.title) {
    content.push({ type: "heading", attrs: { level: 1, command: "quarto-callout-title", format: "quarto" }, content: parseInline(parts.title.value, "quarto") });
  } else if (parts.bodyTitle && parsedBody[0]?.type === "heading") {
    const [heading, ...remaining] = parsedBody;
    heading.attrs ||= {};
    heading.attrs.command = "quarto-callout-title";
    heading.attrs.original = fingerprint(heading);
    content.push(heading, ...remaining);
    parsedBody.length = 0;
  }
  if (parsedBody.length) content.push(...parsedBody);
  const value = {
    type: "container",
    attrs: {
      raw,
      format: "quarto",
      environment: `callout-${parts.type}`,
      label: `callout-${parts.type}`,
      title: "",
      leading: raw.match(/^\s*/)?.[0] || "",
      trailing: raw.match(/\s*$/)?.[0] || "",
    },
    content,
  };
  value.attrs.original = fingerprint(value);
  return value;
}

/** Re-render editable title/body while retaining the original opening options and fence spelling. */
export function serializeQuartoCallout(value, { renderInline, renderBlock }) {
  const raw = value.attrs?.raw;
  const parts = parseQuartoCallout(raw);
  if (!parts) return null;
  const children = value.content || [];
  const titleNode = children[0]?.type === "heading" && children[0].attrs?.command === "quarto-callout-title" ? children[0] : null;
  const bodyChildren = titleNode ? children.slice(1) : children;
  let result = raw;
  const title = titleNode?.content?.map(child => renderInline(child)).join("") || "";
  const quote = parts.title?.quote || '"';
  const escaped = title.replace(/\\/g, "\\\\").replace(new RegExp(quote, "g"), `\\${quote}`);
  if (parts.title && titleNode) {
    result = result.slice(0, parts.title.from) + escaped + result.slice(parts.title.to);
  } else if (parts.title && !titleNode) {
    const from = parts.title.attributeFrom;
    const to = parts.title.attributeTo;
    result = result.slice(0, from) + result.slice(to);
  }

  const bodyPrefixEnd = parts.bodyTitle?.lineStart ?? parts.bodyStart;
  const bodyPrefix = raw.slice(parts.bodyStart, bodyPrefixEnd);
  const bodyTitleLine = parts.bodyTitle ? raw.slice(parts.bodyTitle.lineStart, parts.bodyTitle.lineEnd) : "";
  let originalTailStart = parts.bodyTitle?.lineEnd ?? parts.bodyStart;
  const originalTail = raw.slice(originalTailStart, parts.bodyEnd);
  const bodyLeading = originalTail.match(/^\s*/)?.[0] || "";
  const bodyTrailing = originalTail.match(/\s*$/)?.[0] || "";
  const renderedBody = bodyChildren.length
    ? joinBlocks((child, format) => renderBlock(child, format), bodyChildren, "quarto", nativeNewline(raw)).replace(/^\s+|\s+$/g, "")
    : "";
  const body = bodyPrefix + (parts.bodyTitle && titleNode ? bodyTitleLine.replace(parts.bodyTitle.value, () => title) : "") + bodyLeading + renderedBody + bodyTrailing;

  // Title edits change only the title value. Body edits change only the fenced
  // body; opening options, delimiter lengths, and closing line remain byte exact.
  const currentParts = parseQuartoCallout(result);
  if (!currentParts) return null;
  return result.slice(0, currentParts.bodyStart) + body + result.slice(currentParts.bodyEnd);
}

export function calloutTitleSourceRange(raw) {
  const parts = parseQuartoCallout(raw);
  const range = parts?.title || parts?.bodyTitle;
  return range ? { from: range.from, to: range.to } : null;
}
