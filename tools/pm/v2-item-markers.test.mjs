import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native item marker imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
for (const format of ["markdown", "quarto", "typst"]) {
  for (const newline of ["\n", "\r\n"]) {
    for (const delimiter of [".", ")"]) {
      test(`${format}: sequential decimal marker ${delimiter} continues exact indentation ${newline.length}`, () => {
        for (const indent of ["", "  "]) {
          const source = `${indent}1${delimiter} One${newline}${indent}2${delimiter} Two${newline}${newline}Following.`;
          const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text === "Two");
          assert.equal(Boolean(field), true);
          const plan = planEdit(snapshot, { kind: "split", id: field.id, from: 3 });
          const expected = source.replace("Two", `Two${newline}${indent}3${delimiter} `);
          assert.equal(plan?.source, expected);
          assert.equal(plan?.caret, expected.indexOf(`${indent}3${delimiter} `) + indent.length + 3);
          assert.equal(plan?.changes.length, 1);
          assert.equal(plan.changes[0].expected, "");
          const fresh = parseDocument(expected, format), empty = fresh.fields.find(item => item.kind === "item" && item.from === plan.caret && item.text === "");
          assert.equal(Boolean(empty), true);
          const typed = planEdit(fresh, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Three" });
          assert.equal(typed?.source, expected.slice(0, plan.caret) + "Three" + expected.slice(plan.caret));
        }
      });
    }
  }
}
for (const format of ["markdown", "quarto"]) {
  for (const source of ["1. One", "1. One\n1. Two"]) {
    test(`${format}: repeated-one style remains repeated ${JSON.stringify(source)}`, () => {
      const snapshot = parseDocument(source, format), field = snapshot.fields.at(-1);
      assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: field.text.length })?.source, source + "\n1. ");
    });
  }
  test(`${format}: nested siblings use their own decimal sequence`, () => {
    const source = "1. Parent\n    1. One\n    2. Two\n2. Outer";
    const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text === "Two");
    assert.equal(Boolean(field), true);
    assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 3 })?.source,
      "1. Parent\n    1. One\n    2. Two\n    3. \n2. Outer");
  });
}
test("Typst explicit decimal splits decline before an existing explicit sibling", () => {
  const source = "1. One\n2. Two\n3. Three", snapshot = parseDocument(source, "typst");
  const field = snapshot.fields.find(item => item.text === "Two");
  assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 1 }) === null, true);
  const last = snapshot.fields.find(item => item.text === "Three");
  assert.equal(planEdit(snapshot, { kind: "split", id: last.id, from: 5 })?.source, source + "\n4. ");
});
test("Typst term rows never split into duplicate term markers", () => {
  const source = "/ Term: Definition", snapshot = parseDocument(source, "typst");
  const items = snapshot.fields.filter(item => item.kind === "item");
  assert.equal(items.length > 0, true);
  for (const field of items) {
    assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: Math.min(2, field.text.length) }) === null, true);
  }
});


test("Typst split declines before a math-only explicitly numbered sibling", () => {
  const source = "1. One\n2. $x$", snapshot = parseDocument(source, "typst");
  const field = snapshot.fields.find(item => item.text === "One");
  assert.equal(Boolean(field), true);
  assert.equal(snapshot.blocks[1].marker, "2. ");
  assert.equal(snapshot.blocks[1].inline.some(item => item.id), false);
  assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 3 }) === null, true);
});
