import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(target);
    if (at >= 0) range = { from: pos + at, to: pos + at + target.length };
  });
  assert.ok(range, `editable Tufte text: ${target}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(parse(result.source, "latex"), "latex"), result.source);
  return result.source;
}

test("Tufte newthought is editable small-caps text with its original command", () => {
  const source = "\\documentclass{tufte-handout}\n\\begin{document}\n\nBefore stays.\n\n\\newthought{In the spring} the survey began.\n\nAfter stays.\n\n\\end{document}\n";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let smallcaps = false;
  doc.descendants(node => {
    if (node.isText && node.text.includes("In the spring")) smallcaps ||= node.marks.some(mark => mark.type.name === "smallcaps");
  });
  assert.ok(smallcaps);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(edit(source, "In the spring", "By midsummer"), source.replace("In the spring", "By midsummer"));
});

test("Tufte marginfigure exposes its caption and image as an ordinary figure", () => {
  const source = "\\documentclass{tufte-handout}\n\\begin{document}\n\nBefore stays.\n\n\\begin{marginfigure}\n  \\includegraphics[width=\\linewidth]{figure.png}\n  \\caption{Sketch of the sampling frame.}\n\\end{marginfigure}\n\nAfter stays.\n\n\\end{document}\n";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const figure = doc.content.content.find(node => node.type.name === "figure" && node.attrs.figureLayout === "tufte-marginfigure");
  assert.ok(figure);
  assert.equal(figure.attrs.src, "figure.png");
  assert.deepEqual(figure.attrs.images, ["figure.png"]);
  assert.equal(figure.child(0).textContent, "Sketch of the sampling frame.");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(edit(source, "sampling frame", "study sites"), source.replace("sampling frame", "study sites"));
});
