import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("LLNCS main and running metadata remain editable while inst and maketitle stay exact", () => {
  const source = "\\documentclass{llncs}\n\\title{Rainfall and Crop Yield in Sub-Saharan Africa}\n\\titlerunning{Rainfall and Yield}\n\\author{Jane Doe\\inst{1}}\n\\authorrunning{Doe}\n\\institute{Example University}\n\\maketitle\n\n\\begin{document}\n\nBefore stays.\n\nAfter stays.\n\n\\end{document}\n";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const metadata = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "metadata_field") metadata.push({ node, pos });
  });
  assert.ok(metadata.some(({ node }) => node.attrs.kind === "running-title" && node.textContent === "Rainfall and Yield"));
  assert.ok(metadata.some(({ node }) => node.attrs.kind === "running-author" && node.textContent === "Doe"));
  assert.ok(metadata.some(({ node }) => node.attrs.kind === "author" && node.textContent === "Jane Doe"));
  assert.ok(metadata.some(({ node }) => node.attrs.kind === "institute" && node.textContent === "Example University"));
  assert.ok(doc.child(0).type.name === "metadata_title" && doc.child(0).textContent === "Rainfall and Crop Yield in Sub-Saharan Africa");

  const target = source.indexOf("Rainfall and Yield");
  const map = createPositionMap(doc, source, "latex");
  const from = map.toVisual(target, 1), to = map.toVisual(target + "Rainfall and Yield".length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText("Rainfall and Yield in Africa", from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  const expected = source.replace("{Rainfall and Yield}", "{Rainfall and Yield in Africa}");
  assert.equal(result.source, expected);
  assert.ok(result.source.includes("\\author{Jane Doe\\inst{1}}"));
  assert.ok(result.source.includes("\\maketitle"));
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "latex")).toJSON(), "latex"), result.source);
});
