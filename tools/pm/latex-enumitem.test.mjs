import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyLatexResumeOrdinalUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const startSource = String.raw`\begin{document}
\begin{enumerate}[start=4]
\item The fourth step.
\item The fifth step.
\end{enumerate}
\end{document}`;

const resumeSource = String.raw`\begin{document}
\begin{enumerate}
\item First point.
\item Second point.
\end{enumerate}

Text between the lists.

\begin{enumerate}[resume]
\item Third point, numbered on.
\end{enumerate}
\end{document}`;

const nosepSource = String.raw`\begin{document}
\begin{itemize}[nosep]
\item Rainfall.
\item Yield.
\end{itemize}
\end{document}`;

function lists(source) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const found = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "ordered_list" || node.type.name === "bullet_list") found.push({ node, pos });
  });
  return { doc, found, map: createPositionMap(doc, source, "latex") };
}

function replaceText(source, beforeText, afterText) {
  const { doc, map } = lists(source);
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(beforeText);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + beforeText.length };
    }
  });
  assert.ok(range, `expected editable list text ${JSON.stringify(beforeText)}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(afterText, range.from, range.to);
  return planTransaction({ before, after: before.apply(tr), source, format: "latex", map, transactions: [tr] });
}

test("enumitem start displays its ordinal and retains the native option while editing", () => {
  const { doc, found } = lists(startSource);
  assert.equal(found.length, 1);
  assert.equal(found[0].node.attrs.listOptions, "start=4");
  assert.equal(found[0].node.attrs.displayStart, 4);
  const dom = schema.nodes.ordered_list.spec.toDOM(found[0].node);
  assert.equal(dom[1].start, 4);
  assert.equal(serialize(doc.toJSON(), "latex"), startSource);
  assert.equal(replaceText(startSource, "fourth", "updated").source, startSource.replace("fourth", "updated"));
});

test("enumitem resume continues the previous list ordinal across prose", () => {
  const { doc, found } = lists(resumeSource);
  assert.equal(found.length, 2);
  assert.equal(found[0].node.attrs.displayStart, 1);
  assert.equal(found[1].node.attrs.listOptions, "resume");
  assert.equal(found[1].node.attrs.displayStart, 3);
  const resumedDom = schema.nodes.ordered_list.spec.toDOM(found[1].node);
  assert.equal(resumedDom[1].start, 3);
  assert.equal(serialize(doc.toJSON(), "latex"), resumeSource);
  assert.equal(replaceText(resumeSource, "numbered on", "continued").source, resumeSource.replace("numbered on", "continued"));
});

test("changing an earlier list length triggers resume ordinal reconciliation", () => {
  const { doc, found } = lists(resumeSource);
  const first = found[0];
  const before = EditorState.create({ schema, doc });
  const item = schema.nodes.list_item.create(
    { raw: "\\item Added point.\n", marker: "\\item ", trailing: "\n", format: "latex" },
    [schema.nodes.paragraph.create({}, schema.text("Added point."))],
  );
  const tr = before.tr.insert(first.pos + first.node.nodeSize - 1, item);
  assert.equal(transactionChangesContextDefinition([tr], "latex"), true);

  const updatedSource = resumeSource.replace("\\end{enumerate}\n\nText between", "\\item Added point.\n\\end{enumerate}\n\nText between");
  const updated = lists(updatedSource).found;
  assert.equal(updated[1].node.attrs.displayStart, 4);
});

test("resume reconciliation detects whole-list insertion and deletion but skips text typing", () => {
  const { doc, found } = lists(resumeSource);
  const before = EditorState.create({ schema, doc });
  const first = found[0];
  const removed = before.tr.delete(first.pos, first.pos + first.node.nodeSize);
  assert.equal(transactionChangesContextDefinition([removed], "latex"), true);

  const inserted = before.tr.insert(first.pos, first.node);
  assert.equal(transactionChangesContextDefinition([inserted], "latex"), true);

  let at = null;
  doc.descendants((node, pos) => {
    if (!at && node.isText && node.text.includes("First point.")) at = pos;
  });
  assert.ok(Number.isInteger(at));
  const typed = before.tr.insertText("Revised ", at);
  assert.equal(transactionChangesContextDefinition([typed], "latex"), false);
});

test("list count changes without a resumed enumerate do not trigger reconciliation", () => {
  const { doc, found } = lists(startSource);
  const before = EditorState.create({ schema, doc });
  const first = found[0];
  const removed = before.tr.delete(first.pos, first.pos + first.node.nodeSize);
  assert.equal(transactionChangesContextDefinition([removed], "latex"), false);
  const inserted = before.tr.insert(first.pos, first.node);
  assert.equal(transactionChangesContextDefinition([inserted], "latex"), false);
});

test("resume ordinal reconciliation updates only list attributes and preserves the live selection", () => {
  const { doc } = lists(resumeSource);
  const updatedSource = resumeSource.replace("\\end{enumerate}\n\nText between", "\\item Added point.\n\\end{enumerate}\n\nText between");
  const updatedDoc = schema.nodeFromJSON(parse(updatedSource, "latex"));
  const before = EditorState.create({ schema, doc });
  const selectionPos = before.selection.from;
  const tr = applyLatexResumeOrdinalUpdate(before.tr, updatedDoc);
  assert.equal(tr.steps.length, 1, "only the resumed list's display-start attr differs");
  assert.equal(tr.doc.lastChild.attrs.displayStart, 4);
  assert.equal(tr.doc.firstChild, doc.firstChild);
  assert.equal(tr.mapping.map(selectionPos), selectionPos);
  const updatedLists = lists(updatedSource).found;
  assert.equal(updatedLists[1].node.attrs.displayStart, 4);
});

test("enumitem nosep keeps its option and renders a compact editable itemize list", () => {
  const { doc, found } = lists(nosepSource);
  assert.equal(found.length, 1);
  assert.equal(found[0].node.attrs.listOptions, "nosep");
  assert.equal(found[0].node.attrs.compact, true);
  const dom = schema.nodes.bullet_list.spec.toDOM(found[0].node);
  assert.match(dom[1].class, /pm-latex-list-nosep/);
  assert.equal(serialize(doc.toJSON(), "latex"), nosepSource);
  assert.equal(replaceText(nosepSource, "Rainfall", "Precipitation").source, nosepSource.replace("Rainfall", "Precipitation"));
});
