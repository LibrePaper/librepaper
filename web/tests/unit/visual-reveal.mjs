// revealedLines(): the source lines drawn as plain text when the caret is on
// them. A styled construct spanning several lines reveals all of them together,
// and a run of blank lines is one unit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { latex } from "../../src/lib/visual-markup/languages/latex/index.ts";
import { buildDecorations, revealedLines } from "../../src/lib/visual-markup/view/decorations.ts";
import { tokenizeSource } from "../../src/lib/visual-markup/core/tokenize.ts";

// The state for a caret at the start of `line`.
function stateWithCaretOn(doc, line) {
  const start = EditorState.create({ doc }).doc.line(line).from;
  return EditorState.create({ doc, selection: { anchor: start } });
}

// The revealed line numbers, sorted, for a caret at the start of `line`.
function revealedWithCaretOn(doc, line) {
  const state = stateWithCaretOn(doc, line);
  const tokens = tokenizeSource(latex, doc) ?? [];
  return [...revealedLines(state, latex, tokens)].sort((a, b) => a - b);
}

// Map from line number to the class string of each cm-lv-blank line decoration.
function blankLineClasses(doc, line) {
  const state = stateWithCaretOn(doc, line);
  const { decorations } = buildDecorations(state, { language: latex, showCommands: false });
  const classes = new Map();
  for (const cursor = decorations.iter(); cursor.value; cursor.next()) {
    const cls = cursor.value.spec.class;
    if (typeof cls !== "string" || !cls.includes("cm-lv-blank")) continue;
    if (state.doc.lineAt(cursor.from).from !== cursor.from) continue;
    classes.set(state.doc.lineAt(cursor.from).number, cls);
  }
  return classes;
}

const BLANKS = "\\documentclass{article}\n\\begin{document}\nOne.\n\n\n\nTwo.\n\\end{document}\n";

test("a caret on one blank line of a run reveals only that line", () => {
  assert.deepEqual(revealedWithCaretOn(BLANKS, 5), [5]);
});

test("a brace group spanning a paragraph break does not reveal the paragraphs", () => {
  const doc = "\\documentclass{article}\n\\begin{document}\n{\\small One.\n\nTwo.}\n\\end{document}\n";
  assert.deepEqual(revealedWithCaretOn(doc, 3), [3]);
});

test("a run of blank lines is drawn at full height when none of it has the caret", () => {
  const classes = blankLineClasses(BLANKS, 3);
  for (const n of [4, 5, 6]) assert.ok(classes.has(n), `line ${n} is drawn as blank`);
  assert.ok(classes.get(5).includes("cm-lv-blank-extra"));
  assert.ok(classes.get(6).includes("cm-lv-blank-extra"));
});

test("a run with the caret on one of its blank lines draws no blank line of the run", () => {
  const classes = blankLineClasses(BLANKS, 5);
  for (const n of [4, 5, 6]) assert.ok(!classes.has(n), `line ${n} is drawn at full height`);
});

test("a hidden \\label line between blank lines does not split their run", () => {
  const doc = "\\documentclass{article}\n\\begin{document}\nOne.\n\n\\label{x}\n\nTwo.\n\\end{document}\n";
  const classes = blankLineClasses(doc, 6);
  assert.ok(!classes.has(4));
  assert.ok(!classes.has(6));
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
