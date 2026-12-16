import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { scanTypstScripts } from "../../web/src/lib/prosemirror/typst-script.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const toDoc = source => schema.nodeFromJSON(parse(source, "typst"));

test("balanced Typst code and if/else expressions stop before neighboring prose", () => {
  const source = "Before #{ let parts = [from, *world*]; parts.join(\" and } still string\") } middle #if n > 2 [Many.] else [Few.] after.";
  const doc = toDoc(source);
  const atoms = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "raw_inline") atoms.push({ value: node.attrs.value, pos });
  });

  assert.deepEqual(atoms.map(atom => atom.value), [
    "#{ let parts = [from, *world*]; parts.join(\" and } still string\") }",
    "#if n > 2 [Many.] else [Few.]",
  ]);
  assert.ok(doc.textContent.startsWith("Before "));
  assert.ok(doc.textContent.endsWith(" after."));
  assert.equal(serialize(doc.toJSON(), "typst"), source);

  const map = createPositionMap(doc, source, "typst");
  for (const atom of atoms) {
    const start = source.indexOf(atom.value);
    assert.equal(map.toSource(atom.pos), start);
    assert.equal(map.toSource(atom.pos + 1), start + atom.value.length);
  }
});

test("multiline Typst code and nested else-if remain single exact objects", () => {
  const code = "#{\n  let a = [from]\n  let b = [*world*]\n  [hello ]\n  a + [ the ] + b\n}";
  const conditional = "#if n > 2 [\n  Many.\n] else if n == 2 [Exactly two.] else [\n  Few.\n]";
  const source = `Before ${code} between ${conditional} after.`;
  const ranges = scanTypstScripts(source);
  assert.deepEqual(ranges.map(range => range.value), [code, conditional]);

  const doc = toDoc(source);
  const values = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") values.push(node.attrs.value); });
  assert.deepEqual(values, [code, conditional]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("Typst script scanning ignores escaped markers, strings, and comments", () => {
  const source = String.raw`Literal \#{ not code } and "#if x [not code]" // #if y [comment]`;
  assert.deepEqual(scanTypstScripts(source), []);
});

test("Typst if scanning stops at a malformed blank-line boundary", () => {
  assert.deepEqual(scanTypstScripts("#if ready\n\n[Continue.] else [Stop.]"), []);
});
