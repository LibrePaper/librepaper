import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const occurrences = (doc, needle) => {
  const found = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (let at = node.text.indexOf(needle); at >= 0; at = node.text.indexOf(needle, at + 1)) found.push(pos + at);
  });
  return found;
};
const tablesOf = doc => {
  const tables = [];
  doc.descendants(node => { if (node.type.name === "table") tables.push(node); });
  return tables;
};
const cellNodesOf = doc => {
  const cells = [];
  doc.descendants(node => { if (node.type.name === "table_cell") cells.push(node); });
  return cells;
};
const cellTexts = table => Array.from({ length: table.childCount }, (_, r) =>
  Array.from({ length: table.child(r).childCount }, (_, c) => table.child(r).child(c).textContent));
/** Document-order summary of every table cell: text, alignment and drawn rules. */
const cellsSummary = doc => cellNodesOf(doc).map(cell => ({
  text: cell.textContent,
  alignment: cell.attrs.alignment || "",
  ruleLeft: cell.attrs.ruleLeft,
  ruleRight: cell.attrs.ruleRight,
}));
const byText = (doc, text) => cellNodesOf(doc).find(cell => cell.textContent === text);

/** Insert text after the first occurrence of needle and return the planned native source. */
function typeAfter(source, needle, insertion) {
  const doc = docFor(source);
  const state = EditorState.create({ schema, doc });
  const at = occurrences(doc, needle)[0];
  assert.ok(Number.isInteger(at), `missing text: ${needle}`);
  const transaction = state.tr.insertText(insertion, at + needle.length);
  return planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction],
  }).source;
}

const placements = {
  before: `#grid(\n  columns: 3,\n  grid.vline(x: 1, start: 0, end: 2, stroke: 1pt),\n  [Alpha], [Beta], [Gamma],\n  [Delta], [Epsilon], [Zeta],\n)`,
  between: `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1, stroke: 1pt), [Gamma], [Delta])`,
  after: `#grid(\n  columns: 2,\n  [Alpha], [Beta],\n  [Gamma], [Delta],\n  grid.vline(x: 1),\n)`,
};

test("cells stay directly editable around a grid.vline in any argument position", () => {
  assert.equal(typeAfter(placements.before, "Epsilon", "!"), placements.before.replace("Epsilon", "Epsilon!"));
  assert.equal(typeAfter(placements.between, "Gamma", "!"), placements.between.replace("Gamma", "Gamma!"));
  assert.equal(typeAfter(placements.after, "Beta", "!"), placements.after.replace("Beta", "Beta!"));
});

test("a grid.vline takes no cell slot, so rows and columns do not shift", () => {
  const expected = {
    before: [["Alpha", "Beta", "Gamma"], ["Delta", "Epsilon", "Zeta"]],
    between: [["Alpha", "Beta"], ["Gamma", "Delta"]],
    after: [["Alpha", "Beta"], ["Gamma", "Delta"]],
  };
  for (const [name, source] of Object.entries(placements)) {
    const tables = tablesOf(docFor(source));
    assert.equal(tables.length, 1, source);
    assert.equal(tables[0].attrs.environment, "typst-grid");
    assert.deepEqual(cellTexts(tables[0]), expected[name], source);
  }
});

test("an edited cell beside a grid.vline reparses with the same row structure", () => {
  const edited = typeAfter(placements.between, "Gamma", "!");
  const table = tablesOf(docFor(edited))[0];
  assert.deepEqual(cellTexts(table), [["Alpha", "Beta"], ["Gamma!", "Delta"]]);
});

test("unedited grids with grid.vline round trip byte for byte", () => {
  const extra = [
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(), [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1,), [Gamma], [Delta],)`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(stroke: 0.5pt, x: 1), [Gamma], [Delta])`,
    `#grid(columns: 2, grid.cell(align: center)[Alpha], grid.vline(x: 1), [Beta], [Gamma], [Delta])`,
  ];
  for (const source of [...Object.values(placements), ...extra]) {
    const doc = docFor(source);
    assert.equal(tablesOf(doc).length, 1, source);
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
  }
});

