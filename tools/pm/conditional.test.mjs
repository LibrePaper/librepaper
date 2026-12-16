import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editAt(source, at) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const map = createPositionMap(doc, source, "latex");
  const from = map.toVisual(at, 1), to = map.toVisual(at + 3, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText("new", from, to);
  return planTransaction({ before, after: before.apply(tr), source, format: "latex", map, transactions: [tr] });
}

test("conditional branches retain delimiters and exact whitespace when repeated text is edited", () => {
  const source = String.raw`\documentclass{article}
\usepackage{ifthen}
\begin{document}
\ifthenelse{\equal{\draft}{true}}{  Shared old text.\n}{\tShared old text.  }
\end{document}
`;
  // Convert fixture escapes into the intended native whitespace in branch bodies.
  const native = source.replace("\\n}", "\n}").replace("\\tShared", "\tShared");
  assert.equal(serialize(parse(native, "latex"), "latex"), native);
  const first = native.indexOf("old");
  const second = native.indexOf("old", first + 1);
  const one = editAt(native, first);
  assert.equal(one.source, native.slice(0, first) + "new" + native.slice(first + 3));
  const nextSource = one.source;
  const secondAt = nextSource.indexOf("old", first + 1);
  const two = editAt(nextSource, secondAt);
  assert.equal(two.source, nextSource.slice(0, secondAt) + "new" + nextSource.slice(secondAt + 3));
  assert.match(two.source, /\{  Shared new text\.\n\}\{\tShared new text\.  \}/);
  assert.ok(second > first);
});

test("conditional branches containing math are not projected as editable prose", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\ifthenelse{\test}{Safe $x+1$ branch}{Other branch}
\end{document}
`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let safe = null;
  doc.descendants((node, pos) => { if (node.isText && node.text.includes("Safe")) safe = { from: pos, to: pos + 4 }; });
  assert.equal(safe, null);
});
