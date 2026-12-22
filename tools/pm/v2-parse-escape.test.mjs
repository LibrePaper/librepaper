import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

for (const [format, source, values] of [
  ["latex", String.raw`\% start \textbackslash{} middle \textasciitilde{} \textasciicircum{} end.`, ["%", "\\", "~", "^"]],
  ["typst", String.raw`\# start \/\/ middle \* end.`, ["#", "/", "/", "*"]],
  ["markdown", String.raw`\* start \\ middle \[ end.`, ["*", "\\", "["]],
  ["quarto", String.raw`\# start \_ middle \] end.`, ["#", "_", "]"]],
]) {
  test(`${format}: recognized escapes keep native spelling and expose one decoded field`, () => {
    const snapshot = parseDocument(source, format), escaped = snapshot.fields.filter(field => field.value != null);
    assert.deepEqual(escaped.map(field => field.value), values);
    for (const field of escaped) {
      assert.equal(field.text, source.slice(field.from, field.to));
      assert.equal(field.source, source);
      assert.equal(field.value.length, 1);
      assert.equal(field.to > field.from + 1, true);
    }
    assert.equal(snapshot.blocks[0].kind, "prose");
    assert.equal(snapshot.fields.some(field => field.text.includes("start")), true);
  });
}
for (const [format, source, value] of [
  ["latex", String.raw`\textbf{A \% B}`, "%"],
  ["typst", String.raw`#strong[A \# B]`, "#"],
  ["markdown", String.raw`**A \* B**`, "*"],
  ["quarto", String.raw`**A \_ B**`, "_"],
]) {
  test(`${format}: decoded fields retain their parser-owned style wrappers`, () => {
    const snapshot = parseDocument(source, format), escaped = snapshot.fields.find(field => field.value === value);
    assert.equal(Boolean(escaped), true);
    assert.deepEqual(escaped.marks, ["strong"]);
    assert.equal(escaped.extents.length, 1);
    assert.equal(escaped.extents[0].bodyFrom <= escaped.from, true);
    assert.equal(escaped.extents[0].bodyTo >= escaped.to, true);
    assert.equal(source.slice(escaped.from, escaped.to), escaped.text);
  });
}
test("unknown LaTeX commands at line start stay opaque", () => {
  const snapshot = parseDocument(String.raw`\unknown{Secret} after.`, "latex");
  assert.equal(snapshot.blocks[0].kind, "opaque");
  assert.equal(snapshot.fields.length, 0);
});
test("native escape interiors cannot be edited through decoded fields", () => {
  const source = String.raw`A \% B.`, snapshot = parseDocument(source, "latex"), field = snapshot.fields.find(field => field.value === "%");
  for (const [from, to] of [[1, 1], [0, 1], [1, 2]]) {
    assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from, to, text: "x" }), null);
  }
  const result = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: field.text.length, text: "word" });
  assert.equal(result?.source, "A word B.");
  const fresh = parseDocument(result.source, "latex"), owner = fresh.fields.find(field => field.text === "A word B.");
  assert.equal(planEdit(fresh, { kind: "replace", id: owner.id, from: 6, to: 6, text: "!" })?.source, "A word! B.");
});
