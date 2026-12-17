import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("literal LaTeX box commands retain native wrappers and expose their prose", () => {
  const cases = [
    [String.raw`Default value \fbox{0.05} in this model.`, "fbox", "0.05", []],
    [String.raw`Status: \framebox[3cm][c]{Pending}.`, "framebox", "Pending", ["3cm", "c"]],
    [String.raw`The coefficient is \colorbox{yellow!30}{significant at 5\%}.`, "colorbox", "significant at 5%", ["yellow!30"]],
    [String.raw`\fcolorbox{red}{yellow!10}{Warning: sample is small}`, "fcolorbox", "Warning: sample is small", ["red", "yellow!10"]],
    [String.raw`The legend is \scalebox{0.8}{small but readable}.`, "scalebox", "small but readable", ["0.8"]],
  ];
  for (const [source, variant, visible, args] of cases) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const wrapped = [];
    doc.descendants(node => {
      const mark = node.marks?.find(item => item.type.name === "latex_box");
      if (mark) wrapped.push({ text: node.isText ? node.text : node.attrs.value, variant: mark.attrs.variant, args: JSON.parse(mark.attrs.args) });
    });
    assert.equal(wrapped.map(item => item.text).join(""), visible);
    assert(wrapped.length > 0);
    assert(wrapped.every(item => item.variant === variant && JSON.stringify(item.args) === JSON.stringify(args)));
  }
});

test("editing text inside a colored box keeps its escaped percent and arguments", () => {
  const source = String.raw`\colorbox{yellow!30}{significant at 5\%}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText && node.text === "significant at 5") range = { from: pos, to: pos + node.nodeSize };
  });
  assert(range);
  const map = createPositionMap(doc, source, "latex");
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText("meaningful at 5", range.from, range.to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.source, String.raw`\colorbox{yellow!30}{meaningful at 5\%}`);
});

test("adjacent standalone boxes parse as separate editable wrappers", () => {
  const source = String.raw`\fbox{alpha}\fbox{beta}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const wrappers = [];
  doc.descendants(node => {
    const mark = node.marks?.find(item => item.type.name === "latex_box");
    if (mark) wrappers.push([node.text, mark.attrs.variant]);
  });
  assert.deepEqual(wrappers, [["alpha", "fbox"], ["beta", "fbox"]]);
});

test("unsupported or malformed box arguments remain raw", () => {
  for (const source of [String.raw`\fbox{\emph{nested}}`, String.raw`\scalebox{\width}{Text}`, String.raw`\framebox[3cm]{unfinished`]) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    let hasBoxMark = false;
    doc.descendants(node => { hasBoxMark ||= node.marks?.some(mark => mark.type.name === "latex_box") || false; });
    assert.equal(hasBoxMark, false);
  }
});
