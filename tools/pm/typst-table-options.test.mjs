import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs } from "../../web/src/lib/prosemirror/core.js";
import { parseTable, serializeTable, tableCellRanges } from "../../web/src/lib/prosemirror/tables.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const parseInline = value => value ? [{ type: "text", text: value }] : [];

function editCell(source, format, target, replacement) {
  const parsed = parseTable(source, format, { parseInline });
  assert.ok(parsed, "table is accepted as editable structure");
  const table = schema.nodeFromJSON(parsed);
  assert.equal(serializeTable(table, format), source, "table source round trips exactly");
  const range = tableCellRanges(table).find(cell => cell.node.textContent === target);
  assert.ok(range, `cell ${target} has source ownership`);
  assert.equal(source.slice(range.from, range.to), target, "cell range points to literal interior text");
  const doc = schema.node("doc", { format }, [table]);
  let textPos = null;
  doc.descendants((node, pos) => {
    if (textPos == null && node.isText && node.text === target) textPos = pos;
  });
  assert.ok(Number.isInteger(textPos), `text ${target} is editable`);
  const state = EditorState.create({ schema, doc });
  const edited = state.apply(state.tr.insertText(replacement, textPos, textPos + target.length)).doc.firstChild;
  const result = serializeTable(edited, format);
  assert.equal(result, source.replace(target, replacement), "only the chosen cell bytes change");
  const reparsed = parseTable(result, format, { parseInline });
  assert.ok(reparsed, "edited table reparses");
  assert.equal(serializeTable(schema.nodeFromJSON(reparsed), format), result);
  return { table, edited, result };
}

test("Typst table stroke function leaves literal cells editable", () => {
  const source = `#table(\n  columns: 3,\n  stroke: (column, row) => if row == 0 { (bottom: 1pt) },\n  [Substance], [Subcritical], [Supercritical],\n  [Water], [374], [647],\n)`;
  editCell(source, "typst", "Subcritical", "Critical");
});

test("Typst table fill array leaves literal cells editable", () => {
  const source = `#table(\n  columns: 2,\n  fill: (luma(240), white),\n  [A], [B],\n  [C], [D],\n)`;
  editCell(source, "typst", "B", "Bee");
});

test("Typst table inset and gutter options leave literal cells editable", () => {
  const inset = `#table(\n  columns: 2,\n  inset: (x: 20pt, y: 10pt),\n  [Hello], [World],\n)`;
  editCell(inset, "typst", "World", "Earth");
  const gutter = `#table(\n  columns: 2,\n  gutter: 4pt,\n  [A], [B],\n  [C], [D],\n)`;
  editCell(gutter, "typst", "D", "Delta");
});

test("Typst table.cell stroke keeps editable text and emits a safe border style", () => {
  const source = `#table(\n  columns: 2,\n  stroke: none,\n  table.cell(stroke: (bottom: 1pt + black))[Head],\n  [Body],\n)`;
  const parsed = parseTable(source, "typst", { parseInline });
  assert.ok(parsed);
  const table = schema.nodeFromJSON(parsed);
  const styled = table.child(0).child(0);
  assert.equal(styled.attrs.stroke, "(bottom: 1pt + black)");
  assert.match(nodeSpecs.table_cell.toDOM(styled)[1].style, /border-bottom: 1pt solid black/);
  editCell(source, "typst", "Body", "Text");
});

test("Typst partial hline styles only the selected cell range", () => {
  const source = `#table(\n  columns: 3,\n  stroke: none,\n  [A], [B], [C],\n  table.hline(start: 1),\n  [D], [E], [F],\n)`;
  const parsed = parseTable(source, "typst", { parseInline });
  assert.ok(parsed);
  const table = schema.nodeFromJSON(parsed);
  assert.equal(table.child(0).child(0).attrs.stroke, null);
  assert.equal(table.child(0).child(1).attrs.stroke, "(bottom: 1pt + black)");
  assert.equal(table.child(0).child(2).attrs.stroke, "(bottom: 1pt + black)");
  assert.equal(table.child(1).child(0).attrs.stroke, null);
  editCell(source, "typst", "E", "Edited");
});

test("Typst repeated footer table with generated body remains protected", () => {
  const source = `#table(\n  columns: 2,\n  table.header[Day][Hours],\n  ..range(1, 16).map(d => ([Day #d], [#(d)])).flatten(),\n  table.footer(repeat: true)[_Goal_][_42_],\n)`;
  assert.equal(parseTable(source, "typst", { parseInline }), null);
});
