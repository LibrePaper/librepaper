import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { reviewMap } from "../../web/src/lib/prosemirror-shared/review-map.js";

const project = (source, format) => { const snapshot = parseDocument(source, format); return { snapshot, ...projection(snapshot) }; };
/** The node type and exact source of every block with a pencil of its own. */
function sourced(source, format) {
  const { doc, objects } = project(source, format), found = [];
  doc.descendants(node => {
    if (node.attrs.source == null) return;
    const { from, to } = objects.get(node.attrs.source);
    found.push([node.type.name, source.slice(from, to)]);
  });
  return found;
}
const tabular = String.raw`\begin{tabular}{l@{\quad}r} % columns
  \toprule
  Age & 0.03 \\
  \bottomrule
\end{tabular}`;
const float = String.raw`\begin{table}[htbp]
  \centering
  \caption[Short]{Regression estimates.}
  \label{tab:kept}
  ${tabular}
\end{table}`;
const front = `---
title: "Old title"
author:
  - name: Jane Doe
    email: jane@example.com
date: 2024-01-15
format: html
---`;

for (const newline of ["\n", "\r\n"]) {
  const native = text => text.replaceAll("\n", newline);
  test(`a table float opens once, as a whole (${newline.length})`, () => {
    assert.deepEqual(sourced(native(`Before.\n\n${float}\n\nAfter.`), "latex"), [["container", native(float)]]);
    const body = `\\documentclass{article}\n\\begin{document}\nBefore.\n\n${float}\n\n${float.replace("kept", "two")}\n\\end{document}\n`;
    assert.deepEqual(sourced(native(body), "latex"), [["container", native(float)], ["container", native(float.replace("kept", "two"))]]);
  });
  for (const format of ["markdown", "quarto"]) test(`front matter opens once, with both of its fences (${format}, ${newline.length})`, () => {
    assert.deepEqual(sourced(native(`${front}\n\nBody text.\n`), format), [["container", native(front)]]);
  });
}
test("a table outside a float opens its own source", () => {
  const pipe = "| A | B |\n|---|---|\n| c | d |", typst = "#table(\n  columns: 2,\n  [A], [B],\n)";
  assert.deepEqual(sourced(`Before.\n\n${tabular}\n\nAfter.`, "latex"), [["table", tabular]]);
  assert.deepEqual(sourced(`Before.\n\n${typst}\n\nAfter.`, "typst"), [["table", typst]]);
  for (const format of ["markdown", "quarto"]) assert.deepEqual(sourced(`Before.\n\n${pipe}\n\nAfter.`, format), [["table", pipe]]);
});
test("other containers and protected blocks have no source of their own", () => {
  for (const [source, format] of [
    ["\\begin{theorem}\nInside.\n\\end{theorem}", "latex"], ["\\begin{itemize}\n\\item One\n\\end{itemize}", "latex"],
    ["\\title{Name}\n\nText.", "latex"], ["#block[\nInside.\n]", "typst"], ["::: {.note}\nInside.\n:::", "quarto"],
    ["![Caption](plot.png)", "markdown"], ["---\ntoc: true\n---\n\nText.", "quarto"],
    [float.replace("Regression", "$x$"), "latex"],
  ]) assert.deepEqual(sourced(source, format), [], source);
});
test("source access is not object ownership, so copy, review and Enter ignore it", () => {
  for (const [source, format, word] of [[`Before.\n\n${float}\n\nAfter.`, "latex", "Regression"], [`${front}\n\nBody text.\n`, "quarto", "Jane Doe"]]) {
    const { snapshot, doc, nativeFields, visualFields, objects } = project(source, format);
    doc.descendants(node => { if (node.attrs.source != null) assert.equal("owner" in node.attrs, false); });
    const map = reviewMap(snapshot, nativeFields, objects, doc), at = source.indexOf(word);
    const field = snapshot.fields.find(item => item.from <= at && at < item.to);
    assert.equal(map.toVisual(at + 3, 1), visualFields.find(entry => entry.field === field).range.from + at + 3 - field.from);
    const hidden = source.indexOf(format === "latex" ? "tab:kept" : "jane@");
    assert.equal(map.toVisual(hidden, 1), null, "a hidden value has no review position");
  }
});
test("a source that no longer parses is one protected object without a pencil", () => {
  const open = front.slice(0, -4);
  for (const [source, format] of [[`${open}\n\nBody text.\n`, "quarto"], [float.replace("\\end{table}", ""), "latex"]]) {
    const { doc, objects } = project(source, format);
    assert.deepEqual(sourced(source, format), []);
    assert.equal(doc.childCount, 1);
    assert.equal(doc.firstChild.type.name, "opaque");
    assert.deepEqual(objects.get(doc.firstChild.attrs.owner), { from: 0, to: source.length });
  }
});
