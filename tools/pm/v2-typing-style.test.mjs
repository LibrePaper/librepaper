import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planTypingStyle } from "../../web/src/lib/prosemirror-v2/typing-style.js";

function type(source, format, body, offset, text, marks) {
  const snapshot = parseDocument(source, format);
  const field = snapshot.fields.find(item => item.text === body);
  assert.ok(field);
  const plan = planTypingStyle(snapshot, field, field.from + offset, text, marks);
  assert.ok(plan);
  return plan;
}

test("Markdown types with stacked marks and exits through both closers for a space", () => {
  const typed = type("Before ", "markdown", "Before ", 7, "new", ["strong", "em"]);
  assert.equal(typed.source, "Before **_new_**");
  assert.equal(typed.caret, "Before **_new".length);
  const space = type(typed.source, "markdown", "new", 3, " ", []);
  assert.equal(space.source, "Before **_new_** ");
  assert.equal(space.caret, space.source.length);
});

test("LaTeX splits a wrapper using its original spelling and keeps the outer mark", () => {
  const plan = type("\\textbf{\\textit{abcd}}", "latex", "abcd", 2, "X", ["strong"]);
  assert.equal(plan.source, "\\textbf{\\textit{ab}X\\textit{cd}}");
  assert.equal(plan.caret, "\\textbf{\\textit{ab}X".length);
});

test("LaTeX starts outside a wrapper and preserves the marked text", () => {
  const plan = type("\\textit{abcd}", "latex", "abcd", 0, "X", []);
  assert.equal(plan.source, "X\\textit{abcd}");
  assert.equal(plan.caret, 1);
});

test("Markdown splits strong around a typed space", () => {
  const plan = type("**abcd**", "markdown", "abcd", 2, " ", []);
  assert.equal(plan.source, "**ab** **cd**");
});

test("Typing can switch scripts at the end of a styled run", () => {
  const plan = type("\\textsuperscript{2}", "latex", "2", 1, "3", ["subscript"]);
  assert.equal(plan.source, "\\textsuperscript{2}\\textsubscript{3}");
  assert.equal(plan.caret, "\\textsuperscript{2}\\textsubscript{3".length);
});

test("Markdown removes bold from the middle of combined emphasis", () => {
  const plan = type("***abcd***", "markdown", "abcd", 2, "X", ["em"]);
  assert.equal(plan.source, "**_ab_**_X_**_cd_**");
  assert.equal(plan.caret, "**_ab_**_X".length);
});

test("Quarto types outside bold at the start of a run", () => {
  const plan = type("**abcd**", "quarto", "abcd", 0, "X", []);
  assert.equal(plan.source, "X**abcd**");
  assert.equal(plan.caret, 1);
});

test("Markdown keeps an existing marked space when splitting a run beside it", () => {
  const plan = type("**ab cd**", "markdown", "ab cd", 3, "X", []);
  assert.equal(plan.source, "**ab&#32;**X**cd**");
  assert.equal(plan.caret, "**ab&#32;**X".length);
});

test("Markdown inserts whitespace before a pending style can open", () => {
  const plan = type("abc", "markdown", "abc", 2, " ", ["strong"]);
  assert.equal(plan.source, "ab c");
  assert.equal(plan.caret, 3);
  assert.deepEqual(plan.marks, []);
});

test("Typst exits the outer style while keeping the inner style", () => {
  const plan = type("Before #strong[#emph[abcd]]", "typst", "abcd", 2, "X", ["em"]);
  assert.equal(plan.source, "Before #strong[#emph[ab]]_X_#strong[#emph[cd]]");
  assert.equal(plan.caret, "Before #strong[#emph[ab]]_X".length);
});

test("Org types an underline at a word boundary", () => {
  const plan = type("abc  def", "org", "abc  def", 4, "X", ["underline"]);
  assert.equal(plan.source, "abc _X_ def");
  assert.equal(plan.caret, "abc _X".length);
});
