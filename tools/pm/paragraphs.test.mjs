import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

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
