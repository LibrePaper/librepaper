import assert from "node:assert/strict";
import test from "node:test";
import { edge, snap } from "../../web/src/lib/prosemirror-v2/graphemes.js";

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
