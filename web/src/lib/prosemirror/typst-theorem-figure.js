import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { coverTypstBareUrls } from "./typst-inline-objects.js";
import { splitTypstArgs } from "./tables.js";

const trimRange = (source, from, to) => {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start])) start++;
  while (end > start && /\s/.test(source[end - 1])) end--;
  return { from: start, to: end };
};

/** Project the bounded theorem-kind figure's supplement and prose body. */
export function parseTypstTheoremFigure(source, parseBlocks) {
  const head = /^\s*#figure\s*\(/.exec(source);
  if (!head) return null;
  const open = head[0].lastIndexOf("(");
  const close = balancedGroupEnd(source, open, "(", ")");
  if (close == null || !/^\s*(?:<([^<>\s]+)>)?\s*$/.test(source.slice(close))) return null;
  const args = splitTypstArgs(source, open + 1, close - 1);
  if (!args?.length || /\/\/|\/\*/.test(coverTypstBareUrls(source).slice(open + 1, close - 1))) return null;

  let supplement = null, content = null, kind = false, numbering = false;
  for (const arg of args) {
    const part = trimRange(source, arg.from, arg.to);
    const value = source.slice(part.from, part.to);
    if (/^kind\s*:\s*"theorem"$/.test(value)) { if (kind) return null; kind = true; continue; }
    if (/^numbering\s*:\s*"(?:[^"\\]|\\.)*"$/.test(value)) { if (numbering) return null; numbering = true; continue; }
    const title = /^supplement\s*:\s*\[/.exec(value);
    if (title) {
      if (supplement) return null;
      const titleOpen = part.from + title[0].lastIndexOf("[");
      const titleEnd = balancedGroupEnd(source, titleOpen, "[", "]");
      if (titleEnd !== part.to || /[\[\]\r\n]/.test(source.slice(titleOpen + 1, titleEnd - 1))) return null;
      supplement = { from: titleOpen + 1, to: titleEnd - 1, value: source.slice(titleOpen + 1, titleEnd - 1) };
      continue;
    }
    if (value.startsWith("[")) {
      if (content) return null;
      const bodyEnd = balancedGroupEnd(source, part.from, "[", "]");
      if (bodyEnd !== part.to) return null;
      content = { from: part.from + 1, to: bodyEnd - 1 };
      continue;
    }
    return null;
  }
  if (!kind || !numbering || !supplement || !content || !supplement.value.trim() || !source.slice(content.from, content.to).trim()) return null;

  const blocks = parseBlocks(source.slice(content.from, content.to));
  return {
    type: "container",
    attrs: {
      environment: "theorem-figure",
      title: supplement.value,
      titleMode: "typst-figure-supplement",
      titleFrom: supplement.from,
      titleTo: supplement.to,
      label: /^\s*<([^<>\s]+)>\s*$/.exec(source.slice(close))?.[1] || "",
      raw: source,
      format: "typst",
      bodyStart: content.from,
      bodyEnd: content.to,
    },
    content: blocks.length ? blocks : [{ type: "paragraph", content: [] }],
  };
}
