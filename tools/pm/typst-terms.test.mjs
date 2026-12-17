import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = "Before stays.\n\n#terms(\n  terms.item[Ligature][A merged glyph.],\n  terms.item[Kerning][A spacing adjustment.],\n)\n\nAfter stays.\n";

function edit(target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(target);
    if (at >= 0) range = { from: pos + at, to: pos + at + target.length };
  });
  assert.ok(range, `editable term or definition text exists: ${target}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(parse(result.source, "typst"), "typst"), result.source);
  return result.source;
}

test("Typst terms.item pairs expose editable terms and definitions with native syntax preserved", () => {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const list = doc.child(1);
  assert.equal(list.type.name, "container");
  assert.equal(list.attrs.environment, "typst-list-terms");
  assert.deepEqual(Array.from({ length: list.childCount }, (_, index) => list.child(index).textContent), [
    "Ligature", "A merged glyph.", "Kerning", "A spacing adjustment.",
  ]);
  assert.equal(edit("Ligature", "Ligature pair"), source.replace("Ligature", "Ligature pair"));
  assert.equal(edit("A merged glyph.", "A joined glyph."), source.replace("A merged glyph.", "A joined glyph."));
  assert.equal(edit("Kerning", "Spacing"), source.replace("Kerning", "Spacing"));
  assert.equal(edit("A spacing adjustment.", "A glyph adjustment."), source.replace("A spacing adjustment.", "A glyph adjustment."));
});

test("malformed Typst terms.item calls remain opaque source", () => {
  const malformed = "#terms(terms.item[Term])\n";
  const doc = schema.nodeFromJSON(parse(malformed, "typst"));
  assert.notEqual(doc.firstChild?.attrs.environment, "typst-list-terms");
  assert.equal(serialize(doc.toJSON(), "typst"), malformed);
});
