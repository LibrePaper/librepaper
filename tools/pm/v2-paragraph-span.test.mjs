import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit, planParagraphSpan } from "../../web/src/lib/prosemirror-v2/model.js";

for (const format of ["latex", "typst", "markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
  for (const separator of [newline, newline + newline, newline + " \t" + newline]) {
    test(`${format}: plain span replacement/delete ${JSON.stringify(separator)}`, () => {
      const source = `Alpha beta.${separator}Middle prose.${separator}Gamma delta.${newline}${newline}Later prose.${newline}`;
      const snapshot = parseDocument(source, format), from = source.indexOf("beta"), to = source.indexOf("delta");
      for (const text of ["joined ", "", "pasted words. "]) {
        const plan = planParagraphSpan(snapshot, { from, to, text });
        const expected = source.slice(0, from) + text + source.slice(to);
        assert.equal(plan?.source, expected);
        assert.deepEqual(plan.changes, [{ from, to, expected: source.slice(from, to), insert: text }]);
        assert.equal(plan.caret, from + text.length);
        const fresh = parseDocument(expected, format), field = fresh.fields.find(field => field.text.includes("Later"));
        assert.equal(planEdit(fresh, { kind: "replace", id: field.id, from: 5, to: 5, text: "X" })?.source,
          expected.replace("Later", "LaterX"));
      }
      assert.equal(planParagraphSpan(snapshot, { from, to, text: "two\nlines" }), null);
      assert.equal(planParagraphSpan({ ...snapshot, source: source.replace("Alpha", "Omega") }, { from, to, text: "x" }), null);
    });
  }
  test(`${format}: separator-only deletion and whole document deletion`, () => {
    const source = `Alpha${newline}${newline}Beta`, snapshot = parseDocument(source, format);
    assert.equal(planParagraphSpan(snapshot, { from: 5, to: source.indexOf("Beta"), text: "" })?.source, "AlphaBeta");
    assert.equal(planParagraphSpan(snapshot, { from: 0, to: source.length, text: "" })?.source, "");
  });
  test(`${format}: grapheme interiors refuse`, () => {
    const source = `A e\u0301.${newline}${newline}Beta.`, snapshot = parseDocument(source, format);
    assert.equal(planParagraphSpan(snapshot, { from: 3, to: source.indexOf("Beta") + 2, text: "x" }), null);
  });
}
for (const [format, middle] of [["latex", "% hidden\n"], ["typst", "// hidden\n"], ["markdown", "<!-- hidden -->\n"], ["quarto", "<!-- hidden -->\n"],
  ["markdown", "**Styled**\n"], ["typst", "$x$\n"], ["latex", "\\section{Heading}\n"], ["markdown", "- Item\n"]]) {
  test(`${format}: refuses intervening hidden or nonplain owner ${middle}`, () => {
    const source = `Alpha.\n\n${middle}\nBeta.`, snapshot = parseDocument(source, format);
    assert.equal(planParagraphSpan(snapshot, { from: 2, to: source.indexOf("Beta") + 2, text: "x" }), null);
  });
}
test("a replacement cannot introduce Markdown syntax by joining punctuation", () => {
  const source = "Alpha-\n\n-beta.";
  assert.equal(planParagraphSpan(parseDocument(source, "markdown"), { from: 6, to: source.indexOf("-beta"), text: "" }), null);
});
test("nested containers stay outside this top-level operation", () => {
  const source = "#quote[Alpha.\n\nBeta.]";
  assert.equal(planParagraphSpan(parseDocument(source, "typst"), { from: source.indexOf("Alpha") + 2, to: source.indexOf("Beta") + 2, text: "x" }), null);
});
