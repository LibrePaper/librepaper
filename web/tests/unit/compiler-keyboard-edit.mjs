import test from "node:test";
import assert from "node:assert/strict";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { visualEmacs } from "../../src/lib/compiler-visual/shortcuts.js";
import { visualVim } from "../../src/lib/prosemirror-shared/vim.js";

const schema = new Schema({ nodes: {
  doc: { content: "block+" },
  paragraph: { content: "text*", group: "block" },
  text: {},
} });

function viewWith(text, offset) {
  const doc = schema.node("doc", null, [schema.node("paragraph", null, schema.text(text))]);
  let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 1 + offset) });
  return {
    get state() { return state; },
    dispatch(transaction) { state = state.apply(transaction); },
    get text() { return state.doc.firstChild.textContent; },
  };
}

function key(key, extra = {}) {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    isComposing: false, preventDefault() {}, ...extra };
}

test("Vim numeric deletion counts graphemes rather than UTF-16 code units", () => {
  const view = viewWith("a🌊bcdef", 1);
  const plugin = visualVim({ blockEdits: false, onEdit(from, to, value) {
    view.dispatch(view.state.tr.replaceWith(from, to, value ? schema.text(value) : null));
    return true;
  } });
  const handle = plugin.props.handleKeyDown;
  assert.equal(handle(view, key("2")), true);
  assert.equal(handle(view, key("x")), true);
  assert.equal(view.text, "acdef");
});

test("Emacs backward deletion removes one emoji grapheme", () => {
  const view = viewWith("a🌊bc", 3);
  const plugin = visualEmacs({
    edit(from, to, value) {
      view.dispatch(view.state.tr.replaceWith(from, to, value ? schema.text(value) : null));
      return true;
    },
  });
  assert.equal(plugin.props.handleKeyDown(view, key("h", { ctrlKey: true })), true);
  assert.equal(view.text, "abc");
});
