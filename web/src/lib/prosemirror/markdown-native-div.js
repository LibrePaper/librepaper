import { fingerprint, joinBlocks, nativeNewline } from "../prosemirror-shared/native.js";

// Pandoc native divs: a block-level HTML div whose body is Markdown when blank
// lines separate it from both tags. The opening tag, its attributes, the blank
// lines and the closing tag stay in the raw source; only the body blocks are
// editable. Without the blank lines, or with anything unrecognised, the div is
// not a container and keeps the existing raw handling.
const OPENING = /^[ \t]{0,3}<div((?:\s+[A-Za-z_:][-\w:.]*(?:\s*=\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'=<>`]+))?)*)\s*>[ \t]*$/i;
const CLOSING = /^[ \t]{0,3}<\/div[ \t]*>[ \t]*$/i;
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;
const OPEN_TAG = /<div(?=[\s>\/])[^<>]*>/gi;
const CLOSE_TAG = /<\/div\s*>/gi;

/** Split container boundary blank lines while retaining spaces on content lines. */
export function nativeDivBodyBounds(body) {
  const leading = /^(?:(?:[ \t]*)(?:\r\n|\n|\r))*/.exec(body)?.[0] || "";
  const trailing = /(?:(?:\r\n|\n|\r)[ \t]*)+$/.exec(body.slice(leading.length))?.[0] || "";
  return { leading, trailing, start: leading.length, end: body.length - trailing.length };
}

function lineAt(raw, start) {
  if (start >= raw.length) return null;
  const at = raw.indexOf("\n", start);
  const end = at < 0 ? raw.length : at + 1;
  return { start, end, text: raw.slice(start, end).replace(/\r?\n$/, "") };
}

// A `markdown` attribute enables Markdown parsing only with the value "1".
function markdownAttributeAllows(text) {
  const attr = /\smarkdown\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(text);
  return !attr || (attr[1] ?? attr[2] ?? attr[3]) === "1";
}

// Net `<div>` depth change on one line. Escaped tags and code spans are text.
function tagDelta(text) {
  const visible = text.replace(/\\[<>]/g, "  ").replace(/(`+)[\s\S]*?\1/g, " ");
  let delta = 0;
  for (const tag of visible.matchAll(OPEN_TAG)) if (!tag[0].endsWith("/>")) delta++;
  return delta - [...visible.matchAll(CLOSE_TAG)].length;
}

/**
 * True when `raw` is exactly one balanced div: it opens on its first non-blank
 * line, its depth returns to zero only on its last non-blank line, and that
 * line ends with the closing tag. Prose before or after the div makes it false.
 */
export function isSingleDivBlock(raw) {
  let cursor = 0, depth = 0, fence = null, started = false, closed = false, line;
  while ((line = lineAt(raw, cursor))) {
    cursor = line.end;
    const text = line.text;
    if (!text.trim()) continue;
    if (closed) return false;
    if (!started) {
      if (!/^[ \t]{0,3}<div\b/i.test(text)) return false;
      started = true;
    }
    if (fence) {
      const closing = FENCE_CLOSE.exec(text)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = null;
      continue;
    }
    const opening = FENCE.exec(text)?.[1];
    if (opening) { fence = opening; continue; }
    depth += tagDelta(text);
    if (depth < 0) return false;
    if (depth === 0) {
      if (!/<\/div\s*>[ \t]*$/i.test(text)) return false;
      closed = true;
    }
  }
  return closed;
}

// Locate the opening and matching closing line of a native div starting at
// `from`. Lines are read lazily: nothing past the closing tag and the one line
// after it is read. Nested `<div>` tags are counted by depth; escaped tags and
// code spans are text; code fences are skipped. Returns null unless the shape
// is opening, blank, content, blank, closing.
function nativeDivLines(raw, from = 0) {
  const lines = [];
  let cursor = from, first = -1, line;
  while ((line = lineAt(raw, cursor))) {
    lines.push(line);
    cursor = line.end;
    if (line.text.trim()) { first = lines.length - 1; break; }
  }
  if (first < 0 || !OPENING.test(lines[first].text) || !markdownAttributeAllows(lines[first].text)) return null;
  let depth = 1, fence = null, close = -1;
  while ((line = lineAt(raw, cursor))) {
    lines.push(line);
    cursor = line.end;
    const text = line.text;
    if (fence) {
      const closing = FENCE_CLOSE.exec(text)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = null;
      continue;
    }
    const opening = FENCE.exec(text)?.[1];
    if (opening) { fence = opening; continue; }
    depth += tagDelta(text);
    if (depth < 0) return null;
    if (depth === 0) {
      if (!CLOSING.test(text)) return null;
      close = lines.length - 1;
      break;
    }
  }
  if (close < first + 2) return null;
  if (lines[first + 1].text.trim() || lines[close - 1].text.trim()) return null;
  // An empty div is not claimed, so it keeps the splitting it had before.
  if (!lines.slice(first + 2, close - 1).some(item => item.text.trim())) return null;
  const next = lineAt(raw, lines[close].end);
  if (next) lines.push(next);
  return { lines, first, close };
}

/**
 * End offset of a native div starting at `offset` in `source`, or null when the
 * text there is not a complete native div. Text directly after the closing tag
 * (no blank line) also declines, so the div keeps its existing handling.
 */
export function nativeDivEnd(source, offset) {
  // Only an opening tag on this very line starts a div; blank lines never do.
  const head = lineAt(source, offset);
  if (!head || !OPENING.test(head.text)) return null;
  const info = nativeDivLines(source, offset);
  if (!info) return null;
  const next = info.lines[info.close + 1];
  if (next && next.text.trim()) return null;
  return info.lines[info.close].end;
}

/** Parse a raw native div into a container whose body is parsed by `parseBody`. */
export function parseNativeDiv(raw, format, parseBody) {
  const info = nativeDivLines(raw);
  if (!info) return null;
  const { lines, first, close } = info;
  if (raw.slice(lines[close].end).trim()) return null;
  const bodyStart = lines[first].end;
  const bodyEnd = lines[close].start;
  const body = raw.slice(bodyStart, bodyEnd);
  const bounds = nativeDivBodyBounds(body);
  const inner = body.slice(bounds.start, bounds.end);
  if (!inner.trim()) return null;
  const content = parseBody(inner);
  const value = {
    type: "container",
    attrs: {
      raw, format, environment: "native-div", title: "div",
      bodyStart, bodyEnd,
      leading: raw.match(/^\s*/)?.[0] || "",
      trailing: raw.match(/\s*$/)?.[0] || "",
    },
    content,
  };
  value.attrs.original = fingerprint(value);
  return value;
}

/** Rebuild a native div, keeping its tags, blank lines and closing tag byte-exact. */
export function serializeNativeDiv(value, renderBlock) {
  const raw = value.attrs?.raw;
  const format = value.attrs?.format;
  const parsed = raw && parseNativeDiv(raw, format, () => []);
  if (!parsed) return raw || "";
  if (value.attrs.original === fingerprint(value)) return raw;
  const { bodyStart, bodyEnd } = parsed.attrs;
  const body = raw.slice(bodyStart, bodyEnd);
  const { leading, trailing } = nativeDivBodyBounds(body);
  const rendered = value.content?.length
    ? joinBlocks((child, fmt) => renderBlock(child, fmt), value.content, format, nativeNewline(raw)).replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "")
    : "";
  return raw.slice(0, bodyStart) + leading + rendered + trailing + raw.slice(bodyEnd);
}
