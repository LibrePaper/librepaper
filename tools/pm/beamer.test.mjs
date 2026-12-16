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

test("plain frames keep formatting commands hidden and expose the body", () => {
  const native = String.raw`\begin{frame}[plain]
  \centering
  \Huge Thank you
\end{frame}`;
  const doc = docFor(native);
  assert.equal(doc.child(0).type.name, "container");
  assert.equal(doc.child(0).attrs.environment, "latex-layout-beamer-frame");
  assert.equal(doc.child(0).textContent, "Thank you");
  assert.equal(serialize(doc.toJSON(), "latex"), native);
  const edited = applyTextEdit(native, node => node.text === "Thank you", "Thanks");
  assert.equal(edited, native.replace("Thank you", "Thanks"));
});

test("Beamer institute line-break groups expose each literal institute name", () => {
  const native = String.raw`\documentclass{beamer}
\institute{Department of Statistics \\ Example University}
\begin{document}
\begin{frame}{Title}
Text.
\end{frame}
\end{document}`;
  const doc = docFor(native);
  const fields = [];
  doc.descendants(node => { if (node.type.name === "metadata_field") fields.push(node.textContent); });
  assert.ok(fields.includes("Department of Statistics"));
  assert.ok(fields.includes("Example University"));
  assert.equal(serialize(doc.toJSON(), "latex"), native);
  const edited = applyTextEdit(native, node => node.text === "Department of Statistics", "Department of Economics");
  assert.equal(edited, native.replace("Department of Statistics", "Department of Economics"));
});

test("alertblock and exampleblock keep frame, block title and body source editable", () => {
  for (const [name, frameTitle, blockTitle, body] of [
    ["alertblock", "Caveats", "Limitation", "The sample covers two sites only."],
    ["exampleblock", "Illustration", "Worked case", "A sample of 40 yields a standard error of 0.1."],
  ]) {
    const native = String.raw`\begin{frame}{${frameTitle}}
  \begin{${name}}{${blockTitle}}
    ${body}
  \end{${name}}
\end{frame}`;
    const doc = docFor(native);
    assert.equal(doc.child(0).type.name, "container");
    assert.equal(doc.child(0).attrs.environment, "latex-layout-beamer-block");
    assert.ok(doc.child(0).textContent.includes(frameTitle));
    assert.ok(doc.child(0).textContent.includes(blockTitle));
    assert.ok(doc.child(0).textContent.includes(body));
    assert.equal(serialize(doc.toJSON(), "latex"), native);
    const edited = applyTextEdit(native, node => node.text === blockTitle, "Adjusted title");
    assert.equal(edited, native.replace(blockTitle, "Adjusted title"));
    const bodyEdited = applyTextEdit(native, node => node.text === body, "Updated body.");
    assert.equal(bodyEdited, native.replace(body, "Updated body."));
  }
});

test("standalone alertblock and exampleblock stay protected source", () => {
  for (const name of ["alertblock", "exampleblock"]) {
    const native = String.raw`\begin{${name}}{Standalone}
This content has no frame context.
\end{${name}}`;
    const doc = docFor(native);
    let editableText = "";
    doc.descendants(node => { if (node.isText) editableText += node.text; });
    assert.equal(editableText, "");
    assert.equal(serialize(doc.toJSON(), "latex"), native);
  }
});

test("onslide exposes literal content while preserving its overlay wrapper", () => {
  const native = String.raw`\onslide<2>{This paragraph is set only on slide two.}`;
  const doc = docFor(native);
  assert.equal(doc.textContent, "This paragraph is set only on slide two.");
  assert.equal(serialize(doc.toJSON(), "latex"), native);
  const edited = applyTextEdit(native, node => node.text.includes("slide two"), "This paragraph is shown only on slide two.");
  assert.equal(edited, String.raw`\onslide<2>{This paragraph is shown only on slide two.}`);
});

test("adjacent identical onslide wrappers retain distinct delimiters through edits", () => {
  const native = String.raw`\onslide<2>{First sentence.}\onslide<2>{Second sentence.}`;
  const doc = docFor(native);
  assert.equal(serialize(doc.toJSON(), "latex"), native);
  const edited = applyTextEdit(native, node => node.text === "First sentence.", "First statement.");
  assert.equal(edited, String.raw`\onslide<2>{First statement.}\onslide<2>{Second sentence.}`);
});

test("visible and invisible remain exact editable source objects", () => {
  const native = String.raw`Before. \visible<2>{Shown on slide two.} \invisible<3>{Hidden on slide three.} After.`;
  const doc = docFor(native);
  assert.equal(serialize(doc.toJSON(), "latex"), native);
  const objects = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") objects.push(node.attrs.value); });
  assert.deepEqual(objects, [String.raw`\visible<2>{Shown on slide two.}`, String.raw`\invisible<3>{Hidden on slide three.}`]);
  const edited = applyTextEdit(native, node => node.text === "Before. ", "Earlier. ");
  assert.equal(edited, native.replace("Before.", "Earlier."));
});
