import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = readFileSync(new URL("../../docs/examples/tutorial-typst/sections/rendering.typ", import.meta.url), "utf8");
const documentFor = text => schema.nodeFromJSON(parse(text, "typst"));

function textPosition(doc, value) {
  let result;
  doc.descendants((node, pos) => {
    if (!result && node.isText) {
      const offset = node.text.indexOf(value);
      if (offset >= 0) result = { from: pos + offset, to: pos + offset + value.length };
    }
  });
  assert.ok(result, `table body must expose editable prose ${JSON.stringify(value)}`);
  return result;
}

test("Typst function-call table.header cells are editable and map to their native text", () => {
  const doc = documentFor(source);
  const tables = [];
  doc.descendants((node, pos) => { if (node.type.name === "table") tables.push({ node, pos }); });
  assert.equal(tables.length, 1, "tutorial table is represented as one structured table");
  const body = textPosition(doc, "Browser client");
  const map = createPositionMap(doc, source, "typst");
  const nativeAt = source.indexOf("Browser client");
  assert.equal(map.toSource(body.from), nativeAt, "body text start maps to exact source bytes");
  assert.equal(map.toVisual(nativeAt), body.from, "native body text maps back to its ProseMirror position");

  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText("s", body.to);
  const after = before.apply(transaction);
  const result = planTransaction({ before, after, source, format: "typst", map, transactions: [transaction] });
  assert.equal(result.reason, undefined, "planner accepts an ordinary table body edit");
  assert.equal(result.source, source.replace("Browser client", "Browser clients"), "only the selected body text changes");
});
