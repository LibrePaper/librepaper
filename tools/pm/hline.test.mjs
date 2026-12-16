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

test("Typst table.hline declines incomplete rows, trailing rules, and arguments", () => {
  const invalid = [
    "#table(columns: 2, [A], table.hline(), [B])",
    "#table(columns: 2, [A], [B], table.hline())",
    "#table(columns: 2, [A], [B], table.hline(stroke: 1pt), [C], [D])",
  ];
  for (const source of invalid) assert.equal(parseTable(source, "typst"), null, source);
});
