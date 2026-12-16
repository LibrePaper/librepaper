import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, environment) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const container = doc.content.content.find(node => node.type.name === "container" && node.attrs.environment === environment);
  assert.ok(container, `${environment} projects as an editable container`);
  const target = "editable example prose";
  let range = null;
  doc.descendants((node, pos, parent) => {
    if (!range && node.isText && parent.type.name === "paragraph" && node.text.includes(target)) {
      const at = node.text.indexOf(target);
      range = { from: pos + at, to: pos + at + target.length };
    }
  });
  assert.ok(range);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("revised example prose", range.from, range.to);
  const result = planTransaction({ before: state, after: state.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

for (const environment of ["ltgexample", "LTXexample"]) {
  test(`${environment} retains source while direct prose remains editable`, () => {
    const source = `\\documentclass{article}\n\\begin{document}\nBefore.\n\\begin{${environment}}\neditable example prose with \\textbf{formatting}.\n\\end{${environment}}\nAfter.\n\\end{document}`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    assert.equal(edit(source, environment), source.replace("editable example prose", "revised example prose"));
  });
}

test("tutorial example with optional arguments remains opaque", () => {
  const source = "\\begin{ltgexample}[fragile]\neditable example prose\n\\end{ltgexample}";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(doc.firstChild.type.name, "raw_block");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("tutorial example with nested literal code remains opaque", () => {
  const source = "\\begin{LTXexample}\n\\begin{verbatim}\neditable example prose\n\\end{verbatim}\n\\end{LTXexample}";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(doc.firstChild.type.name, "raw_block");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});
