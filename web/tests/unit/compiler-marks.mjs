import { compileSourceEdits } from "../../src/lib/source-edits.js";
import assert from "node:assert/strict";
import test from "node:test";
import { codeFormat, inlineMathFormat, markFormat } from "../../src/lib/compiler-visual/marks.js";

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

test("compiler Visual restores underline, inline code and inline math with guarded wrappers", () => {
  const selected = visibleSelection("world");
  assert.equal(markFormat("Hello world!", "markdown", { anchor: 11, head: 6 }, selected, "underline").source,
    "Hello <u>world</u>!");
  const wrap = (fn, format) => compileSourceEdits("Hello world!", fn("Hello world!", format, { anchor: 11, head: 6 }, selected).changes).source;
  assert.equal(wrap(codeFormat, "markdown"),
    "Hello `world`!");
  assert.equal(wrap(inlineMathFormat, "latex"),
    "Hello \\(world\\)!");
});

test("compiler Visual refuses wrapper actions across atoms and whitespace edges", () => {
  assert.equal(codeFormat("Hello world!", "markdown", { anchor: 11, head: 6 }, visibleSelection("world ")), null);
  assert.equal(inlineMathFormat("Hello world!", "markdown", { anchor: 11, head: 6 }, {
    ...visibleSelection("world"), $from: { sameParent: () => true, doc: { textBetween: () => "world\ufffc" } },
  }), null, "atom placeholder is refused");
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

function visibleSelection(text) {
  return { ...selection, $from: { ...selection.$from, doc: { textBetween: () => text } } };
}

test("Typst marks span verified collapsed spaces and preserve their source bytes", () => {
  const source = "Blah *blah*  OK?";
  const whole = visibleSelection("Blah blah OK?");
  const range = { anchor: 16, head: 0, markSpans: [
    { from: 0, to: 5 }, { from: 6, to: 10 }, { from: 11, to: 13, markSpace: true }, { from: 13, to: 16 },
  ] };
  assert.equal(markFormat(source, "typst", range, whole, "italic").source, "_Blah *blah*  OK?_");
  assert.equal(markFormat(source, "typst", range, whole, "bold").source, "*Blah blah  OK?*");
  assert.equal(markFormat(source, "typst", { ...range, markSpans: range.markSpans.toReversed() }, whole, "bold"), null);
  assert.equal(markFormat(source, "typst", { anchor: 16, head: 0 }, whole, "bold"), null);

  const crossing = { anchor: 8, head: 14, markSpans: [
    { from: 8, to: 10 }, { from: 11, to: 13, markSpace: true }, { from: 13, to: 14 },
  ] };
  assert.equal(markFormat(source, "typst", crossing, visibleSelection("ah O"), "bold").source,
    "Blah #strong[blah  O]K?");
});

test("Typst toggles a partial word with content blocks", () => {
  const source = "Blah *blah*  OK?", range = { anchor: 7, head: 9 };
  const selected = visibleSelection("la");
  const bold = markFormat(source, "typst", range, selected, "bold");
  assert.equal(bold.source, "Blah #strong[b]la#strong[h]  OK?");
  assert.equal(bold.source.slice(bold.caret.anchor, bold.caret.head), "la");
  assert.equal(markFormat(source, "typst", range, selected, "italic").source, "Blah #strong[b#emph[la]h]  OK?");
});
