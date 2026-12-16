import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const occurrences = (doc, needle) => {
  const found = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (let at = node.text.indexOf(needle); at >= 0; at = node.text.indexOf(needle, at + 1)) found.push(pos + at);
  });
  return found;
};
const tablesOf = doc => {
  const tables = [];
  doc.descendants(node => { if (node.type.name === "table") tables.push(node); });
  return tables;
};
const textOf = doc => {
  const texts = [];
  doc.descendants(node => { if (node.isText) texts.push(node.text); });
  return texts;
};

/** Insert text after the nth occurrence of needle and return the planned native source. */
function typeAfter(source, needle, insertion, nth = 0) {
  const doc = docFor(source);
  const state = EditorState.create({ schema, doc });
  const at = occurrences(doc, needle)[nth];
  assert.ok(Number.isInteger(at), `missing text: ${needle}`);
  const transaction = state.tr.insertText(insertion, at + needle.length);
  return planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction],
  }).source;
}

const fixture = "Before stays.\n\n#grid(\n  columns: (1fr, 2fr),\n  gutter: 6pt,\n  [Figure], [Caption text goes here],\n  [Table], [Another caption],\n)\n\nAfter stays.\n";

test("the grid fixture becomes a layout table with editable cells and exact round trip", () => {
  const doc = docFor(fixture);
  const [table] = tablesOf(doc);
  assert.ok(table);
  assert.equal(table.attrs.environment, "typst-grid");
  assert.equal(table.childCount, 2);
  assert.equal(table.child(0).childCount, 2);
  assert.equal(table.child(1).childCount, 2);
  assert.ok(!textOf(doc).some(text => /columns|gutter/.test(text)));
  assert.equal(serialize(doc.toJSON(), "typst"), fixture);
  assert.equal(typeAfter(fixture, "Figure", "!"), fixture.replace("[Figure]", "[Figure!]"));
  assert.equal(typeAfter(fixture, "goes", "!"), fixture.replace("goes here", "goes! here"));
  assert.equal(typeAfter(fixture, "Another", "!"), fixture.replace("Another caption", "Another! caption"));
});

test("integer columns, named arguments in any order and tuple alignment parse as grids", () => {
  const integer = "#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta])";
  assert.equal(tablesOf(docFor(integer))[0].attrs.columns, 2);
  assert.equal(typeAfter(integer, "Gamma", "!"), integer.replace("[Gamma]", "[Gamma!]"));

  const later = "#grid([Alpha], columns: 2, gutter: 4pt, [Beta], align: (left, right), [Gamma], [Delta])";
  const laterTable = tablesOf(docFor(later))[0];
  assert.ok(laterTable);
  assert.equal(laterTable.attrs.columns, 2);
  assert.equal(laterTable.child(0).child(0).attrs.alignment, "left");
  assert.equal(laterTable.child(0).child(1).attrs.alignment, "right");
  assert.equal(serialize(docFor(later).toJSON(), "typst"), later);

  const single = "#grid(columns: (1fr,), [Alpha], [Beta])";
  const singleTable = tablesOf(docFor(single))[0];
  assert.equal(singleTable.childCount, 2);
  assert.equal(singleTable.child(0).childCount, 1);
  assert.equal(serialize(docFor(single).toJSON(), "typst"), single);
});

test("identical cell text edits only the cell that changes", () => {
  const source = "#grid(columns: 2, [Same], [Same])";
  assert.equal(typeAfter(source, "Same", "!", 1), "#grid(columns: 2, [Same], [Same!])");
  assert.equal(typeAfter(source, "Same", "!", 0), "#grid(columns: 2, [Same!], [Same])");
});

test("bold markup and inline calls inside cells keep their source", () => {
  const source = "#grid(columns: 2, [*Bold* text], [Use #emph[this]])";
  const doc = docFor(source);
  assert.equal(tablesOf(doc)[0].attrs.environment, "typst-grid");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(typeAfter(source, "text", "!"), source.replace("*Bold* text", "*Bold* text!"));
  assert.equal(typeAfter(source, "Use", "!"), source.replace("Use #emph", "Use! #emph"));
});

test("typing a closing bracket in a grid cell is escaped", () => {
  assert.equal(typeAfter(fixture, "Figure", "]"), fixture.replace("[Figure]", "[Figure\\]]"));
});

test("CRLF grids round trip and accept an edit", () => {
  const source = "#grid(\r\n  columns: 2,\r\n  [Alpha], [Beta],\r\n)";
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  assert.equal(typeAfter(source, "Alpha", "!"), source.replace("[Alpha]", "[Alpha!]"));
});

test("grids next to prose stay separate blocks", () => {
  const source = "Intro line\n#grid(columns: 2, [Alpha], [Beta])\nOutro line";
  const doc = docFor(source);
  const names = doc.content.content.map(node => node.type.name);
  assert.deepEqual(names, ["paragraph", "table", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("#table keeps its typst-table environment and literal column tuples are editable", () => {
  const table = "#table(columns: 2, [Alpha], [Beta])";
  assert.equal(tablesOf(docFor(table))[0].attrs.environment, "typst-table");
  const tuple = "#table(columns: (1fr, 2fr), [Alpha], [Beta])";
  const doc = docFor(tuple);
  assert.equal(tablesOf(doc).length, 1);
  assert.equal(doc.firstChild.type.name, "table");
  assert.equal(serialize(doc.toJSON(), "typst"), tuple);
});

test("unsupported grids stay raw blocks and round trip exactly", () => {
  const declined = [
    "#grid(columns: 2, [Alpha], image(\"figure.png\"))",
    "#grid(columns: 2, grid.cell(colspan: 2)[Alpha], [Beta])",
    "#grid(columns: 2, [Alpha], [Beta], rows: 2)",
    "#grid(columns: 2, [Alpha], [Beta], gutter: 1pt, gutter: 2pt, [Gamma], [Delta])",
    "#grid(columns: (1fr,) * 3, [Alpha], [Beta], [Gamma])",
    "#grid(columns: 2, [Alpha], [Beta], [Gamma])",
    "#grid(columns: 2, [Alpha\nmore], [Beta], [Gamma], [Delta])",
  ];
  for (const source of declined) {
    const doc = docFor(source);
    assert.equal(tablesOf(doc).length, 0, source);
    assert.ok(doc.content.content.some(node => node.type.name === "raw_block"), source);
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
  }
});
