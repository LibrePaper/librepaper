import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

for (const call of ["#heading(bookmarked: false)[Literal title]", "#heading(numbering: none)[Literal title]",
  "#heading(depth: 2)[Literal title]", "#heading(level: 2, outlined: false)[Literal title]",
  "#heading(level: counter(page).get(), [Literal title])", "#heading(body: [Literal title], bookmarked: true)",
  "#page(margin: 3cm)[\n  Literal title\n\n  Further prose.\n]", "#page(body: [Literal title], flipped: true)"]) {
  test(`Typst known body is editable without changing options: ${call.split("\n")[0]}`, () => {
    let source = `Before prose.\n\n${call} <kept>\n\nFollowing prose.`;
    let snapshot = parseDocument(source, "typst");
    for (const [word, insert] of [["Literal title", "X"], ["Literal titleX", "Y"], ["Following prose.", "Z"]]) {
      const field = snapshot.fields.find(field => field.text.trim() === word);
      assert.ok(field);
      const offset = field.text.indexOf(word) + word.length;
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: offset, to: offset, text: insert });
      source = source.slice(0, field.from + offset) + insert + source.slice(field.from + offset);
      assert.equal(plan?.source, source);
      snapshot = parseDocument(source, "typst");
    }
    assert.equal(source.includes("<kept>"), true);
    assert.equal(snapshot.fields.some(field => /bookmarked|numbering|counter\(page\)|flipped/.test(field.text)), false);
  });
}
test("page body reuses table parsing, keeping settings and comments exact", () => {
  let source = "#page(flipped: true)[\n// hidden body note\n#table(columns: 2, [Header], [Value], [Mercury], [57.9])\n]\n\nFollowing.";
  let snapshot = parseDocument(source, "typst");
  for (const word of ["Header", "Mercury", "Following."]) {
    const field = snapshot.fields.find(field => field.text === word);
    assert.ok(field);
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: word.length, text: "Edited" });
    source = source.replace(word, "Edited");
    assert.equal(plan?.source, source);
    snapshot = parseDocument(source, "typst");
  }
  assert.equal(source.includes("// hidden body note"), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("hidden body note")), false);
});
for (const call of ["#heading(body: counter(page).get())", "#page(body: compute())", "#heading(body: ([Hidden],))", "#heading([Hidden], [Other])",
  "#unknown[Hidden]", "#page[Hidden].func()", "#heading[Hidden][Other]"]) {
  test(`unsupported body stays protected: ${call}`, () => {
    const snapshot = parseDocument(`${call}\n\nFollowing.`, "typst");
    assert.equal(snapshot.fields.some(field => /Hidden|Other|compute|counter/.test(field.text)), false);
    assert.equal(snapshot.fields.some(field => field.text === "Following."), true);
  });
}
test("known bodies protect nested computed calls and comments", () => {
  const source = "#heading(level: 2)[Visible #unknown([Secret]) title // hidden\nnext]\n\nFollowing.";
  const snapshot = parseDocument(source, "typst");
  assert.equal(snapshot.fields.some(field => /Secret|hidden/.test(field.text)), false);
  assert.equal(snapshot.fields.some(field => field.text.includes("Visible")), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("next")), true);
});
