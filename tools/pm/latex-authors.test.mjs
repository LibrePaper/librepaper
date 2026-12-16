import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
test("LaTeX article authors render in order and edit only names before nested thanks", () => {
  const source = String.raw`\documentclass{article}
\title{Research}
\author{Ada Example\thanks{Department. \href{mailto:ada@example.org}{email}} \and Bob Writer}
\begin{document}
\maketitle
Body.
\end{document}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.deepEqual(doc.content.content.filter(node => node.type.name === "metadata_field").map(node => node.textContent), ["Ada Example", "Bob Writer"]);
  assert.equal(doc.firstChild.type.name, "metadata_title");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const target = "Ada Example";
  let range;
  doc.descendants((node, pos, parent) => {
    if (!range && node.isText && parent.type.name === "metadata_field" && node.text === target) range = { from: pos, to: pos + node.nodeSize };
  });
  assert(range);
  const map = createPositionMap(doc, source, "latex");
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("Ada Example ", range.from, range.to);
  const result = planTransaction({ before: state, after: state.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.source, source.replace("Ada Example", "Ada Example "));
  assert(result.source.includes(String.raw`\thanks{Department. \href{mailto:ada@example.org}{email}}`));
});
