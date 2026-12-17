import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { visibleInlineText } from "../../web/src/lib/prosemirror/escaped-text.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const [body, needle, opaque] of [
  ["#ellipse[\n  #set align(center)\n  Automatically sized\n  to fit the content.\n]", "Automatically", ""],
  ["#context [\n  I am located at\n  #here().position()\n]", "located", "#here().position()"],
  ["#context [Output target: #target()]", "Output", "#target()"],
]) {
  for (const newline of ["\n", "\r\n"]) {
    test(`literal markup edits retain native context ${body} ${JSON.stringify(newline)}`, () => {
      const source = `Before.\n\n${body}\n\nAfter.`.replaceAll("\n", newline);
      const doc = schema.nodeFromJSON(parse(source, "typst"));
      assert.equal(serialize(doc.toJSON(), "typst"), source);
      let from = null;
      const atoms = [];
      doc.descendants((node, pos) => {
        if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
        if (node.type.name === "raw_inline") atoms.push(node.attrs.value);
      });
      assert.equal(Number.isInteger(from), true);
      if (opaque) assert.equal(atoms.includes(opaque), true);
      const before = EditorState.create({ schema, doc });
      const transaction = before.tr.insertText("Changed", from, from + needle.length);
      const plan = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [transaction] });
      assert.equal(plan.reason, undefined);
      assert.equal(plan.source, source.replace(needle, "Changed"));
    });
  }
}
test("context programs remain source only", () => {
  for (const source of ["#context { let x = 1; x }", "#context [#let x = 1\n#x]", "#ellipse[#for x in (1, 2) [#x]]"]) {
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    assert.equal(doc.child(0).type.name, "raw_block");
  }
});

test("escaped hash prose stays editable after clearing and retyping the literal body", () => {
  for (const wrapper of [value => `#context [${value}]`, value => `#ellipse[\n#set align(center)\n${value}\n]`]) {
    let source = wrapper("Literal text");
    const edit = (needle, replacement) => {
      const doc = schema.nodeFromJSON(parse(source, "typst"));
      let from = 1;
      if (needle) doc.descendants((node, pos) => { if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle); });
      assert.equal(doc.child(0).type.name, "paragraph");
      const before = EditorState.create({ schema, doc });
      const transaction = before.tr.insertText(replacement, from, from + needle.length);
      const plan = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [transaction] });
      assert.equal(plan.reason, undefined);
      source = plan.source;
      assert.equal(serialize(parse(source, "typst"), "typst"), source);
      return schema.nodeFromJSON(parse(source, "typst"));
    };
    const visible = doc => visibleInlineText(doc, 0, doc.content.size, "typst");
    assert.equal(visible(edit("Literal text", "# literal")), "# literal");
    assert.equal(source, wrapper("\\# literal"));
    assert.equal(visible(edit("# literal", "")), "");
    assert.equal(source, wrapper(""));
    assert.equal(edit("", "Retyped").textContent, "Retyped");
    assert.equal(source, wrapper("Retyped"));
    assert.equal(edit("Retyped", "Revised").textContent, "Revised");
    assert.equal(source, wrapper("Revised"));
  }
});

for (const call of ["#target(Zq)", "#here().position(Zq)"]) {
  test(`edited native call remains opaque inside literal context: ${call}`, () => {
    const source = `#context [Output: ${call}]`;
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    const atoms = [];
    doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
    assert.equal(doc.child(0).type.name, "paragraph");
    assert.equal(atoms.includes(call), true);
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  });
}
