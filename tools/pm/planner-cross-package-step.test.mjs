import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { singleTextblockWindow } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({nodes: nodeSpecs, marks: markSpecs});

test("single paragraph fast path accepts a ReplaceStep from the tools package copy", () => {
  const before = EditorState.create({schema, doc: schema.nodeFromJSON(parse("Before.\n\nTarget text.\n\nAfter.", "markdown"))});
  const targetPos = before.doc.firstChild.nodeSize + 1;
  const transaction = before.tr.insertText("X", targetPos + "Target text.".length);
  const after = before.apply(transaction);
  const window = singleTextblockWindow(before, after, [transaction]);
  assert.ok(window);
  assert.equal(window.oldBlocks.length, 0, "localized path avoids materializing all top-level blocks");
  assert.equal(window.oldChanged[0].node.textContent, "Target text.");
  assert.equal(window.newChanged[0].node.textContent, "Target text.X");
});
