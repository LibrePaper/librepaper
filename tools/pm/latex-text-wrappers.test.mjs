import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";

for (const [source, visible] of [
  [String.raw`The sample \added[id=AB]{was extended} and \deleted{old text}.`, "The sample was extended and old text."],
  [String.raw`\lettrine[lines=2]{T}{he} sample.`, "The sample."],
  [String.raw`\epigraph{A short quotation.}{An Author}`, "A short quotation.An Author"],
]) {
  test(`editable literal wrapper: ${source}`, () => {
    const doc = parse(source, "latex");
    const texts = [];
    const visit = node => {
      assert.notEqual(node.type, "raw_inline");
      if (node.type === "text") texts.push(node.text);
      for (const child of node.content || []) visit(child);
    };
    visit(doc);
    assert.equal(texts.join(""), visible);
    assert.equal(serialize(doc, "latex"), source);
  });
}

import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

for (const command of ["epigraph", "lettrine"]) for (const needle of ["A short quotation.", "An Author"]) {
  test(`erasing ${command} argument preserves its sibling: ${needle}`, () => {
    const source = `\\${command}{A short quotation.}{An Author}`;
    const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
    });
    assert.notEqual(from, undefined);
    const tr = before.tr.delete(from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "latex",
      map: createPositionMap(doc, source, "latex"), transactions: [tr] });
    assert.equal(plan.reason, undefined);
    assert.equal(plan.source, source.replace(needle, ""));
  });
}
