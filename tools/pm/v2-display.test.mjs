import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const { parseDocument } = await import("../../web/src/lib/compiler-visual/source/parse.js");
const { planDisplayMath } = await import("../../web/src/lib/compiler-visual/source/display.js");

const equation = (format, nl = "\n") => format === "latex" ? `\\begin{equation}${nl}x${nl}\\end{equation}`
  : [format === "typst" ? "$" : "$$", "x", format === "typst" ? "$" : "$$"].join(nl);
for (const format of ["latex", "typst", "markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) {
  test(`${format}: native display replaces only selected prose and keeps following text (${nl.length})`, () => {
    const source = `Before selected after.${nl}${nl}Following.`, from = source.indexOf("selected"), to = from + 8;
    const plan = planDisplayMath(parseDocument(source, format), { anchor: to, head: from });
    assert.ok(plan);
    assert.equal(plan.source, `Before ${nl}${nl}${equation(format, nl)}${nl}${nl} after.${nl}${nl}Following.`);
    assert.deepEqual(plan.changes, [{ from, to, expected: "selected", insert: `${nl}${nl}${equation(format, nl)}${nl}${nl}` }]);
    assert.equal(plan.source.slice(plan.object.from, plan.object.to), equation(format, nl));
    assert.equal(plan.source[plan.object.from + plan.placeholder], "x");
    const parsed = parseDocument(plan.source, format);
    assert.ok(parsed.fields.some(field => field.text.includes("Following.")));
    assert.equal(parsed.fields.some(field => field.from < plan.object.to && field.to > plan.object.from), false);
  });
}
for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: beginning, end and empty paragraph insertion`, () => {
  for (const [source, at, expected] of [["Alpha", 0, equation(format) + "\n\nAlpha"], ["Alpha", 5, "Alpha\n\n" + equation(format)], ["", 0, equation(format)]]) {
    const plan = planDisplayMath(parseDocument(source, format), { anchor: at, head: at });
    assert.ok(plan);
    assert.equal(plan.source, expected);
  }
});
test("protected arguments, mixed markup, cross-block selections and unsafe new paragraph starts refuse", () => {
  for (const [format, source, from, to] of [
    ["latex", String.raw`\title{Title}`, 7, 9], ["typst", '#text("Title")', 7, 9],
    ["markdown", "**Marked** plain", 2, 4], ["quarto", '---\ntitle: "Title"\n---\n\nText.', 12, 14],
    ["markdown", "First.\n\nSecond.", 2, 12], ["markdown", "Before # Heading", 7, 7],
    ["markdown", "Before <!-- hidden --> after.", 2, 3],
  ]) assert.equal(planDisplayMath(parseDocument(source, format), { anchor: from, head: to }), null, format);
  const parsed = parseDocument("Emoji 👩‍💻 after.", "markdown");
  assert.equal(planDisplayMath(parsed, { anchor: 7, head: 7 }), null);
});
