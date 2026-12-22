import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const { parseDocument } = await import("../../web/src/lib/compiler-visual/source/parse.js");
const { planHeading, maxHeadingLevel } = await import("../../web/src/lib/compiler-visual/source/headings.js");

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  test(`${format}: paragraph and heading conversion preserves body and native caret`, () => {
    const source = "Alpha beta.\r\n\r\nFollowing.\r\n", snapshot = parseDocument(source, format), selection = { anchor: 3, head: 7 };
    const plan = planHeading(snapshot, selection, 2);
    const prefix = format === "latex" ? "\\subsection{" : format === "typst" ? "== " : "## ";
    assert.equal(plan?.source, prefix + "Alpha beta." + (format === "latex" ? "}" : "") + source.slice(11));
    assert.equal(plan.changes.every(change => !change.expected), true, "conversion only inserts boundary tokens");
    assert.deepEqual(plan.caret, { anchor: selection.anchor + prefix.length, head: selection.head + prefix.length });
    const fresh = parseDocument(plan.source, format);
    assert.equal(fresh.blocks.find(block => block.kind === "heading")?.level, 2);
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

for (const [format, heading, prefix] of [["quarto", "## 1. Results", "## "], ["markdown", "# - Item", "# "],
  ["typst", "= + One", "= "], ["markdown", "## # Hello", "## "], ["quarto", "## # Hello", "## "]]) {
  test(`${format}: demotion refuses reinterpreting ${heading}`, () => {
    const source = heading + "\n\nFollowing.", snapshot = parseDocument(source, format);
    const from = prefix.length + 1, to = heading.length - 1;
    for (const selection of [{ anchor: from, head: from }, { anchor: from, head: to }, { anchor: to, head: from }])
      assert.equal(planHeading(snapshot, selection, 0) === null, true, "demotion must preserve prose meaning");
    assert.equal(snapshot.source, source);
  });
}
for (const format of ["typst", "markdown", "quarto"]) {
  test(`${format}: numbered titles without list markers still demote exactly`, () => {
    const prefix = format === "typst" ? "== " : "## ";
    for (const title of ["1 Results", "1.2 Results"]) for (const newline of ["\n", "\r\n"]) {
      const source = prefix + title + newline.repeat(2) + "Following.", snapshot = parseDocument(source, format);
      const selection = { anchor: prefix.length + title.length - 1, head: prefix.length + 1 };
      const plan = planHeading(snapshot, selection, 0);
      assert.equal(plan?.source, title + newline.repeat(2) + "Following.");
      assert.deepEqual(plan?.changes, [{ from: 0, to: prefix.length, expected: prefix, insert: "" }]);
      assert.deepEqual(plan?.caret, { anchor: selection.anchor - prefix.length, head: selection.head - prefix.length });
      assert.equal(parseDocument(plan.source, format).blocks[0].kind, "prose");
    }
  });
}

test("Typst: indented item-continuation heading demotes to its original native line", () => {
  const source = "- First\n  lines here\n- Last", snapshot = parseDocument(source, "typst");
  const at = source.indexOf("lines") + 2, selection = { anchor: at, head: at };
  const raised = planHeading(snapshot, selection, 2);
  const expected = "- First\n  == lines here\n- Last";
  assert.equal(raised?.source, expected);
  assert.deepEqual(raised?.caret, { anchor: at + 3, head: at + 3 });
  const fresh = parseDocument(expected, "typst");
  assert.equal(fresh.blocks.find(block => block.kind === "heading")?.level, 2);
  const restored = planHeading(fresh, raised.caret, 0);
  assert.equal(restored?.source, source);
  assert.deepEqual(restored?.caret, selection);
  assert.equal(parseDocument(restored.source, "typst").fields.some(field => field.text.includes("lines here")), true);
});

test("Typst: heading conversion inside text calls refuses instead of inserting literal markers", () => {
  const source = "#strong[Bold with _markup emphasis_ inside] and #emph[Text]", snapshot = parseDocument(source, "typst");
  const from = source.indexOf("Bold"), to = from + "Bold".length;
  for (const selection of [{ anchor: from, head: to }, { anchor: to, head: from }, { anchor: from + 2, head: from + 2 }])
    assert.equal(planHeading(snapshot, selection, 2) === null, true);
  assert.equal(snapshot.source, source);
});

test("Typst: inline style calls only guard selections inside their content", () => {
  const source = "Plain #emph[styled] text", snapshot = parseDocument(source, "typst");
  const from = source.indexOf("styled"), to = from + "styled".length;
  assert.equal(planHeading(snapshot, { anchor: to, head: from }, 1), null);
  assert.equal(planHeading(snapshot, { anchor: 2, head: 2 }, 1)?.source, "= " + source);
  assert.equal(planHeading(snapshot, { anchor: 0, head: source.length }, 1)?.source, "= " + source);
});
