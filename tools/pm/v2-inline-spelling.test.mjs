import assert from "node:assert/strict";
import test from "node:test";
import { escapeInlineText } from "../../web/src/lib/prosemirror-shared/escapes.js";
import { inlineChanges } from "../../web/src/lib/compiler-visual/source/mark-range.js";
import { styleMark } from "../../web/src/lib/prosemirror-shared/styles.js";

for (const format of ["markdown", "quarto"]) {
  test(`${format} inline insertion escapes script punctuation while preserving spaces and ampersands`, () => {
    assert.equal(escapeInlineText("^x^ ~y~ & $5", format), String.raw`\^x\^ \~y\~ & \$5`);
  });
}
test("Typst inline insertion protects comments and raw delimiters", () => {
  assert.equal(escapeInlineText("// `raw`", "typst"), "\\/\\/ \\`raw\\`");
});
test("Org inline insertion preserves literal text spelling", () => {
  assert.equal(escapeInlineText("* $ ^ ~ / `", "org"), "* $ ^ ~ / `");
});

for (const [format, spellings] of [
  ["markdown", ["**_x_**", "**_x_**", "___x___"]],
  ["quarto", ["**_x_**", "**_x_**", "___x___"]],
  ["typst", ["*_x_*", "#strong[#emph[x]]", "#strong[#emph[x]]"]],
  ["latex", [String.raw`\textbf{\textit{x}}`, String.raw`\textbf{\textit{x}}`, String.raw`\textbf{\textit{x}}`]],
]) {
  test(`${format} mark reconstruction keeps authored emphasis before trying alternatives`, () => {
    const [open, close] = format === "latex" ? ["\\textit{", "}"] : ["_", "_"];
    const source = open + "x" + close;
    const preferred = new Map([["em", { from: 0, bodyFrom: open.length, bodyTo: open.length + 1, to: source.length }]]);
    const atoms = [{ from: 0, to: 1, marks: ["strong", "em"], extents: [] }];
    assert.equal(styleMark(format, open), "em");
    for (const [attempt, expected] of spellings.entries()) {
      const [opening, closing] = inlineChanges("x", format, atoms, attempt, source, preferred);
      assert.equal(opening.insert + "x" + closing.insert, expected);
    }
  });
}
