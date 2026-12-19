import assert from "node:assert/strict";
import { test } from "node:test";
import { loadRunes } from "../helpers/runes.mjs";

const { createAnnotationDraft } = await loadRunes(new URL("../../src/lib/reader/annotation-draft.svelte.js", import.meta.url));

function fixture(overrides = {}) {
  const context = { mayEdit: false, mayChat: true, renderedDigest: "first", projectDigest: "first", ...overrides };
  const comments = [];
  const draft = createAnnotationDraft({
    mayEdit: () => context.mayEdit,
    mayChat: () => context.mayChat,
    renderedDigest: () => context.renderedDigest,
    projectDigest: () => context.projectDigest,
    comment: (selection, fields) => comments.push({ selection, fields }),
  });
  return { context, comments, draft };
}

test("a draft holds its original passage and creates a new composer on reopening", () => {
  const { comments, draft } = fixture();
  draft.selectPreview({ exact: "old selection" });
  const original = draft.open();
  assert.notEqual(draft.open().id, original.id);

  draft.selectPreview({ exact: "stray selection" });
  assert.equal(draft.send("note"), "sent");
  assert.equal(comments[0].selection.exact, "old selection");
  assert.deepEqual(comments[0].fields, { motivation: "commenting", body: "note" });
  assert.equal(draft.pending, null);
  assert.equal(draft.composing, null);
});

test("a publish can refuse a draft until the reader selects against the fresh render", () => {
  const { comments, context, draft } = fixture();
  draft.selectPreview({ exact: "old selection" });
  const composing = draft.open();
  context.projectDigest = "second";

  assert.equal(draft.availability(), "rendering");
  assert.equal(draft.send("note"), "moved");
  assert.equal(draft.composing, composing);
  assert.equal(comments.length, 0);

  context.renderedDigest = "second";
  draft.selectPreview({ exact: "fresh selection" });
  assert.equal(draft.availability(), "ready");
  assert.equal(draft.send("note"), "sent");
  assert.equal(comments[0].selection.exact, "fresh selection");
  assert.equal(comments[0].selection.render_digest, "second");
});

test("submitting honors permission changes and cancel clears both targets", () => {
  const { context, draft, comments } = fixture();
  assert.equal(draft.availability(), "unavailable");
  assert.equal(draft.availability({ whole: true }), "ready");
  draft.selectDocument();
  assert.equal(draft.pending.whole, true);
  assert.equal(draft.pending.exact, "");
  draft.open();
  context.mayChat = false;

  assert.equal(draft.availability(), "unavailable");
  assert.equal(draft.send("note"), "unavailable");
  assert.equal(comments.length, 0);
  assert.ok(draft.composing);
  draft.cancel();
  assert.equal(draft.pending, null);
  assert.equal(draft.composing, null);
});

test("source highlights carry the file and range and skip rendered-digest reads", () => {
  const comments = [];
  const unexpected = () => { throw new Error("editor should not read the rendered projection"); };
  const draft = createAnnotationDraft({
    mayEdit: () => true,
    mayChat: () => true,
    renderedDigest: unexpected,
    projectDigest: unexpected,
    comment: (selection, fields) => comments.push({ selection, fields }),
  });
  draft.selectSource("a highlight b", { file: "file", from: 2, to: 11 });
  assert.equal(draft.availability(), "ready");
  assert.equal(draft.submit({ motivation: "highlighting", body: "", color: "#123456" }), "sent");
  assert.deepEqual(comments, [{
    selection: {
      exact: "highlight", prefix: "a ", suffix: " b", position: null, render_digest: "",
      source: { file_id: "file", start: 2, end: 11 },
    },
    fields: { motivation: "highlighting", body: "", color: "#123456" },
  }]);
});
