import { parseDocument } from "./parse.js";
import { nativeField } from "./field-spelling.js";
import { planEdit } from "./model.js";
import { paragraphStartEscape } from "../../prosemirror-shared/native.js";

/** Insert a native display block only within one proven ordinary paragraph. */
export function planDisplayMath(snapshot, selection) {
  if (!snapshot || typeof snapshot.source !== "string" || !Array.isArray(snapshot.blocks) || !selection || !Number.isInteger(selection.anchor) || !Number.isInteger(selection.head)) return null;
  return plainDisplay(snapshot, selection) ?? mixedDisplay(snapshot, selection);
}

function plainDisplay(snapshot, selection) {
  const from = Math.min(selection.anchor, selection.head), to = Math.max(selection.anchor, selection.head);
  const find = blocks => {
    for (const block of blocks) {
      if (from < block.from || to > block.to) continue;
      if (block.kind === "container" && block.children) { const found = find(block.children); if (found) return found; }
      if (block.kind === "prose" && !block.caption && block.inline?.length === 1) return block;
    }
    return null;
  };
  const block = snapshot?.blocks && find(snapshot.blocks), field = block?.inline[0], source = snapshot?.source, format = snapshot?.format;
  if (!field?.id || field.kind !== "prose" || field.value != null || field.extents?.length || !nativeField(field) || from < field.from || to > field.to ||
      source.slice(block.from, field.from).trim() || source.slice(field.to, block.to).trim()) return null;
  const proof = planEdit(snapshot, { kind: "replace", id: field.id, from: from - field.from, to: to - field.from, text: "" });
  if (!proof || proof.changes.length !== 1 || proof.changes[0].from !== from || proof.changes[0].to !== to || proof.changes[0].insert) return null;
  if (paragraphStartEscape(source.slice(to, field.to), 0, format).insert) return null;
  const nl = source.includes("\r\n") ? "\r\n" : "\n";
  const equation = format === "latex" ? `\\begin{equation}${nl}x${nl}\\end{equation}` : `${format === "typst" ? "$" : "$$"}${nl}x${nl}${format === "typst" ? "$" : "$$"}`;
  const before = from > field.from ? nl.repeat(2) : "", after = to < field.to ? nl.repeat(2) : "";
  const insert = before + equation + after, start = from + before.length;
  return { source: source.slice(0, from) + insert + source.slice(to), changes: [{ from, to, expected: source.slice(from, to), insert }],
    caret: start + equation.length, object: { from: start, to: start + equation.length }, placeholder: equation.indexOf(nl + "x" + nl) + nl.length };
}

function bodyBlocks(snapshot) {
  return snapshot.blocks.flatMap(block => block.documentBody ? block.children : [block]);
}

// The native planner ordinarily requires a single-field paragraph. At a
// plain caret we can isolate that field, then verify the complete reparse.
function mixedDisplay(snapshot, range) {
  if (!range || range.anchor !== range.head) return null;
  const at = range.anchor;
  const block = bodyBlocks(snapshot).find(b => b.kind === "prose" && !b.caption &&
    b.from <= at && at <= b.to && b.inline.length > 1);
  if (!block || block.inline.some(f => !f.id || f.value != null)) return null;
  const field = block.inline.find(f => f.from <= at && at <= f.to);
  if (!field || field.marks.length || field.extents.length ||
      (at === field.from && field !== block.inline[0]) ||
      (at === field.to && field !== block.inline.at(-1))) return null;
  const isolated = { ...block, from: field.from, to: field.to, inline: [field] };
  const plan = plainDisplay({ ...snapshot, blocks: [isolated] }, range);
  if (!plan) return null;
  const next = parseDocument(plan.source, snapshot.format);
  const { from, to } = plan.object;
  if (!bodyBlocks(next).some(b => b.kind === "opaque" && b.from === from && b.to >= to &&
      !plan.source.slice(to, b.to).trim())) return null;
  const delta = plan.source.length - snapshot.source.length;
  for (const sibling of block.inline) {
    if (sibling === field) continue;
    const shift = sibling.from >= at ? delta : 0;
    if (!next.fields.some(f => f.kind === "prose" && f.from === sibling.from + shift &&
        f.to === sibling.to + shift && f.marks.join() === sibling.marks.join())) return null;
  }
  return plan;
}
