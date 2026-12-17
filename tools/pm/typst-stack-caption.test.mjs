import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(source, needle, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText && node.text.includes(needle)) {
      const at = node.text.indexOf(needle);
      range = { from: pos + at, to: pos + at + needle.length };
    }
  });
  assert.ok(range, `expected editable text ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("literal stack figure captions edit without changing their opaque drawing", () => {
  for (const newline of ["\n", "\r\n"]) {
    const figure = `#figure(
  stack(rect(height: 6cm), rect(height: 6cm)),
  caption: [A tall figure that may break.],
)`.replaceAll("\n", newline);
    const source = `#show figure: set block(breakable: true)${newline}${newline}${figure}${newline}${newline}After.`;
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    let raw = null;
    doc.descendants(node => { if (node.type.name === "figure") raw = node.attrs.raw; });
    assert.equal(raw, figure + newline);
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    const edited = editText(source, "A tall figure that may break.", "A shorter caption.");
    assert.equal(edited, source.replace("A tall figure that may break.", "A shorter caption."));
    assert.equal(editText(edited, "After.", "Later."), edited.replace("After.", "Later."));
  }
});
