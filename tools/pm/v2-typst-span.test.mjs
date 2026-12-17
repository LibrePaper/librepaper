import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { sourceRange } from "../../web/src/lib/prosemirror-v2/clipboard.js";
import { projection, schema } from "../../web/src/lib/prosemirror-v2/projection.js";

const fixtures = new Map(JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"))
  .map(fixture => [fixture.id, fixture.source]));
const parse = source => parseDocument(source, "typst");
const texts = source => parse(source).fields.map(field => field.text);
/** Rows of cells: a plain cell is its text, a spanning one `[text, colspan, rowspan]`, and a protected body is `#`. */
const rows = source => parse(source).blocks.find(block => block.kind === "table")?.children.map(row => row.children.map(cell => {
  const text = cell.inline.map(item => item.kind === "opaque" ? "#" : item.text).join("");
  return cell.colspan || cell.rowspan ? [text, cell.colspan ?? 1, cell.rowspan ?? 1] : text;
}));
function replace(source, before, after, spelling = after) {
  const snapshot = parse(source), at = source.indexOf(before);
  const field = snapshot.fields.find(field => field.from <= at && field.to >= at + before.length);
  assert.ok(field, `no field holds ${before}`);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + before.length, text: after });
  assert.equal(plan?.source, source.slice(0, at) + spelling + source.slice(at + before.length));
  return plan.source;
}

for (const [id, expected] of [
  ["cell-colspan", [["Substance", "Subcritical", "Supercritical"], ["Water", ["374 to 647", 2, 1]]]],
  ["cell-rowspan", [[["Group A", 1, 2], "Ada"], ["9"], ["Alan", "8"]]],
  ["grid-cell-span", [[["Wide heading", 3, 1]], ["Left", "Middle", "Right"]]],
  ["cell-rowspan-rotated", [[["#", 1, 3], "0.2", "104", "5"], ["3.2", "108", "4"], ["1.6", "84", "1"]]],
]) for (const newline of ["\n", "\r\n"]) {
  test(`real example typst.table.${id}: exact rows and spans, and edits keep them ${newline.length}`, () => {
    const source = fixtures.get(`typst.table.${id}`).replaceAll("\n", newline);
    assert.deepEqual(rows(source), expected);
    for (const word of expected.flat().map(cell => Array.isArray(cell) ? cell[0] : cell).filter(word => word.length > 2)) {
      let next = replace(source, word, "Zebra");
      next = replace(next, "Zebra", "Zebra]", "Zebra\\]");
      assert.deepEqual(rows(next).map(row => row.length), expected.map(row => row.length));
    }
  });
}

test("spans in both directions, in one cell and side by side", () => {
  assert.deepEqual(rows("#table(columns: 4, table.cell(colspan: 2, rowspan: 2)[Big], [a], [b], [c], table.cell(rowspan: 2)[Tall], [d], [e], [f])"),
    [[["Big", 2, 2], "a", "b"], ["c", ["Tall", 1, 2]], ["d", "e", "f"]]);
  assert.deepEqual(rows("#table(columns: 3, table.cell(rowspan: 2)[L], table.cell(colspan: 2)[R], [x], [y])"),
    [[["L", 1, 2], ["R", 2, 1]], ["x", "y"]]);
  assert.deepEqual(rows("#table(columns: 2, [A], table.cell(rowspan: 2)[B], [C])"), [["A", ["B", 1, 2]], ["C"]]);
});
test("headers and footers may hold spans of their own", () => {
  const source = "#table(columns: 3, table.header(table.cell(rowspan: 2)[H], table.cell(colspan: 2)[G], [p], [q]), [1], [2], [3], table.footer(table.cell(colspan: 3)[F]))";
  assert.deepEqual(rows(source), [[["H", 1, 2], ["G", 2, 1]], ["p", "q"], ["1", "2", "3"], [["F", 3, 1]]]);
});
test("a table inside a figure keeps its spans", () => {
  const source = "#figure(table(columns: 2, table.cell(colspan: 2)[Wide], [a], [b]), caption: [Text])";
  const table = parse(source).blocks[0].children.find(block => block.kind === "table");
  assert.deepEqual(table.children.map(row => row.children.map(cell => cell.colspan)), [[2], [undefined, undefined]]);
  replace(source, "Wide", "Broad");
});
test("the other arguments of a cell keep their bytes", () => {
  const source = '#table(columns: 2, table.cell(fill: rgb("#eee"), colspan: 2, inset: (x: 2pt, y: 1pt))[Body], [B], [C])';
  assert.deepEqual(texts(source), ["Body", "B", "C"]);
  replace(source, "Body", "Text");
});
test("only a single literal trailing body is editable", () => {
  for (const cell of ["table.cell(colspan: 2, [In])", "table.cell([In], colspan: 2)", "table.cell(colspan: 2)[In][In]", "table.cell(colspan: 2, total)[In]",
    "table.cell(colspan: 2)[In <mark>]", "table.cell(colspan: 2, rotate(90deg)[In])"]) {
    const source = `#table(columns: 2, ${cell}, [B], [C])`;
    assert.deepEqual(rows(source), [[["#", 2, 1]], ["B", "C"]], cell);
    assert.deepEqual(texts(source), ["B", "C"], cell);
  }
});

