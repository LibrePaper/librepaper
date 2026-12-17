import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { scanTypstScripts } from "../../web/src/lib/prosemirror/typst-script.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const loop of [
  '#while n < 10 {\n  n = (n * 2) - 1\n  (n,)\n}',
  '#context for h in query(heading) [\n  #h.body on page #counter(page).at(h.location()).first() \\\n]',
  '#context for x in ("[", "{") [#x]',
]) {
  test(`Typst loop preserves its entire source: ${loop.split("\n")[0]}`, () => {
    const source = `Before stays.\n\n${loop}\n\nAfter stays.\n`;
    assert.deepEqual(scanTypstScripts(source).map(range => range.value), [loop]);
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    const atoms = [];
    doc.descendants(node => { if (node.type.name === "raw_block") atoms.push(node.attrs.value.trim()); });
    assert.deepEqual(atoms, [loop]);
    assert.ok(doc.textContent.includes("Before stays."));
    assert.ok(doc.textContent.includes("After stays."));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  });
}

test("incomplete loop headers do not consume a following paragraph", () => {
  assert.deepEqual(scanTypstScripts('#while ready\n\n[Next paragraph]'), []);
});


test("loops beside inline prose stay bounded inline atoms", () => {
  const loop = '#while n < 10 { n += 1; n }';
  const source = `Before ${loop} after.`;
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const atoms = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  assert.deepEqual(atoms, [loop]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("loop-like function names are not scripting loops", () => {
  assert.deepEqual(scanTypstScripts('#for-each(items) [Body]'), []);
});


test("plain for loops remain on their existing parser path", () => {
  assert.deepEqual(scanTypstScripts('#for x in (1, 2) [#x]'), []);
});


test("standalone parenthesized method expression is a block; adjacent prose stays inline", () => {
  const expression = '#(1, 2).zip((3, 4))';
  const source = `Before stays.\n\n${expression}\n\nAfter stays.\n`;
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const blocks = [];
  doc.descendants(node => { if (node.type.name === "raw_block") blocks.push(node.attrs.value.trim()); });
  assert.deepEqual(blocks, [expression]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const inlineSource = `Before ${expression} after.`;
  const inlineDoc = schema.nodeFromJSON(parse(inlineSource, "typst"));
  const atoms = [];
  inlineDoc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  assert.deepEqual(atoms, [expression]);
  assert.equal(serialize(inlineDoc.toJSON(), "typst"), inlineSource);
});
