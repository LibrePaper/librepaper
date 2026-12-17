import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function deleteAtom(source, format, type, raw) {
  const doc = schema.nodeFromJSON(parse(source, format));
  const map = createPositionMap(doc, source, format);
  let pos = null;
  doc.descendants((node, at) => {
    if (pos == null && node.type.name === type && node.attrs.raw === raw) pos = at;
  });
  assert.notEqual(pos, null, `expected ${type} atom ${raw}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.delete(pos, pos + doc.nodeAt(pos).nodeSize);
  return planTransaction({ before, after: before.apply(tr), source, format, map, transactions: [tr] });
}

const citationTitle = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{theorem}{Theorem}
\begin{document}
\begin{theorem}[\cite{smith2020}]
  The bound of \cite[Section~3]{jones2019} is sharp.
\end{theorem}
\end{document}`;

test("deleting the only citation from a theorem title preserves the optional brackets", () => {
  const doc = schema.nodeFromJSON(parse(citationTitle, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), citationTitle);
  const edited = deleteAtom(citationTitle, "latex", "citation", "\\cite{smith2020}");
  assert.equal(edited.source, citationTitle.replace("\\cite{smith2020}", ""));
});

const nestedList = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{theorem}{Theorem}
\begin{document}
\begin{theorem}
  The following are equivalent:
  \begin{enumerate}
    \item $A$ is invertible;
    \item $\det A \neq 0$;
    \item $0$ is not an eigenvalue of $A$.
  \end{enumerate}
\end{theorem}
\end{document}`;

test("deleting inline math at the start of theorem list items preserves item text", () => {
  assert.equal(serialize(schema.nodeFromJSON(parse(nestedList, "latex")).toJSON(), "latex"), nestedList);
  const first = deleteAtom(nestedList, "latex", "math_inline", "$A$");
  assert.equal(first.source, nestedList.replace("$A$", ""));
  const third = deleteAtom(nestedList, "latex", "math_inline", "$0$");
  assert.equal(third.source, nestedList.replace("$0$", ""));
});
