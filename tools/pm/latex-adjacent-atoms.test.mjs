import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { controlWordGap } from "../../web/src/lib/prosemirror/latex-control-word.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
function replace(source, from, length, text) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const map = createPositionMap(doc, source, "latex");
  const start = map.toVisual(from, 1), end = map.toVisual(from + length, -1);
  assert.equal(Number.isInteger(start) && Number.isInteger(end), true);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(text, start, end);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("letters replacing punctuation after adjacent control-word atoms require one native terminator", () => {
  const source = String.raw`Use two backslashes (\textbackslash\textbackslash).`;
  const offset = source.indexOf(")");
  assert.equal(controlWordGap(source.slice(0, offset), "X"), "{}");
  const changed = replace(source, offset, 1, "X");
  assert.equal(changed, source.slice(0, offset) + "{}X" + source.slice(offset + 1));
  assert.notEqual(changed, source.replace(")", "X"), "a bare X would extend the final command name");
  assert.equal(serialize(parse(changed, "latex"), "latex"), changed);
  const continued = replace(changed, changed.indexOf("X") + 1, 0, "Y");
  assert.equal(continued, changed.replace("X", "XY"));
  assert.equal(serialize(parse(continued, "latex"), "latex"), continued);
});

test("nonletter punctuation after adjacent atoms needs no additional source bytes", () => {
  const source = String.raw`Two (\textbackslash\textbackslash).`;
  assert.equal(replace(source, source.indexOf(")"), 1, "!"), source.replace(")", "!"));
});

test("existing control-word termination is retained without duplication", () => {
  const source = String.raw`Two (\textbackslash\textbackslash{}).`;
  assert.equal(replace(source, source.indexOf(")"), 1, "X"), source.replace(")", "X"));
});
