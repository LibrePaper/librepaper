import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, serialize } from "../../web/src/lib/prosemirror/core.js";
import { parseTable, serializeTable } from "../../web/src/lib/prosemirror/tables.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("Typst table.hline between full rows renders and preserves its exact source", () => {
  const source = `#table(\n  columns: 2,\n  [Name], [Value],\n  [Alpha], [1.2],\n  table.hline(),\n  [Beta], [0.8],\n)`;
  const parsedTable = parseTable(source, "typst", { parseInline: value => value ? [{ type: "text", text: value }] : [] });
  assert.ok(parsedTable);
  const table = schema.nodeFromJSON(parsedTable);
  assert.equal(table.childCount, 3);
  assert.equal(table.child(1).attrs.ruleAfter, true);
  assert.equal(serializeTable(table, "typst"), source);
  assert.equal(serialize(schema.node("doc", { format: "typst" }, [table]).toJSON(), "typst"), source);

  const doc = schema.node("doc", { format: "typst" }, [table]);
  const state = EditorState.create({ schema, doc });
  let insertion = null;
  state.doc.descendants((node, pos) => {
    if (!insertion && node.isText && node.text === "Alpha") insertion = pos + node.nodeSize;
  });
  assert.ok(Number.isInteger(insertion));
  const edited = state.apply(state.tr.insertText("-new", insertion));
  const editedTable = edited.doc.firstChild;
  assert.equal(editedTable.child(1).attrs.ruleAfter, true);
  assert.equal(serializeTable(editedTable, "typst"), source.replace("Alpha", "Alpha-new"));
});

test("Typst table.hline declines incomplete rows and unsupported expressions", () => {
  const invalid = [
    "#table(columns: 2, [A], table.hline(), [B])",
    "#table(columns: 2, [A], [B], table.hline(stroke: calc(1pt)), [C], [D])",
  ];
  for (const source of invalid) assert.equal(parseTable(source, "typst"), null, source);
});

test("Typst tables retain leading, styled, internal, and trailing hlines", () => {
  assert.equal(parseTable("#table(columns: 2, [A], [B], table.hline(stroke: 1pt), [C], [D])", "typst").content[0].attrs.ruleAfterWidth, "1pt");
  assert.equal(parseTable("#table(columns: 2, [A], [B], table.hline())", "typst").content[0].attrs.ruleAfter, true);
  const source = `#table(\n  columns: 2,\n  stroke: none,\n  table.hline(stroke: 1.2pt),\n  table.header[Name][Value],\n  table.hline(stroke: 0.6pt),\n  [Alpha], [1.2],\n  table.hline(stroke: 1pt),\n)`;
  const tableJson = parseTable(source, "typst", { parseInline: value => value ? [{ type: "text", text: value }] : [] });
  assert.ok(tableJson);
  const table = schema.nodeFromJSON(tableJson);
  assert.equal(table.child(0).attrs.ruleBeforeWidth, "1.2pt");
  assert.equal(table.child(0).attrs.ruleAfterWidth, "0.6pt");
  assert.equal(table.child(1).attrs.ruleAfterWidth, "1pt");
  assert.equal(serializeTable(table, "typst"), source);
});

test("Typst table.footer remains a literal editable footer row", () => {
  const source = `#table(\n  columns: 2,\n  [Apples], [3],\n  [Pears], [5],\n  table.footer[_Total_][_8_],\n)`;
  const parsed = parseTable(source, "typst", { parseInline: value => value ? [{ type: "text", text: value }] : [] });
  assert.ok(parsed);
  const table = schema.nodeFromJSON(parsed);
  assert.equal(table.childCount, 3);
  assert.equal(table.lastChild.attrs.footer, true);
  assert.equal(table.lastChild.childCount, 2);
  assert.equal(serializeTable(table, "typst"), source);
});

test("Typst table.cell fill and alignment wrappers keep their editable interiors", () => {
  const source = `#table(\n  columns: 2,\n  [Status], table.cell(fill: green.lighten(70%))[Passed],\n  [Direction], table.cell(align: right)[East],\n)`;
  const parsed = parseTable(source, "typst", { parseInline: value => value ? [{ type: "text", text: value }] : [] });
  assert.ok(parsed);
  const table = schema.nodeFromJSON(parsed);
  assert.equal(table.child(0).child(1).attrs.fill, "green.lighten(70%)");
  assert.equal(table.child(1).child(1).attrs.alignment, "right");
  assert.equal(serializeTable(table, "typst"), source);
});
