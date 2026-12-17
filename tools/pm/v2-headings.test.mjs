import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planHeading, headingState, maxHeadingLevel } = await import("../../web/src/lib/prosemirror-v2/headings.js");

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  test(`${format}: paragraph and heading conversion preserves body and native caret`, () => {
    const source = "Alpha beta.\r\n\r\nFollowing.\r\n", snapshot = parseDocument(source, format), selection = { anchor: 3, head: 7 };
    const plan = planHeading(snapshot, selection, 2);
    const prefix = format === "latex" ? "\\subsection{" : format === "typst" ? "== " : "## ";
    assert.equal(plan?.source, prefix + "Alpha beta." + (format === "latex" ? "}" : "") + source.slice(11));
    assert.equal(plan.changes.every(change => !change.expected), true, "conversion only inserts boundary tokens");
    assert.deepEqual(plan.caret, { anchor: selection.anchor + prefix.length, head: selection.head + prefix.length });
    const fresh = parseDocument(plan.source, format);
    assert.equal(headingState(fresh, plan.caret).level, 2);
    const restored = planHeading(fresh, plan.caret, 0);
    assert.equal(restored?.source, source);
    assert.deepEqual(restored.caret, selection);
    assert.equal(maxHeadingLevel(format), format === "latex" ? 3 : 6);
    assert.equal(planHeading(snapshot, selection, maxHeadingLevel(format) + 1), null);
  });
  test(`${format}: heading level changes retain separators, spelling and inline styles`, () => {
    const body = format === "latex" ? String.raw`Title \emph{kept}` : format === "typst" ? "Title _kept_" : "Title *kept*";
    const source = format === "latex" ? `  \\section*{${body}}\n` : `  ${format === "typst" ? "=" : "#"}   ${body}\n`;
    const snapshot = parseDocument(source, format), field = snapshot.fields.find(field => field.text.startsWith("Title"));
    const selection = { anchor: field.from + 2, head: field.from + 2 };
    const plan = planHeading(snapshot, selection, 3);
    const expected = format === "latex" ? source.replace("section*", "subsubsection*")
      : source.replace(format === "typst" ? "=   " : "#   ", format === "typst" ? "===   " : "###   ");
    assert.equal(plan?.source, expected);
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.changes[0].expected.includes("Title"), false);
  });
}
test("an adjacent paragraph beginning belongs to that paragraph", () => {
  const source = "First\nSecond", snapshot = parseDocument(source, "markdown");
  assert.equal(planHeading(snapshot, { anchor: 6, head: 6 }, 1)?.source, "First\n# Second");
});
test("TeX trailing comments cannot swallow a new heading closing brace", () => {
  const snapshot = parseDocument("Alpha % retained\n", "latex");
  assert.equal(planHeading(snapshot, { anchor: 2, head: 2 }, 1), null);
});
test("cells, protected blocks and cross-block selections refuse heading conversion", () => {
  const table = parseDocument("|Cell|Other|\n|---|---|\n", "markdown");
  const cell = table.fields.find(field => field.kind === "cell");
  assert.equal(planHeading(table, { anchor: cell.from, head: cell.from }, 1), null);
  const prose = parseDocument("First\n\nSecond", "typst");
  assert.equal(planHeading(prose, { anchor: 0, head: 10 }, 1), null);
});
