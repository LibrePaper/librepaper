import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function setup(source, format) {
  const projection = projectComments(source, format);
  const doc = schema.nodeFromJSON(parse(source, format));
  const map = createPositionMap(doc, source, format);
  return { doc, map, projection };
}
function locateText(doc, needle) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.isText) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) found = { from: pos + offset, to: pos + offset + needle.length };
    }
  });
  assert.ok(found, `missing projected text ${JSON.stringify(needle)}`);
  return found;
}
function planReplace(source, format, needle, replacement) {
  const { doc, map } = setup(source, format);
  const before = EditorState.create({ schema, doc });
  const target = locateText(doc, needle);
  const tr = before.tr.insertText(replacement, target.from, target.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format, map, transactions: [tr] });
  return result;
}

const sourceWithComment = String.raw`\begin{document}
Alpha % a comment kept in source
beta.
\end{document}`;

test("projected comments preserve native source while prose edits on both sides map exactly", () => {
  const { projection, map } = setup(sourceWithComment, "latex");
  assert.equal(projection.spans.length, 1);
  const left = planReplace(sourceWithComment, "latex", "Alpha", "Omega");
  assert.equal(left.source, sourceWithComment.replace("Alpha", "Omega"));
  const right = planReplace(sourceWithComment, "latex", "beta", "gamma");
  assert.equal(right.source, sourceWithComment.replace("beta", "gamma"));
  assert.match(left.source, /% a comment kept in source/);
  assert.match(right.source, /% a comment kept in source/);

  const [span] = projection.spans;
  const beforeComment = map.toVisual(span.from, -1);
  const afterComment = map.toVisual(span.to, 1);
  assert.equal(beforeComment, afterComment, "native comment offsets collapse to the projected seam");
  assert.equal(map.toSource(beforeComment, -1), span.from);
  assert.equal(map.toSource(afterComment, 1), span.to);
  assert(map.blocks.every(block => block.start == null || block.end == null || block.start <= block.end));
});

test("typing at a projected comment seam can choose either native side", () => {
  for (const assoc of [-1, 1]) {
    const { doc, map, projection } = setup(sourceWithComment, "latex");
    const before = EditorState.create({ schema, doc });
    const seam = map.toVisual(projection.spans[0].at, assoc);
    assert.equal(typeof seam, "number");
    const tr = before.tr.insertText("X", seam).setMeta("sourceAssoc", assoc);
    const result = planTransaction({ before, after: before.apply(tr), source: sourceWithComment, format: "latex", map, transactions: [tr] });
    const nativeAt = assoc < 0 ? projection.spans[0].from : projection.spans[0].to;
    const expected = sourceWithComment.slice(0, nativeAt) + "X" + sourceWithComment.slice(nativeAt);
    assert.equal(result.source, expected);
  }
});

test("joining paragraphs across a hidden source comment is rejected", () => {
  const source = String.raw`\begin{document}
Alpha

% keep this note

Beta
\end{document}`;
  const { doc, map, projection } = setup(source, "latex");
  assert(projection.spans.length > 0);
  assert.equal(doc.childCount, 2);
  const before = EditorState.create({ schema, doc });
  const boundary = doc.child(0).nodeSize;
  const tr = before.tr.join(boundary);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "latex", map, transactions: [tr] });
  assert.equal(typeof result.reason, "string");
  assert.equal(result.reason, "transaction-crosses-hidden-comment");
  const commentAt = source.indexOf("% keep this note");
  assert.equal(result.from, commentAt);
  assert.equal(result.to, commentAt + "% keep this note\n".length);
  assert.equal(result.source, undefined);
  assert(source.includes("% keep this note"));
});

test("replacement spanning an inline hidden comment reports its full native range", () => {
  const source = "Alpha<!-- secret -->Beta";
  const { doc, map } = setup(source, "markdown");
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText("xyz", 3, 8);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "markdown", map, transactions: [tr] });
  assert.equal(result.reason, "transaction-crosses-hidden-comment");
  const start = source.indexOf("<!-- secret -->");
  assert.deepEqual([result.from, result.to], [start, start + "<!-- secret -->".length]);
});

const subcaptionFigure = String.raw`\begin{figure}[htbp]
  \centering
  \subcaptionbox{Low income\label{fig:low}}[0.45\linewidth]{%
    \includegraphics[width=\linewidth]{low.png}}
  \hfill
  \subcaptionbox{High income\label{fig:high}}[0.45\linewidth]{%
    \includegraphics[width=\linewidth]{high.png}}
  \caption{Savings rates by income group.}
\end{figure}`;

test("subcaptionbox caption edits preserve bare percent line joins", () => {
  const { doc, map } = setup(subcaptionFigure, "latex");
  assert.equal(doc.childCount, 1);
  assert.equal(doc.firstChild.attrs.figureLayout, "subcaptionbox");
  const before = EditorState.create({ schema, doc });
  const target = locateText(doc, "Low income");
  const tr = before.tr.insertText("Lower income", target.from, target.to);
  const result = planTransaction({ before, after: before.apply(tr), source: subcaptionFigure, format: "latex", map, transactions: [tr] });
  assert.equal(result.source, subcaptionFigure.replace("Low income", "Lower income"));
  assert.equal((result.source.match(/\{%\n/g) || []).length, 2);
});

test("whole subcaptionbox figure deletion owns only bare percent line joins", () => {
  const { doc, map } = setup(subcaptionFigure, "latex");
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.delete(0, doc.firstChild.nodeSize);
  const result = planTransaction({ before, after: before.apply(tr), source: subcaptionFigure, format: "latex", map, transactions: [tr] });
  assert.equal(result.source, "");

  const withComment = subcaptionFigure.replace("{%\n", "% keep this note\n{%\n");
  const commented = setup(withComment, "latex");
  const state = EditorState.create({ schema, doc: commented.doc });
  const deletion = state.tr.delete(0, commented.doc.firstChild.nodeSize);
  const declined = planTransaction({ before: state, after: state.apply(deletion), source: withComment, format: "latex", map: commented.map, transactions: [deletion] });
  assert.equal(declined.reason, "transaction-crosses-hidden-comment");
});

test("subcaptionbox keeps omitted and absolute widths and refreshes source sizing", () => {
  const source = String.raw`\begin{figure}
  \centering
  \subcaptionbox{Natural width}{\includegraphics[width=.5\linewidth]{left.png}}
  \hfill
  \subcaptionbox{Fixed box}[12mm]{\includegraphics[width=0.5\textwidth]{right.png}}
  \caption{Two layouts.}
\end{figure}`;
  const initial = setup(source, "latex").doc.firstChild;
  assert.equal(initial.attrs.figureLayout, "subcaptionbox");
  assert.deepEqual(initial.attrs.columnWidths, ["", "12mm"]);
  assert.deepEqual(initial.attrs.imageWidths, ["50%", "50%"]);

  const resizedSource = source.replace("[12mm]", "[.5\\columnwidth]")
    .replace("width=0.5\\textwidth", "width=0.25\\textwidth");
  const resized = setup(resizedSource, "latex").doc.firstChild;
  assert.deepEqual(resized.attrs.columnWidths, ["", "50%"]);
  assert.deepEqual(resized.attrs.imageWidths, ["50%", "25%"]);
});
