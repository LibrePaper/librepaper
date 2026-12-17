import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));

function replaceText(source, needle, replacement) {
  const doc = docFor(source);
  let from = null;
  doc.descendants((node, pos) => {
    if (from == null && node.isText) {
      const at = node.text.indexOf(needle);
      if (at >= 0) from = pos + at;
    }
  });
  assert.ok(Number.isInteger(from), `missing editable text ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, from + needle.length);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("fraction spacing keeps literal stack children editable and the native wrapper exact", () => {
  const source = `#stack(
  dir: ltr,
  spacing: 1fr,
  [Start], [Middle], [End],
)`;
  const doc = docFor(source);
  assert.equal(doc.childCount, 1);
  assert.equal(doc.firstChild.type.name, "table");
  assert.deepEqual(Array.from({ length: doc.firstChild.childCount }, (_, row) =>
    Array.from({ length: doc.firstChild.child(row).childCount }, (_, col) => doc.firstChild.child(row).child(col).textContent)),
  [["Start", "Middle", "End"]]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(replaceText(source, "Middle", "Center"), source.replace("Middle", "Center"));
});

test("unresolved stack spacing expressions remain source objects", () => {
  const source = `#stack(dir: ltr, spacing: calc.gap(), [Start], [End])`;
  const doc = docFor(source);
  assert.equal(doc.firstChild.type.name, "raw_block");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("an adjacent Typst label stays hidden while its prose remains editable", () => {
  const source = `*Key result:* the effect is large. <result>`;
  const doc = docFor(source);
  const paragraph = doc.firstChild;
  assert.equal(paragraph.type.name, "paragraph");
  assert.equal(paragraph.textContent, "Key result: the effect is large.");
  assert.equal(paragraph.attrs.trailing, " <result>");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(replaceText(source, "large", "substantial"), source.replace("large", "substantial"));
});
