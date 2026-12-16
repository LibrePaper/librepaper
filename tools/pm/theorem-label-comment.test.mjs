import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{theorem}{Theorem}
\begin{document}
\begin{theorem} % dollar $ sign in the comment
  \label{thm:odd} For all $x$, the claim holds. % trailing comment
\end{theorem}
See \ref{thm:odd}.
\end{document}
`;

test("theorem label after a percent comment survives a prose edit", () => {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const map = createPositionMap(doc, source, "latex");
  let target = null;
  doc.descendants((node, pos) => {
    if (!target && node.isText && node.text.includes("claim holds")) {
      const at = node.text.indexOf("claim holds");
      target = { from: pos + at, to: pos + at + "claim holds".length };
    }
  });
  assert.ok(target);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText("statement is true", target.from, target.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "latex", map, transactions: [tr] });
  const expected = source.replace("claim holds", "statement is true");
  assert.equal(result.source, expected);
  assert.match(result.source, /\\label\{thm:odd\}/);
  assert.match(result.source, /% dollar \$ sign in the comment/);
  assert.match(result.source, /% trailing comment/);
});
