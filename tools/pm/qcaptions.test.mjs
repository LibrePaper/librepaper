import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = "Before stays.\n\nSee @tbl-results for the numbers.\n\n| Group | Mean |\n|-------|------|\n| A     | 1.2  |\n| B     | 3.4  |\n\nTable: Results by group. {#tbl-results}\n\nAfter stays.\n";

function editText(doc, needle, replacement) {
  let from;
  doc.descendants((node, position) => {
    if (node.isText && from === undefined) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) from = position + offset;
    }
  });
  assert.notEqual(from, undefined, `text not found: ${needle}`);
  const tr = new Transform(doc);
  tr.replaceWith(from, from + needle.length, schema.text(replacement, doc.resolve(from + 1).marks()));
  return tr.doc;
}

test("Quarto pipe-table caption prose is editable while its prefix and label remain native", () => {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  let table, caption;
  doc.descendants(node => {
    if (node.type.name === "table") table = node;
    if (node.type.name === "paragraph" && node.textContent === "Results by group.") caption = node;
  });
  assert(table, "the pipe grid stays a table node");
  assert(caption, "caption is live paragraph prose");
  assert.equal(caption.attrs.leading, "Table: ");
  assert(caption.attrs.trailing, " {#tbl-results}\n\n");
  assert(!caption.textContent.includes("tbl-results"), "the cross-reference label is hidden from editable prose");

  const changed = editText(doc, "Results", "Findings");
  const output = serialize(changed.toJSON(), "quarto");
  assert.equal(output, source.replace("Table: Results by group.", "Table: Findings by group."));
  assert(output.includes("|-------|------|"));
  assert(output.includes("{#tbl-results}"));
  assert.equal(serialize(schema.nodeFromJSON(parse(output, "quarto")).toJSON(), "quarto"), output);
});

test("Quarto colon captions remain source-safe while editing a table cell", () => {
  const input = "| Group | Mean |\n|-------|------|\n| A | 1.2 |\n\n: Results by group. {#tbl-results}\n";
  const doc = schema.nodeFromJSON(parse(input, "quarto"));
  assert.equal(serialize(doc.toJSON(), "quarto"), input);
  let caption;
  doc.descendants(node => { if (node.type.name === "paragraph" && node.textContent === "Results by group.") caption = node; });
  assert.ok(caption);
  assert.equal(caption.attrs.leading, ": ");
  assert.equal(caption.attrs.trailing, " {#tbl-results}\n");
  const edited = editText(doc, "1.2", "1.3");
  assert.equal(serialize(edited.toJSON(), "quarto"), input.replace("1.2", "1.3"));
});
