import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { planHeading } from "../../web/src/lib/compiler-visual/source/headings.js";

const comments = { latex: ["% note"], typst: ["// note", "/* a\nb */"], markdown: ["<!-- note -->", "<!-- a\nb -->"], quarto: ["<!-- note -->", "<!-- a\nb -->"] };
const crlf = text => text.replaceAll("\n", "\r\n");
const act = (source, format, op) => {
  const snapshot = parseDocument(source, format);
  assert.equal(snapshot.fields.length, 1, JSON.stringify(source));
  return planEdit(snapshot, { from: 0, to: 0, ...op, id: snapshot.fields[0].id });
};

for (const [format, list] of Object.entries(comments)) for (const comment of list) {
  test(`${format}: text typed beside only ${JSON.stringify(comment)} lands below it`, () => {
    for (const [source, before] of [
      [comment, `${comment}\n\n`], [`${comment}\n`, `${comment}\n\n`], [`${comment}\n\n`, `${comment}\n\n`],
      [`${comment}\n${comment}`, `${comment}\n${comment}\n\n`], [`${comment}\n\n${comment}\n`, `${comment}\n\n${comment}\n\n`],
    ]) for (const native of source.includes("\n") ? [text => text, crlf] : [text => text]) {
      const original = native(source), wanted = native(before), label = JSON.stringify(original);
      const plan = act(original, format, { kind: "replace", text: "Text" });
      assert.deepEqual([plan?.source, plan?.caret], [wanted + "Text", wanted.length + 4], label);
      // One insertion at the end: undoing it restores every byte.
      assert.deepEqual(plan.changes, [{ from: original.length, to: original.length, expected: "", insert: wanted.slice(original.length) + "Text" }], label);
      assert.deepEqual(parseDocument(plan.source, format).fields.map(field => field.text), ["Text"], label);
      const enter = act(original, format, { kind: "split" });
      assert.deepEqual([enter?.source, enter?.caret], [wanted + native("\n\n"), wanted.length + native("\n\n").length], label);
      assert.equal(act(original, format, { kind: "replace", text: "one\ntwo" })?.source, wanted + native("one\ntwo"), label);
    }
  });
  test(`${format}: a heading command cannot write into ${JSON.stringify(comment)}`, () => {
    assert.equal(planHeading(parseDocument(comment, format), { anchor: comment.length, head: comment.length }, 1), null);
  });
}
test("an unclosed comment refuses typing", () => {
  for (const [format, open] of [["typst", "/* open"], ["markdown", "<!-- open"], ["quarto", "<!-- open"]])
    for (const source of [open, `${open}\n`, `${open}\n\n`]) for (const op of [{ kind: "replace", text: "Text" }, { kind: "split" }])
      assert.equal(act(source, format, op), null, JSON.stringify([format, source, op.kind]));
});
test("a file of only whitespace keeps its bytes when typing starts", () => {
  for (const format of Object.keys(comments)) for (const source of ["  ", "\n", "\n\n", "\r\n", " \n"]) {
    const snapshot = parseDocument(source, format);
    const plan = planEdit(snapshot, { kind: "replace", id: snapshot.fields[0]?.id, from: 0, to: 0, text: "Text" });
    assert.equal(plan?.source.replace("Text", ""), source, JSON.stringify([format, source]));
  }
});
