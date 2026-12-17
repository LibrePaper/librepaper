import { textWrappers, sameTextWrapper } from "./wrappers.js";
import { markdownTextSourceOffsets } from "./native.js";

const typeOf = node => node.type.name ?? node.type;
const isText = node => typeOf(node) === "text";
export function inlineAtomSource(item, format) {
  const attrs = item.attrs || {};
  if (attrs.raw != null) return attrs.raw;
  const type = typeOf(item);
  if (type === "raw_inline") return attrs.value;
  if (type === "math_inline") return `$${attrs.value}$`;
  if (type === "citation") return format === "latex" ? `\\cite{${attrs.value}}` : `@${attrs.value}`;
  return null;
}

/** Sequential native ownership; visual offsets are relative to inline content. */
export function walkInline(content, source, start, end, format, sink, metadataOffsets = null) {
  const array = Array.isArray(content);
  const count = array ? content.length : content.childCount;
  let visual = 0, cursor = start, active = [];
  const hiddenToken = token => {
    if (!token || !source.startsWith(token, cursor)) return false;
    sink.hidden(visual, cursor, cursor + token.length);
    cursor += token.length;
    return true;
  };
  const transition = desired => {
    let common = 0;
    while (common < active.length && common < desired.length && sameTextWrapper(active[common], desired[common])) common++;
    for (let i = active.length - 1; i >= common; i--) {
      const wrapper = active[i];
      if (!hiddenToken(wrapper.close)) return false;
      sink.wrapper?.(wrapper.visualFrom, visual, wrapper.nativeFrom, cursor, wrapper.open, wrapper.close);
    }
    active = active.slice(0, common);
    for (let i = common; i < desired.length; i++) {
      const nativeFrom = cursor;
      if (!hiddenToken(desired[i].open)) return false;
      active.push({ ...desired[i], nativeFrom, visualFrom: visual });
    }
    return true;
  };
  for (let index = 0; index < count; index++) {
    const child = array ? content[index] : content.child(index);
    const text = isText(child);
    if (!text && !array && !child.isInline) return false;
    const beforeWrappers = cursor;
    const wrappers = textWrappers(child, format);
    if (!transition(wrappers)) return false;
    const size = text ? child.text.length : child.nodeSize ?? 1;
    if (text) {
      const direct = !metadataOffsets && source.startsWith(child.text, cursor) &&
        !((format === "markdown" || format === "quarto") && child.text.includes("\\"));
      const mapped = direct ? { end: cursor + size, offsets: null }
        : typeof metadataOffsets === "function" ? metadataOffsets(source, child.text, cursor)
        : metadataOffsets && metadataOffsets.length === size + 1 ? { end: cursor + metadataOffsets.at(-1), offsets: metadataOffsets }
        : format === "markdown" || format === "quarto"
          ? markdownTextSourceOffsets(source, child.text, cursor, wrappers.some(wrapper => wrapper.open === "~" || wrapper.open === "^"), true)
          : null;
      if (!mapped) return false;
      sink.text(child.text, visual, cursor, mapped.end, mapped.offsets, beforeWrappers);
      cursor = mapped.end;
    } else {
      const raw = inlineAtomSource(child, format);
      if (raw == null || !source.startsWith(raw, cursor)) return false;
      const atomStart = cursor;
      cursor += raw.length;
      const atomEnd = cursor;
      if (format === "typst" && typeOf(child) === "raw_inline" &&
          /^#[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(child.attrs?.value || "") && source[cursor] === ";") cursor++;
      else if (format === "typst" && typeOf(child) === "citation" && child.attrs?.raw?.startsWith("@") &&
          source[cursor] === "\\" && /[\p{L}\p{N}_]/u.test(source[cursor + 1] || "")) cursor++;
      sink.atom(visual, visual + size, atomStart, atomEnd, cursor);
    }
    visual += size;
  }
  if (!transition([]) || cursor !== end) return false;
  if (!count) sink.hidden(visual, cursor, cursor);
  return true;
}
