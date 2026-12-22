import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

for (const format of ["markdown", "quarto"]) for (const [token, mark] of [["~", "subscript"], ["^", "superscript"]]) {
  test(`${format} ${mark}: escaped-space ownership and consecutive edits retain exact source`, () => {
    let source = `Before stays.\n\nThe index is x${token}i\\ j${token} in the matrix.\n\nAfter stays.\n`;
    let snapshot = parseDocument(source, format);
    const script = snapshot.fields.filter(field => field.marks.includes(mark));
    assert.deepEqual(script.map(field => [field.text, field.value ?? field.text]), [["i", "i"], ["\\ ", " "], ["j", "j"]]);
    for (const [word, insert] of [["i", "X"], ["j", "Y"], ["After stays.", "Z"]]) {
      const field = snapshot.fields.find(field => field.text === word);
      assert.ok(field);
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 1, to: 1, text: insert });
      source = source.slice(0, field.from + 1) + insert + source.slice(field.from + 1);
      assert.equal(plan?.source, source);
      snapshot = parseDocument(source, format);
      assert.equal(snapshot.fields.some(field => field.text === "\\ " && field.value === " " && field.marks.includes(mark)), true);
    }
    let target = snapshot.fields.find(field => field.text === "iX");
    let plan = planEdit(snapshot, { kind: "replace", id: target.id, from: 2, to: 2, text: " more" });
    source = source.replace("iX", String.raw`iX\ more`);
    assert.equal(plan?.source, source);
    assert.equal(plan.caret, source.indexOf("more") + 4);
    snapshot = parseDocument(source, format);
    target = snapshot.fields.find(field => field.text === "more");
    plan = planEdit(snapshot, { kind: "replace", id: target.id, from: 4, to: 4, text: "Q" });
    assert.equal(plan?.source, source.replace("more", "moreQ"));
  });
  test(`${format} ${mark}: escaped trailing spaces work; unescaped whitespace stays protected`, () => {
    const valid = parseDocument(`x${token}i\\ ${token} end.`, format);
    assert.equal(valid.fields.some(field => field.text === "\\ " && field.value === " " && field.marks.includes(mark)), true);
    for (const body of ["i j", "i\tj", "i\nj", String.raw`i\\ j`]) {
      const snapshot = parseDocument(`Before x${token}${body}${token} after.`, format);
      assert.equal(snapshot.fields.some(field => field.marks.includes(mark)), false);
    }
    const field = valid.fields.find(field => field.text === "i");
    assert.equal(planEdit(valid, { kind: "replace", id: field.id, from: 1, to: 1, text: "\t" }), null);
    const ordinary = parseDocument(String.raw`Before i\ j after.`, format);
    assert.equal(ordinary.fields.some(field => field.value === " "), false, "space decoding is script-scoped");
  });
}
