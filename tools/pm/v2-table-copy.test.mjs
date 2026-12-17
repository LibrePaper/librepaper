import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native clipboard imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { sourceRange, createRichClipboard } = await import("../../web/src/lib/prosemirror-v2/clipboard.js");
const tables = {
  latex: "\\begin{tabular}{ll}\nAlpha & Beta \\\\\nGamma & Delta \\\\\n\\end{tabular}",
  typst: "#table(columns: 2, [Alpha], [Beta], [Gamma], [Delta])",
  markdown: "|Alpha|Beta|\n|---|---|\n|Gamma|Delta|",
  quarto: "|Alpha|Beta|\n|---|---|\n|Gamma|Delta|",
};
function nodes(blocks) { return blocks.flatMap(block => [block, ...nodes(block.children || [])]); }
const piece = (snapshot, text, from, to) => {
  const field = snapshot.fields.find(field => field.text === text);
  assert.equal(Boolean(field), true, `missing ${text}`);
  return { id: field.id, from, to };
};
for (const [format, table] of Object.entries(tables)) {
  for (const newline of ["\n", "\r\n"]) {
    test(`${format}: native table copies close cell and block boundaries ${newline.length}`, () => {
      const native = table.replaceAll("\n", newline), source = `Before.${newline}${newline}${native}${newline}${newline}Following.`;
      const snapshot = parseDocument(source, format), tableNode = nodes(snapshot.blocks).find(block => block.kind === "table");
      assert.equal(Boolean(tableNode), true);
      const alpha = snapshot.fields.find(field => field.text.trim() === "Alpha"), beta = snapshot.fields.find(field => field.text.trim() === "Beta");
      assert.equal(Boolean(alpha && beta), true);
      const a = alpha.text.indexOf("Alpha"), b = beta.text.indexOf("Beta");
      const within = sourceRange(snapshot, [{ id: alpha.id, from: a + 1, to: a + 4 }]);
      assert.equal(source.slice(within.from, within.to), "lph");
      const across = sourceRange(snapshot, [{ id: alpha.id, from: a + 2, to: a + 5 }, { id: beta.id, from: b, to: b + 2 }]);
      assert.equal(across.from, tableNode.from);
      const tableEnd = tableNode.to - ((format === "markdown" || format === "quarto") ? newline.length : 0);
      assert.equal(across.to, tableEnd);
      assert.equal(source.slice(across.from, across.to), native);
      const before = piece(snapshot, "Before.", 0, 7);
      const entering = sourceRange(snapshot, [before, { id: alpha.id, from: a, to: a + 2 }]);
      assert.equal(entering.from, 0);
      assert.equal(entering.to, tableEnd);
      const leaving = sourceRange(snapshot, [{ id: beta.id, from: b + 1, to: b + 4 }, piece(snapshot, "Following.", 0, 4)]);
      assert.equal(leaving.from, tableNode.from);
      assert.equal(source.slice(leaving.from, leaving.to).endsWith("Foll"), true);
      const clipboard = createRichClipboard();
      assert.equal(clipboard.copy(snapshot, [before, { id: alpha.id, from: a, to: a + 2 }], source.slice(entering.from, entering.to)), null);
    });
  }
}

test("nested semantic tables close only the crossed table and then the outer table when needed", () => {
  const source = "{[aa|bb]}|cc";
  const fields = [
    { id: "f0", from: 2, to: 4, text: "aa", extents: [], marks: [], kind: "cell" },
    { id: "f1", from: 5, to: 7, text: "bb", extents: [], marks: [], kind: "cell" },
    { id: "f2", from: 10, to: 12, text: "cc", extents: [], marks: [], kind: "cell" },
  ];
  const cell = (from, to, field) => ({ kind: "cell", from, to, inline: [field] });
  const inner = { kind: "table", from: 1, to: 8, children: [{ kind: "row", children: [cell(2, 4, fields[0]), cell(5, 7, fields[1])] }] };
  const outer = { kind: "table", from: 0, to: 12, children: [{ kind: "row", children: [
    { kind: "cell", from: 1, to: 8, children: [inner] }, cell(10, 12, fields[2]),
  ] }] };
  const snapshot = { source, fields, blocks: [outer] };
  const range = sourceRange(snapshot, [{ id: "f0", from: 1, to: 2 }, { id: "f1", from: 0, to: 1 }]);
  assert.equal(source.slice(range.from, range.to), "[aa|bb]");
  const crossing = sourceRange(snapshot, [{ id: "f0", from: 1, to: 2 }, { id: "f2", from: 0, to: 1 }]);
  assert.equal(source.slice(crossing.from, crossing.to), source);
});


test("pipe table copying retains trailing spaces and drops only its terminal line ending", () => {
  for (const newline of ["\n", "\r\n"]) {
    const native = ["|Alpha|Beta|  ", "|---|---|", "|Gamma|Delta|   "].join(newline);
    const source = native + newline + newline + "Following.";
    const snapshot = parseDocument(source, "markdown");
    const range = sourceRange(snapshot, [piece(snapshot, "Alpha", 0, 5), piece(snapshot, "Beta", 0, 4)]);
    assert.equal(source.slice(range.from, range.to), native);
  }
});

test("LaTeX table copying retains its enclosing resizebox spelling", () => {
  const native = "\\resizebox{.8\\linewidth}{!}{" + tables.latex + "}";
  const snapshot = parseDocument(native, "latex");
  const alpha = snapshot.fields.find(field => field.text.trim() === "Alpha"), beta = snapshot.fields.find(field => field.text.trim() === "Beta");
  assert.equal(Boolean(alpha && beta), true);
  const a = alpha.text.indexOf("Alpha"), b = beta.text.indexOf("Beta");
  const range = sourceRange(snapshot, [{ id: alpha.id, from: a, to: a + 3 }, { id: beta.id, from: b, to: b + 2 }]);
  assert.equal(native.slice(range.from, range.to), native);
});
