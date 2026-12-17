import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planCitation } from "../../web/src/lib/prosemirror-v2/citations.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

for (const [format, syntax] of [["latex", "\\cite{smith2020}"], ["typst", "#cite(<smith2020>)"], ["markdown", "[@smith2020]"], ["quarto", "[@smith2020]"]]) {
  test(`${format}: exact citation insertion and following edit`, () => {
    const source = "Body prose.\n\nFollowing prose.", snapshot = parseDocument(source, format);
    const plan = planCitation(snapshot, { anchor: 2, head: 2 }, "smith2020");
    assert.deepEqual(plan.changes, [{ from: 2, to: 2, expected: "", insert: syntax }]);
    assert.equal(plan.source, `Bo${syntax}dy prose.\n\nFollowing prose.`);
    assert.equal(plan.caret, 2 + syntax.length);
    const next = parseDocument(plan.source, format), field = next.fields.find(field => field.text.includes("Following"));
    assert.equal(planEdit(next, { kind: "replace", id: field.id, from: 9, to: 9, text: "X" })?.source,
      `Bo${syntax}dy prose.\n\nFollowingX prose.`);
    for (const key of ["bad key", "key}", "key\nnext", ""]) assert.equal(planCitation(snapshot, { anchor: 2, head: 2 }, key), null);
    assert.equal(planCitation(snapshot, { anchor: 2, head: 3 }, "smith2020"), null);
    assert.equal(planCitation(snapshot, { anchor: 2, head: 2 }, "smith2020", "Changed"), null);
    assert.equal(planCitation({ ...snapshot, source: source.replace("Body", "Gone") }, { anchor: 2, head: 2 }, "smith2020"), null);
  });
  test(`${format}: unsupported source and grapheme interiors refuse citation insertion`, () => {
    const source = "A e\u0301 👩‍🔬 end.", snapshot = parseDocument(source, format);
    for (const at of [3, source.indexOf("👩") + 1, source.indexOf("👩") + 2]) assert.equal(planCitation(snapshot, { anchor: at, head: at }, "smith2020"), null);
    const math = parseDocument("Before $x^2$ after.", format);
    assert.equal(planCitation(math, { anchor: 9, head: 9 }, "smith2020"), null);
  });
}
test("metadata scalar citation insertion stays unsupported", () => {
  const snapshot = parseDocument('---\ntitle: "Body"\n---\n\nFollowing.', "quarto"), at = snapshot.source.indexOf("Body") + 2;
  assert.equal(planCitation(snapshot, { anchor: at, head: at }, "smith2020"), null);
});

test("LaTeX title and Typst template metadata refuse native citations", () => {
  for (const [format, source] of [["latex", String.raw`\title{Body}`], ["typst", "#show: paper.with(title: [Body])"]]) {
    const snapshot = parseDocument(source, format), at = source.indexOf("Body") + 2;
    assert.equal(planCitation(snapshot, { anchor: at, head: at }, "smith2020"), null);
  }
});
