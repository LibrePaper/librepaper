import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { EditorState } from "prosemirror-state";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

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

test("escaped currency beside actual math retains dollar mapping during a prose edit", () => {
  for (const format of ["markdown", "quarto"]) {
    const source = "Before stays.\n\nUse \\$5 for the $10$ tip.\n\nAfter stays.\n";
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source, `${format}: source round trips`);
    assert.deepEqual(math(doc).map(node => node.attrs.value), ["10"], `${format}: only actual math is an atom`);
    const map = createPositionMap(doc, source, format);
    const offset = source.indexOf("tip") + 1;
    const from = map.toVisual(offset, 1);
    assert.notEqual(from, null, `${format}: prose beside currency maps into the editor`);
    const before = EditorState.create({ schema, doc });
    const tr = before.tr.insertText("x", from);
    const result = planTransaction({ before, after: before.apply(tr), source, format, map, transactions: [tr] });
    const expected = source.replace("tip", "txip");
    assert.equal(result.source, expected, `${format}: exact native currency escapes survive the prose edit`);
    assert.deepEqual(math(schema.nodeFromJSON(parse(result.source, format))).map(node => node.attrs.value), ["10"]);
  }
});

test("Markdown dollar delimiter parity handles odd/even escapes and escaped dollars inside math", () => {
  const cases = [
    [String.raw`Use \$5 for the $10$ tip.`, ["10"]],
    [String.raw`Use \\$5$ as math.`, ["5"]],
    [String.raw`The value $x \$ y$ is literal TeX math.`, [String.raw`x \$ y`]],
    [String.raw`😀 $x\$$ stays math with a final escaped dollar.`, [String.raw`x\$`]],
    [String.raw`😀 Use \$5 beside $10$ math.`, ["10"]],
  ];
  for (const format of ["markdown", "quarto"]) for (const [source, expected] of cases) {
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source, `${format}: exact delimiter parity round trips`);
    assert.deepEqual(math(doc).map(node => node.attrs.value), expected, `${format}: only even-parity dollars delimit math`);
  }
});
