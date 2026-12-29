import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { setDiagnostics } from "@codemirror/lint";
import { byPlace, heldMarks, isCheck } from "../../src/lib/lint-marks.js";

const doc = "one\ntwo three four";
const compile = { from: 4, to: 7, severity: "error", message: "Undefined control sequence" };
const check = { from: 8, to: 13, severity: "warning", source: "librepaper-index", message: "Unused label" };

// A real state holding the two writers' marks, as the view would.
const withMarks = (state, list) => state.update({ effects: setDiagnostics(state, list).effects }).state;
const start = withMarks(EditorState.create({ doc }), [compile, check]);

const span = (list) => list.map((item) => [item.from, item.to]);

// The two writers are split apart, each with its own position.
{
  const held = heldMarks(start);
  assert.deepEqual(span(held.compile), [[4, 7]]);
  assert.deepEqual(span(held.checks), [[8, 13]]);
  assert.equal(held.compile[0].message, compile.message);
  assert.equal(held.checks[0].source, "librepaper-index");
}

// After an insert before both marks, each has moved with the text and the
// positions on the diagnostics themselves are not what is read.
{
  const moved = start.update({ changes: { from: 1, insert: "XX" } }).state;
  const held = heldMarks(moved);
  assert.deepEqual(span(held.compile), [[6, 9]]);
  assert.deepEqual(span(held.checks), [[10, 15]]);
  assert.equal(moved.doc.sliceString(held.compile[0].from, held.compile[0].to), "two");
}

// A mark goes with the text it was on; the other one stays.
{
  const cut = start.update({ changes: { from: 4, to: 7 } }).state;
  const held = heldMarks(cut);
  assert.deepEqual(held.compile, []);
  assert.deepEqual(span(held.checks), [[5, 10]]);
}

// Marks that overlap keep their whole ranges, in document order, however often
// they are handed back.
{
  const around = { from: 4, to: 18, severity: "error", message: "Runaway argument" };
  let state = withMarks(EditorState.create({ doc }), [around, compile, check]);
  for (let round = 0; round < 3; round++) {
    const held = heldMarks(state);
    assert.deepEqual(held.compile.map((item) => [item.from, item.to, item.message]).sort(), [[4, 18, "Runaway argument"], [4, 7, "Undefined control sequence"]]);
    assert.deepEqual(span(held.checks), [[8, 13]]);
    assert.deepEqual(held.compile.map((item) => item.from), held.compile.map((item) => item.from).sort((a, b) => a - b));
    state = withMarks(state, [...held.compile, ...held.checks].sort(byPlace));
  }
}

// An error inside a longer one that starts earlier: still in document order.
{
  const outer = { from: 0, to: 18, severity: "error", message: "outer" };
  const inner = { from: 8, to: 13, severity: "error", message: "inner" };
  assert.deepEqual(heldMarks(withMarks(EditorState.create({ doc }), [outer, inner])).compile.map((item) => item.message), ["outer", "inner"]);
}

// A state with no marks holds none.
{
  assert.deepEqual(heldMarks(EditorState.create({ doc })), { checks: [], compile: [] });
}

// Only the editor's own sources are checks.
{
  assert.equal(isCheck({ source: "librepaper-index" }), true);
  assert.equal(isCheck({ source: "librepaper-bibtex" }), true);
  assert.equal(isCheck({ source: "other" }), false);
  assert.equal(isCheck(compile), false);
  assert.equal(isCheck(undefined), false);
}

console.log("lint-marks: ok");
