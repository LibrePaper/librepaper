import assert from "node:assert/strict";
import test from "node:test";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { reviewMap } from "../../web/src/lib/prosemirror-shared/review-map.js";

function fixture(snapshot) {
  const projected = projection(snapshot);
  return { ...projected, ranges: new Map(projected.visualFields.map(({ field, range }) => [field.id, range])), map: reviewMap(snapshot, projected.nativeFields, projected.objects, projected.doc) };
}
for (const format of ["latex", "typst", "markdown", "quarto"]) {
  test(`${format}: exact repeated literal offsets map to their own paragraph`, () => {
    const source = "Same word.\n\nSame word.", snapshot = parseDocument(source, format);
    const { map, ranges } = fixture(snapshot);
    for (const field of snapshot.fields) {
      for (let local = 0; local <= field.text.length; local++) {
        for (const assoc of [-1, 1]) assert.equal(map.toVisual(field.from + local, assoc), ranges.get(field.id).from + local);
      }
    }
    assert.equal(map.toVisual(source.indexOf("\n") + 1, 1), null, "paragraph separator does not decorate either neighbor");
  });
  test(`${format}: hidden wrapper endpoints highlight exactly their styled phrase`, () => {
    const [open, close] = format === "latex" ? [String.raw`\textbf{`, "}"]
      : format === "typst" ? ["*", "*"] : ["**", "**"];
    const source = `Before ${open}bold phrase${close} after.`, snapshot = parseDocument(source, format);
    const { map, ranges } = fixture(snapshot), field = snapshot.fields.find(field => field.text === "bold phrase");
    const range = ranges.get(field.id), start = source.indexOf(open), end = source.indexOf(close, start + open.length) + close.length;
    assert.equal(map.toVisual(start, 1), range.from);
    assert.equal(map.toVisual(end, -1), range.to);
    for (let at = start; at <= field.from; at++) assert.equal(map.toVisual(at, 1), range.from);
    for (let at = field.to; at <= end; at++) assert.equal(map.toVisual(at, -1), range.to);
    assert.equal(map.toVisual(end, -1) - map.toVisual(start, 1), "bold phrase".length);
  });
  test(`${format}: escape interiors and hidden comments never spill onto adjacent prose`, () => {
    const escaped = format === "latex" ? String.raw`\%` : format === "typst" ? String.raw`\#` : String.raw`\*`;
    const comment = format === "latex" ? "% secret\n" : format === "typst" ? "/* secret */" : "<!-- secret -->";
    const source = `Before ${escaped} after ${comment}tail.`, snapshot = parseDocument(source, format);
    const { map, ranges } = fixture(snapshot), field = snapshot.fields.find(field => field.text === escaped);
    const range = ranges.get(field.id);
    assert.equal(map.toVisual(field.from, 1), range.from);
    assert.equal(map.toVisual(field.to, -1), range.to);
    for (let at = field.from + 1; at < field.to; at++) for (const assoc of [-1, 1]) assert.equal(map.toVisual(at, assoc), null);
    const secret = source.indexOf("secret");
    assert.equal(map.toVisual(secret, 1), null);
    assert.equal(map.toVisual(secret + 3, -1), null);
  });
}
test("an inline opaque range maps only to its own atom, including partial native annotations", () => {
  const source = "Before $x+y$ after.", snapshot = parseDocument(source, "markdown");
  const { map, doc } = fixture(snapshot);
  let pos;
  doc.descendants((node, at) => { if (node.type.name === "inline_opaque") pos = at; });
  const from = source.indexOf("$"), to = source.lastIndexOf("$") + 1;
  assert.equal(map.toVisual(from, 1), pos);
  assert.equal(map.toVisual(to, -1), pos + 1);
  assert.equal(map.toVisual(from + 2, 1), pos);
  assert.equal(map.toVisual(to - 2, -1), pos + 1);
});
test("literal caret boundaries cannot split combining clusters, astral or ZWJ sequences", () => {
  const source = "A é 😀 👩🏽‍🔬 B", snapshot = parseDocument(source, "markdown"), { map } = fixture(snapshot);
  for (const offset of [source.indexOf("é") + 1, source.indexOf("😀") + 1, source.indexOf("👩") + 2]) {
    assert.equal(map.toVisual(offset, 1), null);
    assert.equal(map.toVisual(offset, -1), null);
  }
  for (const value of [-1, source.length + 1, NaN, Infinity, 0.5]) assert.equal(map.toVisual(value), null);
});
test("block source interiors and unprojected hidden prefixes are not neighboring text", () => {
  const snapshot = parseDocument("```text\nkept\n```\n\nFollowing.", "markdown"), { map } = fixture(snapshot);
  assert.equal(map.toVisual(5, 1), null);
  assert.equal(map.toVisual(5, -1), null);
});

test("compiled review spans exclude generated text between adjacent source fields", () => {
  const source = "AlphaBeta";
  const fields = [
    { field: { from: 0, to: 5, text: "Alpha" }, range: { from: 1, to: 6 } },
    { field: { from: 5, to: 9, text: "Beta" }, range: { from: 13, to: 17 } },
  ];
  const doc = { descendants() {} };
  const map = reviewMap({ source }, fields, new Map(), doc, true);
  assert.deepEqual(map.fragments(0, 9), [{ from: 1, to: 6 }, { from: 13, to: 17 }]);
});