test("a span that is not a literal size keeps the table protected", () => {
  assert.deepEqual(texts("#table(columns: 2, table.cell(colspan: 2)[A], [B], [C])"), ["A", "B", "C"]);
  for (const args of ["colspan: n", "colspan: 0", "colspan: -1", "colspan: 1 + 1", "colspan: 2.0", "colspan: 1000", "colspan: 2, colspan: 2",
    "colspan: /* two */ 2", "colspan: 2, x: 0", "y: 0, colspan: 2", "..options", "colspan: 2, ..options"]) {
    const snapshot = parse(`#table(columns: 2, table.cell(${args})[A], [B], [C])`);
    assert.equal(snapshot.blocks[0].kind, "opaque", args);
    assert.equal(snapshot.fields.length, 0, args);
  }
});
test("a layout that is not exactly full stays protected", () => {
  for (const [reason, columns, cells] of [
    ["wider than the columns left", 2, "[A], table.cell(colspan: 2)[B], [C]"],
    ["wider than the table", 2, "table.cell(colspan: 3)[A], [B]"],
    ["over a taken place", 3, "[A], table.cell(rowspan: 2)[B], [C], table.cell(colspan: 2)[D], [E]"],
    ["a hole in the last row", 2, "table.cell(rowspan: 2)[A], [B]"],
    ["past the last row", 2, "table.cell(rowspan: 3)[A], [B], [C]"],
    ["a row without its own cell", 2, "table.cell(colspan: 2, rowspan: 2)[A], [B], [C]"],
    ["a last row without its own cell", 1, "table.cell(rowspan: 2)[A]"],
    ["out of a header", 2, "table.header(table.cell(rowspan: 2)[A], [B]), [C]"],
    ["into a footer", 2, "table.cell(rowspan: 2)[A], [B], table.footer([C])"],
    ["a header that ends inside a row", 3, "table.header(table.cell(colspan: 2)[A]), [B]"],
  ]) {
    const snapshot = parse(`#table(columns: ${columns}, ${cells})`);
    assert.equal(snapshot.blocks[0].kind, "opaque", reason);
    assert.equal(snapshot.fields.length, 0, reason);
  }
});
test("cells without spans carry no span", () => {
  const snapshot = parse("#table(columns: 2, [A], [B], [C], total)");
  assert.deepEqual(snapshot.blocks[0].children.map(row => row.children.map(cell => Object.keys(cell))),
    Array(2).fill(Array(2).fill(["kind", "from", "to", "inline"])));
  assert.deepEqual(rows("#table(columns: 1000000000, [A])"), undefined);
});

test("a copied body is text, and a copy across cells takes the source between them", () => {
  const source = "#table(columns: 3, [Water], table.cell(colspan: 2)[374 to 647])", snapshot = parse(source), [first, second] = snapshot.fields;
  const copy = pieces => { const range = sourceRange(snapshot, pieces); return source.slice(range.from, range.to); };
  assert.equal(copy([{ id: second.id, from: 0, to: 3 }]), "374");
  assert.equal(copy([{ id: second.id, from: 0, to: 10 }]), "374 to 647");
  assert.equal(copy([{ id: first.id, from: 0, to: 5 }, { id: second.id, from: 0, to: 3 }]), "Water], table.cell(colspan: 2)[374");
});
test("spans reach the cell node, also around a list, and ordinary cells keep a bare td", () => {
  const source = "#table(columns: 2, table.cell(colspan: 2)[\n  - Draft\n  - Review\n], table.cell(rowspan: 2)[A], [B], [C])";
  const cells = [];
  projection(parse(source)).doc.descendants(node => { if (node.type === schema.nodes.cell) cells.push(node); });
  assert.deepEqual(cells.map(cell => [cell.attrs.colspan, cell.attrs.rowspan]), [[2, 1], [1, 2], [1, 1], [1, 1]]);
  assert.deepEqual(cells.map(cell => schema.nodes.cell.spec.toDOM(cell)), [
    ["td", { colspan: 2, rowspan: null }, 0], ["td", { colspan: null, rowspan: 2 }, 0],
    ["td", { colspan: null, rowspan: null }, 0], ["td", { colspan: null, rowspan: null }, 0]]);
  assert.equal(cells[0].childCount, 2);
});
