import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { styleMarkSpecs } from "../../web/src/lib/prosemirror/styles.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, target, replacement, variant) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  let mark;
  doc.descendants(node => {
    if (node.isText && node.text.includes(target)) mark = node.marks.find(item => item.type.name === "latex_box" && item.attrs.variant === variant);
  });
  assert.ok(mark, `Expected ${variant} mark on ${target}`);
  const map = createPositionMap(doc, source, "latex");
  const start = source.indexOf(target);
  const from = map.toVisual(start, 1), to = map.toVisual(start + target.length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace(target, replacement));
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "latex")).toJSON(), "latex"), result.source);
  return mark;
}

test("LaTeX raisebox preserves its vertical dimension and nested tiny styling during prose edits", () => {
  const source = "Before stays.\n\nThe score is \\raisebox{0.5ex}{\\tiny Score} here.\n\nAfter stays.\n";
  const mark = edit(source, "Score", "Points", "raisebox");
  const dom = styleMarkSpecs.latex_box.toDOM(mark);
  assert.match(dom[1].style, /vertical-align:0\.5ex/);
  assert.match(dom[1].style, /font-size:\.5em/);
});

test("LaTeX parbox preserves its width and vertical position while editing its text", () => {
  const source = "Before stays.\n\nTwo notes sit side by side: \\parbox[t]{4cm}{Short text in a box.}\n\nAfter stays.\n";
  const mark = edit(source, "Short text in a box.", "Compact text in a box.", "parbox");
  const dom = styleMarkSpecs.latex_box.toDOM(mark);
  assert.match(dom[1].style, /width:min\(100%, 4cm\)/);
  assert.match(dom[1].style, /vertical-align:top/);
  assert.doesNotMatch(dom[1].style, /text-align/);
  const proportionalDoc = schema.nodeFromJSON(parse("\\parbox{.5\\textwidth}{Proportional text}", "latex"));
  let proportionalMark;
  proportionalDoc.descendants(node => { if (node.isText) proportionalMark = node.marks.find(item => item.type.name === "latex_box" && item.attrs.variant === "parbox"); });
  assert.ok(proportionalMark);
  const proportional = styleMarkSpecs.latex_box.toDOM(proportionalMark);
  assert.match(proportional[1].style, /width:min\(100%, 50%\)/);
});
