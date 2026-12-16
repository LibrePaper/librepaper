import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

function locateText(doc, needle) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.isText) {
      const at = node.text.indexOf(needle);
      if (at >= 0) found = { from: pos + at, to: pos + at + needle.length, node, offset: at };
    }
  });
  assert.ok(found, `missing text ${needle}`);
  return found;
}

test("nested LaTeX marks preserve native order across sibling text runs", () => {
  const source = String.raw`\begin{document}
This is \textbf{\emph{very} important} to the \textit{main \textbf{claim}}.
\end{document}`;
  const doc = docFor(source, "latex");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const very = locateText(doc, "very");
  const important = locateText(doc, "important");
  assert.deepEqual(very.node.marks.map(mark => mark.type.name), ["strong", "em"]);
  assert.deepEqual(very.node.marks.map(mark => mark.attrs.sourceOrder), [0, 1]);
  assert.equal(important.node.marks.length, 1);
  const stableSource = source.replace("This is ", "A newly longer lead is ");
  const stableDoc = docFor(stableSource, "latex");
  assert.equal(locateText(stableDoc, "very").node.marks.find(mark => mark.type.name === "strong").attrs.sourceId,
    very.node.marks.find(mark => mark.type.name === "strong").attrs.sourceId);

  const map = createPositionMap(doc, source, "latex");
  assert.equal(map.toSource(very.from), source.indexOf("very"));
  assert.equal(map.toSource(important.from), source.indexOf("important"));
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("quite", very.from, very.to);
  const result = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format: "latex",
    map,
    transactions: [transaction],
  });
  assert.equal(result.source, source.replace("very", "quite"));
});

test("Typst native and markup emphasis can nest in either source order", () => {
  const source = "A *strong _and emphasised_ span* beside #emph[italic with *bold* inside].";
  const doc = docFor(source, "typst");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const nested = locateText(doc, "and emphasised");
  assert.deepEqual(nested.node.marks.map(mark => mark.type.name), ["strong", "em"]);
  assert.deepEqual(nested.node.marks.map(mark => mark.attrs.sourceOrder), [0, 1]);
  const reverse = locateText(doc, "bold");
  assert.deepEqual(reverse.node.marks.map(mark => mark.type.name), ["strong", "em"]);
  assert.deepEqual(reverse.node.marks.map(mark => mark.attrs.sourceOrder), [1, 0]);

  const map = createPositionMap(doc, source, "typst");
  assert.equal(map.toSource(nested.from), source.indexOf("and emphasised"));
  assert.equal(map.toSource(reverse.from), source.indexOf("bold"));
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("italic", reverse.from, reverse.to);
  const result = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format: "typst",
    map,
    transactions: [transaction],
  });
  assert.equal(result.source, source.replace("bold", "italic"));
});

test("unsupported nested inline atoms keep the enclosing wrapper opaque", () => {
  const source = String.raw`\textbf{bold \unknown{argument}}`;
  const doc = parse(source, "latex");
  assert.equal(doc.content[0].content[0].type, "raw_inline");
  assert.equal(doc.content[0].content[0].attrs.value, source);
  assert.equal(serialize(doc, "latex"), source);
});
