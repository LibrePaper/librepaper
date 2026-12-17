import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
function textPosition(doc, text) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.isText && node.text.includes(text)) found = pos + node.text.indexOf(text);
  });
  assert.notEqual(found, null, `missing ${text}`);
  return found;
}
function plan(source, format, before, after, transactions) {
  return planTransaction({ before, after, source, format, map: createPositionMap(before.doc, source, format), transactions });
}
function pressEnter(source, format, target, offset = 0) {
  const plugin = paragraphKeys({ format });
  let state = EditorState.create({ schema, doc: docFor(source, format), plugins: [plugin] });
  const position = textPosition(state.doc, target) + offset;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, position)));
  const initial = state.doc;
  let dispatched = false;
  const handled = plugin.props.handleKeyDown({ get state() { return state; }, dispatch(tr) {
    dispatched = true;
    state = state.apply(tr);
  } }, { key: "Enter" });
  return { handled, dispatched, unchanged: state.doc.eq(initial) };
}
function pressEnterRange(source, format, fromText, toText) {
  const plugin = paragraphKeys({ format });
  let state = EditorState.create({ schema, doc: docFor(source, format), plugins: [plugin] });
  const from = textPosition(state.doc, fromText), to = textPosition(state.doc, toText) + toText.length;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  const initial = state.doc;
  let dispatched = false;
  const handled = plugin.props.handleKeyDown({ get state() { return state; }, dispatch(tr) {
    dispatched = true;
    state = state.apply(tr);
  } }, { key: "Enter" });
  return { handled, dispatched, unchanged: state.doc.eq(initial) };
}

test("Enter is consumed where structural splits have no native paragraph form", () => {
  for (const [format, source, target] of [
    ["latex", String.raw`\begin{figure}
\centering
\includegraphics[width=\linewidth]{image.png}
\caption{Caption text}
\end{figure}`, "Caption text"],
    ["latex", String.raw`\begin{theorem}[Named]
Alpha beta
\end{theorem}`, "Alpha beta"],
    ["markdown", "| Head | Value |\n| --- | --- |\n| Cell text | 4 |", "Cell text"],
    ["markdown", "- Item with a table:\n\n  | Key | Value |\n  |-----|-------|\n  | a   | Cell text |\n", "Cell text"],
    ["latex", String.raw`\documentclass{article}
\title{Title text}
\author{Ada Example}
\begin{document}
\maketitle
Body.
\end{document}`, "Title text"],
  ]) {
    const outcome = pressEnter(source, format, target, target.length);
    assert.deepEqual(outcome, { handled: true, dispatched: false, unchanged: true }, `${format}: ${target}`);
  }
  const heading = pressEnter(String.raw`\section{Heading text}`, "latex", "Heading text", "Heading text".length);
  assert.deepEqual(heading, { handled: true, dispatched: false, unchanged: true }, "LaTeX heading");
});

test("Enter still passes through for list items and supported non-LaTeX headings", () => {
  const list = pressEnter("- Alpha", "markdown", "Alpha", 2);
  assert.equal(list.handled, false, "list split remains available to the editor keymap");
  assert.equal(list.dispatched, false);
  const heading = pressEnter("# Heading text", "markdown", "Heading text", "Heading text".length);
  assert.equal(heading.handled, false, "supported heading split remains available to the editor keymap");
  assert.equal(heading.dispatched, false);
  const typstBullet = pressEnter("- Alpha beta\n- Gamma", "typst", "Alpha beta", 5);
  assert.equal(typstBullet.handled, false, "Typst bullet item split remains available to the editor keymap");
  assert.equal(typstBullet.dispatched, false);
  const typstTerm = pressEnter("/ Alpha beta: one\n/ X: two", "typst", "Alpha beta", 5);
  assert.equal(typstTerm.handled, true, "Typst term paragraph split remains available");
  assert.equal(typstTerm.dispatched, true);
  const selected = pressEnterRange("First paragraph.\n\nSecond paragraph.", "markdown", "First", "Second paragraph.");
  assert.deepEqual(selected, { handled: false, dispatched: false, unchanged: true }, "cross-paragraph selection remains available to base keymap");
});

test("a table inside a list item is protected before list fallback", () => {
  const source = "- Item with a table:\n\n  | Key | Value |\n  |-----|-------|\n  | a   | Cell text |\n";
  const outcome = pressEnter(source, "markdown", "Cell text", "Cell text".length);
  assert.deepEqual(outcome, { handled: true, dispatched: false, unchanged: true });
});

test("Enter in the middle of a paragraph creates a native paragraph separator", () => {
  for (const [format, source, expected] of [
    ["latex", String.raw`\begin{document}
Alpha beta.
\end{document}`, String.raw`\begin{document}
Alpha${" "}

beta.
\end{document}`],
    ["markdown", "Alpha beta.", "Alpha \n\nbeta."],
    ["typst", "Alpha beta.", "Alpha \n\nbeta."],
  ]) {
    const before = EditorState.create({ schema, doc: docFor(source, format) });
    const split = before.tr.split(textPosition(before.doc, "beta"));
    const after = before.apply(split);
    const result = plan(source, format, before, after, [split]);
    assert.equal(result.source, expected, `${format} mid paragraph`);
  }
});

