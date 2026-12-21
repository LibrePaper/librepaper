import test from "node:test";
import assert from "node:assert/strict";
import { insertPlan } from "../../src/lib/compiler-visual/insert.js";

const caret = anchor => ({ anchor, head: anchor });
for (const [format, bold] of [["markdown", "**bold**"], ["quarto", "**bold**"], ["latex", "\\textbf{bold}"], ["typst", "*bold*"]]) {
  test(format + " inserts display math in ordinary text next to a marked word", () => {
    const source = "Some " + bold + " words here.";
    const at = source.indexOf("here");
    const plan = insertPlan(source, format, caret(at));
    assert.ok(plan);
    assert.equal(plan.source.slice(0, at), source.slice(0, at));
    assert.equal(plan.source.slice(plan.object.to), "\n\nhere.");
    assert.equal(plan.source[plan.object.from + plan.placeholder], "x");
    assert.equal(insertPlan(source, format, caret(source.indexOf("bold") + 1)), null);
    assert.equal(insertPlan(source, format, { anchor: 0, head: at }), null);
  });
}
test("mixed display insertion refuses hidden objects and unsafe paragraph starts", () => {
  const source = "**bold** <!-- hidden --> before here";
  assert.equal(insertPlan(source, "markdown", caret(source.indexOf("hidden"))), null);
  const at = source.indexOf("here");
  assert.equal(insertPlan(source, "markdown", caret(at)).source.slice(0, at), source.slice(0, at));
  const unsafe = "**bold** before # Heading";
  assert.equal(insertPlan(unsafe, "markdown", caret(unsafe.indexOf("#"))), null);
});