test("alignment and cell text survive a complete grid with a grid.cell and a grid.vline", () => {
  const source = `#grid(columns: 2, grid.cell(align: center)[Alpha], grid.vline(x: 1), [Beta], [Gamma], [Delta])`;
  const doc = docFor(source);
  const table = tablesOf(doc)[0];
  assert.ok(table, "complete grid with a valid vline is a table");
  assert.deepEqual(cellTexts(table), [["Alpha", "Beta"], ["Gamma", "Delta"]]);
  assert.equal(byText(doc, "Alpha").attrs.alignment, "center");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const edited = typeAfter(source, "Gamma", "!");
  assert.equal(edited, source.replace("Gamma", "Gamma!"));
  assert.equal(byText(docFor(edited), "Alpha").attrs.alignment, "center");
});

test("options, whitespace and the surrounding wrapper survive an edit exactly", () => {
  const source = `Intro line.\n\n#grid(\n  columns: 2,\n  gutter: 4pt,\n  grid.vline(x: 1, start: 0, end: 1, stroke: 1pt),\n  [Alpha], [Beta],\n  [Gamma], [Delta],\n)\n\nOutro line.\n`;
  const result = typeAfter(source, "Delta", "!");
  assert.equal(result, source.replace("Delta", "Delta!"));
  assert.ok(result.startsWith("Intro line.\n\n"));
  assert.ok(result.endsWith("\n)\n\nOutro line.\n"));
});

test("a grid.vline with exactly one computed or unknown argument falls back to source", () => {
  const declined = [
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: n), [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1, stroke: red + 1pt), [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(1), [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1, x: 2), [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1, dash: "dashed"), [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: calc.min(1, 2)), [Gamma], [Delta])`,
    `#grid(columns: 2, grid.cell(align: center)[Alpha], grid.vline(x: n), [Beta], [Gamma], [Delta])`,
  ];
  for (const source of declined) {
    const doc = docFor(source);
    assert.equal(tablesOf(doc).length, 0, source);
    assert.ok(doc.content.content.some(node => node.type.name === "raw_block"), source);
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
  }
});

test("an unterminated grid call with a grid.vline falls back to source without throwing", () => {
  const declined = [
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1, [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1), [Gamma], [Delta]`,
  ];
  for (const source of declined) {
    let doc = null;
    assert.doesNotThrow(() => { doc = docFor(source); }, source);
    assert.equal(tablesOf(doc).length, 0, source);
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
  }
});

test("an unknown grid element or a computed grid.hline still falls back to source", () => {
  const declined = [
    `#grid(columns: 2, [Alpha], [Beta], grid.foo(x: 1), [Gamma], [Delta])`,
    `#grid(columns: 2, [Alpha], [Beta], grid.hline(y: n), [Gamma], [Delta])`,
  ];
  for (const source of declined) {
    const doc = docFor(source);
    assert.equal(tablesOf(doc).length, 0, source);
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
  }
});

