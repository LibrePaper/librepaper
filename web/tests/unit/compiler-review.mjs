import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { compilerReview, compilerReviewMap } from "../../src/lib/compiler-visual/review.js";

const schema = new Schema({ nodes: { doc: { content: "text*" }, text: {} } });
const file = "paper.typ", source = "a🌊*bc*";
const doc = schema.node("doc", null, schema.text("a🌊XYZbc"));
const intervals = [
  { file, from: 0, to: 3, lo: 0, hi: 3 },
  { file: "chapter.typ", from: 0, to: 3, lo: 3, hi: 6 },
  { file, from: 4, to: 6, lo: 6, hi: 8 },
];

test("compiler review spans skip generated and included content and preserve graphemes", () => {
  const map = compilerReviewMap(source, file, intervals, doc);
  assert.deepEqual(map.fragments(2, 7), [{ from: 1, to: 3 }, { from: 6, to: 8 }]);
  assert.deepEqual(map.fragments(3, 4), []);
  assert.equal(map.toVisual(2), null);
  assert.equal(map.toVisual(5), 7);
});

test("review metadata survives compilation, clears stale marks and never edits the PM document", () => {
  let projection = null;
  const events = [];
  const review = compilerReview("typst", source, {
    comments: [{ from: 1, to: 3, id: "c" }],
    authors: { spans: [{ from: 4, to: 5, key: "a" }] },
    changes: { changes: [{ id: "x", from: 4, to: 6 }],
      gaps: [{ at: 4, fragments: [{ change: "x", text: "deleted" }] }] },
  }, () => projection);
  const view = {
    focused: true,
    composing: false,
    state: EditorState.create({ doc, plugins: [review.plugin] }),
    hasFocus() { return this.focused; },
    domObserver: { forceFlush(force) { assert.equal(force, true); events.push("flush"); } },
    dispatch(tr) {
      assert.equal(tr.docChanged, false);
      assert.equal(tr.getMeta("addToHistory"), false);
      events.push("dispatch");
      this.state = this.state.apply(tr);
    },
  };
  const marks = () => review.plugin.props.decorations(view.state).find().map(d => [d.from, d.to]);
  review.setPresence(view, [{ anchor: 6, head: 5, peer: "p" }]);
  assert.deepEqual(events, ["flush", "dispatch"]);
  events.length = 0;
  assert.deepEqual(marks(), []);
  projection = { file, source, intervals, doc };
  review.refresh(view);
  events.length = 0;
  assert.deepEqual(marks().sort(), [[1, 3], [6, 6], [6, 7], [6, 8], [7, 7], [7, 8]]);
  review.setPresence(view, []);
  assert.deepEqual(events, ["flush", "dispatch"]);
  events.length = 0;
  assert.equal(marks().length, 4);
  review.setReview(view, {});
  assert.deepEqual(marks(), []);
  review.setPresence(view, [{ anchor: 5, peer: "p" }]);
  assert.deepEqual(marks(), [[7, 7]]);
  events.length = 0;
  view.composing = true;
  review.setPresence(view, [{ anchor: 4, peer: "p" }]);
  assert.deepEqual(events, ["dispatch"]);
  events.length = 0;
  view.composing = false;
  view.focused = false;
  review.setPresence(view, [{ anchor: 3, peer: "p" }]);
  assert.deepEqual(events, ["dispatch"]);
  review.sourceChanged(source + "!");
  review.refresh(view);
  assert.deepEqual(marks(), []);
});
