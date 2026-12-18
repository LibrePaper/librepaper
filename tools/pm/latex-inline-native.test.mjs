import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { scanInlineCode } from "../../web/src/lib/prosemirror-shared/inline-scanner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const object of [String.raw`\-`, String.raw`\tikz \draw[->] (0,0) -- (0.6,0);`, String.raw`\tikz[baseline] {\draw (0,0) -- (1,1);}`]) {
  test(`native inline object preserves adjacent prose: ${object}`, () => {
    const source = `Before ${object} after.`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    const atoms = [];
    doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
    assert.deepEqual(atoms, [object]);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const json = doc.toJSON();
    json.content[0].content[0].text = "Changed ";
    assert.equal(serialize(json, "latex"), `Changed ${object} after.`);
  });
}
test("discretionary hyphen has an unobtrusive visible representation", () => {
  assert.equal(scanInlineCode(String.raw`\-`, "latex")[0].visible, "\u00ad");
});
test("unterminated TikZ paths do not consume trailing prose", () => {
  assert.deepEqual(scanInlineCode(String.raw`Before \tikz \draw (0,0) -- (1,1) after.`, "latex"), []);
});
