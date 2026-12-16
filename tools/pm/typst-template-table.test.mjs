import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { serializeTable } from "../../web/src/lib/prosemirror/tables.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = readFileSync(new URL("../../web/src/templates/article/typst/main.typ", import.meta.url), "utf8");

test("article Typst template exposes its captioned table for direct editing", () => {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let figure, table;
  doc.descendants(node => {
    if (node.type.name === "container" && node.attrs.environment === "figure") figure = node;
    if (node.type.name === "table" && node.attrs.environment === "typst-table") table = node;
  });
  assert.ok(figure, "captioned table figure parsed as an editable figure");
  assert.ok(table, "figure contains editable Typst table");
  assert.equal(figure.attrs.label, "tab-results");
  assert.equal(serializeTable(table, "typst"), table.attrs.raw, "table source is preserved on round trip");
  assert.equal(serialize(doc.toJSON(), "typst"), source, "full template source round trips exactly");
});
