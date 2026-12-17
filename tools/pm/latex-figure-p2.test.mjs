import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(source, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let range;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const index = node.text.indexOf(target);
    if (index >= 0) range = { from: pos + index, to: pos + index + target.length };
  });
  assert.ok(range, `Expected editable text ${JSON.stringify(target)}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({
    before,
    after: before.apply(transaction),
    source,
    format: "latex",
    map: createPositionMap(doc, source, "latex"),
    transactions: [transaction],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("starred LaTeX captions are directly editable source-preserving figure overlays", () => {
  const source = String.raw`\begin{figure}[htbp]
  \centering
  \includegraphics[width=0.5\linewidth]{figure.png}
  \caption*{Source: authors' calculations.}
\end{figure}
`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const figure = Array.from({ length: doc.childCount }, (_, index) => doc.child(index)).find(child => child.type.name === "figure");
  assert.ok(figure);
  assert.equal(figure.attrs.figureLayout, "caption-starred");
  assert.equal(figure.attrs.raw, source);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(editText(source, "authors' calculations", "the research team"), source.replace("authors' calculations", "the research team"));
});

test("wrapfigure captions edit in place and following prose remains its own editable paragraph", () => {
  const source = String.raw`\begin{wrapfigure}{r}{0.4\textwidth}
  \centering
  \includegraphics[width=0.38\textwidth]{figure.png}
  \caption{Sketch of the sampling frame.}
  \label{fig:frame}
\end{wrapfigure}
The sampling frame covers all households in the 2019 census. Text flows around the figure on the right, so the paragraph continues without a gap in its layout.
`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const children = Array.from({ length: doc.childCount }, (_, index) => doc.child(index));
  const figure = children.find(child => child.type.name === "figure");
  const prose = children.find(child => child.type.name === "paragraph" && child.textContent.startsWith("The sampling frame"));
  assert.ok(figure);
  assert.equal(figure.attrs.figureLayout, "wrapfigure-right");
  assert.equal(figure.attrs.wrapWidth, "40%");
  assert.equal(figure.attrs.imageWidths[0], "95%");
  assert.ok(prose, "the paragraph following the environment remains separate prose");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(editText(source, "Sketch of the sampling frame.", "Sampling frame overview."), source.replace("Sketch of the sampling frame.", "Sampling frame overview."));
  assert.equal(editText(source, "2019 census", "2020 census"), source.replace("2019 census", "2020 census"));
});

test("wrapfigure optional line count and left placement retain their native delimiters", () => {
  const source = String.raw`\begin{wrapfigure}[8]{l}{5cm}
\includegraphics[width=5cm]{figure.png}
\caption{Optional line count and left placement.}
\end{wrapfigure}
Text flows around this smaller figure on the left.
`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const figure = Array.from({ length: doc.childCount }, (_, index) => doc.child(index)).find(child => child.type.name === "figure");
  assert.ok(figure);
  assert.equal(figure.attrs.figureLayout, "wrapfigure-left");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(editText(source, "left placement", "left alignment"), source.replace("left placement", "left alignment"));
});
