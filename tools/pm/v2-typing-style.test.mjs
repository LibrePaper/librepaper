import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planTypingStyle } from "../../web/src/lib/compiler-visual/source/typing-style.js";
import { loadOrgSyntaxForTests } from "../../web/tests/helpers/org-syntax.mjs";

function type(source, format, body, offset, text, marks) {
  const snapshot = parseDocument(source, format);
  const field = snapshot.fields.find(item => item.text === body);
  assert.ok(field);
  const plan = planTypingStyle(snapshot, field, field.from + offset, text, marks);
  assert.ok(plan);
  return plan;
}

function assertMarks(plan, format, body, marks) {
  const field = parseDocument(plan.source, format).fields.find(item => item.text === body);
  assert.ok(field);
  assert.deepEqual([...field.marks].sort(), [...marks].sort());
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
  assertMarks(plan, "markdown", "ab", ["strong", "em"]);
  assertMarks(plan, "markdown", "X", ["em"]);
  assertMarks(plan, "markdown", "cd", ["strong", "em"]);
});

test("Quarto types outside bold at the start of a run", () => {
  const plan = type("**abcd**", "quarto", "abcd", 0, "X", []);
  assert.equal(plan.source, "X**abcd**");
  assert.equal(plan.caret, 1);
});

test("Markdown preserves a space when splitting a marked run beside it", () => {
  const plan = type("**ab cd**", "markdown", "ab cd", 3, "X", []);
  assert.equal(plan.source, "**ab** X**cd**");
  assert.equal(plan.caret, "**ab** X".length);
});

test("Markdown inserts whitespace before a pending style can open", () => {
  const plan = type("abc", "markdown", "abc", 2, " ", ["strong"]);
  assert.equal(plan.source, "ab c");
  assert.equal(plan.caret, 3);
  assert.deepEqual(plan.marks, []);
});

test("Typst exits the outer style while keeping the inner style", () => {
  const plan = type("Before #strong[#emph[abcd]]", "typst", "abcd", 2, "X", ["em"]);
  assertMarks(plan, "typst", "ab", ["strong", "em"]);
  assertMarks(plan, "typst", "X", ["em"]);
  assertMarks(plan, "typst", "cd", ["strong", "em"]);
});

test("Org types an underline at a word boundary", async () => {
  await loadOrgSyntaxForTests();
  const plan = type("abc  def", "org", "abc  def", 4, "X", ["underline"]);
  assertMarks(plan, "org", "X", ["underline"]);
});
