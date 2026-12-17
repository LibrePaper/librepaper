import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = `Before stays.\n\n+---------------------+----------+\n| Property            | Earth    |\n+=============+=======+==========+\n|             | min   | -89.2 °C |\n| Temperature +-------+----------+\n| 1961-1990   | mean  | 14 °C    |\n|             +-------+----------+\n|             | max   | 56.7 °C  |\n+-------------+-------+----------+\n\nAfter stays.\n`;

test("Pandoc grid spans keep merged cells mapped and preserve the grid on edit", () => {
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let table, propertySpan, yearSpan, editable = new Set();
  doc.descendants(node => {
    if (node.type.name === "table") table = node;
    if (node.type.name === "table_cell" && node.textContent === "Property") propertySpan = node.attrs.colspan;
    if (node.type.name === "table_cell" && node.attrs.rowspan === 3) yearSpan = node;
    if (node.isText) editable.add(node.text);
  });
  assert.ok(table, "grid table with partial borders should project as a table");
  assert.equal(table.attrs.environment, "markdown-grid-table");
  assert.equal(table.childCount, 4, "the spanning label does not create separator-only rows");
  assert.equal(propertySpan, 2, "the two-column header remains one spanning cell");
  assert.ok(yearSpan, "Temperature and 1961-1990 share one three-row cell");
  assert.equal(yearSpan.child(0).childCount, 3, "the label lines remain in one mapped cell");
  assert.equal(table.child(1).childCount, 3, "the spanning label, minimum, and value share the first body row");
  assert.equal(table.child(1).child(0).attrs.rowspan, 3);
  assert.equal(table.child(2).childCount, 2, "covered first-column placeholders are omitted on later rows");
  for (const text of ["Earth", "Temperature", "min", "mean", "max"]) assert.ok(editable.has(text), `${text} is editable prose`);
  assert.equal(serialize(doc.toJSON(), "markdown"), source);

  const start = source.indexOf("Temperature");
  const map = createPositionMap(doc, source, "markdown");
  const from = map.toVisual(start, 1), to = map.toVisual(start + "Temperature".length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const tr = new Transform(doc);
  tr.replaceWith(from, to, schema.text("Climate", doc.resolve(from).nodeAfter?.marks || []));
  assert.equal(serialize(tr.doc.toJSON(), "markdown"), source.replace("Temperature", "Climate    "));
});

test("planner keeps partial grid rules fixed for shortened and lengthened span labels", () => {
  for (const [needle, replacement, expected] of [
    ["Temperature", "Climate", source.replace("Temperature", "Climate    ")],
    ["Temperature", "TemperatureX", source.replace("Temperature +-------", "TemperatureX+-------")],
    ["1961-1990", "1961-1990s", source.replace("1961-1990 ", "1961-1990s")],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    const map = createPositionMap(doc, source, "markdown");
    const start = source.indexOf(needle);
    const from = map.toVisual(start, 1), to = map.toVisual(start + needle.length, -1);
    assert.ok(Number.isInteger(from) && Number.isInteger(to), `${needle} maps to editable text`);
    const before = EditorState.create({ schema, doc });
    const tr = before.tr.replaceWith(from, to, schema.text(replacement, doc.resolve(from).nodeAfter?.marks || []));
    const after = before.apply(tr);
    const result = planTransaction({ before, after, source, format: "markdown", map, transactions: [tr] });
    assert.equal(result.source, expected);
  }
});
