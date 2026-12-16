import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("Typst text styles render a protected function as a styled inline atom", () => {
  const source = "#align(center)[\n  #text(size: 18pt, weight: \"bold\")[#title()]\n]";
  const json = parse(source, "typst");
  const doc = schema.nodeFromJSON(json);
  let atom = null, atomPos = null;
  doc.descendants((node, pos) => {
    if (node.type.name === "raw_inline") { atom = node; atomPos = pos; }
  });

  assert.ok(atom);
  assert.equal(atom.attrs.value, "#title()");
  assert.equal(atom.marks.length, 1);
  assert.equal(atom.marks[0].type.name, "text_style");
  assert.equal(atom.marks[0].attrs.args, 'size: 18pt, weight: "bold"');
  assert.equal(serialize(doc.toJSON(), "typst"), source);

  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(atomPos), source.indexOf("#title()"));
  assert.equal(map.toSource(atomPos + atom.nodeSize, -1), source.indexOf("#title()") + "#title()".length);
});
