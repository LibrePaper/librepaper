import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const findHeading = doc => doc.content.find(node => node.type === "heading");
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const editHeading = (source, format, update) => {
  const doc = parse(source, format);
  const heading = findHeading(doc);
  assert(heading, "expected an editable heading");
  update(heading);
  return { doc, output: serialize(doc, format), heading };
};

test("LaTeX starred heading title edits preserve short title, label and spacing", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
  \section* [Contents title] {Visible title}  \label{sec:stable}
Body.
\end{document}`;
  const { doc, output, heading } = editHeading(source, "latex", item => {
    assert.equal(item.attrs.level, 1);
    assert.equal(item.attrs.command, "section*");
    assert.equal(item.attrs.optional, "Contents title");
    assert.equal(item.attrs.label, "sec:stable");
    item.content[0].text = "Edited title";
  });
  assert.equal(output, source.replace("Visible title", "Edited title"));
  assert.equal(serialize(parse(source, "latex"), "latex"), source);
  assert.equal(heading.attrs.shortTitle, "Contents title");
  assert(doc.content.some(node => node.type === "paragraph"));
});

test("chapter-aware LaTeX hierarchy and star state survive level changes", () => {
  const source = String.raw`\documentclass{book}
\begin{document}
\chapter*{Chapter}
\section[Short]{Section}\label{sec:a}
\subsection{Subsection}
\end{document}`;
  const doc = parse(source, "latex");
  const headings = doc.content.filter(node => node.type === "heading");
  assert.deepEqual(headings.map(node => node.attrs.level), [1, 2, 3]);
  assert.equal(headings[0].attrs.command, "chapter*");
  headings[1].attrs.level = 1;
  headings[1].attrs.command = "chapter";
  const output = serialize(doc, "latex");
  assert(output.includes("\\chapter[Short]{Section}\\label{sec:a}"));
  assert(output.includes("\\chapter*{Chapter}"));
  assert(output.includes("\\subsection{Subsection}"));
});

test("LaTeX heading recognition is anchored and rejects trailing prose", () => {
  for (const source of [
    String.raw`\begin{document}
Text with \section{not a heading} inside.
\end{document}`,
    String.raw`\begin{document}
\section{Heading} trailing prose
\end{document}`,
  ]) {
    const heading = findHeading(parse(source, "latex"));
    assert.equal(heading, undefined);
  }
});

test("Typst heading levels have no six-level ceiling and labels stay hidden", () => {
  const source = "= Introduction <intro>\n\n======= Deep title <deep>\n\nBody.\n\n";
  const doc = parse(source, "typst");
  const headings = doc.content.filter(node => node.type === "heading");
  assert.deepEqual(headings.map(node => node.attrs.level), [1, 7]);
  assert.deepEqual(headings.map(node => node.attrs.label), ["<intro>", "<deep>"]);
  assert.equal(serialize(doc, "typst"), source);
  headings[1].content[0].text = "Revised deep title";
  assert.equal(serialize(doc, "typst"), source.replace("Deep title", "Revised deep title"));
});

test("Typst heading edits preserve labels, trailing whitespace and repeated blank lines", () => {
  const source = "===   Methods   <methods>  \r\n\r\n\r\nBody.\r\n";
  const { output, heading } = editHeading(source, "typst", item => { item.content[0].text = "Approach"; });
  assert.equal(output, source.replace("Methods", "Approach"));
  const map = createPositionMap(schema.nodeFromJSON(parse(source, "typst")), source, "typst");
  const titleStart = source.indexOf("Methods");
  const visualStart = map.toVisual(titleStart);
  assert(Number.isInteger(visualStart));
  assert.equal(map.toSource(visualStart), titleStart);
  assert.equal(heading.attrs.label, "<methods>");
});
