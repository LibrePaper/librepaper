import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

function hidden(snapshot, token) {
  let at = snapshot.source.indexOf(token);
  assert.equal(at >= 0, true);
  while (at >= 0) {
    assert.equal(snapshot.fields.some(field => field.from < at + token.length && field.to > at), false, `${token} remains native syntax`);
    at = snapshot.source.indexOf(token, at + token.length);
  }
}
function edit(source, format, target) {
  const snapshot = parseDocument(source, format), owner = snapshot.fields.find(field => field.text.includes(target));
  assert.equal(Boolean(owner), true, `${target} remains editable`);
  const at = owner.text.indexOf(target), result = planEdit(snapshot, { kind: "replace", id: owner.id, from: at, to: at + target.length, text: target + "X" });
  assert.equal(result?.source, source.replace(target, target + "X"));
  const fresh = parseDocument(result.source, format), next = fresh.fields.find(field => field.text.includes(target + "X")), position = next.text.indexOf(target + "X") + target.length + 1;
  const follow = planEdit(fresh, { kind: "replace", id: next.id, from: position, to: position, text: "Y" });
  assert.equal(follow?.source, source.replace(target, target + "XY"));
}
for (const format of ["markdown", "quarto"]) {
  test(`${format}: nested list markers stay hidden with editable nested labels`, () => {
    const source = "Before.\n\n- Fruit\n    - Apple\n    - Pear\n- Vegetable\n    - Carrot\n\nAfter.\n", snapshot = parseDocument(source, format);
    hidden(snapshot, "- ");
    for (const target of ["Fruit", "Apple", "Carrot", "After"]) edit(source, format, target);
  });
  test(`${format}: caption before a table hides only its structural prefix`, () => {
    const source = "Before.\n\nTable: Prices per fruit.\n\n| Item | Price |\n|------|------:|\n| Apple | 1.20 |\n\nAfter.\n", snapshot = parseDocument(source, format);
    hidden(snapshot, "Table: "); hidden(snapshot, "|------|------:|");
    for (const target of ["Prices", "Item", "Apple", "After"]) edit(source, format, target);
  });
  test(`${format}: caption after a table preserves crossref attributes and later prose`, () => {
    const source = "| Group | Mean |\n|-------|------|\n| A | 1.2 |\n\nTable: Results by group. {#tbl-results}\n\nAfter.\n", snapshot = parseDocument(source, format);
    hidden(snapshot, "Table: "); hidden(snapshot, "{#tbl-results}");
    edit(source, format, "Results"); edit(source, format, "Mean"); edit(source, format, "After");
  });
  test(`${format}: definition continuations distinguish paragraph and nested marker text`, () => {
    const source = "Term\n:   First definition paragraph.\n\n    Second indented paragraph.\n\n    - nested item\n    - another item\n\nAfter.\n", snapshot = parseDocument(source, format);
    hidden(snapshot, ":   "); hidden(snapshot, "- ");
    for (const target of ["Term", "First", "Second", "nested", "another", "After"]) edit(source, format, target);
  });
  test(`${format}: ordinary Table text and unrelated indented code retain their meaning`, () => {
    const source = "Table: ordinary prose with no table.\n\n    code = secret\n\nAfter.\n", snapshot = parseDocument(source, format);
    assert.equal(snapshot.fields.some(field => field.text.includes("Table:")), true);
    assert.equal(snapshot.fields.some(field => field.text.includes("secret")), false);
  });
}
