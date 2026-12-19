import assert from "node:assert/strict";
import { test } from "node:test";
import { previewForReader, previewOnFileTap } from "../../src/lib/reader/file-navigation.js";

const texts = {
  "book.typ": '#include "chapter.typ"',
  "chapter.typ": "= A chapter",
  "refs.bib": "",
};

test("a file can preview in its containing document", () => {
  assert.equal(previewForReader("chapter.typ", "", texts), true);
  assert.equal(previewOnFileTap("chapter.typ", "", texts), true);
});

test("a file without a preview opens in place of the preview or in source", () => {
  assert.equal(previewForReader("refs.bib", "", texts), false);
  assert.equal(previewOnFileTap("refs.bib", "", texts), false);
});

test("a lock elsewhere stays visible for readers and opens source on a phone tap", () => {
  assert.equal(previewForReader("chapter.typ", "book.typ", texts), true);
  assert.equal(previewOnFileTap("chapter.typ", "book.typ", texts), false);
  assert.equal(previewOnFileTap("book.typ", "book.typ", texts), true);
  assert.equal(previewOnFileTap("book.typ", "missing.typ", texts), false);
});
