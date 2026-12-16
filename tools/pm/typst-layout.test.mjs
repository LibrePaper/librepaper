import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const locateText = (doc, needle) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length, node };
  });
  assert.ok(found, `missing text: ${needle}`);
  return found;
};

test("Typst aligned title blocks and H1 after setup stay editable and retain source", () => {
  const source = `#set page(paper: "a4")\n#set document(title: "Research note")\n\n#align(center)[\n  #text(20pt, weight: "bold")[A New Study]\n  #v(1em)\n  Ada Example\n]\n\n= Introduction\n\nThe body begins here.`;
  const doc = docFor(source);
  const align = doc.content.content.find(node => node.type.name === "container" && node.attrs.environment === "align");
  assert.ok(align);
  assert.equal(align.attrs.args, "center");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.ok(doc.content.content.some(node => node.type.name === "heading" && node.attrs.level === 1));
  assert.ok(doc.attrs.prefix.endsWith("\n\n"));

  const title = locateText(doc, "A New Study");
  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(title.from), source.indexOf("A New Study"));
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("A Better Study", title.from, title.to);
  const result = planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst", map, transactions: [transaction],
  });
  assert.equal(result.source, source.replace("A New Study", "A Better Study"));
});

test("Typst abstract layout wrappers expose nested prose and keep width and inset arguments", () => {
  const source = `#align(center)[\n  #block(width: 85%, inset: 1em)[\n    #align(center)[\n      *Abstract*\n    ]\n    We measure the effect of salt on lake clarity over ten years.\n  ]\n]`;
  const doc = docFor(source);
  const outer = doc.firstChild;
  assert.equal(outer.type.name, "container");
  assert.equal(outer.attrs.environment, "align");
  const block = outer.firstChild;
  assert.equal(block.type.name, "container");
  assert.equal(block.attrs.environment, "block");
  assert.equal(block.attrs.args, "width: 85%, inset: 1em");
  assert.equal(block.firstChild.type.name, "container");
  assert.equal(block.firstChild.attrs.environment, "align");
  assert.equal(serialize(doc.toJSON(), "typst"), source);

  const claim = locateText(doc, "We measure");
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("We estimate", claim.from, claim.from + "We measure".length);
  const result = planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction],
  });
  assert.equal(result.source, source.replace("We measure", "We estimate"));
});

test("Typst setup detection preserves prose before a heading", () => {
  const source = "Ordinary prose remains visible.\n\n= First heading\n\nMore prose.";
  const doc = docFor(source);
  assert.ok(doc.content.content.some(node => node.type.name === "paragraph" && node.textContent === "Ordinary prose remains visible."));
  assert.ok(doc.content.content.some(node => node.type.name === "heading" && node.textContent === "First heading"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("Typst array methods stay separate from trailing hard line breaks", () => {
  const source = `#let values = (1, 7, 4, -3, 2)\n#values.map(calc.abs) \\\n#values.filter(calc.odd) \\\n#values.rev() \\\n#values.sorted() \\\n#values.slice(1, 3) \\\n#values.at(0) \\\n#values.first() and #values.last()`;
  const doc = docFor(source);
  assert.ok(!doc.content.content.some(node => node.type.name === "raw_block"));
  const atoms = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  assert.deepEqual(atoms, [
    "#values.map(calc.abs)", "#values.filter(calc.odd)", "#values.rev()", "#values.sorted()",
    "#values.slice(1, 3)", "#values.at(0)", "#values.first()", "#values.last()",
  ]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const map = createPositionMap(doc, source, "typst");
  let search = 0;
  doc.descendants((node, pos) => {
    if (node.type.name !== "raw_inline") return;
    const from = source.indexOf(node.attrs.value, search);
    assert.ok(from >= 0);
    assert.equal(map.toSource(pos), from);
    assert.equal(map.toSource(pos + node.nodeSize), from + node.attrs.value.length);
    search = from + node.attrs.value.length;
  });
});
