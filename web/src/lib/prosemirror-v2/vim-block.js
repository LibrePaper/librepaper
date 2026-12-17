import { parseDocument } from "./parse.js";
import { spelling } from "./field-spelling.js";
import { continuesLine } from "./softbreak.js";
import { projectComments } from "../prosemirror/comments.js";

const endOf = (source, block) => block.to - (/\r?\n$/.exec(source.slice(block.from, block.to))?.[0].length || 0);
const ordinary = block => block?.kind === "prose" && !block.caption && !block.role && !block.marker &&
  block.inline?.length && block.inline.every(item => spelling(item) === "native" && !item.extents?.some(extent => !extent.mark));
const rootOf = snapshot => snapshot.blocks.find(block => block.documentBody)?.children ?? snapshot.blocks;

/** Native linewise operations on complete, ordinary source paragraphs. */
export function planVimBlock(snapshot, fieldId, action, register) {
  if (!snapshot || typeof fieldId !== "string" || !snapshot.fields.some(field => field.id === fieldId) || !["dd", "p"].includes(action)) return null;
  const { source, format } = snapshot, root = rootOf(snapshot);
  const index = root.findIndex(block => block.inline?.some(item => item.id === fieldId)), block = root[index];
  if (!ordinary(block)) return null;
  const previous = root[index - 1], next = root[index + 1];
  if (previous && !ordinary(previous) || next && !ordinary(next) ||
      action === "dd" && [previous, next].some(item => item && item.from === item.to)) return null;
  if (continuesLine(snapshot, previous, block) || next && continuesLine(snapshot, block, next)) return null;
  const end = endOf(source, block), native = source.slice(block.from, end), newline = source.includes("\r\n") ? "\r\n" : "\n";
  if (!native && !(action === "p" && source === "") || /^\s/.test(native) || /[\r\n]/.test(native) || projectComments(native, format).spans.length) return null;
  let from = block.from, to = end, insert = "", caret = from;
  if (action === "p") {
    if (typeof register !== "string" || !register || /^\s/.test(register) || /[\r\n]/.test(register) || projectComments(register, format).spans.length) return null;
    const parsed = parseDocument(register, format);
    if (parsed.blocks.length !== 1 || !ordinary(parsed.blocks[0])) return null;
    from = to = end;
    insert = source === "" ? register : newline.repeat(2) + register;
    caret = source === "" ? 0 : end + newline.length * 2;
  } else if (next && next.from !== next.to) {
    if (!/^\r?\n[ \t]*\r?\n$/.test(source.slice(end, next.from))) return null;
    to = next.from;
  } else if (previous) {
    const previousEnd = endOf(source, previous);
    if (!/^\r?\n[ \t]*\r?\n$/.test(source.slice(previousEnd, block.from))) return null;
    from = caret = previousEnd;
  } else if (root === snapshot.blocks) {
    if (source.slice(0, from).trim() || source.slice(end).trim()) return null;
    from = caret = 0; to = source.length;
  }
  const result = source.slice(0, from) + insert + source.slice(to);
  if (action === "p") {
    const fresh = parseDocument(result, format), pasted = rootOf(fresh).find(item => item.from === caret);
    if (!ordinary(pasted) || result.slice(pasted.from, endOf(result, pasted)) !== register) return null;
  }
  return { source: result, changes: [{ from, to, expected: source.slice(from, to), insert }], caret,
    register: action === "dd" ? native : register };
}
