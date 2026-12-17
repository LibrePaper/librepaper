import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { formattingMark, removesEmptyWrapper } from "../../web/src/lib/prosemirror/wrappers.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const [source, removes] of [
  [String.raw`\textbf{Text}`, true],
  [String.raw`\epigraph{Text}{Author}`, false],
  [String.raw`\lettrine{T}{ext}`, false],
  [String.raw`\hypertarget{identity}{Text}`, false],
  [String.raw`\todo[inline]{Text}`, true],
]) test(`adapter declares empty behavior for ${source}`, () => {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const marks = [];
  doc.descendants(node => { for (const mark of node.marks) if (formattingMark(mark)) marks.push(mark); });
  assert.equal(marks.length > 0, true);
  assert.equal(marks.every(mark => removesEmptyWrapper(mark) === removes), true);
});
test("ordinary text styles retain their structural wrapper policy", () => {
  const mark = schema.marks.text_style.create({ args: "size:small" });
  assert.equal(formattingMark(mark), false);
  assert.equal(removesEmptyWrapper(mark), false);
});
