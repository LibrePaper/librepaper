import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("one exact replace transaction advances a plain snapshot without whole-document diff", () => {
  const source = "Alpha Beta.\n\nA distant paragraph remains untouched.";
  let parses = 0, maps = 0;
  const cache = createSnapshotCache({
    parse(value) { parses++; return schema.nodeFromJSON(parse(value, "markdown")); },
    map(doc, value) { maps++; return createPositionMap(doc, value, "markdown"); },
  });
  const base = cache.get(source);
  const before = EditorState.create({ schema, doc: base.doc });
  const nativeAt = source.indexOf("Alpha") + 2;
  const visualAt = base.map.toVisual(nativeAt, 1);
  assert.equal(Number.isInteger(visualAt), true, "the text position maps into the paragraph");
  const transaction = before.tr.insertText("x", visualAt);
  const after = before.apply(transaction);
  const nextSource = source.slice(0, nativeAt) + "x" + source.slice(nativeAt);
  const plan = { source: nextSource, changes: [{ from: nativeAt, to: nativeAt, expected: "", insert: "x" }] };

  const startDescriptor = Object.getOwnPropertyDescriptor(Fragment.prototype, "findDiffStart");
  const endDescriptor = Object.getOwnPropertyDescriptor(Fragment.prototype, "findDiffEnd");
  try {
    Object.defineProperty(Fragment.prototype, "findDiffStart", { ...startDescriptor, value() { throw new Error("whole-document diff start called"); } });
    Object.defineProperty(Fragment.prototype, "findDiffEnd", { ...endDescriptor, value() { throw new Error("whole-document diff end called"); } });
    const advanced = cache.advancePlainWordEdit({
      source, plan, beforeDoc: before.doc, afterDoc: after.doc, format: "markdown", transactions: [transaction],
    });
    assert.ok(advanced, "the actual single ReplaceStep uses the local fast path");
    assert.equal(advanced.source, nextSource);
    assert.equal(advanced.doc.textContent, "Alxpha Beta.A distant paragraph remains untouched.");
  } finally {
    Object.defineProperty(Fragment.prototype, "findDiffStart", startDescriptor);
    Object.defineProperty(Fragment.prototype, "findDiffEnd", endDescriptor);
  }
  assert.equal(parses, 1, "the cached source is not reparsed");
  assert.equal(maps, 1, "the cached map advances without rebuilding the document map");
});
