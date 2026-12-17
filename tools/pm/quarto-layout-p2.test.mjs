import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(source, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(target);
    if (at >= 0) range = { from: pos + at, to: pos + at + target.length };
  });
  assert.ok(range, `editable text exists: ${target}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  return planTransaction({ before, after: before.apply(tr), source, format: "quarto",
    map: createPositionMap(doc, source, "quarto"), transactions: [tr] });
}

test("landscape and shaded screen inset divs expose prose without changing attributes", () => {
  const landscape = "::: {.landscape}\nWide section text.\n:::\n";
  const shaded = "::: {.column-screen-inset-shaded}\nShaded section text.\n:::\n";
  for (const [source, env, target, replacement] of [
    [landscape, "quarto-landscape", "Wide section", "Broad section"],
    [shaded, "quarto-column-screen-inset-shaded", "Shaded section", "Tinted section"],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, "quarto"));
    assert.equal(doc.child(0).type.name, "container");
    assert.equal(doc.child(0).attrs.environment, env);
    assert.equal(serialize(doc.toJSON(), "quarto"), source);
    const edited = editText(source, target, replacement);
    assert.equal(edited.reason, undefined);
    assert.equal(edited.source, source.replace(target, replacement));
  }
});

test("layout-nrow container retains the native layout declaration during edits", () => {
  const source = "::: {layout-nrow=2}\nFirst item.\n\nSecond item.\n:::\n";
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(doc.child(0).attrs.environment, "quarto-layout");
  assert.equal(doc.child(0).attrs.layoutNrow, 2);
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  const edited = editText(source, "Second item", "Updated item");
  assert.equal(edited.reason, undefined);
  assert.equal(edited.source, source.replace("Second item", "Updated item"));
});

test("safe custom layout array retains its quoted spaces and permits prose edits", () => {
  const source = '::: {layout="[[1,1], [1]]"}\nFirst row, left.\n\nFirst row, right.\n\nSecond row, full width.\n:::\n';
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(doc.child(0).attrs.environment, "quarto-layout");
  assert.deepEqual(doc.child(0).attrs.layoutArray, [[1, 1], [1]]);
  assert.equal(doc.child(0).childCount, 3);
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  for (const [target, replacement] of [["First row, left", "Opening row, left"], ["First row, right", "Opening row, right"], ["Second row, full width", "Final row, full width"]]) {
    const edited = editText(source, target, replacement);
    assert.equal(edited.reason, undefined);
    assert.equal(edited.source, source.replace(target, replacement));
  }
});

test("unsupported custom layout arrays remain protected source", () => {
  const source = '::: {layout="[[1,2], [1]]"}\nUnsupported widths.\n:::\n';
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(doc.child(0).type.name, "raw_block");
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
});
