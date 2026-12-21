import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { sourceRange } from "../../web/tests/fixtures/legacy-visual/clipboard.js";
import { planSpan } from "../../web/src/lib/prosemirror-v2/model.js";
const pieces = (snapshot, from, to) => snapshot.fields.filter(field => field.from < to && field.to > from).map(field =>
  ({ id: field.id, from: Math.max(from, field.from) - field.from, to: Math.min(to, field.to) - field.from }));
function range(snapshot, from, to) {
  const found = sourceRange(snapshot, pieces(snapshot, from, to));
  assert.ok(found);
  return snapshot.source.slice(found.from, found.to);
}
for (const name of ["itemize", "enumerate", "description"]) for (const nl of ["\n", "\r\n"]) {
  test(`${name}: cross-item copy takes the complete native list (${nl.length})`, () => {
    const label = name === "description" ? "[Label] " : " ";
    const list = [`\\begin{${name}}`, `\\item${label}First \\emph{entry}.`, `\\item${label}Second entry.`, `\\end{${name}}`].join(nl);
    const source = `Before.${nl}${nl}${list}${nl}${nl}Following.`, parsed = parseDocument(source, "latex");
    const first = source.indexOf("First"), second = source.indexOf("Second"), end = second + "Second entry.".length;
    assert.equal(range(parsed, first, end), list);
    assert.equal(range(parsed, first + 1, second + 3), list, "partial first/last items still own the entire list");
    assert.equal(range(parsed, 0, first + 2), source.slice(0, source.indexOf(list) + list.length));
    assert.equal(range(parsed, second + 2, source.length), source.slice(source.indexOf(list)));
    assert.equal(planSpan(parsed, { pieces: pieces(parsed, first, end), text: "Changed" }), null, "native list ownership is not a cross-item edit license");
    assert.equal(range(parsed, first, first + 5), "First");
    const styled = source.indexOf("entry");
    assert.equal(range(parsed, styled, styled + 5), String.raw`\emph{entry}`);
    assert.equal(range(parsed, styled + 1, styled + 4), "ntr");
    assert.equal(range(parsed, second, end), "Second entry.");
    if (name === "description") {
      const start = source.indexOf("Label"), bodyEnd = source.indexOf("First") + 5;
      assert.equal(range(parsed, start, start + 5), "Label");
      assert.equal(range(parsed, start, bodyEnd), source.slice(start - 1, bodyEnd), "crossing a label edge stays in this item");
    }
  });
}
test("single-item selections do not expand even when they cover its whole literal text", () => {
  const source = String.raw`\begin{itemize}\item Only item.\end{itemize}`, parsed = parseDocument(source, "latex");
  const at = source.indexOf("Only item.");
  assert.equal(range(parsed, at, at + 10), "Only item.");
});
