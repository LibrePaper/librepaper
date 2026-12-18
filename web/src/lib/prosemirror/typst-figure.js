import { balancedGroupEnd, coverTypstLinks } from "../prosemirror-shared/inline-scanner.js";
import { splitTypstArgs } from "./tables.js";

const trimRange = (source, from, to) => {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start])) start++;
  while (end > start && /\s/.test(source[end - 1])) end--;
  return { from: start, to: end };
};

function hasComment(source) {
  let quote = false, escaped = false;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === '"') { quote = !quote; continue; }
    if (!quote && (source.startsWith("//", at) || source.startsWith("/*", at))) return true;
  }
  return false;
}

// The stack remains opaque: only its caption participates in prose editing.
function literalRectangleStack(text) {
  const head = /^stack\s*\(/.exec(text);
  if (!head) return false;
  const open = head[0].length - 1;
  const end = balancedGroupEnd(text, open, "(", ")");
  if (end !== text.length) return false;
  const args = splitTypstArgs(text, open + 1, end - 1);
  return Boolean(args?.length) && args.every(arg =>
    /^rect\(\s*(?:width|height)\s*:\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em|%)(?:\s*,\s*(?:width|height)\s*:\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em|%))?\s*\)$/.test(text.slice(arg.from, arg.to).trim()));
}

/** Whether the text is exactly one closed figure call with an optional label. */
export function isCompleteTypstFigure(source) {
  const head = /^#figure\s*\(/.exec(source);
  const close = head && balancedGroupEnd(source, head[0].length - 1, "(", ")");
  return close != null && /^[ \t]*(?:<[^<>\s]+>)?$/.test(source.slice(close));
}

/** Project a bounded image, raw-code or simple placed shape figure with editable caption prose. */
export function parseTypstCaptionFigure(source, parseInline) {
  const head = /^\s*#figure\s*\(/.exec(source);
  if (!head) return null;
  const open = head[0].lastIndexOf("(");
  const close = balancedGroupEnd(source, open, "(", ")");
  if (close == null || !/^\s*(?:<([^<>\s]+)>)?\s*$/.test(source.slice(close))) return null;
  const args = splitTypstArgs(source, open + 1, close - 1);
  if (!args?.length || hasComment(coverTypstLinks(source.slice(open + 1, close - 1)))) return null;

  let caption = null, body = null, kind = false, supplement = false, placement = false, scope = false;
  for (const arg of args) {
    const part = trimRange(source, arg.from, arg.to);
    const text = source.slice(part.from, part.to);
    const captionArg = /^caption\s*:\s*\[/.exec(text);
    if (captionArg) {
      if (caption !== null) return null;
      const captionOpen = part.from + captionArg[0].lastIndexOf("[");
      const end = balancedGroupEnd(source, captionOpen, "[", "]");
      if (end !== part.to || /\n[ \t\r]*\n/.test(source.slice(captionOpen + 1, end - 1))) return null;
      caption = source.slice(captionOpen + 1, end - 1);
      continue;
    }
    if (/^placement\s*:\s*(?:none|auto|top|bottom)$/.test(text)) {
      if (placement) return null;
      placement = true;
      continue;
    }
    if (/^scope\s*:\s*"parent"$/.test(text)) {
      if (scope) return null;
      scope = true;
      continue;
    }
    if (/^kind\s*:\s*"[A-Za-z][A-Za-z0-9_-]*"$/.test(text)) {
      if (kind) return null;
      kind = true;
      continue;
    }
    const supplementArg = /^supplement\s*:\s*\[([A-Za-z][A-Za-z0-9 .-]*)\]$/.exec(text);
    if (supplementArg) {
      if (supplement) return null;
      supplement = true;
      continue;
    }
    if (!body && /^rect\[[^\[\]\r\n]+\]$/.test(text)) {
      body = text;
      continue;
    }
    if (!body && literalRectangleStack(text)) {
      body = text;
      continue;
    }
    if (body || !/^(?:raw|rect|image|circle)\s*\(/.test(text)) return null;
    const bodyOpen = part.from + text.indexOf("(");
    const bodyEnd = balancedGroupEnd(source, bodyOpen, "(", ")");
    if (bodyEnd !== part.to) return null;
    if (text.startsWith("rect") && !/^rect\(\s*width\s*:\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em|%)(?:\s*,\s*height\s*:\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em|%))?\s*\)$/.test(text)) return null;
    if (text.startsWith("image") && !/^image\(\s*"[^"\r\n]+"(?:\s*,\s*width\s*:\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em|%)?)?\s*\)$/.test(text)) return null;
    if (text.startsWith("circle") && !/^circle\(\s*radius\s*:\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em)\s*\)$/.test(text)) return null;
    body = text;
  }
  if (caption === null || !body) return null;
  const label = /^\s*<([^<>\s]+)>\s*$/.exec(source.slice(close))?.[1] || "";
  const imageSource = /image\(\s*"([^"\r\n]+)"/.exec(source)?.[1] || "";
  return {
    type: "figure",
    attrs: { src: imageSource, raw: source, format: "typst", label },
    content: [{ type: "paragraph", content: parseInline(caption) ?? [] }],
  };
}
