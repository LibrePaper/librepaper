import assert from "node:assert/strict";
import test from "node:test";
import { visualEmacs, visualShortcuts } from "../../src/lib/compiler-visual/shortcuts.js";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";

function press(key, code, modifiers = {}) {
  return {
    key, code, ...modifiers,
    preventDefault() {},
    stopPropagation() {},
  };
}

test("Visual keyboard shortcuts route list and heading commands", () => {
  const calls = [];
  const handler = visualShortcuts(command => {
    calls.push(command);
    return true;
  });
  const view = { state: {} };
  assert.equal(handler(view, press("7", "Digit7", { ctrlKey: true, shiftKey: true })), true);
  assert.equal(handler(view, press("8", "Digit8", { ctrlKey: true, shiftKey: true })), true);
  assert.equal(handler(view, press("1", "Digit1", { ctrlKey: true, altKey: true })), true);
  assert.deepEqual(calls, ["ordered", "bullet", "h1"]);
});

test("Emacs deletion bindings route through the guarded edit callback", () => {
  const schema = new Schema({ nodes: { doc: { content: "p+" }, p: { content: "text*" }, text: {} } });
  const doc = schema.node("doc", null, [schema.node("p", null, schema.text("abc"))]);
  let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 4) });
  const edits = [];
  const plugin = visualEmacs({ edit: (from, to, text) => { edits.push([from, to, text]); return true; } });
  const view = { state, composing: false, dispatch(tr) { state = state.apply(tr); this.state = state; } };
  assert.equal(plugin.props.handleKeyDown(view, press("h", "KeyH", { ctrlKey: true })), true);
  assert.deepEqual(edits, [[3, 4, ""]]);
});
