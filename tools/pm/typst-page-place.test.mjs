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

test("page wrappers retain editable tables and their closing delimiter", () => {
  const source = 'Portrait text before the table.\n\n#page(flipped: true)[\n#table(columns: 3, [A], [B], [C], [1], [2], [3])\n]\n\nPortrait text after the table.';
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  assert.equal(replaceText(source, "A", "Alpha"), source.replace("[A]", "[Alpha]"));
  assert.equal(docFor(source).textContent.includes("]"), false);
});

test("place calls do not absorb preceding claim prose", () => {
  const source = 'A claim that needs a side note.#place(\n right,\n dx: 4.2cm,\n text(size: 8pt)[Source: survey, 2025.],\n)\n\nText continues on the same page.';
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  const atoms = [];
  docFor(source).descendants(node => { if (node.type.name === "raw_inline") atoms.push(node); });
  assert.equal(atoms.length, 1);
  assert.equal(atoms[0].attrs.value, source.slice(source.indexOf("#place"), source.indexOf("\n)" ) + 2));
  assert.equal(replaceText(source, "claim", "finding"), source.replace("claim", "finding"));
});
