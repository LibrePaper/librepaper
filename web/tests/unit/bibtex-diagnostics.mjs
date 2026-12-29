import assert from "node:assert/strict";
import test from "node:test";
import { parser } from "../../src/lib/bibtex-language/parser.js";
import { bibtexProblems } from "../../src/lib/document-index-extensions/bibtex-diagnostics.js";

/** Range of the first `needle` at or after `from`. */
function at(text, needle, from = 0) {
  const start = text.indexOf(needle, from);
  assert.notEqual(start, -1, `missing ${needle}`);
  return [start, start + needle.length];
}

/** The problems the checks report for `text`. */
function problemsOf(text) {
  return bibtexProblems(parser.parse(text), text);
}

test("a clean file has no problems", () => {
  const text = [
    "% A comment before the entries.",
    "@string{acme = \"Acme Corp\"}",
    "@preamble{\"\\newcommand{\\x}{y}\"}",
    "@article{smith2020,",
    "  author = {Smith, Jane} # \" and \" # acme,",
    "  title = {A {Nested {Title}} here},",
    "  year = 2020,",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(problemsOf(text), []);
});

test("an entry with no citation key is reported from the @ to the end of its type", () => {
  const text = "@article{, title = {A}}\n";
  const [start, end] = at(text, "@article");
  assert.deepEqual(problemsOf(text), [{ code: "missing-key", from: start, to: end }]);
});

test("a second entry with the same key is reported at that key, with its name", () => {
  const text = "@article{smith2020,\n  title = {A}\n}\n@book{smith2020,\n  title = {B}\n}\n";
  const [, firstEnd] = at(text, "smith2020");
  const [second] = at(text, "smith2020", firstEnd);
  const found = problemsOf(text);
  assert.deepEqual(found, [{ code: "duplicate-key", from: second, to: second + "smith2020".length, name: "smith2020" }]);
});

test("a missing comma after the citation key is reported on the key's last character", () => {
  const text = "@article{smith2020\n  title = {A}\n}\n";
  const [, keyEnd] = at(text, "smith2020");
  assert.deepEqual(problemsOf(text), [{ code: "missing-comma", from: keyEnd - 1, to: keyEnd }]);
});

test("a missing comma after a field value is reported on the value's last character", () => {
  const text = "@article{smith2020,\n  title = {A}\n  author = {B}\n}\n";
  const [, valueEnd] = at(text, "{A}");
  assert.deepEqual(problemsOf(text), [{ code: "missing-comma", from: valueEnd - 1, to: valueEnd }]);
});

test("an unclosed entry gives exactly one problem, even when good entries follow", () => {
  const text = [
    "@article{a1,",
    "  title = {x}",
    "",
    "@book{b2,",
    "  title = {y}",
    "}",
    "@misc{c3, title = {z}}",
    "@misc{c3, title = {z}}",
    "",
  ].join("\n");
  const [start] = at(text, "@article");
  const [, keyEnd] = at(text, "a1");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-entry", from: start, to: keyEnd }]);
});

test("problems before an unclosed entry are still reported", () => {
  const text = "@article{k1\n  title = {A}\n}\n@misc{k2, title = {B}\n@book{b2, title = {C}}\n";
  const [, keyEnd] = at(text, "k1");
  const [unclosed] = at(text, "@misc");
  const [, unclosedKeyEnd] = at(text, "k2");
  assert.deepEqual(problemsOf(text), [
    { code: "missing-comma", from: keyEnd - 1, to: keyEnd },
    { code: "unclosed-entry", from: unclosed, to: unclosedKeyEnd },
  ]);
});

test("biblatex annotation fields with a plus sign are not reported", () => {
  const text = "@article{k1,\n  author+an = {Smith, J.},\n  title = {x}\n}\n";
  assert.deepEqual(problemsOf(text), []);
});

test("comments inside an entry are not reported", () => {
  const text = [
    "@article{k1,",
    "  title = {A}, % the working title",
    "  % a line of its own",
    "  author = {B}, % trailing",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(problemsOf(text), []);
});

test("an email address or @ in text between entries is not reported", () => {
  const text = [
    "Write to jane@example.org for the file.",
    "@article{k1, title = {x}}",
    "Contact @ the office.",
    "@article{k2, title = {y}}",
    "",
  ].join("\n");
  assert.deepEqual(problemsOf(text), []);
});

test("@comment, @string and @preamble entries are not reported", () => {
  const text = [
    "@comment{ an entry with no key, { unbalanced in comment } }",
    "@comment{@article{, title = {x}}}",
    "@string{jan = \"January\"}",
    "@string{feb}",
    "@preamble{\"\\cite{x}\"}",
    "",
  ].join("\n");
  assert.deepEqual(problemsOf(text), []);
});

test("parenthesised entries are checked like braced ones", () => {
  assert.deepEqual(problemsOf("@article(k1, title = {x})\n@book(k2,\n  title = \"y\"\n)\n"), []);
  const text = "@article(, title = {x})\n";
  const [start, end] = at(text, "@article");
  assert.deepEqual(problemsOf(text), [{ code: "missing-key", from: start, to: end }]);
});

test("concatenation, nested braces, quoted values with braces and a trailing comma are not reported", () => {
  const text = [
    "@article{k1,",
    "  month = jan # \"-\" # {2},",
    "  title = {A {nested {deep}} title},",
    "  note = \"Gr{\\\"u}n {x}\",",
    "  pages = 10,",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(problemsOf(text), []);
});

test("keys that differ only in case are not duplicates", () => {
  const text = "@article{Smith2020, title = {A}}\n@article{smith2020, title = {B}}\n";
  assert.deepEqual(problemsOf(text), []);
});

test("an empty entry and an empty file are not reported", () => {
  assert.deepEqual(problemsOf("@misc{}\n"), []);
  assert.deepEqual(problemsOf(""), []);
});

test("a missing comma in the first of two entries reports only that, and the second entry is still checked", () => {
  const text = "@article{k1\n  title = {A}\n}\n@book{k1,\n  title = {B}\n}\n";
  const [, keyEnd] = at(text, "k1");
  const [second] = at(text, "k1", keyEnd);
  assert.deepEqual(problemsOf(text), [
    { code: "missing-comma", from: keyEnd - 1, to: keyEnd },
    { code: "duplicate-key", from: second, to: second + 2, name: "k1" },
  ]);
});

test("a % comment between fields followed by a good entry gives nothing", () => {
  const text = "@article{k1,\n  title = {A}, % note\n  author = {B}\n}\n@misc{k2, title = {C}}\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a number without braces gives nothing", () => {
  const text = "@article{k1,\n  number = 5230.24,\n  title = {x}\n}\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a missing closing brace inside a field value gives exactly one unclosed-entry", () => {
  const text = [
    "@article{a1,",
    "  title = {Foo {bar},",
    "  year = 2020",
    "}",
    "@book{b2, title = {x}}",
    "@misc{c3, title = {y}}",
    "",
  ].join("\n");
  const [start] = at(text, "@article");
  const [, keyEnd] = at(text, "a1");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-entry", from: start, to: keyEnd }]);
});

test("a parenthesised entry whose value holds a ) inside braces gives nothing", () => {
  const text = "@article(k1,\n  title = {Foo (bar) baz}\n)\n";
  assert.deepEqual(problemsOf(text), []);
});
