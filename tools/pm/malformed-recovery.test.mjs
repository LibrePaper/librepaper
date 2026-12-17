import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { history, undo } from "prosemirror-history";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { protect } from "../../web/src/lib/prosemirror/opaque.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

function textRange(doc, expected) {
  let result = null;
  doc.descendants((node, pos) => {
    if (!result && node.isText && node.text.includes(expected)) {
      const offset = node.text.indexOf(expected);
      result = { from: pos + offset, to: pos + offset + expected.length };
    }
  });
  assert.ok(result, `expected editable text ${JSON.stringify(expected)}`);
  return result;
}

function editAndUndo(source, format, beforeText, afterText) {
  const doc = docFor(source, format);
  const state = EditorState.create({ schema, doc, plugins: [history()] });
  const range = textRange(doc, beforeText);
  const edit = state.tr.insertText(afterText, range.from, range.to);
  const edited = state.apply(edit);
  const mapped = planTransaction({
    before: state, after: edited, source, format,
    map: createPositionMap(doc, source, format), transactions: [edit],
  });
  assert.equal(mapped.reason, undefined);
  const expected = source.replace(beforeText, afterText);
  assert.equal(mapped.source, expected);
  assert.equal(serialize(docFor(expected, format).toJSON(), format), expected);

  let inverse;
  assert(undo(edited, transaction => { inverse = transaction; }));
  const undone = edited.apply(inverse);
  const undonePlan = planTransaction({
    before: edited, after: undone, source: expected, format,
    map: createPositionMap(docFor(expected, format), expected, format), transactions: [inverse],
  });
  assert.equal(undonePlan.reason, undefined);
  assert.equal(undonePlan.source, source);
  return { doc, expected };
}

test("unterminated LaTeX argument is opaque only through its first blank line", () => {
  const source = String.raw`\begin{document}
\unknown{unfinished

Keep this paragraph.
\end{document}`;
  const { doc, expected } = editAndUndo(source, "latex", "Keep this paragraph.", "Keep that paragraph.");
  let malformed;
  doc.descendants(node => {
    if (node.type.name === "raw_block" && node.attrs.value.includes(String.raw`\unknown`)) malformed = node.attrs.value;
  });
  assert.ok(malformed);
  assert(malformed.includes(String.raw`\unknown{unfinished`));
  assert(!malformed.includes("Keep this paragraph."));
  assert.equal(serialize(docFor(expected, "latex").toJSON(), "latex"), expected);
});

test("unterminated Typst call is opaque only through its first blank line", () => {
  const source = `#unknown(unfinished\r\n  still inside\r\n\r\nKeep this paragraph.\r\n`;
  const { doc, expected } = editAndUndo(source, "typst", "Keep this paragraph.", "Keep that paragraph.");
  let malformed;
  doc.descendants(node => {
    if (node.type.name === "raw_block" && node.attrs.value.includes("#unknown")) malformed = node.attrs.value;
  });
  assert.ok(malformed);
  assert(malformed.includes("#unknown(unfinished\r\n  still inside\r\n\r\n"));
  assert(!malformed.includes("Keep this paragraph."));
  assert.equal(serialize(docFor(expected, "typst").toJSON(), "typst"), expected);
});

test("balanced multiline arguments and environments retain blank lines", () => {
  const latex = String.raw`\unknown{first line

second line}

After.`;
  const typst = `#unknown(first line\r\n\r\nsecond line)\r\n\r\nAfter.`;
  const environment = String.raw`\begin{quote}
First paragraph.

Second paragraph.
\end{quote}`;
  for (const [source, format] of [[latex, "latex"], [typst, "typst"]]) {
    const doc = docFor(source, format);
    assert.equal(doc.childCount, 2);
    assert.equal(doc.firstChild.type.name, "raw_block");
    assert.equal(doc.lastChild.textContent, "After.");
  }
  assert.deepEqual(protect(latex, "latex").map(item => item.text).join(""), latex);
  assert.deepEqual(protect(typst, "typst").map(item => item.text).join(""), typst);
  assert.deepEqual(protect(environment, "latex").map(item => item.text).join(""), environment);
  assert.equal(serialize(docFor(latex, "latex").toJSON(), "latex"), latex);
  assert.equal(serialize(docFor(typst, "typst").toJSON(), "typst"), typst);
  assert.equal(serialize(docFor(environment, "latex").toJSON(), "latex"), environment);
});
