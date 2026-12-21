import assert from "node:assert/strict";
import test from "node:test";
import { changedMiddle, edge, snap } from "../../web/src/lib/prosemirror-shared/graphemes.js";

for (const cluster of ["e\u0301", "🇨🇦", "👩🏽‍💻", "👨‍👩‍👧‍👦", "\r\n"]) test(`whole-cluster boundaries: ${JSON.stringify(cluster)}`, () => {
  const text = `A${cluster}Z`, left = 1, right = 1 + cluster.length;
  for (const offset of [0, left, right, text.length]) {
    assert.equal(edge(text, offset), true);
    assert.equal(snap(text, offset, -1), offset);
    assert.equal(snap(text, offset, 1), offset);
  }
  for (let offset = left + 1; offset < right; offset++) {
    assert.equal(edge(text, offset), false, `UTF16 offset ${offset} is inside the cluster`);
    assert.equal(snap(text, offset, -1), left);
    assert.equal(snap(text, offset, 1), right);
    assert.equal(snap(text, offset), right);
  }
});
test("ASCII, empty text and invalid boundary offsets", () => {
  for (const text of ["", "plain ASCII !", "123\txyz\n"]) {
    for (let offset = 0; offset <= text.length; offset++) {
      assert.equal(edge(text, offset), true);
      assert.equal(snap(text, offset, -1), offset);
      assert.equal(snap(text, offset), offset);
    }
    for (const offset of [-1, text.length + 1, 0.5, NaN, Infinity, -Infinity, undefined, null, "0"])
      assert.equal(edge(text, offset), false, `invalid offset ${String(offset)}`);
  }
});
test("long non-ASCII text retains precise boundaries near its end", () => {
  const prefix = "日本語 e\u0301 🇯🇵 ".repeat(10000), cluster = "👩‍🚀", text = prefix + cluster;
  assert.equal(edge(text, prefix.length), true);
  assert.equal(edge(text, text.length), true);
  for (let offset = prefix.length + 1; offset < text.length; offset++) {
    assert.equal(edge(text, offset), false);
    assert.equal(snap(text, offset, -1), prefix.length);
    assert.equal(snap(text, offset), text.length);
  }
});

for (const [before, after, from, to, insert] of [
  ["abc", "abXc", 2, 2, "X"],
  ["abXc", "abc", 2, 3, ""],
  ["old", "NEW", 0, 3, "NEW"],
  ["", "🙂", 0, 0, "🙂"],
  ["🙂", "", 0, 2, ""],
  ["A😀Z", "A😁Z", 1, 3, "😁"],
  ["A👍🏻Z", "A👍🏽Z", 1, 5, "👍🏽"],
  ["A👩‍💻Z", "A👩‍🔬Z", 1, 6, "👩‍🔬"],
  ["👩💻", "👩‍💻", 0, 4, "👩‍💻"],
  ["Ae\u0301Z", "Ae\u0300Z", 1, 3, "e\u0300"],
  ["Ae\u0301Z", "AeZ", 1, 3, "e"],
  ["AeZ", "Ae\u0301Z", 1, 2, "e\u0301"],
  ["a e\u0301 end", "a o\u0301 end", 2, 4, "o\u0301"],
  ["a\r\nb", "a\nb", 1, 3, "\n"],
  ["a\nb", "a\r\nb", 1, 2, "\r\n"],
  ["a\r\nb", "a\r\nXb", 3, 3, "X"],
]) test(`changed middle aligns both texts: ${JSON.stringify([before, after])}`, () => {
  const change = changedMiddle(before, after);
  assert.deepEqual(change, { from, to, insert });
  assert.equal(before.slice(0, change.from) + change.insert + before.slice(change.to), after);
  assert.equal(edge(before, change.from), true);
  assert.equal(edge(before, change.to), true);
  assert.equal(edge(after, change.from), true);
  assert.equal(edge(after, change.from + change.insert.length), true);
  assert.equal(before.slice(0, from), after.slice(0, from), "untouched prefix is exact");
  assert.equal(before.slice(to), after.slice(from + insert.length), "untouched suffix is exact");
});
