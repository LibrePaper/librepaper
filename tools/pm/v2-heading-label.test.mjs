import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { planHeading, headingState } from "../../web/src/lib/prosemirror-v2/headings.js";
import { sourceRange } from "../../web/tests/fixtures/legacy-visual/clipboard.js";

for (const newline of ["\n", "\r\n"]) {
  for (const suffix of ["\\label{sec:one}", " \\label{sec:one} \\label{sec:two}% retained"]) {
    test(`latex: heading edits and levels retain labels ${JSON.stringify([newline, suffix])}`, () => {
      const source = `\\begin{document}${newline}\\section{Repeated title}${suffix}${newline}${newline}Following prose.${newline}\\end{document}${newline}`;
      const snapshot = parseDocument(source, "latex"), title = snapshot.fields.find(field => field.text === "Repeated title");
      assert.equal(Boolean(title), true);
      assert.equal(title.kind, "heading");
      assert.equal(snapshot.fields.some(field => field.text.includes("sec:one")), false);
      const edit = planEdit(snapshot, { kind: "replace", id: title.id, from: 9, to: 14, text: "heading" });
      const expected = source.replace("Repeated title", "Repeated heading");
      assert.equal(edit?.source, expected);
      assert.equal(edit?.changes.length, 1);
      const fresh = parseDocument(expected, "latex"), updated = fresh.fields.find(field => field.text === "Repeated heading");
      const selection = { anchor: updated.from + 2, head: updated.to };
      assert.equal(headingState(fresh, selection).level, 1);
      const change = planHeading(fresh, selection, 2);
      assert.equal(change?.source, expected.replace("\\section{", "\\subsection{"));
      assert.equal(change?.changes.length, 1);
      assert.equal(change?.changes[0].expected, "\\section{");
      const paragraph = planHeading(fresh, selection, 0);
      assert.equal(paragraph?.source, expected.replace("\\section{Repeated heading}", "Repeated heading"));
      assert.equal(planEdit(fresh, { kind: "split", id: updated.id, from: 4 }) === null, true);
      assert.equal(planEdit(fresh, { kind: "join", id: updated.id }) === null, true);
      const following = fresh.fields.find(field => field.text.includes("Following prose."));
      const range = sourceRange(fresh, [{ id: updated.id, from: 0, to: updated.text.length },
        { id: following.id, from: 0, to: "Following".length }]);
      assert.equal(range?.from, expected.indexOf("\\section{"));
      assert.equal(expected.slice(range.from, range.to).includes(suffix), true);
      assert.equal(planEdit(fresh, { kind: "replace", id: following.id, from: 0, to: 9, text: "Next" })?.source,
        expected.replace("Following", "Next"));
    });
  }
}
test("latex: changing a starred heading level keeps the star, body and suffix", () => {
  const source = "\\subsubsection*{Starred title}  \\label{sec:star}% retained\r\n\r\nNext paragraph.";
  const snapshot = parseDocument(source, "latex");
  const title = snapshot.fields.find(field => field.text === "Starred title");
  assert.ok(title);
  const selection = { anchor: title.to, head: title.from };
  assert.deepEqual(headingState(snapshot, selection), { level: 3, maxHeading: 3 });
  const plan = planHeading(snapshot, selection, 1);
  assert.equal(plan?.source, source.replace("\\subsubsection*", "\\section*"));
  assert.deepEqual(plan?.changes, [{ from: 0, to: title.from, expected: "\\subsubsection*{", insert: "\\section*{" }]);
  assert.deepEqual(headingState(parseDocument(plan.source, "latex"), plan.caret), { level: 1, maxHeading: 3 });
});

test("latex: unsafe heading suffixes and redefined labels remain protected", () => {
  for (const source of ["\\section{Title}\\label{unsafe{nested}}", "\\section{Title}\\unknown{suffix}",
    "\\renewcommand{\\label}[1]{Hidden}\n\\section{Title}\\label{id}"]) {
    const snapshot = parseDocument(source, "latex");
    assert.equal(snapshot.fields.some(field => field.text === "Title"), false);
    assert.equal(planHeading(snapshot, { anchor: source.indexOf("Title"), head: source.indexOf("Title") + 5 }, 2) === null, true);
  }
});
