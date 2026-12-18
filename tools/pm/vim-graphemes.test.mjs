import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { visualVim } from "../../web/src/lib/prosemirror-shared/vim.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
function session(text, offset = 0) {
  const plugin = visualVim({});
  const doc = schema.node("doc", null, [schema.node("paragraph", null, schema.text(text))]);
  let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, offset + 1), plugins: [plugin] });
  const view = { get state() { return state; }, dispatch(tr) { state = state.apply(tr); } };
  return { key(key) { plugin.props.handleKeyDown(view, { key, preventDefault() {} }); }, get selection() { return state.selection; } };
}
for (const cluster of ["e\u0301", "👩‍👩‍👧‍👦", "🇨🇦", "א\u05b7"]) {
  test(`Vim append skips the whole grapheme ${cluster}`, () => {
    const live = session(cluster + " next");
    live.key("a");
    assert.equal(live.selection.head, cluster.length + 1);
  });
}
test("word motion and ciw retain combining marks in bidirectional prose", () => {
  const text = "a\u0301b ש\u05b8לום next";
  const live = session(text);
  live.key("c"); live.key("i"); live.key("w");
  assert.equal(live.selection.from, 1);
  assert.equal(live.selection.to, 4);
  const words = session(text);
  words.key("w");
  assert.equal(words.selection.head, 5);
  words.key("b");
  assert.equal(words.selection.head, 1);
});

for (const cluster of ["e\u0301", "👩‍👩‍👧‍👦", "🇨🇦", "א\u05b7"]) {
  test(`Escape followed by append returns to a grapheme boundary ${cluster}`, () => {
    const live = session(cluster + " next", cluster.length);
    live.key("i");
    live.key("Escape");
    assert.equal(live.selection.head, 1);
    live.key("a");
    assert.equal(live.selection.head, cluster.length + 1);
  });
}
test("counted word motions keep ASCII positions", () => {
  const live = session("one two three four");
  live.key("3"); live.key("w");
  assert.equal(live.selection.head, 15);
  live.key("2"); live.key("b");
  assert.equal(live.selection.head, 5);
});

test("word motions do not mistake an emoji variation selector for a word", () => {
  const text = "one ☀️ two";
  const live = session(text);
  live.key("w");
  assert.equal(live.selection.head, text.indexOf("two") + 1);
  live.key("b");
  assert.equal(live.selection.head, 1);
});
test("word motions recognize astral letters as complete word clusters", () => {
  const text = "one 𐐀𐐁 two";
  const live = session(text);
  live.key("w");
  assert.equal(live.selection.head, 5);
  live.key("w");
  assert.equal(live.selection.head, text.indexOf("two") + 1);
  live.key("b");
  assert.equal(live.selection.head, 5);
});
