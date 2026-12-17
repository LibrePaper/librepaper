import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { latexSpecialCallAtoms, latexTokenDeclarations } from "../../web/src/lib/prosemirror/latex-macros.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const declaration = String.raw`\NewDocumentCommand{\verbose}{t+ m}{\IfBooleanTF{#1}{#2 (verbose)}{#2}}`;
for (const call of [String.raw`\csname site-name\endcsname`, String.raw`{\global\def\samplesize{n=40}}`, String.raw`\verbose+{Long output}`, String.raw`\verbose{Short output}`]) {
  test(`special native call stays exact beside editable prose: ${call}`, () => {
    const source = `${declaration}\n\nBefore ${call} following prose.`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    const native = [];
    let from = null;
    doc.descendants((node, pos) => {
      if (node.type.name === "raw_inline") native.push(node.attrs.value);
      if (node.isText && node.text.includes("following")) from = pos + node.text.indexOf("following");
    });
    assert.equal(native.includes(call), true);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    assert.equal(Number.isInteger(from), true);
    const before = EditorState.create({ schema, doc });
    const transaction = before.tr.insertText("later", from, from + "following".length);
    const plan = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
    assert.equal(plan.reason, undefined);
    assert.equal(plan.source, source.replace("following", "later"));
  });
}
test("token signatures and incomplete special calls remain bounded", () => {
  assert.equal(latexTokenDeclarations(declaration).has("verbose"), true);
  assert.equal(latexTokenDeclarations(declaration.replace("t+ m", "t* m")).size, 0);
  for (const call of [String.raw`\csname unfinished`, String.raw`{\global\def\x{missing}`, String.raw`\verbose+{missing`]) {
    assert.equal(latexSpecialCallAtoms(call, new Set(["verbose"])).length, 0);
  }
});
