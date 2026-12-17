import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const newline of ["\n", "\r\n"]) {
    test(`${format} ${newline.length}: multiline paste preserves native source and follow-up typing`, () => {
      const source = `Alpha beta.${newline}${newline}Later.${newline}`, snapshot = parseDocument(source, format);
      const owner = snapshot.fields.find(field => field.text === "Alpha beta.");
      const result = planEdit(snapshot, { kind: "replace", id: owner.id, from: 6, to: 10, text: "one\ntwo\n\nthree" });
      const expected = source.replace("beta", ["one", "two", "", "three"].join(newline));
      assert.equal(result?.source, expected);
      const fresh = parseDocument(expected, format), next = fresh.fields.find(field => field.text === "three.");
      assert.equal(planEdit(fresh, { kind: "replace", id: next.id, from: 5, to: 5, text: "!" })?.source, expected.replace("three.", "three!."));
    });
    test(`${format} ${newline.length}: Enter at the end before another block leaves an editable empty field`, () => {
      const source = `Alpha${newline}${newline}Beta${newline}`, snapshot = parseDocument(source, format), owner = snapshot.fields[0];
      const result = planEdit(snapshot, { kind: "split", id: owner.id, from: 5 });
      const fresh = parseDocument(result.source, format), empty = fresh.fields.find(field => field.from === result.caret && field.text === "");
      assert.equal(Boolean(empty), true);
      assert.equal(planEdit(fresh, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Middle" })?.source,
        `Alpha${newline}${newline}Middle${newline}${newline}Beta${newline}`);
    });
  }
  test(`${format}: Enter at document edges keeps insertion fields`, () => {
    for (const offset of [0, 5]) {
      const source = "Alpha", snapshot = parseDocument(source, format);
      const split = planEdit(snapshot, { kind: "split", id: snapshot.fields[0].id, from: offset });
      const fresh = parseDocument(split.source, format);
      assert.equal(fresh.fields.some(field => field.text === ""), true);
      const target = fresh.fields.find(field => field.from === split.caret) ?? fresh.fields.find(field => field.text === "");
      assert.equal(planEdit(fresh, { kind: "replace", id: target.id, from: 0, to: 0, text: "X" }) !== null, true);
    }
  });
}
for (const [format, source] of [["markdown", "> quote"], ["quarto", ": definition"], ["typst", "/ term"]]) {
  test(`${format}: existing structural marker bytes remain untouched on interior edits`, () => {
    const snapshot = parseDocument(source, format), owner = snapshot.fields.at(-1);
    const result = planEdit(snapshot, { kind: "replace", id: owner.id, from: owner.text.length, to: owner.text.length, text: "!" });
    assert.equal(result?.source, source + "!");
  });
}
for (const format of ["markdown", "quarto", "typst"]) {
  test(`${format}: pasted new list markers are encoded as plaintext`, () => {
    const snapshot = parseDocument("Alpha", format);
    assert.equal(planEdit(snapshot, { kind: "replace", id: snapshot.fields[0].id, from: 5, to: 5, text: "\n- item" })?.source, "Alpha\n\\- item");
  });
}
test("multiline replacement declines styled, cell and nested prose owners", () => {
  for (const [format, source, text] of [["markdown", "**Alpha**", "Alpha"], ["markdown", "|Alpha|Beta|\n|---|---|", "Alpha"],
    ["typst", "#block[\nAlpha\n]", "Alpha"]]) {
    const snapshot = parseDocument(source, format), owner = snapshot.fields.find(field => field.text === text);
    assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: 1, to: 1, text: "one\ntwo" }), null);
  }
});
