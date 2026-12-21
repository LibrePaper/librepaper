import { supportsFormat } from "../prosemirror-shared/formats.js";
import { parseDocument } from "./parse.js";
import { styleExtents } from "../prosemirror-shared/styles.js";
import { nativeField } from "./field-spelling.js";
import { latexHeadingPrefix, latexHeadingStart, maxLatexHeadingLevel } from "./latex.js";
import { projectComments } from "../prosemirror-shared/comments.js";

export const maxHeadingLevel = format => format === "latex" ? maxLatexHeadingLevel : 6;
const headingMarker = format => format === "typst" ? "=" : format === "org" ? "*" : "#";
function ownerAt(blocks, selection) {
  for (let index = 0; index < (blocks || []).length; index++) {
    const block = blocks[index], next = blocks[index + 1];
    const contains = offset => offset >= block.from && (offset < block.to || offset === block.to && next?.from !== offset);
    if (!contains(selection.anchor) || !contains(selection.head)) continue;
    if (block.role === "figure" || block.caption) return null;
    const nested = block.children && ownerAt(block.children, selection);
    if (nested) return nested;
    if (block.kind === "prose" || block.kind === "heading") return block;
  }
  return null;
}
export function headingState(snapshot, selection) {
  const block = selection && ownerAt(snapshot?.blocks, selection);
  return { level: block?.kind === "heading" ? block.level : 0, maxHeading: maxHeadingLevel(snapshot?.format) };
}
/** Change only the native heading envelope; the inline body keeps every byte. */
export function planHeading(snapshot, selection, level) {
  if (!snapshot || typeof snapshot.source !== "string" || !selection || !Number.isInteger(selection.anchor) || !Number.isInteger(selection.head) ||
      !Number.isInteger(level) || level < 0 || level > maxHeadingLevel(snapshot.format)) return null;
  const { source, format } = snapshot, block = ownerAt(snapshot.blocks, selection);
  if (!block || !block.inline?.length || block.inline.some(field => !nativeField(field)) || block.caption || !supportsFormat(format)) return null;
  // Single-line Typst style calls share their paragraph's prose block.
  // A selection confined to a call still belongs to its content.
  if (format === "typst" && block.inline.some(field => styleExtents(field).some(extent =>
      source[extent.from] === "#" && extent.bodyFrom <= Math.min(selection.anchor, selection.head) &&
      Math.max(selection.anchor, selection.head) <= extent.bodyTo))) return null;
  const raw = source.slice(block.from, block.to), lead = /^[ \t]*/.exec(raw)[0].length;
  if (format === "org" && (lead || /[\r\n]/.test(raw.trimEnd()))) return null;
  let end = raw.length - /[ \t\r\n]*$/.exec(raw)[0].length;
  let bodyFrom = lead, bodyTo = end, prefix = "", close = "";
  if (block.kind === "heading") {
    if (format === "latex") {
      const heading = latexHeadingStart(raw.slice(lead));
      const call = block.extents?.[0];
      if (call) end = call.bodyTo + 1 - block.from;
      if (!heading || raw[end - 1] !== "}" || call && call.bodyFrom !== block.from + lead + heading.length) return null;
      bodyFrom += heading.length; bodyTo = end - 1;
      if (level) prefix = latexHeadingPrefix(level, heading.star), close = "}";
    } else {
      const heading = /^(=+|#+|\*+)([ \t]+)/.exec(raw.slice(lead));
      if (!heading) return null;
      bodyFrom += heading[0].length;
      if (level) prefix = headingMarker(format).repeat(level) + heading[2];
    }
  } else if (level) {
    prefix = format === "latex" ? latexHeadingPrefix(level)
      : headingMarker(format).repeat(level) + " ";
    close = format === "latex" ? "}" : "";
  }
  const bodyStart = block.from + bodyFrom, bodyEnd = block.from + bodyTo;
  if (selection.anchor < bodyStart || selection.anchor > bodyEnd || selection.head < bodyStart || selection.head > bodyEnd) return null;
  if (format === "latex" && level && block.kind === "prose" &&
      projectComments(raw, format).spans.some(span => span.from <= bodyTo && span.to >= bodyTo)) return null;
  const prefixFrom = block.from + lead, prefixTo = block.from + bodyFrom, bodyFinish = block.from + bodyTo;
  const changes = [];
  const add = (from, to, insert) => { if (source.slice(from, to) !== insert) changes.push({ from, to, expected: source.slice(from, to), insert }); };
  add(prefixFrom, prefixTo, prefix);
  if (format === "latex") add(bodyFinish, block.from + end, close);
  if (!changes.length) return null;
  if (changes.length === 2 && changes[0].from === changes[0].to && changes[1].from === changes[0].from) {
    changes[0].insert += changes.pop().insert;
  }
  let next = source;
  for (const change of [...changes].reverse()) next = next.slice(0, change.from) + change.insert + next.slice(change.to);
  const caret = { anchor: prefixFrom + prefix.length + selection.anchor - bodyStart, head: prefixFrom + prefix.length + selection.head - bodyStart };
  const nextBlock = ownerAt(parseDocument(next, format).blocks, caret);
  if (!nextBlock || nextBlock.kind !== (level ? "heading" : "prose") || level && nextBlock.level !== level) return null;
  if (nextBlock.from + /^[ \t]*/.exec(next.slice(nextBlock.from, nextBlock.to))[0].length !== prefixFrom) return null;
  if (format === "org") {
    const inline = (block, start) => block.inline?.map(field => [field.from - start, field.to - start, field.marks, field.value]);
    if (JSON.stringify(inline(block, bodyStart)) !== JSON.stringify(inline(nextBlock, prefixFrom + prefix.length))) return null;
  }
  return { changes, source: next, caret };
}
