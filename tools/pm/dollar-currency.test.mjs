import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const math = doc => {
  const nodes = [];
  doc.descendants(node => { if (node.type.name === "math_inline") nodes.push(node); });
  return nodes;
};

for (const format of ["markdown", "quarto"]) {
  test(`${format}: currency dollars do not open Pandoc inline math`, () => {
    const source = "The lunch cost $5 and the coffee cost $10 in total.";
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    assert.equal(math(doc).length, 0);
    const text = [];
    doc.descendants(node => { if (node.isText) text.push(node.text); });
    assert.match(text.join(""), /\$5 and the coffee cost \$10/);
  });

  test(`${format}: compact dollar math remains an object`, () => {
    const source = "A value of $5$ is compact math, while $ x $ is literal spacing.";
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    assert.deepEqual(math(doc).map(node => node.attrs.value), ["5"]);
  });
}
