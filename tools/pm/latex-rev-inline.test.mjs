import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

for (const [source, needle] of [
  [String.raw`\begin{acknowledgments}
We thank the editor and two referees.
\end{acknowledgments}`, "two referees"],
  [String.raw`\begin{enumerate*}[label=(\alph*)]\item rainfall, \item temperature, \item soil.\end{enumerate*}`, "temperature"],
  [String.raw`The model has three inputs: \begin{enumerate*}[label=(\alph*)]
\item rainfall, \item temperature, \item soil.
\end{enumerate*}`, "rainfall"],
]) test(`native wrapper text edit: ${needle}`, () => {
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const before = EditorState.create({ schema, doc });
  let from;
  doc.descendants((node, pos) => {
    if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
  });
  assert.equal(typeof from, "number");
  const tr = before.tr.insertText("replacement", from, from + needle.length);
  const plan = planTransaction({ before, after: before.apply(tr), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(plan.source, source.replace(needle, "replacement"));
});
