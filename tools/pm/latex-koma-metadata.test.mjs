import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editMetadata(source, target, replacement, kind) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  let field;
  doc.descendants(node => {
    if (node.type.name === "metadata_field" && node.attrs.kind === kind && node.textContent === target) field = node;
  });
  assert.ok(field, `Expected editable ${kind} field`);
  const map = createPositionMap(doc, source, "latex");
  const at = source.indexOf(target);
  const from = map.toVisual(at, 1), to = map.toVisual(at + target.length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace(target, replacement));
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "latex")).toJSON(), "latex"), result.source);
}

test("KOMA subject and scrlttr2 setkomavar expose only their values for editing", () => {
  editMetadata("\\documentclass{scrartcl}\n\\subject{Working paper}\n\\begin{document}\n\nBefore stays.\n\nAfter stays.\n\n\\end{document}\n", "Working paper", "Working draft", "subject");
  editMetadata("\\documentclass{scrlttr2}\n\\setkomavar{subject}[Short subject]{Your application}\n\\begin{document}\n\nBefore stays.\n\nAfter stays.\n\n\\end{document}\n", "Your application", "Your proposal", "subject");
});

test("KOMA dedication and AMS subjclass and dedicatory fields preserve command options", () => {
  editMetadata("\\documentclass{scrartcl}\n\\dedication{To my teachers}\n\\begin{document}\n\nBefore stays.\n\nAfter stays.\n\n\\end{document}\n", "To my teachers", "For my teachers", "dedication");
  editMetadata("\\documentclass{amsart}\n\\subjclass[2020]{62D05; 62F12}\n\\dedicatory{To my teachers}\n\\begin{document}\n\nBefore stays.\n\nAfter stays.\n\n\\end{document}\n", "62D05; 62F12", "62D05; 62F12; 62H25", "subjclass");
  editMetadata("\\documentclass{amsart}\n\\subjclass[2020]{62D05; 62F12}\n\\dedicatory{To my teachers}\n\\begin{document}\n\nBefore stays.\n\nAfter stays.\n\n\\end{document}\n", "To my teachers", "For my teachers", "dedicatory");
});
