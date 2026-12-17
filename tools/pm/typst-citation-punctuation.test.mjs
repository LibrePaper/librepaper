import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, offset, length, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const map = createPositionMap(doc, source, "typst");
  const from = map.toVisual(offset, 1), to = map.toVisual(offset + length, -1);
  assert.equal(Number.isInteger(from) && Number.isInteger(to), true);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const plan = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map, transactions: [transaction] });
  assert.equal(plan.reason, undefined);
  return plan.source;
}

for (const source of [
  "See @lovelace1843. Type another word.",
  readFileSync(new URL("../../docs/examples/tutorial-typst/librepaper.typ", import.meta.url), "utf8"),
]) {
  test(`replacing citation-adjacent punctuation preserves its key and next keystroke (${source.length})`, () => {
    const citation = "@lovelace1843";
    const at = source.indexOf(citation) + citation.length;
    assert.equal(source[at], ".");
    const changed = edit(source, at, 1, "X");
    const expected = source.slice(0, at) + "\\X" + source.slice(at + 1);
    assert.equal(changed, expected, "a native escape separates letter prose from the reference key");
    const doc = schema.nodeFromJSON(parse(changed, "typst"));
    const keys = [];
    doc.descendants(node => { if (node.type.name === "citation") keys.push(node.attrs.value); });
    assert.equal(keys.includes("lovelace1843"), true);
    assert.equal(keys.includes("lovelace1843X"), false);
    assert.equal(doc.textContent.includes("X. Type"), false);
    assert.equal(doc.textContent.includes("X Type"), true);
    assert.equal(serialize(doc.toJSON(), "typst"), changed);
    const continued = edit(changed, at + 2, 0, "Y");
    assert.equal(continued, source.slice(0, at) + "\\XY" + source.slice(at + 1));
    assert.equal(edit(continued, continued.indexOf("Type"), 4, "Write"), continued.replace("Type", "Write"));
  });
}
