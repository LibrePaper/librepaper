import assert from "node:assert/strict";
import test from "node:test";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { fitReview, reviewMap, shiftAuthors } from "../../web/src/lib/prosemirror-shared/review-map.js";

const mapFor = (source, format = "markdown") => {
  const snapshot = parseDocument(source, format), projected = projection(snapshot);
  return reviewMap(snapshot, projected.nativeFields, projected.objects, projected.doc);
};
test("fit trims hidden ends and completes partly covered escapes, objects and clusters", () => {
  const source = "A **bold** \\* @smith2020 👩🏽‍🔬 end.\n\n<!-- secret -->\n\nTail.", map = mapFor(source);
  const span = text => ({ from: source.indexOf(text), to: source.indexOf(text) + text.length });
  assert.deepEqual(map.fit(span("**bold**").from, span("**bold**").to), span("bold"));
  assert.deepEqual(map.fit(span("\\*").from + 1, span("\\*").to), span("\\*"));
  assert.deepEqual(map.fit(span("@smith2020").from + 2, span("@smith2020").to - 2), span("@smith2020"));
  assert.deepEqual(map.fit(span("👩🏽‍🔬").from + 2, span("👩🏽‍🔬").from + 4), span("👩🏽‍🔬"));
  assert.deepEqual(map.fit(span("secret").from, source.length), span("Tail."));
  assert.equal(map.fit(span("secret").from, span("secret").to), null);
  assert.equal(map.fit(span("**bold**").from, span("**bold**").from + 2), null);
});
test("blocks names only the protected blocks a range touches", () => {
  const source = "Before.\n\n```text\nkept\n```\n\nAfter.", map = mapFor(source), at = source.indexOf("kept");
  assert.equal(map.blocks(at, at + 4).length, 1);
  assert.equal(map.blocks(0, source.length).length, 1);
  assert.equal(map.blocks(0, 6).length, 0);
});
test("an unplaceable range is never drawn", () => {
  const map = mapFor("Alpha.\n\n<!-- secret -->\n\nTail.");
  const { comments, authors } = fitReview({ comments: [{ id: "x", from: 13, to: 19 }], authors: null }, () => map);
  assert.deepEqual(comments, [{ id: "x", from: null, to: null }]);
  assert.equal(authors, null);
});
test("author spans follow one edit and do not claim text typed between them", () => {
  const spans = [{ from: 0, to: 3 }, { from: 3, to: 6 }];
  const moved = (before, after) => shiftAuthors({ spans, only: null }, before, after).spans;
  assert.deepEqual(moved("abcdef", "Xabcdef"), [{ from: 1, to: 4 }, { from: 4, to: 7 }]);
  assert.deepEqual(moved("abcdef", "abcXdef"), [{ from: 0, to: 3 }, { from: 4, to: 7 }]);
  assert.deepEqual(moved("abcdef", "aXbcdef"), [{ from: 0, to: 4 }, { from: 4, to: 7 }]);
  assert.deepEqual(moved("abcdef", "abef"), [{ from: 0, to: 2 }, { from: 2, to: 4 }]);
});
