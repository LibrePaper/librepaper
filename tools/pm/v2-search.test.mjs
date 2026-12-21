import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { searchMatches } from "../../web/src/lib/prosemirror-shared/search.js";

const spellings = {
  latex: { bold: ["\\textbf{", "}"], escape: "\\%", comment: "% secretword" },
  typst: { bold: ["*", "*"], escape: "\\#", comment: "// secretword" },
  markdown: { bold: ["**", "**"], escape: "\\*", comment: "<!-- secretword -->" },
  quarto: { bold: ["**", "**"], escape: "\\*", comment: "<!-- secretword -->" },
};
/** The visible text of each match; an object counts as one replacement character. */
const found = (source, format, query) => {
  const { doc } = projection(parseDocument(source, format));
  return searchMatches(doc, query).map(({ from, to }) => doc.textBetween(from, to, "\n", "\ufffc"));
};

for (const [format, { bold: [open, close], escape, comment }] of Object.entries(spellings)) {
  test(`${format}: only visible text matches, across formatting and escapes`, () => {
    const source = `Merge ${open}bold${close} words, 50${escape} off.\n\n${comment}\n\nAnother Bold word.`;
    assert.deepEqual(found(source, format, "BOLD"), ["bold", "Bold"]);
    assert.deepEqual(found(source, format, "rge bold wor"), ["rge bold wor"]);
    assert.deepEqual(found(source, format, `50${escape[1]} off`), [`50${escape[1]} off`]);
    for (const query of [open + "bold", "50\\", "secretword", "off.another", "off. another", ""]) assert.deepEqual(found(source, format, query), [], query);
  });
  test(`${format}: folding that lengthens the text keeps exact positions`, () => {
    const source = "İİ Straße e\u0301 target, then TARGET.";
    assert.deepEqual(found(source, format, "target"), ["target", "TARGET"]);
    assert.deepEqual(found(source, format, "STRAßE"), ["Straße"]);
    assert.deepEqual(found(source, format, "İ"), ["İ", "İ"]);
  });
  test(`${format}: a soft line break matches a space`, () => {
    assert.deepEqual(found("First line\nsecond line.", format, "line second"), ["line\nsecond"]);
  });
}
test("an inline object matches once and as a whole, a block object never", () => {
  assert.deepEqual(found("Call $needle needle$ now.\n\n$$\nneedle\n$$\n\nA needle.", "markdown", "needle"), ["\ufffc", "needle"]);
});
test("object text can be supplied by the view, in document order", () => {
  const { doc } = projection(parseDocument("One $a$ two $b$ end.", "markdown")), texts = ["first", "second"];
  const [match] = searchMatches(doc, "second", () => texts.shift());
  assert.equal(doc.nodeAt(match.from).attrs.text, "$b$");
  assert.equal(match.to, match.from + 1);
});

const breaks = {
  latex: { hard: ["First line\\\\\nsecond", "First line \\\\[2pt] % note\nsecond", "First line \\newline\nsecond"], heading: "\\section{First line}", item: "\\begin{itemize}\n\\item First line\n\\end{itemize}", block: "$$x$$" },
  typst: { hard: ["First line \\\nsecond"], heading: "= First line", item: "- First line", block: "$ x $" },
  markdown: { hard: ["First line  \nsecond", "First line\\\nsecond"], heading: "# First line", item: "- First line", block: "$$x$$" },
};
breaks.quarto = breaks.markdown;
/** The paragraphs shown as one more line of the paragraph before them. */
const continued = (source, format) => {
  const lines = [];
  projection(parseDocument(source, format)).doc.descendants(node => { if (node.attrs.continues) lines.push(node.textContent); });
  return lines;
};
for (const [format, { bold: [open, close], comment }] of Object.entries(spellings)) {
  const { hard, heading, item, block } = breaks[format];
  test(`${format}: the source lines of one paragraph are searched as one text`, () => {
    assert.deepEqual(continued("First line\nsecond line\nthird.\n\nOther.", format), ["second line", "third."]);
    assert.deepEqual(found("First line\nsecond line\nthird.", format, "line SECOND line third"), ["line\nsecond line\nthird"]);
    assert.deepEqual(found("First line\r\nsecond line.", format, "line second"), ["line\nsecond"]);
    // One space at the seam, whatever the source holds around the line break.
    assert.deepEqual(found("First line \n  second line.", format, "line second"), ["line \n  second"]);
    assert.deepEqual(found("First line \n  second line.", format, "line  second"), []);
    assert.deepEqual(found(`One ${open}two${close}\n${open}three${close} four.`, format, "wo three fo"), ["wo\nthree fo"]);
    assert.deepEqual(found("First line\nsecond line\n\nline second", format, "line second"), ["line\nsecond", "line second"]);
  });
  test(`${format}: other line ends keep two paragraphs apart`, () => {
    const apart = [...hard, "First line\n\nsecond", "First line\n\n\nsecond", "First line\n  \nsecond", `First line\n${comment}\nsecond`,
      `${heading}\nsecond`, `${item}\nsecond`, `First line\n${block}\nsecond`];
    for (const source of apart) {
      assert.deepEqual(continued(source, format), [], source);
      assert.deepEqual(found(source, format, "line second"), [], source);
    }
  });
}
test("LaTeX: a document body, a comment after a space, and a comment that joins two words", () => {
  assert.deepEqual(continued("\\begin{document}\nFirst line\nsecond line.\n\\end{document}", "latex"), ["second line."]);
  assert.deepEqual(found("First line % note\nsecond", "latex", "line second"), ["line \nsecond"]);
  assert.deepEqual(found("First line%\nsecond", "latex", "line second"), []);
  assert.deepEqual(found("First 50\\%\nsecond", "latex", "50% second"), ["50%\nsecond"]);
});
test("Markdown: quoted lines are one paragraph, line blocks and table rows are not", () => {
  assert.deepEqual(found("> First line\n> second line", "markdown", "line second"), ["line\nsecond"]);
  assert.deepEqual(found("| First line\n| second line", "markdown", "line second"), []);
  assert.deepEqual(found("| a | line |\n|---|---|\n| second | b |", "markdown", "line second"), []);
});
