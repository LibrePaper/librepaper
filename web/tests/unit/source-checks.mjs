import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { sourceLanguage } from "../../src/lib/source-language.js";
import { messageOf, sourceProblems } from "../../src/lib/source-checks/index.js";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";

// Org parses with WebAssembly, so its module must be loaded before any Org state is built.
await loadOrgSyntaxForTests();

/** The editor state for `text` in a file called `path`. */
function stateOf(path, text) {
  return EditorState.create({ doc: text, extensions: sourceLanguage(path) });
}

/** The problem codes the check reports for `text` in `path`. */
function codesOf(path, text) {
  const problems = sourceProblems(stateOf(path, text));
  assert.notEqual(problems, null, `${path} has no check`);
  return problems.map((problem) => problem.code);
}

const CASES = [
  {
    path: "a.bib",
    bad: "@article{smith2020,\n  title = {A}\n  author = {B}\n}\n",
    code: "missing-comma",
    good: "@article{smith2020,\n  title = {A},\n  author = {B}\n}\n",
  },
  {
    path: "a.tex",
    bad: "\\begin{itemize}\n\\item one\n",
    code: "unclosed-environment",
    good: "\\documentclass{article}\n\\begin{document}\nHello $x$ and {braces}.\n\\end{document}\n",
  },
  {
    path: "a.html",
    bad: "<!doctype html>\n<html><body><div><p>text</p></body></html>\n",
    good: "<!doctype html>\n<html><body><div><p>text</p></div></body></html>\n",
  },
  {
    path: "a.md",
    bad: "# Title\n\n```python\nprint(1)\n",
    code: "unclosed-fence",
    good: "# Title\n\n```python\nprint(1)\n```\n",
  },
  {
    path: "a.qmd",
    bad: "---\ntitle: A\n---\n\n::: {.note}\nHi\n",
    code: "unclosed-div",
    good: "---\ntitle: A\n---\n\n::: {.note}\nHi\n:::\n",
  },
  {
    path: "a.org",
    bad: "#+begin_src python\nprint(1)\n",
    code: "unclosed-block",
    good: "#+begin_src python\nprint(1)\n#+end_src\n",
  },
];

for (const { path, bad, good, code } of CASES) {
  test(`${path}: a correct file has no problems`, () => {
    assert.deepEqual(codesOf(path, good), []);
  });

  test(`${path}: one obvious mistake is reported`, () => {
    const codes = codesOf(path, bad);
    assert.ok(codes.length >= 1, `expected a problem in ${path}`);
    if (code) assert.ok(codes.includes(code), `expected ${code}, got ${codes.join(", ")}`);
  });
}

test("a JSON file has no check", () => {
  assert.equal(sourceProblems(stateOf("a.json", "{\"a\": [1, 2\n")), null);
});

test("every code in the contract has a message", () => {
  const examples = [
    { code: "unclosed-entry" },
    { code: "missing-comma" },
    { code: "missing-key" },
    { code: "duplicate-key", name: "k1" },
    { code: "unclosed-fence" },
    { code: "unclosed-div" },
    { code: "invalid-yaml" },
    { code: "unclosed-block", name: "src" },
    { code: "unclosed-tag", name: "div" },
    { code: "unexpected-close", name: "div" },
    { code: "unclosed-environment", name: "itemize" },
    { code: "unclosed-brace" },
    { code: "unclosed-math" },
  ];
  for (const problem of examples) {
    const text = messageOf(problem);
    assert.equal(typeof text, "string", problem.code);
    assert.notEqual(text.trim(), "", problem.code);
  }
});
