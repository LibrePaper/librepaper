import test from "node:test";
import assert from "node:assert/strict";
import { balanced, blockRemoval, textblockSource } from "../../src/lib/compiler-visual/source-blocks.js";

const ranges = (source, words) => words.map(word => ({ from: source.indexOf(word), to: source.indexOf(word) + word.length }));
const span = (source, format, words, others = []) =>
  textblockSource(source, format, ranges(source, words), ranges(source, others));
const removed = (source, format, words) => {
  const range = blockRemoval(source, format, span(source, format, words));
  return range && source.slice(0, range.from) + source.slice(range.to);
};

test("a paragraph's source reaches the formula and citation the runs do not cover", () => {
  const source = "# Title\n\nLet $x$ be\nas in\n[@smith2020]\n\nTwo.\n";
  const found = span(source, "markdown", ["Let "], ["Title", "Two."]);
  assert.equal(source.slice(found.contentFrom, found.contentTo), "Let $x$ be\nas in\n[@smith2020]");
  assert.equal(removed(source, "markdown", ["Let "]), "# Title\n\nTwo.\n");
});

test("a selection may not cut through a wrapper or leave the textblock", () => {
  const source = "a **bold** c\n";
  const found = span(source, "markdown", ["a ", "bold", " c"]);
  assert.ok(balanced(source, found, 0, source.indexOf(" c") + 2));
  assert.ok(!balanced(source, found, 0, source.indexOf("ld")));
  assert.ok(!balanced(source, found, source.indexOf("ld"), source.length - 1));
  assert.ok(!balanced(source, found, 0, source.length));
});

test("block removal takes whole lines and their separator", () => {
  assert.equal(removed("A.\n\nTwo.\n", "markdown", ["Two."]), "A.\n");
  assert.equal(removed("- one\n- two\n  more\n- three\n", "markdown", ["two"]), "- one\n- three\n");
  assert.equal(removed("= A\n\nLet $x$ be.\n\n- b\n", "typst", ["Let "]), "= A\n\n- b\n");
  assert.equal(removed("\\begin{itemize}\n\\item one\n\\item two\n\\end{itemize}\n", "latex", ["one"]),
    "\\begin{itemize}\n\\item two\n\\end{itemize}\n");
});

test("block removal refuses what it cannot delete alone", () => {
  assert.equal(removed("- one\n  - sub\n", "markdown", ["one"]), null);
  assert.equal(removed("\\begin{itemize}\n\\item one\n\\end{itemize}\n", "latex", ["one"]), null);
  assert.equal(removed("| a |\n|---|\n| 1 |\n", "markdown", ["1"]), null);
  assert.equal(removed("see <!-- note --> this\n", "markdown", ["see "]), null);
  // Another rendered textblock shares the line.
  assert.equal(span("one two\n", "markdown", ["one"], ["two"]), null);
});
