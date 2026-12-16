import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const mathBlocks = doc => {
  const found = [];
  doc.descendants(node => { if (node.type.name === "math_display") found.push(node); });
  return found;
};

test("Typst multiline display math may contain a heading-like aligned row", () => {
  const source = ["$ f(x) = x^2 + 2 x + 1 \\", "            = (x + 1)^2 $", "", "= Next heading", "Text.", ""].join("\n");
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const blocks = mathBlocks(doc);
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].attrs.value, /= \(x \+ 1\)\^2/);
  assert.ok(doc.content.content.some(node => node.type.name === "heading" && node.textContent === "Next heading"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("unclosed Typst display math stays lossless and does not become a display atom", () => {
  const source = ["$ x + y \\", "= This is still unterminated", "", "= Later heading", ""].join("\n");
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(mathBlocks(doc).length, 0);
  assert.ok(doc.content.content.some(node => node.type.name === "heading" && node.textContent === "Later heading"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});
