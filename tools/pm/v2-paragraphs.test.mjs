import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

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


for (const newline of ["\n", "\r\n"]) {
  test(`latex: plain multiline paste in document body preserves comments and boundaries ${newline.length}`, () => {
    const source = ["\\documentclass{article}", "% preamble retained", "\\begin{document}", "% before retained", "Alpha beta.", "", "% after retained", "", "Following.", "\\end{document}", "% trailing retained", ""].join(newline);
    const snapshot = parseDocument(source, "latex"), owner = snapshot.fields.find(field => field.text === "Alpha beta.");
    assert.equal(Boolean(owner), true);
    const plan = planEdit(snapshot, { kind: "replace", id: owner.id, from: 6, to: 10, text: "one\ntwo\n\nthree" });
    const insert = ["one", "two", "", "three"].join(newline), expected = source.replace("beta", insert);
    assert.equal(plan?.source, expected);
    assert.equal(plan?.changes.length, 1);
    assert.equal(plan.changes[0].from, source.indexOf("beta"));
    assert.equal(plan.changes[0].to, source.indexOf("beta") + 4);
    assert.equal(plan.changes[0].expected, "beta");
    assert.equal(plan.changes[0].insert, insert);
    assert.equal(plan.caret, expected.indexOf("three") + 5);
    const fresh = parseDocument(expected, "latex"), pasted = fresh.fields.find(field => field.text === "three.");
    assert.equal(Boolean(pasted), true);
    const typed = planEdit(fresh, { kind: "replace", id: pasted.id, from: 5, to: 5, text: "!" });
    assert.equal(typed?.source, expected.replace("three.", "three!."));
    const again = parseDocument(typed.source, "latex"), following = again.fields.find(field => field.text === "Following.");
    assert.equal(planEdit(again, { kind: "replace", id: following.id, from: 9, to: 9, text: "X" })?.source,
      typed.source.replace("Following.", "FollowingX."));
  });
}
test("latex: multiline paste remains refused in other document containers and hidden inline gaps", () => {
  for (const body of ["\\begin{theorem}\nAlpha beta.\n\\end{theorem}",
    "\\begin{quote}\nAlpha beta.\n\\end{quote}", "Alpha % retained\nbeta."]) {
    const source = `\\begin{document}\n${body}\n\\end{document}`;
    const snapshot = parseDocument(source, "latex"), owner = snapshot.fields.find(field => field.text.includes("Alpha"));
    assert.equal(Boolean(owner), true);
    assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: 1, to: 1, text: "one\ntwo" }) === null, true);
  }
});


for (const newline of ["\n", "\r\n"]) test(`latex: parser document ownership accepts indentation and ignores commented openers ${newline.length}`, () => {
  const source = ["\\documentclass{article}", "% \\begin{document} is only a comment", "  \\begin{document}", "Alpha beta.", "  \\end{document}", ""].join(newline);
  const snapshot = parseDocument(source, "latex"), documents = snapshot.blocks.filter(block => block.documentBody);
  assert.equal(documents.length, 1);
  assert.equal(source.slice(documents[0].from).startsWith("  \\begin{document}"), true);
  const owner = snapshot.fields.find(field => field.text === "Alpha beta.");
  assert.equal(Boolean(owner), true);
  assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: 6, to: 10, text: "one\ntwo" })?.source,
    source.replace("beta", "one" + newline + "two"));
});
test("latex: an uncertain document boundary protects the opener without hiding later prose", () => {
  const source = "\\documentclass{article}\n\\begin{document}\nAlpha beta.";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.blocks.some(block => block.documentBody), false);
  assert.ok(snapshot.blocks.some(block => block.kind === "opaque" && block.documentBody === false));
  assert.ok(snapshot.fields.some(field => field.text === "Alpha beta."));
});
