import assert from "node:assert/strict";
import test from "node:test";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";
import { orgProblems } from "../../src/lib/source-checks/org.js";

const api = await loadOrgSyntaxForTests();

/** Range of the first `needle` at or after `from`. */
function at(text, needle, from = 0) {
  const start = text.indexOf(needle, from);
  assert.notEqual(start, -1, `missing ${needle}`);
  return [start, start + needle.length];
}

/** The problems the checks report for `text`. */
function problemsOf(text) {
  return orgProblems(api.parse(text), text);
}

test("a closed block gives nothing", () => {
  const text = "#+begin_src python\nx = 1\n#+end_src\n";
  assert.deepEqual(problemsOf(text), []);
});

test("empty input has no problems", () => {
  assert.deepEqual(problemsOf(""), []);
});

test("an unclosed src block is reported on its begin word, with its name", () => {
  const text = "* Head\n#+begin_src python\nx = 1\n";
  const [start, end] = at(text, "#+begin_src");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-block", from: start, to: end, name: "src" }]);
});

test("the begin word is found in upper case and reported with a lower-case name", () => {
  const text = "#+BEGIN_QUOTE\nA quote.\n";
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-block", from: 0, to: "#+BEGIN_QUOTE".length, name: "quote" }]);
});

test("an unclosed block that runs into the next headline is still reported", () => {
  const text = "#+begin_example\nx\n* Next\n";
  const [start, end] = at(text, "#+begin_example");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-block", from: start, to: end, name: "example" }]);
});

test("only the first unclosed block is reported", () => {
  const text = "#+begin_quote\nA\n#+begin_src\nx\n";
  const found = problemsOf(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "unclosed-block");
  assert.equal(found[0].name, "quote");
  assert.equal(text.slice(found[0].from, found[0].to), "#+begin_quote");
});

test("a stray end line with no open block gives nothing", () => {
  assert.deepEqual(problemsOf("#+end_src\n"), []);
});

test("an unclosed drawer is left alone", () => {
  assert.deepEqual(problemsOf(":PROPERTIES:\n:ID: a\n"), []);
});
