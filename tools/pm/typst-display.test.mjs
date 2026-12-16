import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const parseDoc = (source) => schema.nodeFromJSON(parse(source, "typst"));

function findDisplay(doc, occurrence = 0) {
  let found = null, seen = 0;
  doc.descendants((node, pos) => {
    if (!found && node.type.name === "math_display" && seen++ === occurrence) found = { node, pos };
  });
  assert.ok(found, `missing display equation ${occurrence}`);
  return found;
}

test("embedded Typst display equations retain prose, punctuation, label, and exact position mapping", () => {
  const source = "Before stays. The integral is $ integral_0^1 x^2 dif x = 1 / 3 $ <eq-area>, as shown after.\n";
  const doc = parseDoc(source);
  assert.deepEqual(doc.content.content.map(node => node.type.name), ["paragraph", "math_display", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const math = findDisplay(doc);
  assert.equal(math.node.attrs.label, "eq-area");
  const map = createPositionMap(doc, source, "typst");
  const before = source.indexOf("Before");
  const after = source.indexOf("after.");
  assert.equal(map.toVisual(before), 1);
  assert.ok(map.toVisual(after) != null);

  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.setNodeMarkup(math.pos, undefined, {
    ...math.node.attrs,
    value: "integral_0^1 x^2 dif x = 2 / 3",
  });
  const afterState = state.apply(transaction);
  const result = planTransaction({
    before: state,
    after: afterState,
    source,
    format: "typst",
    map,
    transactions: [transaction],
  });
  assert.equal(result.source, source.replace("1 / 3", "2 / 3"));
});

test("same-line Typst equations with operators and punctuation stay independently editable", () => {
  const source = "$ f: A -> B quad x |-> x^2 $ and $ p => q $.\n";
  const doc = parseDoc(source);
  assert.deepEqual(doc.content.content.map(node => node.type.name), ["math_display", "paragraph", "math_display", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const math = findDisplay(doc, 1);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.setNodeMarkup(math.pos, undefined, {
    ...math.node.attrs,
    value: "p => r",
  });
  const result = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format: "typst",
    map: createPositionMap(doc, source, "typst"),
    transactions: [transaction],
  });
  assert.equal(result.source, source.replace("p => q", "p => r"));
});

test("display math in Typst functions remains inside its protected native owner", () => {
  const source = '#figure(image("plot.svg"), caption: [$ x + y $]) <fig-a>\n';
  const doc = parseDoc(source);
  assert.equal(doc.childCount, 1);
  assert.equal(doc.firstChild.type.name, "figure");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("multiline Typst block keeps its nested list together and editable", () => {
  const source = "#block[\n  + First.\n  + Second.\n]\n";
  const doc = parseDoc(source);
  assert.equal(doc.childCount, 1);
  assert.equal(doc.firstChild.type.name, "container");
  assert.equal(doc.firstChild.attrs.environment, "block");
  const list = doc.firstChild.content.content.find(node => node.type.name === "ordered_list");
  assert.equal(list?.childCount, 2);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});
