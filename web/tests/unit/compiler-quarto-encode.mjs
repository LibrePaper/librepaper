import assert from "node:assert/strict";
import { test } from "node:test";
import { encode } from "../../src/lib/compiler-visual/encode.js";

const file = "main.qmd";
const edit = (source, from, to, text) => encode({ texts: { [file]: source } }, file, from, to, text);

test("Quarto rejects references formed entirely across the edit boundaries", () => {
  assert.equal(edit("&amXp;", 3, 4, ""), null);
  assert.equal(edit("&am;", 3, 3, "p"), null);
  assert.equal(edit("&#xA;", 3, 3, "4"), null);
});

test("Quarto escapes a reference delimiter when the edit supplies it", () => {
  assert.equal(edit("amp;", 0, 0, "&"), "\\&");
  assert.equal(edit("&am", 3, 3, "p;"), "p\\;");
  assert.equal(edit("text", 4, 4, " &amp; &amp;"), " \\&amp; \\&amp;");
});

test("Quarto keeps ordinary ampersands and respects existing escapes", () => {
  assert.equal(edit(" ", 1, 1, "salt & pepper"), "salt & pepper");
  assert.equal(edit("\\&am;", 4, 4, "p"), "p");
  assert.equal(edit("&amp; word", 6, 10, "text"), "text");
});

test("plain-text tabs remain editable literal input", () => {
  assert.equal(edit("text", 4, 4, "\tmore"), "\tmore");
});

test("refuses to extend adjacent commands, references, or list labels", () => {
  assert.equal(encode({ texts: { "main.tex": "\\LaTeX" } }, "main.tex", 6, 6, "s"), "{}s");
  assert.equal(encode({ texts: { "main.typ": "@fig-one" } }, "main.typ", 8, 8, "a"), "\\a");
  assert.equal(encode({ texts: { "main.typ": "#name" } }, "main.typ", 5, 5, "x"), ";x");
  assert.equal(encode({ texts: { "main.tex": "\\item " } }, "main.tex", 6, 6, "["), null);
});

test("protects Markdown links and Typst calls at a seam", () => {
  assert.equal(edit("[](x)", 0, 0, "!"), "\\!");
  assert.equal(encode({ texts: { "main.typ": "#call" } }, "main.typ", 5, 5, "("), "\\(");
  assert.equal(encode({ texts: { "main.typ": "#call[..](" } }, "main.typ", 9, 9, ""), "");
  assert.equal(encode({ texts: { "main.typ": "#call[..]" } }, "main.typ", 9, 9, "("), "\\(");
});

test("typing beside a bare citation may not change its key", () => {
  assert.equal(edit("See @smith2020", 14, 14, "x"), null);
  assert.equal(edit("See @smith2020.", 15, 15, "a"), null);
  assert.equal(edit("See @smith2020 too", 14, 15, ""), null);
  assert.equal(edit("See @smith2020", 14, 14, "."), ".");
  assert.equal(edit("See @smith2020.", 15, 15, " "), " ");
  assert.equal(edit("See word.", 9, 9, "a"), "a");
  const markdown = { texts: { "main.md": "@smith2020" } };
  assert.equal(encode(markdown, "main.md", 10, 10, "x"), null);
});

test("Typst names and references are not extended by hyphens or field access", () => {
  const typst = (source, text) => encode({ texts: { "main.typ": source } }, "main.typ", source.length, source.length, text);
  assert.equal(typst("#name", "-"), ";-");
  assert.equal(typst("@fig", "-"), "\\-");
  assert.equal(typst("#name", ".com"), ";.com");
  assert.equal(typst("#name.", "com"), null);
  assert.equal(typst("#name", "."), ".");
});
