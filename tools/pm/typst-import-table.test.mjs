import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const body = `#table(
  columns: 2,
  align: center,
  header([*Trip*], [*Plan*]),
  cell(align: right)[Start],
  [Go],
)`;
test("literal imported cell/header preserve consecutive text edits", () => {
  let source = `#import table: cell, header\n${body}\n\nAfter stays.\n`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const needle of ["Trip", "Start", "Go", "After stays."]) {
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
    });
    assert.equal(typeof from, "number");
    const replacement = `${needle} revised`;
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "typst",
      map: createPositionMap(doc, source, "typst"), transactions: [tr] });
    assert.equal(plan.source, source.replace(needle, replacement));
    source = plan.source;
  }
});
for (const source of [body, `${body}\n#import table: cell, header`, `#import table: cell, header\n#let cell(x) = x\n${body}`]) {
  test(`unbound or shadowed aliases retain native fallback: ${source.slice(0, 40)}`, () => {
    const doc = parse(source, "typst");
    let tables = 0;
    const walk = node => { if (node.type === "table") tables++; for (const child of node.content || []) walk(child); };
    walk(doc);
    assert.equal(tables, 0);
    assert.equal(serialize(doc, "typst"), source);
  });
}

test("duplicate tables gain aliases only after the import block", () => {
  const source = `${body}\n\n#import table: cell, header\n\n${body}`;
  const doc = parse(source, "typst");
  let tables = 0, rawTables = 0;
  const walk = node => {
    if (node.type === "table") tables++;
    if (node.type === "raw_block" && node.attrs.value.includes("#table(")) rawTables++;
    for (const child of node.content || []) walk(child);
  };
  walk(doc);
  assert.equal(tables, 1);
  assert.equal(rawTables, 1);
  assert.equal(serialize(doc, "typst"), source);
});

test("an import inside fenced code never enables aliases", () => {
  const source = '```typ\n#import table: cell, header\n```\n\n' + body;
  const doc = parse(source, "typst");
  let tables = 0;
  const walk = node => { if (node.type === "table") tables++; for (const child of node.content || []) walk(child); };
  walk(doc);
  assert.equal(tables, 0);
  assert.equal(serialize(doc, "typst"), source);
});

import { transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

for (const declaration of ['#import table: cell, header', '#import "helpers.typ": cell, header']) {
  test(`inserting, changing and removing import refreshes dependent projections: ${declaration}`, () => {
    const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
    const paragraph = schema.nodes.paragraph.create(null, schema.text("After stays."));
    const initial = EditorState.create({ schema, doc: schema.nodes.doc.create(null, [paragraph]) });
    const imported = schema.nodes.raw_block.create({ value: declaration, format: "typst" });
    const insert = initial.tr.insert(0, imported);
    assert.equal(transactionChangesContextDefinition([insert], "typst"), true);
    const state = initial.apply(insert);
    const remove = state.tr.delete(0, imported.nodeSize);
    assert.equal(transactionChangesContextDefinition([remove], "typst"), true);
    const edit = state.tr.setNodeMarkup(0, undefined, { value: '#import "other.typ": cell', format: "typst" });
    assert.equal(transactionChangesContextDefinition([edit], "typst"), true);
    const prosePos = imported.nodeSize + 1;
    assert.equal(transactionChangesContextDefinition([state.tr.insertText("New ", prosePos)], "typst"), false);
  });
}

test("an import written inside a code fence leaves declaration context unchanged", () => {
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  const state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse("Before stays.", "typst")) });
  const code = schema.nodeFromJSON(parse('```typ\n#import table: cell, header\n```', "typst")).firstChild;
  const tr = state.tr.insert(0, code);
  assert.equal(transactionChangesContextDefinition([tr], "typst"), false);
});
