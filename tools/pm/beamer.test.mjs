import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = String.raw`\documentclass{beamer}
\begin{document}
\section{Methods}
\begin{frame}<2->[fragile]{Why sampling matters}
  First \pause second.
  \only<2>{Reveal this.}
  \begin{itemize}
    \item Small samples inflate variance.
    \item Bias is harder to see.
  \end{itemize}
\end{frame}

\begin{frame}
  \frametitle{Sampling error}
  The standard error shrinks with the square root of n.
\end{frame}
\end{document}`;

function docFor(value = source) { return schema.nodeFromJSON(parse(value, "latex")); }

function textRange(doc, predicate) {
  let found = null;
  doc.descendants((node, pos, parent) => {
    if (!found && node.isText && predicate(node, parent)) found = { from: pos, to: pos + node.nodeSize, text: node.text };
  });
  assert.ok(found, "expected editable text node");
  return found;
}

function applyTextEdit(native, locate, replacement) {
  const doc = docFor(native);
  const range = textRange(doc, locate);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  const after = before.apply(transaction);
  const result = planTransaction({
    before, after, source: native, format: "latex",
    map: createPositionMap(doc, native, "latex"), transactions: [transaction],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("Beamer frames expose title arguments and body prose with exact native ownership", () => {
  const doc = docFor();
  const frames = [];
  doc.descendants(node => { if (node.type.name === "container" && node.attrs.environment === "frame") frames.push(node); });
  assert.equal(frames.length, 2);
  assert.equal(frames[0].child(0).type.name, "heading");
  assert.equal(frames[0].child(0).attrs.command, "frame-title");
  assert.equal(frames[0].child(0).textContent, "Why sampling matters");
  assert.equal(frames[1].child(0).textContent, "Sampling error");
  assert.equal(serialize(doc.toJSON(), "latex"), source);

  const titleEdit = applyTextEdit(source, (node, parent) => parent?.type.name === "heading" && parent.attrs.command === "frame-title" && node.text === "Why sampling matters", "Why inference matters");
  assert.equal(titleEdit, source.replace("Why sampling matters", "Why inference matters"));

  const bodyEdit = applyTextEdit(source, node => node.text === "First ", "Initial ");
  assert.equal(bodyEdit, source.replace("First \\pause", "Initial \\pause"));
});

test("frametitle form and overlay controls survive body and title edits", () => {
  const native = String.raw`\begin{frame}[t]
  \frametitle{Sampling error}
  \uncover<2->{The estimate becomes more precise.}
\end{frame}

Sibling text.`;
  const doc = docFor(native);
  const frame = doc.child(0);
  assert.equal(frame.type.name, "container");
  assert.equal(frame.attrs.titleMode, "frametitle");
  assert.equal(frame.child(0).textContent, "Sampling error");
  assert.equal(serialize(doc.toJSON(), "latex"), native);
  const edited = applyTextEdit(native, (node, parent) => parent?.attrs?.command === "frame-title", "Estimation error");
  assert.equal(edited, native.replace("Sampling error", "Estimation error"));
  assert.ok(edited.includes(String.raw`\uncover<2->{The estimate becomes more precise.}`));
  assert.ok(edited.endsWith("Sibling text."));
});

test("overlay forms stay one protected inline atom while prose around them remains editable", () => {
  const oneFrame = String.raw`\begin{frame}{Reveal}
Plain text before. \pause Plain text after. \only<2>{Shown later.}
\end{frame}`;
  const doc = docFor(oneFrame);
  const frame = doc.child(0);
  const paragraph = frame.child(1);
  const atoms = [];
  paragraph.forEach(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  assert.ok(atoms.includes(String.raw`\pause`));
  assert.ok(atoms.includes(String.raw`\only<2>{Shown later.}`));
  assert.equal(serialize(doc.toJSON(), "latex"), oneFrame);
  const edited = applyTextEdit(oneFrame, node => node.text === "Plain text before. ", "Editable text before. ");
  assert.equal(edited, oneFrame.replace("Plain text before.", "Editable text before."));
  assert.ok(edited.includes(String.raw`\pause`));
  assert.ok(edited.includes(String.raw`\only<2>{Shown later.}`));
});

test("untitled frames keep their body directly editable", () => {
  const native = String.raw`\begin{frame}[plain]
  \centering
  \Huge Questions?
\end{frame}`;
  const doc = docFor(native);
  const frame = doc.child(0);
  assert.equal(frame.attrs.frameTitle, false);
  assert.ok(frame.textContent.includes("Questions?"));
  assert.equal(serialize(doc.toJSON(), "latex"), native);
});

test("titlepage-only frames remain a single protected raw block", () => {
  const native = String.raw`\begin{frame}
  \titlepage
\end{frame}`;
  const doc = docFor(native);
  assert.equal(doc.childCount, 1);
  assert.equal(doc.child(0).type.name, "raw_block");
  assert.equal(doc.child(0).attrs.value, native);
  assert.equal(serialize(doc.toJSON(), "latex"), native);
});
