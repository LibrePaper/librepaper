import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection, schema } from "../../web/src/lib/prosemirror-v2/projection.js";
function rendered(source, format) {
  const snapshot = parseDocument(source, format), projected = projection(snapshot), items = [];
  projected.doc.descendants(node => {
    if (node.type.name !== "paragraph" || node.attrs.kind !== "item") return;
    const dom = schema.nodes.paragraph.spec.toDOM(node);
    items.push({ text: node.textContent.trim(), marker: node.attrs.marker, indent: node.attrs.indent, domMarker: dom[1]["data-marker"] });
  });
  assert.equal(snapshot.source, source);
  for (const field of snapshot.fields) {
    const range = projected.ranges.get(field.id);
    assert.ok(range);
    assert.equal(projected.doc.textBetween(range.from, range.to, ""), field.value ?? field.text, "marker presentation adds no document characters");
  }
  return items;
}
for (const format of ["markdown", "quarto"]) test(`${format}: decimals, repeated ones and nested numbering`, () => {
  const source = "3. Three\n4. Four\n1. Five\n  1. Nested one\n  1. Nested two\n1. Six\n\nPlain.\n\n1. Restart";
  assert.deepEqual(rendered(source, format), [
    { text: "Three", marker: "3.", indent: 0, domMarker: "3." },
    { text: "Four", marker: "4.", indent: 0, domMarker: "4." },
    { text: "Five", marker: "5.", indent: 0, domMarker: "5." },
    { text: "Nested one", marker: "1.", indent: 2, domMarker: "1." },
    { text: "Nested two", marker: "2.", indent: 2, domMarker: "2." },
    { text: "Six", marker: "6.", indent: 0, domMarker: "6." },
    { text: "Restart", marker: "1.", indent: 0, domMarker: "1." },
  ]);
});
test("Typst plus markers number automatically and retain native indentation", () => {
  const source = "+ First\n  + Nested first\n  + Nested second\n+ Second\n\nPlain.\n\n+ Restart";
  assert.deepEqual(rendered(source, "typst").map(({ marker, indent }) => [marker, indent]), [["1.", 0], ["1.", 2], ["2.", 2], ["2.", 0], ["1.", 0]]);
});
for (const format of ["markdown", "quarto", "typst"]) test(`${format}: unordered markers remain bullets`, () => {
  assert.deepEqual(rendered("- First\n  - Nested\n- Last", format).map(({ marker, indent }) => [marker, indent]), [["•", 0], ["•", 2], ["•", 0]]);
});
test("simple LaTeX enumerate uses the parser's item ordinals, itemize remains bullets", () => {
  const source = String.raw`\begin{enumerate}
\item First
\item Second
\end{enumerate}

\begin{itemize}
\item Bullet
\end{itemize}`;
  assert.deepEqual(rendered(source, "latex").map(({ marker, indent }) => [marker, indent]), [["1.", 0], ["2.", 0], ["•", 0]]);
});
test("unrelated description and non-decimal marker spellings do not become ordered labels", () => {
  const description = String.raw`\begin{description}\item[Label] Body.\end{description}`;
  assert.deepEqual(rendered(description, "latex").map(item => item.marker), ["•"]);
  const option = String.raw`\begin{enumerate}[a)]\item Body.\end{enumerate}`;
  assert.deepEqual(rendered(option, "latex").map(item => item.marker), ["•"]);
});

test("Typst explicit one resets while plus alone continues automatic numbering", () => {
  assert.deepEqual(rendered("2. Two\n1. One\n+ Next\n+ Last", "typst").map(item => item.marker), ["2.", "1.", "2.", "3."]);
});
test("LaTeX parser owns default ordered classification without source rediscovery", () => {
  for (const name of ["enumerate", "compactenum", "inparaenum", "asparaenum"]) {
    const source = `\\begin{${name}}\n\\item First\n\\item Second\n\\end{${name}}`;
    const plain = parseDocument(source, "latex");
    assert.equal(plain.blocks[0].ordered, true);
    const withOptions = parseDocument(source.replace(`{${name}}`, `{${name}}[a)]`), "latex");
    assert.equal(withOptions.blocks[0].ordered, undefined);
    assert.deepEqual(rendered(source, "latex").map(item => item.marker), ["1.", "2."]);
  }
  assert.equal(parseDocument(String.raw`\begin{itemize}\item First\end{itemize}`, "latex").blocks[0].ordered, undefined);
});
