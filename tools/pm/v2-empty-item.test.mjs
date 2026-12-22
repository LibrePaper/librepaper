import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

for (const nl of ["\n", "\r\n"]) for (const indent of ["", "  ", "\t"]) {
  test(`new empty LaTeX item owns the split caret (${nl.length}, ${JSON.stringify(indent)})`, () => {
    const source = `\\begin{itemize}${nl}${indent}\\item One${nl}${indent}\\end{itemize}${nl}${nl}Following.`;
    const snapshot = parseDocument(source, "latex"), first = snapshot.fields.find(field => field.kind === "item" && field.text.startsWith("One"));
    assert.ok(first);
    const split = planEdit(snapshot, { kind: "split", id: first.id, from: 3 });
    assert.ok(split);
    const expected = source.replace("One", `One${nl}${indent}\\item `);
    assert.equal(split.source, expected);
    assert.equal(split.caret, expected.indexOf("\\item ", expected.indexOf("\\item ") + 1) + "\\item ".length);
    const saved = parseDocument(split.source, "latex"), empty = saved.fields.find(field => field.kind === "item" && field.text === "");
    assert.ok(empty);
    assert.equal(empty.from, split.caret);
    assert.equal(empty.to, split.caret);
    assert.equal(split.source.slice(empty.from, empty.from + nl.length), nl, "insertion precedes the original line break");
    const typed = planEdit(saved, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Z" });
    assert.equal(typed?.source, expected.slice(0, split.caret) + "Z" + expected.slice(split.caret));
    const reopened = parseDocument(typed.source, "latex"), field = reopened.fields.find(field => field.kind === "item" && field.from === split.caret);
    assert.ok(field);
    assert.equal(field.text[0], "Z");
    const next = planEdit(reopened, { kind: "replace", id: field.id, from: 1, to: 1, text: "q" });
    assert.equal(next?.source, typed.source.slice(0, split.caret + 1) + "q" + typed.source.slice(split.caret + 1));
    assert.ok(next.source.endsWith(`${nl}${indent}\\end{itemize}${nl}${nl}Following.`));
  });
  test(`existing empty item leaves the next marker indentation untouched (${nl.length}, ${JSON.stringify(indent)})`, () => {
    const source = `\\begin{enumerate}${nl}\\item ${nl}${indent}\\item Two${nl}${indent}\\end{enumerate}${nl}${nl}Following.`;
    const parsed = parseDocument(source, "latex"), empty = parsed.fields.find(field => field.kind === "item" && field.text === "");
    assert.ok(empty);
    const point = source.indexOf("\\item ") + "\\item ".length;
    assert.deepEqual([empty.from, empty.to], [point, point]);
    const typed = planEdit(parsed, { kind: "replace", id: empty.id, from: 0, to: 0, text: "One" });
    assert.equal(typed?.source, source.slice(0, point) + "One" + source.slice(point));
    assert.ok(typed.source.includes(`${nl}${indent}\\item Two${nl}${indent}\\end{enumerate}`));
  });
}
test("comment-only item does not masquerade as an empty literal slot", () => {
  const source = "\\begin{itemize}\n\\item % hidden\n\\end{itemize}";
  const parsed = parseDocument(source, "latex");
  assert.equal(parsed.fields.some(field => field.text.includes("hidden")), false);
  assert.equal(parsed.source, source);
});

test("nonbreaking space remains authored item text rather than layout", () => {
  const source = "\\begin{itemize}\n\\item \u00a0\n\\end{itemize}";
  const parsed = parseDocument(source, "latex"), field = parsed.fields.find(field => field.kind === "item");
  assert.ok(field);
  assert.equal(field.text, "\u00a0");
  assert.equal(source.slice(field.from, field.to), "\u00a0");
  assert.equal(planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: 1, text: "X" })?.source, source.replace("\u00a0", "X"));
});
