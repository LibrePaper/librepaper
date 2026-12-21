import assert from "node:assert/strict";
import test from "node:test";
import { markFormat } from "../../src/lib/compiler-visual/marks.js";

const selection = { from: 1, to: 6, $from: { sameParent: () => true, doc: { textBetween: () => "world" } } };
for (const [format, samples] of Object.entries({
  markdown: ["**world**", "*world*", "<sup>world</sup>", "<sub>world</sub>"],
  typst: ["*world*", "_world_", "#super[world]", "#sub[world]"],
  latex: ["\\textbf{world}", "\\emph{world}", "\\textsuperscript{world}", "\\textsubscript{world}"],
})) {
  for (const [index, command] of ["bold", "italic", "superscript", "subscript"].entries()) {
    test(format + " toggles " + command + " and keeps a backward selection", () => {
      const original = "Hello world!";
      const range = { anchor: 11, head: 6 };
      const edited = markFormat(original, format, range, selection, command);
      assert.equal(edited.source, "Hello " + samples[index] + "!");
      assert.equal(edited.source.slice(edited.caret.head, edited.caret.anchor), "world");
      const restored = markFormat(edited.source, format, edited.caret, selection, command);
      assert.equal(restored.source, original);
      assert.deepEqual(restored.caret, range);
    });
  }
}

test("a rendered selection cannot overwrite hidden delimiters", () => {
  assert.equal(markFormat("**world**", "markdown", { anchor: 0, head: 9 }, selection, "italic"), null);
});

test("a leading Markdown script leaves its contents and neighboring prose formattable", () => {
  const source = "<sup>world</sup> world";
  const inside = markFormat(source, "markdown", { anchor: 5, head: 10 }, selection, "bold");
  assert.equal(inside.source, "<sup>**world**</sup> world");
  const outside = markFormat(source, "markdown", { anchor: 17, head: 22 }, selection, "italic");
  assert.equal(outside.source, "<sup>world</sup> *world*");
});

for (const [format, emphasis, strong] of [
  ["typst", "_Beta_", "*"],
  ["markdown", "*Beta*", "**"],
  ["latex", "\\emph{Beta}", "\\textbf{"],
]) {
  test(format + " preserves inline formatting across a mixed selection", () => {
    const close = format === "latex" ? "}" : strong;
    for (const middle of [emphasis, strong + "Beta" + close]) {
      const original = "Alpha " + middle + " Gamma";
      const mixed = { ...selection, $from: { ...selection.$from, doc: { textBetween: () => "Alpha Beta Gamma" } } };
      const plan = markFormat(original, format, { anchor: original.length, head: 0 }, mixed, "bold");
      const body = "Alpha " + (middle === emphasis ? emphasis : "Beta") + " Gamma";
      assert.equal(plan.source, strong + body + close);
      assert.equal(plan.source.slice(plan.caret.head, plan.caret.anchor), body);
    }
  });
}