test("typing into a pending paragraph after Enter adds content before LaTeX terminator or EOF", () => {
  for (const [format, source, expected] of [
    ["latex", String.raw`\begin{document}
Alpha
\end{document}`, String.raw`\begin{document}
Alpha

New paragraph
\end{document}`],
    ["markdown", "Alpha", "Alpha\n\nNew paragraph"],
    ["typst", "Alpha", "Alpha\n\nNew paragraph"],
  ]) {
    const before = EditorState.create({ schema, doc: docFor(source, format) });
    const boundary = textPosition(before.doc, "Alpha") + "Alpha".length;
    const pending = before.tr.split(boundary).setMeta("pendingParagraph", true);
    const intermediate = before.apply(pending);
    const secondParagraph = intermediate.doc.child(0).nodeSize;
    const typed = intermediate.tr.insertText("New paragraph", secondParagraph + 1);
    const after = intermediate.apply(typed);
    const result = plan(source, format, before, after, [pending, typed]);
    assert.equal(result.source, expected, `${format} end paragraph`);
  }
});

test("pending paragraph preserves a chapter file's EOF and existing blank runs", () => {
  const source = "Chapter prose.\n\n";
  const before = EditorState.create({ schema, doc: docFor(source, "latex") });
  const boundary = textPosition(before.doc, "Chapter prose.") + "Chapter prose.".length;
  const pending = before.tr.split(boundary).setMeta("pendingParagraph", true);
  const intermediate = before.apply(pending);
  const typed = intermediate.tr.insertText("Next", intermediate.doc.child(0).nodeSize + 1);
  const after = intermediate.apply(typed);
  const result = plan(source, "latex", before, after, [pending, typed]);
  assert.equal(result.source, "Chapter prose.\n\nNext\n\n");
});

test("pending paragraph insertion preserves the separator before the following paragraph", () => {
  const source = "Alpha\n\nBeta";
  const before = EditorState.create({ schema, doc: docFor(source, "markdown") });
  const boundary = textPosition(before.doc, "Alpha") + "Alpha".length;
  const pending = before.tr.split(boundary).setMeta("pendingParagraph", true);
  const intermediate = before.apply(pending);
  const typed = intermediate.tr.insertText("x", intermediate.doc.child(0).nodeSize + 1);
  const after = intermediate.apply(typed);
  const result = plan(source, "markdown", before, after, [pending, typed]);
  assert.equal(result.source, "Alpha\n\nx\n\nBeta");
});

test("typing after Enter at paragraph start inserts native prose before its neighbor", () => {
  const cases = [
    ["markdown", "**First** paragraph.\n\nSecond.", "X\n\n**First** paragraph.\n\nSecond."],
    ["markdown", "  **First** paragraph.\n\nSecond.", "X\n\n  **First** paragraph.\n\nSecond."],
    ["latex", String.raw`\documentclass{article}
\begin{document}
\textbf{First} paragraph.

Second.
\end{document}`, String.raw`\documentclass{article}
\begin{document}
X

\textbf{First} paragraph.

Second.
\end{document}`],
    ["typst", "*First* paragraph.\n\nSecond.", "X\n\n*First* paragraph.\n\nSecond."],
    ["quarto", "---\ntitle: Draft\nformat: html\n---\n\n# Head\n\n**First** paragraph.\n", "---\ntitle: Draft\nformat: html\n---\n\n# Head\n\nX\n\n**First** paragraph.\n"],
  ];
  for (const [format, source, expected] of cases) {
    const before = EditorState.create({ schema, doc: docFor(source, format) });
    let firstParagraph = null;
    before.doc.descendants((node, pos) => {
      if (!firstParagraph && node.type.name === "paragraph" && node.textContent.includes("First")) firstParagraph = { node, pos };
    });
    assert.ok(firstParagraph, `${format}: target paragraph exists`);
    const pending = before.tr.insert(firstParagraph.pos, schema.nodes.paragraph.create({ format }))
      .setMeta("pendingParagraph", { action: "create", before: true, format });
    const intermediate = before.apply(pending);
    const typed = intermediate.tr.insertText("X", firstParagraph.pos + 1);
    const after = intermediate.apply(typed);
    const result = plan(source, format, before, after, [pending, typed]);
    assert.equal(result.source, expected, `${format}: typed content precedes the complete native wrapper`);
  }
});

test("pending paragraph after a heading inserts before plain Markdown and Quarto prose", () => {
  for (const [format, source, expected] of [
    ["markdown", "# Heading\n\nFirst paragraph.\n\nAfter.", "# Heading\n\nX\n\nFirst paragraph.\n\nAfter."],
    ["quarto", "---\ntitle: Sample\n---\n\n# Heading\n\nFirst paragraph.\n\nAfter.", "---\ntitle: Sample\n---\n\n# Heading\n\nX\n\nFirst paragraph.\n\nAfter."],
  ]) {
    const before = EditorState.create({ schema, doc: docFor(source, format) });
    const boundary = textPosition(before.doc, "First paragraph.");
    const pending = before.tr.insert(boundary - 1, schema.nodes.paragraph.create({ format })).setMeta("pendingParagraph", { before: true });
    const intermediate = before.apply(pending);
    const typed = intermediate.tr.insertText("X", boundary);
    const after = intermediate.apply(typed);
    const result = plan(source, format, before, after, [pending, typed]);
    assert.equal(result.source, expected, `${format} after heading`);
  }
});
