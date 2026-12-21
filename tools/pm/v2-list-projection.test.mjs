import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection, schema } from "../../web/tests/fixtures/legacy-visual/projection.js";
function rendered(source, format) {
  const snapshot = parseDocument(source, format), projected = projection(snapshot), items = [];
  projected.doc.descendants(node => {
    if (node.type.name !== "paragraph" || node.attrs.kind !== "item") return;
    const dom = schema.nodes.paragraph.spec.toDOM(node);
    items.push({ text: node.textContent.trim(), marker: node.attrs.marker, indent: node.attrs.indent, domMarker: dom[1]["data-marker"] });
  });
  assert.equal(snapshot.source, source);
  for (const field of snapshot.fields) {
    const range = projected.visualFields.find(entry => entry.field === field)?.range;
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

for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: ordinary paragraphs reuse schema default attrs`, () => {
  const snapshot = parseDocument("First ordinary paragraph.\n\nSecond paragraph.", format), { doc } = projection(snapshot);
  assert.equal(doc.childCount, 2);
  doc.forEach(node => {
    assert.equal(node.type, schema.nodes.paragraph);
    assert.strictEqual(node.attrs, schema.nodes.paragraph.create().attrs);
  });
  assert.equal(doc.textBetween(0, doc.content.size, "\n\n"), "First ordinary paragraph.\n\nSecond paragraph.");
});
for (const [format, source] of [
  ["markdown", "| A | B |\n|---|---|\n| C | D |"],
  ["quarto", "| A | B |\n|---|---|\n| C | D |"],
  ["typst", "#table(columns: 2, [A], [B], [C], [D])"],
  ["latex", String.raw`\begin{tabular}{ll}A & B \\ C & D \\\end{tabular}`],
]) test(`${format}: unspanned cells reuse schema default attrs`, () => {
  const { doc } = projection(parseDocument(source, format)), texts = [];
  doc.descendants(node => {
    if (!node.type.isInGroup("table_cell")) return;
    const header = (format === "markdown" || format === "quarto") && texts.length < 2;
    assert.strictEqual(node.type, header ? schema.nodes.header_cell : schema.nodes.cell);
    assert.strictEqual(node.attrs, node.type.create().attrs);
    texts.push(node.textContent);
  });
  assert.deepEqual(texts, ["A", "B", "C", "D"]);
});
for (const format of ["markdown", "quarto"]) test(`${format}: special paragraph and inline presentation survives default-attrs sharing`, () => {
  const snapshot = parseDocument("Alpha\nbeta **Bold** and _soft_ ^[Note].\n\n2. Item\n  - Nested", format), { doc, visualFields } = projection(snapshot);
  assert.equal(doc.child(0).attrs.continues, false);
  assert.equal(doc.child(1).attrs.continues, true);
  assert.notStrictEqual(doc.child(1).attrs, schema.nodes.paragraph.create().attrs);
  const items = [], marked = [];
  doc.descendants(node => {
    if (node.type === schema.nodes.paragraph && node.attrs.kind === "item") items.push([node.textContent, node.attrs.marker, node.attrs.indent]);
    if (node.isText && node.marks.length) marked.push([node.text, node.marks.map(mark => mark.type.name)]);
  });
  assert.deepEqual(items, [["Item", "2.", 0], ["Nested", "•", 2]]);
  assert.deepEqual(marked, [["Bold", ["strong"]], ["soft", ["em"]], ["Note", ["inline_note"]]]);
  for (const field of snapshot.fields) {
    const range = visualFields.find(entry => entry.field === field)?.range;
    assert.ok(range);
    assert.equal(doc.textBetween(range.from, range.to, ""), field.value ?? field.text);
  }
});
test("spanned cells retain nondefault geometry", () => {
  const source = String.raw`\begin{tabular}{ll}\multicolumn{2}{c}{Wide} \\ A & B \\\end{tabular}`;
  const snapshot = parseDocument(source, "latex"), { doc } = projection(snapshot), cells = [];
  doc.descendants(node => { if (node.type === schema.nodes.cell) cells.push(node); });
  assert.equal(cells.length, 3);
  assert.equal(cells[0].textContent, "Wide");
  assert.deepEqual({ ...cells[0].attrs }, { colspan: 2, rowspan: 1 });
  assert.notStrictEqual(cells[0].attrs, schema.nodes.cell.create().attrs);
  for (const cell of cells.slice(1)) assert.strictEqual(cell.attrs, schema.nodes.cell.create().attrs);
});
