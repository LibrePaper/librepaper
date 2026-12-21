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
