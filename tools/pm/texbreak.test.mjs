import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const load = source => schema.nodeFromJSON(parse(source, "latex"));
const locate = (doc, needle) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const offset = node.text.indexOf(needle);
    if (offset >= 0) found = { from: pos + offset, to: pos + offset + needle.length };
  });
  assert(found, `missing text: ${needle}`);
  return found;
};
const breaks = doc => {
  const out = [];
  doc.descendants(node => { if (node.type.name === "hard_break") out.push({ raw: node.attrs.raw, marks: node.marks.map(mark => mark.type.name) }); });
  return out;
};
// Applies one edit (a function of the state) and returns the planned native source.
function plan(source, edit) {
  const doc = load(source);
  const state = EditorState.create({ schema, doc });
  const transaction = edit(state.tr, doc);
  const result = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format: "latex",
    map: createPositionMap(doc, source, "latex"),
    transactions: [transaction],
  });
  assert.equal(result.reason, undefined, "latex edit should be accepted");
  return result.source;
}
const replaceWord = (source, needle, replacement) => plan(source, tr => {
  const range = locate(tr.doc, needle);
  return tr.insertText(replacement, range.from, range.to);
});

test("fixture line break is an atom and words on both sides edit around it", () => {
  const source = "\\documentclass{article}\n\\begin{document}\n\nBefore stays.\n\nRainfall and yield\\\\\nare measured by county.\n\nAfter stays.\n\n\\end{document}\n";
  const doc = load(source);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  doc.descendants(node => assert.ok(!(node.isText && node.text.includes("\\\\")), "no text node holds the break"));
  assert.deepEqual(breaks(doc), [{ raw: "\\\\\n", marks: [] }]);
  assert.equal(replaceWord(source, "Rainfall", "Heavy rainfall"), source.replace("Rainfall", "Heavy rainfall"));
  assert.equal(replaceWord(source, "measured", "recorded"), source.replace("measured", "recorded"));
});

test("star, dimension and newline breaks keep their exact trailing source", () => {
  const source = "Alpha\\\\*\nBeta\\\\[2pt] gamma\\newline{} delta\\\\[see note] end\n";
  const doc = load(source);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.deepEqual(breaks(doc).map(item => item.raw), ["\\\\*\n", "\\\\[2pt] ", "\\newline{} ", "\\\\"]);
  assert.match(doc.textContent, /\[see note\] end/);
});

test("escaped percent and repeated backslashes are tokenized from the left", () => {
  const source = "a\\\\%b\n and 50\\%\\\\ done\n";
  const doc = load(source);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.deepEqual(breaks(doc).map(item => item.raw), ["\\\\ ", "\\\\ "]);
  const literals = [];
  doc.descendants(node => { if (node.type.name === "literal") literals.push(node.attrs.raw); });
  assert.deepEqual(literals, ["\\%"]);

  const doubled = "x\\\\\\\\y\n";
  assert.deepEqual(breaks(load(doubled)).map(item => item.raw), ["\\\\", "\\\\"]);
  assert.equal(serialize(load(doubled).toJSON(), "latex"), doubled);
});

test("CRLF stays inside the break atom", () => {
  const source = "one\\\\\r\ntwo\n";
  assert.deepEqual(breaks(load(source)).map(item => item.raw), ["\\\\\r\n"]);
  assert.equal(serialize(load(source).toJSON(), "latex"), source);
});

test("a break inside \\textbf stays editable with the bold mark", () => {
  const source = "Lead \\textbf{bold \\\\ word} tail\n";
  assert.deepEqual(breaks(load(source)), [{ raw: "\\\\ ", marks: ["strong"] }]);
  assert.equal(replaceWord(source, "Lead", "Start"), source.replace("Lead", "Start"));
  assert.equal(replaceWord(source, "word", "line"), source.replace("word", "line"));
});

test("math and verbatim backslashes never become breaks", () => {
  const source = "Math $a \\\\ b$ and \\verb|\\\\| here\n";
  assert.deepEqual(breaks(load(source)), []);
  assert.equal(serialize(load(source).toJSON(), "latex"), source);
});

test("deleting only the break node removes its source bytes", () => {
  const source = "Rainfall and yield\\\\\nare measured.\n";
  const result = plan(source, (tr, doc) => {
    let at = null;
    doc.descendants((node, pos) => { if (node.type.name === "hard_break") at = { from: pos, to: pos + node.nodeSize }; });
    return tr.delete(at.from, at.to);
  });
  assert.equal(result, source.replace("yield\\\\\nare", "yieldare"));
});
