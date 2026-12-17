import { planEdit } from "./model.js";
import { linkExtent } from "./links.js";
import { styleExtents } from "./styles.js";
import { paragraphStartEscape } from "../prosemirror/native.js";

/** Insert a native display block only within one proven ordinary paragraph. */
export function planDisplayMath(snapshot, selection) {
  if (!snapshot || typeof snapshot.source !== "string" || !Array.isArray(snapshot.blocks) || !selection || !Number.isInteger(selection.anchor) || !Number.isInteger(selection.head)) return null;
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
  if (!field?.id || field.kind !== "prose" || field.value != null || field.marks?.length || styleExtents(field).length ||
      field.yaml || field.codec || field.caption || field.fixed || linkExtent(field) || from < field.from || to > field.to ||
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
