import assert from "node:assert/strict";
import test from "node:test";
import { sourceLanguage } from "../../src/lib/source-language.js";
import { htmlProblems } from "../../src/lib/source-checks/html.js";

/** The HTML language inside sourceLanguage()'s result, which may be nested arrays. */
function htmlLanguage() {
  const find = (item) => {
    if (Array.isArray(item)) {
      for (const child of item) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    }
    return item?.language ?? null;
  };
  const language = find(sourceLanguage("a.html"));
  assert.ok(language, "the html language");
  return language;
}

const language = htmlLanguage();

/** Check the problems for `text` by code, name and the text they cover. */
function check(text, expected) {
  const problems = htmlProblems(language.parser.parse(text), text).map((problem) => ({
    code: problem.code,
    name: problem.name,
    slice: text.slice(problem.from, problem.to),
  }));
  assert.deepEqual(problems, expected);
}

test("a correct page with void and optional-end elements has no problems", () => {
  check(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>T</title></head>'
      + '<body><p>One<p>Two<ul><li>a<li>b</ul><img src="a.png"><br><hr>'
      + '<input type="text"></body></html>',
    [],
  );
});

test("a missing </div> between complete siblings is reported at the open tag", () => {
  check('<div class="wrap">\n  <div>a</div>\n  <div>b</div>\n', [
    { code: "unclosed-tag", name: "div", slice: "<div" },
  ]);
});

test("a stray </div> is reported at the close tag", () => {
  check("<div>a</div></div>", [{ code: "unexpected-close", name: "div", slice: "</div" }]);
});

test("a badly nested pair gives one problem, at the tag left open", () => {
  check("<b><i>x</b></i>", [{ code: "unclosed-tag", name: "i", slice: "<i" }]);
});

test("unclosed p and li are not reported", () => {
  check("<ul><li>one<li>two</ul><p>text", []);
});

test("uppercase tags are matched and named in lower case", () => {
  check("<DIV>a</div>", []);
  check('<DIV class="x">a', [{ code: "unclosed-tag", name: "div", slice: "<DIV" }]);
});

test("a > inside a quoted attribute does not end the tag", () => {
  check('<div title="a > b">x', [{ code: "unclosed-tag", name: "div", slice: "<div" }]);
});

test("a self-closing svg path is not reported", () => {
  check('<div><svg viewBox="0 0 1 1"><path d="M0 0L1 1"/></svg></div>', []);
});

test("a template file is never checked", () => {
  check("{% if a %}<div>{% else %}<div class=\"b\">{% endif %}a</div>", []);
  check("<div>{{ name }}", []);
});

test("tags inside a comment are not checked", () => {
  check("<!-- <div> --><p>x</p>", []);
});

test("a </div> inside a script string is not a close tag", () => {
  check('<script>var s = "</div>";</script><div>a</div>', []);
});

test("empty input has no problems", () => {
  check("", []);
});
