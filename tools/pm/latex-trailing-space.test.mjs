import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function typeWordAfterSpace(source, target, word) {
  let current = source, live;
  for (let index = 0; index < word.length; index++) {
    const character = word[index];
    const needle = target + word.slice(0, index);
    const parsed = parse(current, "latex");
    const item = parsed.content[0]?.content?.[0];
    if (item?.type === "list_item" && item.content[0].attrs.trailing === " ") {
      item.content[0].content[0].text += " ";
      item.content[0].attrs.trailing = "";
    }
    const doc = schema.nodeFromJSON(parsed);
    const before = live ?? EditorState.create({ schema, doc });
    let caret = null;
    doc.descendants((node, pos) => {
      if (caret == null && node.isText && node.text.includes(needle)) {
        const at = node.text.indexOf(needle);
        caret = pos + at + needle.length;
      }
    });
    assert.notEqual(caret, null, `expected editable target ending in ${JSON.stringify(needle)}`);
    const transaction = before.tr.insertText(character, caret);
    const after = before.apply(transaction);
    const plan = planTransaction({
      before, after, source: current, format: "latex",
      map: createPositionMap(doc, current, "latex"), transactions: [transaction],
    });
    assert.equal(plan.reason, undefined);
    live = after;
    current = plan.source;
  }
  return current;
}

const space = " ";
const separator = "\n";
const cases = [
  ["layout prose", ["\\begin{center}", `Units${space}`, "\\end{center}"].join(separator), `Units${space}`, "next", "Units next"],
  ["Beamer block prose", ["\\begin{frame}{Results}", "\\begin{block}{Notes}", `Units${space}`, "\\end{block}", "\\end{frame}"].join(separator), `Units${space}`, "next", "Units next"],
  ["algorithm directive", ["\\begin{algorithm}", "\\caption{Procedure}", "\\begin{algorithmic}", `\\State Units${space}`, "\\end{algorithmic}", "\\end{algorithm}"].join(separator), `Units${space}`, "next", "Units next"],
  ["list item prose", ["\\begin{itemize}", `\\item Units${space}`, "\\end{itemize}"].join(separator), `Units${space}`, "next", "Units next"],
];

for (const [name, source, target, word, expected] of cases) {
  test(`character-by-character typing after a trailing space stays mapped in ${name}`, () => {
    const updated = typeWordAfterSpace(source, target, word);
    assert.equal(updated, source.replace(target, expected));
  });
}
