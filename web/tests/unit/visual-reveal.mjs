// revealedLines(): the source lines drawn as plain text when the caret is on
// them. A styled construct spanning several lines reveals all of them together,
// and a run of blank lines is one unit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { latex } from "../../src/lib/visual-markup/languages/latex/index.ts";
import { revealedLines } from "../../src/lib/visual-markup/view/decorations.ts";
import { tokenizeSource } from "../../src/lib/visual-markup/core/tokenize.ts";

// The revealed line numbers, sorted, for a caret at the start of `line`.
function revealedWithCaretOn(doc, line) {
  const start = EditorState.create({ doc }).doc.line(line).from;
  const state = EditorState.create({ doc, selection: { anchor: start } });
  const tokens = tokenizeSource(latex, doc) ?? [];
  return [...revealedLines(state, latex, tokens)].sort((a, b) => a - b);
}

const BLANKS = "\\documentclass{article}\n\\begin{document}\nOne.\n\n\n\nTwo.\n\\end{document}\n";

test("a caret on one blank line of a run reveals the whole run", () => {
  const revealed = revealedWithCaretOn(BLANKS, 5);
  assert.ok(revealed.includes(4));
  assert.ok(revealed.includes(5));
  assert.ok(revealed.includes(6));
  assert.ok(!revealed.includes(3));
  assert.ok(!revealed.includes(7));
});

test("a caret on a text line reveals only that line", () => {
  assert.deepEqual(revealedWithCaretOn(BLANKS, 3), [3]);
});

test("a single blank line is not a run and reveals only itself", () => {
  const doc = "\\documentclass{article}\n\\begin{document}\nOne.\n\nTwo.\n\\end{document}\n";
  assert.deepEqual(revealedWithCaretOn(doc, 4), [4]);
});

test("an inline construct split over two lines reveals both lines", () => {
  const doc = "\\documentclass{article}\n\\begin{document}\nSome \\emph{foo\nbar} text.\n\\end{document}\n";
  assert.deepEqual(revealedWithCaretOn(doc, 3), [3, 4]);
});
