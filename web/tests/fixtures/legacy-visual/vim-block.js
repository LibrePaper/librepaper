import { parseDocument } from "../../../src/lib/prosemirror-v2/parse.js";
import { spelling } from "../../../src/lib/prosemirror-v2/field-spelling.js";
import { continuesLine } from "../../../src/lib/prosemirror-v2/softbreak.js";
import { projectComments } from "../../../src/lib/prosemirror-shared/comments.js";

const endOf = (source, block) => block.to - (/\r?\n$/.exec(source.slice(block.from, block.to))?.[0].length || 0);
const ordinary = block => block?.kind === "prose" && !block.caption && !block.role && !block.marker &&
  block.inline?.length && block.inline.every(item => spelling(item) === "native" && !item.extents?.some(extent => !extent.mark));
const rootOf = snapshot => snapshot.blocks.find(block => block.documentBody)?.children ?? snapshot.blocks;

function paragraph(snapshot, root, index) {
  if (!ordinary(root[index])) return null;
  let first = index, last = index;
  while (first && ordinary(root[first - 1]) && continuesLine(snapshot, root[first - 1], root[first])) first--;
  while (ordinary(root[last + 1]) && continuesLine(snapshot, root[last], root[last + 1])) last++;
  // Adjacent prose separated by an explicit hard break is not a safe linewise unit.
  if (ordinary(root[first - 1]) && root[first - 1].to === root[first].from ||
      ordinary(root[last + 1]) && root[last].to === root[last + 1].from) return null;
  const from = root[first].from, to = endOf(snapshot.source, root[last]);
  const native = snapshot.source.slice(from, to);
  return /^\s/.test(native) || projectComments(native, snapshot.format).spans.length ? null : { first, last, from, to, native };
}

/** Native linewise operations on complete, ordinary source paragraphs. */
export function planVimBlock(snapshot, fieldId, action, register) {
  if (!snapshot || typeof fieldId !== "string" || !snapshot.fields.some(field => field.id === fieldId) || !["dd", "p"].includes(action)) return null;
  const { source, format } = snapshot, root = rootOf(snapshot);
  const index = root.findIndex(block => block.inline?.some(item => item.id === fieldId)), unit = paragraph(snapshot, root, index);
  if (!unit) return null;
  const previous = root[unit.first - 1], next = root[unit.last + 1];
  if (previous && !ordinary(previous) || next && !ordinary(next) ||
      action === "dd" && [previous, next].some(item => item && item.from === item.to)) return null;
  const end = unit.to, native = unit.native, newline = source.includes("\r\n") ? "\r\n" : "\n";
  if (!native && !(action === "p" && source === "")) return null;
  let from = unit.from, to = end, insert = "", caret = from;
  if (action === "p") {
    if (typeof register !== "string" || !register || /[\r\n]$/.test(register)) return null;
    from = to = end;
    insert = source === "" ? register : newline.repeat(2) + register;
    caret = source === "" ? 0 : end + newline.length * 2;
  } else if (next && next.from !== next.to) {
    if (!/^\r?\n[ \t]*\r?\n$/.test(source.slice(end, next.from))) return null;
    to = next.from;
  } else if (previous) {
    const previousEnd = endOf(source, previous);
    if (!/^\r?\n[ \t]*\r?\n$/.test(source.slice(previousEnd, unit.from))) return null;
    from = caret = previousEnd;
  } else if (root === snapshot.blocks) {
    if (source.slice(0, from).trim() || source.slice(end).trim()) return null;
    from = caret = 0; to = source.length;
  }
  const result = source.slice(0, from) + insert + source.slice(to);
  if (action === "p") {
    const fresh = parseDocument(result, format), siblings = rootOf(fresh);
    const pasted = paragraph(fresh, siblings, siblings.findIndex(item => item.from === caret));
    if (!pasted || pasted.from !== caret || pasted.native !== register) return null;
  }
  return { source: result, changes: [{ from, to, expected: source.slice(from, to), insert }], caret,
    register: action === "dd" ? native : register };
}
