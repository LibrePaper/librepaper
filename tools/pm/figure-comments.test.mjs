import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const source = String.raw`\begin{figure}[htbp]
  \centering
  \includegraphics[width=0.6\linewidth]{figure.png}
  \caption{Estimated effect of schooling on wages % drafted from table 3
    across the three survey waves.}
  \label{fig:schooling}
\end{figure}`;

function setup(input = source) {
  const projection = projectComments(input, "latex");
  const doc = schema.nodeFromJSON(parse(input, "latex"));
  const map = createPositionMap(doc, input, "latex");
  return { doc, map, projection, state: EditorState.create({ schema, doc }) };
}

function textRange(doc, text) {
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(text);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + text.length };
    }
  });
  assert.ok(range, `expected editable caption text ${JSON.stringify(text)}`);
  return range;
}

function replaceText(input, beforeText, afterText) {
  const context = setup(input);
  const range = textRange(context.doc, beforeText);
  const tr = context.state.tr.insertText(afterText, range.from, range.to);
  return planTransaction({
    before: context.state,
    after: context.state.apply(tr),
    source: input,
    format: "latex",
    map: context.map,
    transactions: [tr],
  });
}

test("LaTeX figure caption edits on either side of a hidden comment preserve its exact bytes", () => {
  const context = setup();
  assert.equal(context.doc.childCount, 1);
  assert.equal(context.doc.firstChild.type.name, "figure");
  assert.equal(context.projection.spans.length, 1);

  const left = replaceText(source, "Estimated effect", "Estimated impact");
  assert.equal(left.source, source.replace("Estimated effect", "Estimated impact"));
  assert.ok(left.source.includes("% drafted from table 3\n"));

  const right = replaceText(source, "three survey waves", "four survey waves");
  assert.equal(right.source, source.replace("three survey waves", "four survey waves"));
  assert.ok(right.source.includes("% drafted from table 3\n"));
});

test("deleting or replacing a commented LaTeX figure is rejected", () => {
  const context = setup();
  const figure = context.doc.firstChild;
  const deletion = context.state.tr.delete(0, figure.nodeSize);
  const deleteResult = planTransaction({
    before: context.state,
    after: context.state.apply(deletion),
    source,
    format: "latex",
    map: context.map,
    transactions: [deletion],
  });

  const replacementSource = source.replace(/Estimated effect[^}]+/, "Revised caption");
  const replacementFigure = setup(replacementSource).doc.firstChild;
  const replacement = context.state.tr.replaceWith(0, figure.nodeSize, replacementFigure);
  const replaceResult = planTransaction({
    before: context.state,
    after: context.state.apply(replacement),
    source,
    format: "latex",
    map: context.map,
    transactions: [replacement],
  });

  const comment = "% drafted from table 3\n";
  const commentFrom = source.indexOf("% drafted from table 3");
  for (const result of [deleteResult, replaceResult]) {
    assert.equal(result.reason, "transaction-crosses-hidden-comment");
    assert.deepEqual([result.from, result.to], [commentFrom, commentFrom + comment.length]);
    assert.equal(result.source, undefined);
  }
});
