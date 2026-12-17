import { nativeField } from "./field-spelling.js";
import { nativeCitation } from "../prosemirror/citations.js";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function literalOwner(blocks, field) {
  return blocks.some(block => {
    if (block.kind === "metadata" || block.role === "template" || block.role === "metadata") return false;
    if (block.inline?.includes(field)) return ["prose", "heading", "item", "cell"].includes(block.kind);
    return block.children ? literalOwner(block.children, field) : false;
  });
}
/** Insert native citation syntax only at a proven literal-field boundary. */
export function planCitation(snapshot, selection, key, baseSource = snapshot?.source) {
  if (!snapshot || snapshot.source !== baseSource || !selection || !Number.isInteger(selection.anchor) || selection.anchor !== selection.head) return null;
  const { source, format } = snapshot, at = selection.anchor, insert = nativeCitation(format, key);
  if (!insert) return null;
  const field = snapshot.fields.find(field => field.from <= at && field.to >= at);
  if (!field || field.source !== source || !["prose", "heading", "item", "cell"].includes(field.kind) ||
      !nativeField(field) || !literalOwner(snapshot.blocks, field) || source.slice(field.from, field.to) !== field.text) return null;
  const local = at - field.from;
  if (field.value != null && local !== 0 && local !== field.text.length ||
      local > 0 && local < field.text.length && graphemes.segment(field.text).containing(local)?.index !== local) return null;
  return { changes: [{ from: at, to: at, expected: "", insert }],
    source: source.slice(0, at) + insert + source.slice(at), caret: at + insert.length };
}