test("an incomplete grid with a valid grid.vline falls back to source", () => {
  const source = `#grid(columns: 2, [Alpha], [Beta], grid.vline(x: 1), [Gamma])`;
  const doc = docFor(source);
  assert.equal(tablesOf(doc).length, 0);
  assert.ok(doc.content.content.some(node => node.type.name === "raw_block"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("a grid.cell with an unsupported argument falls back to source around a valid grid.vline", () => {
  const source = `#grid(columns: 2, grid.cell(stroke: red)[Alpha], grid.vline(x: 1), [Beta], [Gamma], [Delta])`;
  const doc = docFor(source);
  assert.equal(tablesOf(doc).length, 0);
  assert.ok(doc.content.content.some(node => node.type.name === "raw_block"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("a grid.vline at x marks both the cells ending at x (right) and the cells starting at x (left)", () => {
  const source = `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 1, stroke: 2pt))`;
  const doc = docFor(source);
  assert.deepEqual(cellsSummary(doc).map(({ text, ruleLeft, ruleRight }) => [text, ruleLeft ?? null, ruleRight ?? null]), [
    ["Alpha", null, "2pt"], ["Beta", "2pt", null], ["Gamma", null, "2pt"], ["Delta", "2pt", null],
  ]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("a grid.vline at x equal to the column count draws a right rule, with a 1pt default width", () => {
  const source = `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 2))`;
  const cells = cellsSummary(docFor(source));
  assert.deepEqual(cells.map(({ text, ruleRight }) => [text, ruleRight ?? null]), [
    ["Alpha", null], ["Beta", "1pt"], ["Gamma", null], ["Delta", "1pt"],
  ]);
});

test("start and end limit the rows, with end exclusive", () => {
  const onlyLastRow = `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 1, start: 1, end: 2))`;
  assert.deepEqual(cellsSummary(docFor(onlyLastRow)).map(cell => cell.ruleLeft ?? null), [null, null, null, "1pt"]);
  const onlyFirstRow = `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 1, end: 1))`;
  assert.deepEqual(cellsSummary(docFor(onlyFirstRow)).map(cell => cell.ruleLeft ?? null), [null, "1pt", null, null]);
});

test("stroke none draws nothing, and a line without x is preserved but not drawn", () => {
  const sources = [
    `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 1, stroke: none))`,
    `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(stroke: 1pt))`,
  ];
  for (const source of sources) {
    const doc = docFor(source);
    assert.equal(tablesOf(doc).length, 1, source);
    for (const cell of cellNodesOf(doc)) {
      assert.equal(cell.attrs.ruleLeft ?? null, null, source);
      assert.equal(cell.attrs.ruleRight ?? null, null, source);
    }
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
  }
});

test("a colspan that crosses the line draws nothing, and a rowspan cell needs every one of its rows", () => {
  const crossing = `#grid(columns: 3, grid.cell(colspan: 2)[Alpha], [Beta], grid.vline(x: 1), [Gamma], [Delta], [Epsilon])`;
  const crossed = cellsSummary(docFor(crossing));
  assert.equal(crossed.find(cell => cell.text === "Alpha").ruleLeft ?? null, null);
  assert.equal(crossed.find(cell => cell.text === "Alpha").ruleRight ?? null, null);
  assert.equal(crossed.find(cell => cell.text === "Gamma").ruleRight, "1pt");
  assert.equal(crossed.find(cell => cell.text === "Delta").ruleLeft, "1pt");
  assert.equal(serialize(docFor(crossing).toJSON(), "typst"), crossing);

  const partial = `#grid(columns: 2, grid.cell(rowspan: 2)[Alpha], [Beta], [Gamma], grid.vline(x: 1, start: 1))`;
  const partialCells = cellsSummary(docFor(partial));
  assert.equal(partialCells.find(cell => cell.text === "Alpha").ruleRight ?? null, null);
  assert.equal(partialCells.find(cell => cell.text === "Gamma").ruleLeft, "1pt");
  assert.equal(serialize(docFor(partial).toJSON(), "typst"), partial);

  const full = `#grid(columns: 2, grid.cell(rowspan: 2)[Alpha], [Beta], [Gamma], grid.vline(x: 0, start: 0))`;
  assert.equal(cellsSummary(docFor(full)).find(cell => cell.text === "Alpha").ruleLeft, "1pt");
});

test("a grid.vline with x beyond the column count, or rows past the table, falls back to source", () => {
  const declined = [
    `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 3))`,
    `#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 1, end: 3))`,
  ];
  for (const source of declined) {
    const doc = docFor(source);
    assert.equal(tablesOf(doc).length, 0, source);
    assert.equal(serialize(doc.toJSON(), "typst"), source, source);
  }
});

test("the table_cell toDOM spec emits the drawn rule as an inline border", () => {
  const doc = docFor(`#grid(columns: 2, [Alpha], [Beta], [Gamma], [Delta], grid.vline(x: 1, stroke: 1.5pt), grid.vline(x: 2, stroke: 2pt))`);
  const beta = byText(doc, "Beta");
  const [tag, attrs] = nodeSpecs.table_cell.toDOM(beta);
  assert.equal(tag, "td");
  assert.equal(attrs.style, "border-left: 1.5pt solid currentColor; border-right: 2pt solid currentColor");
  const alpha = byText(doc, "Alpha");
  assert.equal(nodeSpecs.table_cell.toDOM(alpha)[1].style, "border-right: 1.5pt solid currentColor");
});
