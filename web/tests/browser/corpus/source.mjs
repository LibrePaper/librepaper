import { parseDocument } from "../../../src/lib/prosemirror-v2/parse.js";
import { projection } from "../../../src/lib/prosemirror-v2/projection.js";
import { planEdit } from "../../../src/lib/prosemirror-v2/model.js";

/** Inspect Visual editability for a LaTeX or Typst document. */
export function inspectSource(source, format) {
  if (!["latex", "typst"].includes(format)) throw new TypeError(`Unsupported format: ${format}`);
  const started = performance.now();
  const snapshot = parseDocument(source, format);
  const parseMs = performance.now() - started;
  const { doc, nativeFields } = projection(snapshot);
  doc.check();
  const fieldKinds = {};
  for (const field of snapshot.fields) fieldKinds[field.kind] = (fieldKinds[field.kind] ?? 0) + 1;
  const fields = snapshot.fields.length;
  const blockKinds = {};
  const countBlocks = blocks => { for (const block of blocks) { blockKinds[block.kind] = (blockKinds[block.kind] ?? 0) + 1; if (block.children) countBlocks(block.children); } };
  countBlocks(snapshot.blocks);
  const covered = [...nativeFields].sort((a, b) => a.field.from - b.field.from);
  let editableChars = 0, cursor = 0;
  for (const { field } of covered) {
    const from = Math.max(cursor, field.from), to = Math.max(from, field.to);
    editableChars += to - from;
    cursor = to;
  }
  const opaqueBlocks = blockKinds.opaque ?? 0;
  let edits = 0, exact = 0, refused = 0, inexact = 0, restored = 0;
  const issues = [];
  const categories = ["prose", "item", "heading", "other"], chosen = [];
  for (const category of categories) {
    const field = snapshot.fields.find(item => (category === "other" ? !["prose", "item", "heading"].includes(item.kind) : item.kind === category)
      && item.value == null && /\p{L}{3}/u.test(item.text));
    if (field) chosen.push(field);
  }
  for (const field of chosen.slice(0, 4)) {
    const match = /\p{L}{3}/u.exec(field.text);
    const [first, second] = [...match[0]];
    const from = match.index + first.length, to = from + second.length;
    const candidates = [[from, from, "x"], [from, to, ""]];
    for (const [from, to, text] of candidates) {
      edits++;
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from, to, text });
      if (!plan) { refused++; continue; }
      const expected = source.slice(0, field.from + from) + text + source.slice(field.from + to);
      if (plan.source !== expected) {
        inexact++;
        issues.push({ field: field.id, from, to, mismatch: firstMismatch(plan.source, expected) });
        continue;
      }
      exact++;
      const changed = parseDocument(plan.source, format);
      const location = field.from + from;
      const afterField = changed.fields.find(item => item.from <= location && item.to >= location && item.kind === field.kind);
      if (afterField) {
        const inverse = planEdit(changed, { kind: "replace", id: afterField.id, from: location - afterField.from, to: location - afterField.from + text.length, text: field.text.slice(from, to) });
        if (inverse?.source === source) restored++;
      }
    }
  }
  return { parseMs, editableChars, sourceChars: source.length, opaqueBlocks, fieldKinds, blockKinds, fields, edits, exact, refused, inexact, restored, issues };
}

function firstMismatch(a, b) {
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  return i;
}
