import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { scanInlineCode } from "../../web/src/lib/prosemirror-shared/inline-scanner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function codeAtoms(doc) {
  const found = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "raw_inline" && scanInlineCode(node.attrs.value, "latex").some(span => span.code && span.from === 0 && span.to === node.attrs.value.length)) {
      const span = scanInlineCode(node.attrs.value, "latex").find(item => item.code && item.from === 0 && item.to === node.attrs.value.length);
      found.push({ node, pos, visible: span.visible });
    }
  });
  return found;
}

test("fancyvrb Verb delimiters stay one exact visible code atom", () => {
  const source = String.raw`Use \Verb|summary()| to print the coefficient table.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const atoms = codeAtoms(doc);
  assert.deepEqual(atoms.map(({ node, visible }) => [node.attrs.value, visible]), [
    [String.raw`\Verb|summary()|`, "summary()"],
  ]);
  assert.equal(serialize(doc.toJSON(), "latex"), source);

  const map = createPositionMap(doc, source, "latex");
  for (const { node, pos } of atoms) {
    const from = map.toSource(pos, -1);
    const to = map.toSource(pos + node.nodeSize, 1);
    assert.equal(source.slice(from, to), node.attrs.value);
  }
});

test("brace-delimited lstinline supports balanced code braces and preserves source mapping", () => {
  const source = String.raw`The formula is \lstinline{y ~ x + z} in this example. Use \lstinline{list(a = {1})} for a named list.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const atoms = codeAtoms(doc);
  assert.deepEqual(atoms.map(({ node, visible }) => [node.attrs.value, visible]), [
    [String.raw`\lstinline{y ~ x + z}`, "y ~ x + z"],
    [String.raw`\lstinline{list(a = {1})}`, "list(a = {1})"],
  ]);
  assert.equal(serialize(doc.toJSON(), "latex"), source);

  const map = createPositionMap(doc, source, "latex");
  for (const { node, pos } of atoms) {
    const from = map.toSource(pos, -1);
    const to = map.toSource(pos + node.nodeSize, 1);
    assert.equal(source.slice(from, to), node.attrs.value);
  }
});

test("literal code contents do not open other LaTeX syntax, while malformed braces stay unparsed", () => {
  const source = String.raw`Try \lstinline{\mystery{a_b} $x$} safely.`;
  const spans = scanInlineCode(source, "latex");
  assert.deepEqual(spans.map(({ value, visible }) => [value, visible]), [
    [String.raw`\lstinline{\mystery{a_b} $x$}`, String.raw`\mystery{a_b} $x$`],
  ]);
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(codeAtoms(doc).length, 1);

  const malformed = String.raw`Try \lstinline{y} and then \lstinline{open`;
  const malformedDoc = schema.nodeFromJSON(parse(malformed, "latex"));
  assert.equal(serialize(malformedDoc.toJSON(), "latex"), malformed);
  assert.equal(codeAtoms(malformedDoc).length, 0);
});
