import assert from "node:assert/strict";
import test from "node:test";
import { paragraphAfter } from "../../src/lib/compiler-visual/paragraph.js";

function type(file, marked) {
  const [left, right] = marked.split("|");
  const source = left + right;
  const plan = paragraphAfter({ main: file, texts: { [file]: source } }, file, left.length);
  if (!plan) return null;
  const { at, insert, caret } = plan;
  const next = source.slice(0, at) + insert + source.slice(at);
  return next.slice(0, caret) + "New" + next.slice(caret);
}

test("native paragraph breaks preserve following blocks and line endings", () => {
  assert.equal(type("a.md", "Café🌊|"), "Café🌊\n\nNew");
  assert.equal(type("a.md", "# Heading|\nBody"), "# Heading\n\nNew\n\nBody");
  assert.equal(type("a.typ", "= Heading|\r\nBody"), "= Heading\r\n\r\nNew\r\n\r\nBody");
  assert.equal(type("a.typ", "*Strong|*\n\nLast"), "*Strong*\n\nNew\n\nLast");
  assert.equal(type("a.tex", "\\section{Title|}\nText"), "\\section{Title}\n\nNew\n\nText");
  assert.equal(type("a.tex", "Text| % note\n\\end{document}"), "Text % note\n\nNew\n\n\\end{document}");
});

test("authored HTML opens a sibling paragraph outside the heading and marks", () => {
  assert.equal(type("a.html", "<h2><em>Title|</em></h2><p>Body</p>"),
    "<h2><em>Title</em></h2>\n<p>New</p><p>Body</p>");
  assert.equal(type("a.htm", "<p>|</p>"), "<p></p>\n<p>New</p>");
  assert.equal(type("a.html", "<div>\r\n  <p class=x>Text|</p>\r\n</div>"),
    "<div>\r\n  <p class=x>Text</p>\n  <p>New</p>\r\n</div>");
  assert.equal(type("a.html", "<div><p>Text|</p></div>"), "<div><p>Text</p><p>New</p></div>");
});

test("refuse offsets inside unfinished markup or a different file", () => {
  assert.equal(type("a.tex", "\\section{Title|}{arg}"), null);
  assert.equal(type("a.html", "<p>Phrase| after</p>"), null);
  assert.equal(type("a.md", "Text| more"), null);
  assert.equal(paragraphAfter({ main: "a.tex", texts: { "b.tex": "Text" } }, "b.tex", 4), null);
});

test("does not open prose after LaTeX title or author metadata", () => {
  assert.equal(type("a.tex", "\\title{Title|}"), null);
  assert.equal(type("a.tex", "\\author{Ada|}"), null);
});
