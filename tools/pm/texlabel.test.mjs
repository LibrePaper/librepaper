import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "latex"));
const headingsOf = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "heading") found.push({ node, pos }); });
  return found;
};
const textPos = (doc, needle) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length };
  });
  assert.ok(found, `missing text: ${needle}`);
  return found;
};
const planEdit = (source, edit) => {
  const doc = docFor(source);
  const state = EditorState.create({ schema, doc });
  const transaction = edit(state);
  return planTransaction({
    before: state, after: state.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction],
  });
};
const noLabelText = doc => {
  let leaked = false;
  doc.descendants(node => { if (node.isText && node.text.includes("\\label")) leaked = true; });
  return !leaked;
};

test("a label line after a heading belongs to the heading and keeps its bytes", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\section{Model}
\label{sec:model}
The model is linear.
\end{document}`;
  const doc = docFor(source);
  const [heading] = headingsOf(doc);
  assert.equal(heading.node.attrs.label, "sec:model");
  assert.equal(heading.node.textContent, "Model");
  assert.ok(noLabelText(doc));
  assert.ok(doc.content.content.some(node => node.type.name === "paragraph" && node.textContent === "The model is linear."));
  assert.equal(serialize(doc.toJSON(), "latex"), source);

  const title = planEdit(source, state => state.tr.insertText("Design", textPos(state.doc, "Model").from, textPos(state.doc, "Model").to));
  assert.equal(title.source, source.replace("{Model}", "{Design}"));
  const prose = planEdit(source, state => state.tr.insertText("nonlinear", textPos(state.doc, "linear").from, textPos(state.doc, "linear").to));
  assert.equal(prose.source, source.replace("linear.", "nonlinear."));
});

test("a same-line label and a blank line before the label both attach to the heading", () => {
  const sameLine = String.raw`\documentclass{article}
\begin{document}
\section{Model}\label{sec:model}
The model is linear.
\end{document}`;
  assert.equal(headingsOf(docFor(sameLine))[0].node.attrs.label, "sec:model");
  assert.equal(serialize(docFor(sameLine).toJSON(), "latex"), sameLine);

  const blank = String.raw`\documentclass{article}
\begin{document}
\section{Model}

\label{sec:model}
The model is linear.
\end{document}`;
  const doc = docFor(blank);
  assert.equal(headingsOf(doc).length, 1);
  assert.equal(headingsOf(doc)[0].node.attrs.label, "sec:model");
  assert.equal(serialize(doc.toJSON(), "latex"), blank);
});

test("consecutive label lines attach to one heading and a starred short title keeps its option", () => {
  const twoLabels = String.raw`\documentclass{article}
\begin{document}
\section{Model}
\label{sec:model}
\label{tab:alt}
The model is linear.
\end{document}`;
  const doc = docFor(twoLabels);
  assert.equal(headingsOf(doc)[0].node.attrs.label, "sec:model");
  assert.equal(serialize(doc.toJSON(), "latex"), twoLabels);

  const starred = String.raw`\documentclass{article}
\begin{document}
\section*[Short]{A long model title}
\label{sec:long}
Body.
\end{document}`;
  const starredHeading = headingsOf(docFor(starred))[0].node;
  assert.equal(starredHeading.attrs.command, "section*");
  assert.equal(starredHeading.attrs.shortTitle, "Short");
  assert.equal(starredHeading.attrs.label, "sec:long");
  assert.equal(serialize(docFor(starred).toJSON(), "latex"), starred);
});

test("a chapter in a book class takes a following label line", () => {
  const source = String.raw`\documentclass{book}
\begin{document}
\chapter{Intro}
\label{ch:intro}
Text here.
\end{document}`;
  const doc = docFor(source);
  const [heading] = headingsOf(doc);
  assert.equal(heading.node.attrs.level, 1);
  assert.equal(heading.node.attrs.bookLike, true);
  assert.equal(heading.node.attrs.label, "ch:intro");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("CRLF line endings keep the heading label and round trip", () => {
  const source = [
    "\\documentclass{article}", "\\begin{document}", "\\section{Model}", "\\label{sec:model}",
    "The model is linear.", "\\end{document}",
  ].join("\r\n");
  const doc = docFor(source);
  assert.equal(headingsOf(doc)[0].node.attrs.label, "sec:model");
  assert.ok(noLabelText(doc));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("only the second of two same-title headings changes when its title is edited", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\section{Model}
\label{sec:a}
First.
\section{Model}
\label{sec:b}
Second.
\end{document}`;
  const doc = docFor(source);
  const [, second] = headingsOf(doc);
  assert.equal(second.node.attrs.label, "sec:b");
  const plan = planEdit(source, state => {
    const start = headingsOf(state.doc)[1].pos + 1;
    return state.tr.insertText("Design", start, start + "Model".length);
  });
  const at = source.lastIndexOf("Model");
  assert.equal(plan.source, source.slice(0, at) + "Design" + source.slice(at + "Model".length));
});

test("changing the heading level keeps the label line", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\section{Model}
\label{sec:model}
The model is linear.
\end{document}`;
  const doc = docFor(source);
  const state = EditorState.create({ schema, doc });
  const [heading] = headingsOf(doc);
  const changed = state.apply(state.tr.setNodeMarkup(heading.pos, undefined, { ...heading.node.attrs, level: 2, command: "subsection" }));
  assert.equal(serialize(changed.doc.toJSON(), "latex"), source.replace("\\section{Model}", "\\subsection{Model}"));
});

test("a label after an ordinary paragraph does not attach to the earlier heading", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\section{Model}
The model is linear.
\label{sec:late}
More text.
\end{document}`;
  const doc = docFor(source);
  assert.equal(headingsOf(doc)[0].node.attrs.label, "");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("a label followed by prose on one line is unchanged behaviour and round trips", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\section{Model}
\label{sec:a} Prose here.
\end{document}`;
  const doc = docFor(source);
  assert.equal(headingsOf(doc)[0].node.attrs.label, "");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("converting a labelled heading to a paragraph declines with a reason", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\section{Model}
\label{sec:model}
The model is linear.
\end{document}`;
  const result = planEdit(source, state => {
    const [heading] = headingsOf(state.doc);
    return state.tr.setNodeMarkup(heading.pos, state.schema.nodes.paragraph, {});
  });
  assert.equal(typeof result.reason, "string");
  assert.equal(result.source, undefined);
});
