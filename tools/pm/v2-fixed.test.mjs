import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { fixedTableAt, fitFixedEdit } from "../../web/src/lib/compiler-visual/source/fixed.js";

const cases = [
  ["grid", "+----------+----------+\n| Name     | Notes    |\n+==========+==========+\n| Alpha    | First    |\n+----------+----------+"],
  ["aligned grid", "+----------+----------+\n| Name     | Notes    |\n+:=========+=========:+\n| Alpha    | First    |\n+----------+----------+"],
  ["simple", "Name      Notes\n--------  --------\nAlpha     First"],
  ["headerless", "--------  --------\nAlpha     First\nBeta      Second\n--------  --------"],
  ["multiline", "--------------------\nName      Notes\n--------  ----------\nAlpha     First\n          continues\n\nBeta      Second\n--------------------"],
];
for (const format of ["markdown", "quarto"]) for (const [name, body] of cases) for (const newline of ["\n", "\r\n"]) {
  test(`${format}: ${name} exact padding and consecutive edits (${newline.length})`, () => {
    let source = ("Before.\n\n" + body + "\n\nAfter.").replaceAll("\n", newline);
    for (const [before, after] of [["Alpha", "é"], ["é", "éclair"], ["éclair", "Zebra"], ["Zebra", "ZebraX"], ["ZebraX", "Z"]]) {
      const snapshot = parseDocument(source, format), field = snapshot.fields.find(field => field.text === before);
      assert.equal(Boolean(field?.fixed), true);
      const tail = /^ */.exec(source.slice(field.to))[0];
      const expected = source.slice(0, field.from) + after.padEnd(before.length + tail.length) + source.slice(field.to + tail.length);
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: before.length, text: after });
      assert.equal(Boolean(plan), true);
      assert.equal(plan.source, expected);
      assert.equal(plan.source.includes("After."), true);
      source = plan.source;
    }
  });
}
test("bounded cells refuse overflow and preserve interior word separators", () => {
  const source = "+------------+\n| Big word   |\n+------------+";
  const snapshot = parseDocument(source, "markdown"), field = snapshot.fields.find(field => field.text === "Big word");
  const edit = text => planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 3, text });
  assert.equal(edit("Enormously long"), null);
  assert.equal(edit("Huge").source, source.replace("Big word   ", "Huge word  "));
  assert.equal(planEdit(snapshot, { kind: "mark", id: field.id, from: 0, to: 3, mark: "strong" }), null);
});
test("unknown grid spans and malformed widths stay opaque", () => {
  for (const source of ["+-----+-----+\n| A   | B   |\n+--+--+-----+", "+-----+-----+\n| A | B |\n+-----+-----+"]) {
    assert.equal(fixedTableAt(source, 0).opaque, true);
    assert.equal(parseDocument(source, "markdown").fields.length, 0);
  }
});
test("padding helper rejects stale ranges and newline insertion", () => {
  const field = { from: 0, to: 1, fixed: { from: 0, to: 4, bounded: true } };
  assert.equal(fitFixedEdit("A   |", field, { from: 0, to: 1, insert: "B\n", caret: 2 }), null);
  assert.equal(fitFixedEdit("A", field, { from: 0, to: 1, insert: "B", caret: 1 }), null);
});

test("empty grid cell retains room for first text", () => {
  const source = "+------+\n|      |\n+------+", snapshot = parseDocument(source, "markdown");
  const field = snapshot.fields.find(field => field.kind === "cell" && !field.text);
  assert.equal(Boolean(field), true);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "New" });
  assert.equal(plan.source, source.replace("|      |", "| New  |"));
});

test("ordinary rules do not absorb following prose", () => {
  for (const format of ["markdown", "quarto"]) {
    const source = "Before.\n\n---\n\nFollowing paragraph.\n\nMore prose.";
    assert.equal(fixedTableAt(source, source.indexOf("---")), null);
    assert.equal(parseDocument(source, format).fields.some(field => field.text === "Following paragraph."), true);
  }
});
test("unsupported new glyphs and pipes refuse without destroying the table", () => {
  const source = "+------+\n| Name |\n+------+", snapshot = parseDocument(source, "markdown"), field = snapshot.fields.find(field => field.text === "Name");
  for (const text of ["|", "😀", "界", "e\u0301"]) assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 4, text }), null);
  assert.equal(snapshot.source, source);
  assert.equal(parseDocument(source, "markdown").fields.some(field => field.text === "Name"), true);
});
test("a cleared fixed cell can be filled again", () => {
  let source = "+--------+\n| Name   |\n+--------+";
  let snapshot = parseDocument(source, "markdown"), field = snapshot.fields.find(field => field.text === "Name");
  const cleared = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 4, text: "" });
  assert.equal(Boolean(cleared), true);
  source = cleared.source;
  snapshot = parseDocument(source, "markdown");
  field = snapshot.fields.find(field => field.kind === "cell" && !field.text);
  assert.equal(Boolean(field), true);
  const refilled = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "New" });
  assert.equal(refilled.source, source.replace("|        |", "| New    |"));
});


for (const word of ["-89.2 °C", "1961-1990"]) {
  for (const shift of [0, 1]) test(`ordinary plus beside a hyphen remains editable grid text ${word}/${shift}`, () => {
    const source = `+------------------+\n| ${word.padEnd(16)} |\n+------------------+`;
    const snapshot = parseDocument(source, "markdown"), field = snapshot.fields.find(item => item.text === word);
    assert.equal(Boolean(field), true);
    const at = word.indexOf("-") + shift;
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at, text: "+" });
    const changed = word.slice(0, at) + "+" + word.slice(at);
    assert.equal(plan?.source, source.replace(`${word.padEnd(16)} `, changed.padEnd(17)));
    const fresh = parseDocument(plan.source, "markdown"), updated = fresh.fields.find(item => item.text === changed);
    assert.equal(Boolean(updated), true);
    assert.equal(planEdit(fresh, { kind: "replace", id: updated.id, from: at + 1, to: at + 1, text: "x" }) !== null, true);
  });
}
