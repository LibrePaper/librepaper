import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "prosemirror-state";
import { Schema } from "prosemirror-model";
import { visualProofing } from "../../src/lib/compiler-visual/proofing.js";

const schema = new Schema({ nodes: {
  doc: { content: "block+" },
  paragraph: { group: "block", content: "text*" },
  text: {},
} });

function harness({ lint, mapRange = () => true }) {
  globalThis.LIBREPAPER_MODULES = { ...(globalThis.LIBREPAPER_MODULES || {}), harper: "/harper.wasm" };
  const plugin = visualProofing({ format: "markdown", dialect: "american", enabled: true, delay: 0, lint, mapRange });
  const initial = EditorState.create({ schema, doc: schema.node("doc", null, [schema.node("paragraph", null, schema.text("hello world"))]), plugins: [plugin] });
  const view = { state: initial, hasFocus: () => false, dispatch(transaction) { this.state = this.state.apply(transaction); }, updateState(state) { this.state = state; } };
  const pluginView = plugin.spec.view(view);
  return { plugin, view, pluginView, replace(text) {
    const nextDoc = schema.node("doc", null, [schema.node("paragraph", null, schema.text(text))]);
    const transaction = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content);
    const previous = view.state;
    view.state = view.state.apply(transaction);
    pluginView.update(view, previous);
  } };
}

function ranges(state, plugin) {
  return plugin.getState(state).find().map(({ from, to }) => [from, to]);
}

test("paints Harper only on verified literal ranges", async () => {
  const editor = harness({ lint: async () => [{ from: 0, to: 5, kind: "Spelling", problem: "hello" }], mapRange: (from, to) => from === 1 && to === 6 });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(ranges(editor.view.state, editor.plugin), [[1, 6]]);
  editor.pluginView.destroy();
});

test("ignores a stale Harper reply after the document changes", async () => {
  let resolveFirst;
  const lint = async text => text.includes("hello")
    ? new Promise(resolve => { resolveFirst = resolve; })
    : [{ from: 0, to: 3, kind: "Spelling", problem: "new" }];
  const editor = harness({ lint, mapRange: () => true });
  await new Promise(resolve => setTimeout(resolve, 0));
  editor.replace("new words");
  resolveFirst([{ from: 0, to: 5, kind: "Spelling", problem: "hello" }]);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(ranges(editor.view.state, editor.plugin), [[1, 4]]);
  editor.pluginView.destroy();
});
