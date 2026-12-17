import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({nodes: nodeSpecs, marks: markSpecs});

function typeCharacterByCharacter(source, format, target, suffix) {
  let current = source;
  let live = null;
  for (let index = 0; index < suffix.length; index++) {
    const needle = target + suffix.slice(0, index);
    const doc = schema.nodeFromJSON(parse(current, format));
    const before = live ?? EditorState.create({schema, doc});
    let caret = null;
    doc.descendants((node, pos) => {
      if (caret == null && node.isText && node.text.includes(needle)) {
        caret = pos + node.text.indexOf(needle) + needle.length;
      }
    });
    assert.notEqual(caret, null, `${format}: expected editable list text ending with ${JSON.stringify(needle)}`);
    const transaction = before.tr.insertText(suffix[index], caret);
    const after = before.apply(transaction);
    const plan = planTransaction({
      before, after, source: current, format,
      map: createPositionMap(doc, current, format), transactions: [transaction],
    });
    assert.equal(plan.reason, undefined, `${format}: rejected character ${JSON.stringify(suffix[index])}`);
    live = after;
    current = plan.source;
  }
  return current;
}

for (const format of ["markdown", "quarto"]) {
  test(`${format} list item keeps a typed trailing space mapped for following characters`, () => {
    const source = "- Structured list sentence.\n";
    assert.equal(
      typeCharacterByCharacter(source, format, "Structured list sentence.", " Suggested"),
      "- Structured list sentence. Suggested\n",
    );
  });

  for (const [name, newline, indent] of [["nested", "\n", "  "], ["nested CRLF", "\r\n", "  "], ["deeply nested CRLF", "\r\n", "    "]]) {
    test(`${format} ${name} item keeps trailing spaces mapped`, () => {
      const source = ["- Parent", ...(indent.length === 4 ? ["  - Child"] : []), `${indent}- Structured list sentence.`].join(newline) + newline;
      const expected = ["- Parent", ...(indent.length === 4 ? ["  - Child"] : []), `${indent}- Structured list sentence. Suggested`].join(newline) + newline;
      assert.equal(
        typeCharacterByCharacter(source, format, "Structured list sentence.", " Suggested"),
        expected,
      );
    });
  }
}
