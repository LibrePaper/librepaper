import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";
for (const source of ["The constant $c$ <const> is defined in the text.", "$ x = y $\n<odd-label>"]) {
  test(`math retains native label: ${source}`, () => {
    const doc = parse(source, "typst");
    assert.equal(serialize(doc, "typst"), source);
    let atom;
    const visit = node => { if (["math_inline", "math_display"].includes(node.type)) atom = node; for (const child of node.content || []) visit(child); };
    visit(doc);
    assert.ok(atom);
    atom.attrs.value += " + z";
    assert.equal(serialize(doc, "typst"), source.replace("$" + (atom.type === "math_display" ? " " : "") + atom.attrs.originalValue, match => match + " + z"));
  });
}
