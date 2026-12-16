import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { structuralChanges } from "../../web/src/lib/prosemirror/structure.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
const blocks = doc => {
  const result = [];
  doc.forEach((node, from) => result.push({ node, from, to: from + node.nodeSize }));
  return result;
};
const apply = (source, format, before, tr) => {
  const after = before.apply(tr);
  const map = createPositionMap(before.doc, source, format);
  const changes = structuralChanges({ before, after, source, format, map, transactions: [tr] });
  return { after, changes };
};
const applyChanges = (source, changes) => {
  assert.ok(Array.isArray(changes));
  let result = source;
  for (const change of [...changes].sort((a, b) => b.from - a.from)) {
    assert.equal(result.slice(change.from, change.to), change.expected);
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
};
const replaceBlockType = (state, block, type, attrs) => state.tr.setNodeMarkup(block.from, schema.nodes[type], attrs);

test("Vim dd deletes an owned top-level paragraph while preserving its separators", () => {
  const source = "Alpha\n\nBeta\n\nGamma";
  const before = EditorState.create({ schema, doc: docFor(source, "markdown") });
  const [first] = blocks(before.doc);
  const tr = before.tr.delete(first.from, first.to).setMeta("visualVim", "dd");
  const { changes } = apply(source, "markdown", before, tr);
  assert.equal(applyChanges(source, changes), "Beta\n\nGamma");
});

test("Vim dd deletes a top-level raw atom without consuming surrounding whitespace", () => {
  const source = String.raw`\begin{document}
Before.
\begin{verbatim}
untouched raw material
\end{verbatim}

After.
\end{document}`;
  const before = EditorState.create({ schema, doc: docFor(source, "latex") });
  const atom = blocks(before.doc).find(block => block.node.type.name === "raw_block");
  assert.ok(atom);
  const tr = before.tr.delete(atom.from, atom.to).setMeta("visualVim", "dd");
  const { changes } = apply(source, "latex", before, tr);
  assert.equal(applyChanges(source, changes), source.replace("\\begin{verbatim}\nuntouched raw material\n\\end{verbatim}", ""));
});

test("Vim p duplicates a paragraph using its original text and the destination separator", () => {
  const source = "Alpha\n\nBeta\n\nGamma";
  const before = EditorState.create({ schema, doc: docFor(source, "markdown") });
  const [alpha, beta] = blocks(before.doc);
  const tr = before.tr.insert(alpha.to, alpha.node).setMeta("visualVim", "p");
  const { changes } = apply(source, "markdown", before, tr);
  assert.equal(applyChanges(source, changes), "Alpha\n\nAlpha\n\nBeta\n\nGamma");
  assert.equal(changes.length, 1);
});

test("Vim dd followed by p restores the deleted paragraph after the current target", () => {
  const source = "Alpha\n\nBeta\n\nGamma";
  const before = EditorState.create({ schema, doc: docFor(source, "markdown") });
  const [alpha] = blocks(before.doc);
  const deleteTr = before.tr.delete(alpha.from, alpha.to).setMeta("visualVim", "dd");
  const deleted = before.apply(deleteTr);
  const afterDeleteSource = applyChanges(source, structuralChanges({
    before, after: deleted, source, format: "markdown",
    map: createPositionMap(before.doc, source, "markdown"), transactions: [deleteTr],
  }));
  const [beta] = blocks(deleted.doc);
  const pasteTr = deleted.tr.insert(beta.to, alpha.node).setMeta("visualVim", "p");
  const { changes } = apply(afterDeleteSource, "markdown", deleted, pasteTr);
  assert.equal(applyChanges(afterDeleteSource, changes), "Beta\n\nAlpha\n\nGamma");
});

test("a cross-paragraph replacement crossing a hidden comment is declined", () => {
  const source = "Alpha\n\n<!-- keep -->\n\nBeta";
  const before = EditorState.create({ schema, doc: docFor(source, "markdown") });
  const [alpha, beta] = blocks(before.doc);
  const tr = before.tr.insertText("joined", alpha.from + 1, beta.to - 1);
  const after = before.apply(tr);
  const changes = structuralChanges({ before, after, source, format: "markdown", map: createPositionMap(before.doc, source, "markdown"), transactions: [tr] });
  assert.equal(changes, null);
});

test("ordinary replacement spanning two paragraphs maps only its selected source", () => {
  const cases = [
    ["latex", String.raw`\begin{document}
Alpha

Beta.
\end{document}`, "Omega"],
    ["typst", "Alpha\n\nBeta.", "Omega"],
    ["markdown", "Alpha\n\nBeta.", "Omega"],
    ["quarto", "---\ntitle: Draft\n---\n\nAlpha\n\nBeta.", "Omega"],
  ];
  for (const [format, source, replacement] of cases) {
    const before = EditorState.create({ schema, doc: docFor(source, format) });
    const [first, second] = blocks(before.doc).slice(-2);
    const from = first.from + 1 + 2;
    const to = second.from + 1 + 1;
    // Select the end of the first paragraph and start of the second. The
    // middle source paragraph boundary is removed by this single replacement.
    const tr = before.tr.insertText(replacement, from, to);
    const { changes } = apply(source, format, before, tr);
    assert.equal(applyChanges(source, changes), source.replace("Alpha\n\nBeta", "AlOmegaeta"), format);
  }
});

test("whole paragraph replacement supports select all without reserializing its file", () => {
  const source = "Alpha";
  const before = EditorState.create({ schema, doc: docFor(source, "markdown") });
  const paragraph = blocks(before.doc)[0];
  const replacement = schema.node("paragraph", null, schema.text("x"));
  const tr = before.tr.replaceWith(paragraph.from, paragraph.to, replacement);
  const { changes } = apply(source, "markdown", before, tr);
  assert.equal(applyChanges(source, changes), "x");
});

test("paragraph and heading conversion is bounded to one simple native block", () => {
  const cases = [
    ["latex", String.raw`\begin{document}
Plain title
\end{document}`, String.raw`\begin{document}
\section{Plain title}
\end{document}`, "latex"],
    ["typst", "Plain title", "= Plain title", "typst"],
    ["markdown", "Plain title", "# Plain title", "markdown"],
    ["quarto", "---\ntitle: Draft\n---\n\nPlain title", "---\ntitle: Draft\n---\n\n# Plain title", "markdown"],
  ];
  for (const [format, source, expected, headingFormat] of cases) {
    const before = EditorState.create({ schema, doc: docFor(source, format) });
    const paragraph = blocks(before.doc).find(block => block.node.type.name === "paragraph");
    const headingAttrs = { ...paragraph.node.attrs, level: 1 };
    const tr = replaceBlockType(before, paragraph, "heading", headingAttrs);
    const { changes } = apply(source, format, before, tr);
    assert.equal(applyChanges(source, changes), expected, `${format} promotes a paragraph`);

    const headingState = EditorState.create({ schema, doc: docFor(expected, headingFormat) });
    const heading = blocks(headingState.doc).find(block => block.node.type.name === "heading");
    const paragraphTr = replaceBlockType(headingState, heading, "paragraph", {});
    const result = apply(expected, headingFormat, headingState, paragraphTr);
    const reverted = applyChanges(expected, result.changes);
    const expectedParagraph = source;
    assert.equal(reverted, expectedParagraph, `${format} demotes a heading`);
  }
});

test("heading conversion declines optional LaTeX titles and atom content", () => {
  const source = String.raw`\begin{document}
\section[Short]{Long}
\end{document}`;
  const before = EditorState.create({ schema, doc: docFor(source, "latex") });
  const heading = blocks(before.doc)[0];
  const tr = replaceBlockType(before, heading, "paragraph", {});
  const after = before.apply(tr);
  assert.equal(structuralChanges({ before, after, source, format: "latex", map: createPositionMap(before.doc, source, "latex"), transactions: [tr] }), null);
});
