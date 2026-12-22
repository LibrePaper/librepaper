import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const fixtures = new Map(JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"))
  .map(fixture => [fixture.id, fixture]));
const parse = source => parseDocument(source, "typst");
const splice = (source, from, to, text) => source.slice(0, from) + text + source.slice(to);
const texts = source => parse(source).fields.map(field => field.text).filter(Boolean);
const shape = source => parse(source).blocks.find(block => block.kind === "table")?.children.map(row => row.children.length);
function replaceAt(source, at, before, after) {
  const snapshot = parse(source);
  const field = snapshot.fields.find(field => field.from <= at && field.to >= at + before.length);
  assert.ok(field, `no field holds ${before}`);
  assert.equal(source.slice(field.from, field.to), field.text);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + before.length, text: after });
  assert.ok(plan, `${before} was refused`);
  assert.equal(plan.source, splice(source, at, at + before.length, after));
  return plan.source;
}
const replace = (source, before, after) => replaceAt(source, source.indexOf(before), before, after);

for (const id of ["table.columns-count", "table.columns-mixed", "table.columns-length", "table.columns-fr", "table.align-per-column",
  "table.header", "table.footer", "table.hline", "table.hline-partial", "table.booktabs", "table.regression-standard-errors",
  "table.stroke-function", "table.fill-array", "table.inset-sides", "table.column-gutter-row-gutter", "table.cell-trailing-block",
  "table.cell-math", "table.cell-list", "table.cell-fill", "table.align-cell", "table.cell-colspan", "table.cell-rowspan", "table.grid-cell-span", "layout.grid", "layout.grid-rule", "grid.vline-element"]) {
  test(`real example typst.${id}: every literal cell takes consecutive exact edits`, () => {
    const { source, type } = fixtures.get(`typst.${id}`);
    for (const native of [source, source.replaceAll("\n", "\r\n")]) for (const { text, at } of type) {
      const from = native === source ? at : at + source.slice(0, at).split("\n").length - 1;
      let next = replaceAt(native, from, text, "Zebra");
      next = replaceAt(next, from, "Zebra", "ZebraX");
      replaceAt(next, from, "ZebraX", "Z");
    }
  });
}
for (const id of ["table.csv-rows", "table.header-repeat", "table.footer-repeat", "table.spread-generated-cells",
  "table.import-cell-header", "scripting.call-spread"]) {
  test(`real example typst.${id}: an uncertain layout stays one object`, () => {
    const { source, offset, example } = fixtures.get(`typst.${id}`), snapshot = parse(source);
    const from = source.search(/#(?:table|grid)\(/), to = offset + example.length;
    assert.ok(snapshot.blocks.some(block => block.kind === "opaque" && block.from <= from && block.to >= to));
    assert.equal(snapshot.fields.some(field => field.from < to && field.to > from), false);
  });
}
for (const [id, editable, hidden] of [["cell-breakable", "Notes", "lorem"], ["cell-rowspan-rotated", "104", "Units"], ["rotated-header", "Note", "Score"], ["nested", "Outer", "columns"]]) {
  test(`real example typst.table.${id}: a computed cell is protected beside literal ones`, () => {
    const { source } = fixtures.get(`typst.table.${id}`);
    assert.equal(parse(source).fields.some(field => field.text.includes(hidden)), false);
    const next = replace(source, editable, "Zebra");
    assert.deepEqual(shape(next), shape(source));
  });
}

test("column counts come from integers and literal arrays only", () => {
  const table = columns => `#table(columns: ${columns}, [c], [c], [c], [c], [c], [c])`;
  for (const [columns, count] of [["3", 3], ["auto", 1], ["(auto)", 1], ["(auto,)", 1], ["(2)", 2], ["(1fr, auto, 2cm)", 3],
    ["(1fr, auto, 2cm,)", 3], ["(\n  1fr, // wide\n  .5em\n)", 2]]) {
    assert.deepEqual(shape(table(columns)), Array(6 / count).fill(count), columns);
  }
  for (const columns of ["n", "0", "()", "(1fr,) * 3", "(1fr, ..w)", "(a: 1)", "data.len()", "(1fr, , 2fr)", "4"]) {
    assert.equal(parse(table(columns)).blocks[0].kind, "opaque", columns);
    assert.equal(parse(table(columns)).fields.length, 0, columns);
  }
  assert.deepEqual(shape("#grid([A], [B], columns: 2, [C], [D],)"), [2, 2]);
  assert.equal(shape("#table(columns: 2, columns: 2, [A], [B])"), undefined);
});
test("strings, comments, math, raw text and links do not split arguments", () => {
  const source = '#table(columns: 2, fill: rgb("),]"), /* , [x] */ [a $"]"$ b], [c \\] d],\n  // [skip], )\n' +
    "  [see `]` here], [e], [https://x.org/a//b ok], [f],)\n";
  assert.deepEqual(shape(source), [2, 2, 2]);
  assert.deepEqual(texts(source).filter(text => text.trim()), ["a ", " b", "c ", "\\]", " d", "see ", "]", " here", "e", "https://x.org/a//b ok", "f"]);
  let next = replaceAt(source, source.indexOf("[f]") + 1, "f", "Zebra");
  next = replaceAt(next, next.indexOf("[e]") + 1, "e", "Zebra");
  replaceAt(next, next.indexOf("ok]"), "ok", "Last");
});
test("a lone quote in a cell is text", () => {
  const source = "#table(columns: 2, [5\" screen], [6], [(odd], [7])";
  assert.deepEqual(texts(source), ["5\" screen", "6", "(odd", "7"]);
  replace(replace(source, "6", "Zebra"), "7", "Last");
});
test("multi-line and padded cells keep their layout", () => {
  for (const newline of ["\n", "\r\n"]) {
    let source = "#table(\n  columns: 2,\n  [\n    Alpha\n  ],\n  [ Beta ],\n)\n\nAfter.".replaceAll("\n", newline);
    assert.deepEqual(texts(source), ["Alpha", " Beta ", "After."]);
    for (const [before, after] of [["Alpha", "Zebra"], ["Zebra", "Zebra "], ["Zebra ", "Zebra x"], ["Beta", "B"], ["After.", "Later."]]) {
      source = replace(source, before, after);
    }
    assert.equal(source, "#table(\n  columns: 2,\n  [\n    Zebra x\n  ],\n  [ B ],\n)\n\nLater.".replaceAll("\n", newline));
  }
});
test("a comment inside a cell is neither shown nor changed", () => {
  const source = "#table(columns: 1, [\n  // hidden ]\n  Alpha /* note */ tail // end ]\n])";
  assert.equal(texts(source).some(text => /hidden|note|end/.test(text)), false);
  replace(replace(source, "Alpha", "Zebra"), "tail", "Last");
});
test("a list cell keeps its markers and takes a new item", () => {
  const source = "#table(\n  columns: 1,\n  [\n    - Draft\n    - Review\n  ],\n)", snapshot = parse(source);
  assert.deepEqual(texts(source), ["Draft", "Review"]);
  const split = planEdit(snapshot, { kind: "split", id: snapshot.fields[0].id, from: 5 });
  assert.equal(split.source, source.replace("- Draft", "- Draft\n    - "));
  const fresh = parse(split.source), empty = fresh.fields.find(field => !field.text);
  assert.equal(empty.kind, "item");
  const filled = planEdit(fresh, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Check" });
  assert.equal(filled.source, source.replace("- Draft", "- Draft\n    - Check"));
});
test("a cleared cell can be filled again", () => {
  const source = "#grid(columns: 2, [Name], [Other])", cleared = replace(source, "Name", "");
  const snapshot = parse(cleared), field = snapshot.fields.find(field => !field.text);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "New" }).source, source.replace("Name", "New"));
});
test("typed delimiters cannot close a cell", () => {
  const source = "#table(columns: 2, [Name], [Other])", snapshot = parse(source), field = snapshot.fields[0];
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 4, text: "a`b], [$#/*" });
  assert.equal(plan.source, source.replace("Name", () => "a\\`b\\], \\[\\$\\#/\\*"));
  assert.deepEqual(shape(plan.source), [2]);
  replace(plan.source, "Other", "Last");
});
test("computed cells take one place and stay protected", () => {
  const source = "#table(columns: 2, [A], total, [B], \"text\", [C], calc.round(2.5), [D], table.cell(fill: red)[Body], [E], [#(d)], [F], [<lab> x])";
  assert.deepEqual(shape(source), [2, 2, 2, 2, 2, 2]);
  assert.deepEqual(texts(source), ["A", "B", "C", "D", "Body", "E", "F"]);
  replaceAt(source, source.indexOf("[E]") + 1, "E", "Zebra");
});
test("layouts that are not proven stay opaque", () => {
  for (const args of ["..rows, [A], [B]", "table.cell(x: 1)[A], [B]", "table.cell(..o)[A], [B]", "cell(colspan: 2)[A], [B]", "([A], [B]), [C]",
    "table.header[A], [B], [C], [D]", "[A], table.header[B][C], [D]", "grid.hline(), [A], [B]", "[A], , [B]", "[A], [B], [C]",
    "[A], [#set text(red); B]", "[A], [B], table.footer(..total)", "stroke: none"]) {
    assert.equal(parse(`#table(columns: 2, ${args})`).fields.length, 0, args);
  }
});
test("malformed calls expose nothing", () => {
  for (const source of ["#grid(", "#table()", "#table(columns: 2, [A], [B]", "#table(columns: 2, [A, [B])", "#table(columns: 1, [A] [B)]",
    "#table(columns: 1, [A] [B])", "#table(columns: 1, [$x])", "#table(columns: 1, [`x])", "#table(columns: 1, [5\" x], // [y]\n  [z])"]) {
    assert.equal(parse(source).fields.length, 0, source);
  }
});
test("a label after the call belongs to the table", () => {
  const source = "#table(columns: 1, [A]) <tab>\n\nText.";
  assert.deepEqual(texts(source), ["A", "Text."]);
  replace(replace(source, "A", "Zebra"), "Text", "Last");
});
