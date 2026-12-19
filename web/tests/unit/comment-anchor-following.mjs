import assert from "node:assert/strict";
import { composeEdits, fragmentRangesFor, MoveMemory, planOperation } from "../../src/lib/anchors.js";
import { planCommentAnchorFollowing } from "../../src/lib/comment-anchor-following.js";

function previousInlinePlanner(steps, before, fragments) {
  const edits = composeEdits(steps.map(({ edits }) => edits));
  const ranges = edits.some((edit) => edit.to > edit.from)
    ? fragmentRangesFor(before, edits, fragments)
    : [];
  return { edits, fragments: ranges };
}

function anchor(from, to, exact) {
  return { id: "comment", file: "file", from, to, detached: false,
    fragment: null, offset: null, length: null, exact, prefix: "", suffix: "",
    collapsed: false, unresolved: false };
}

// The writer calls this after filtering binding-origin transactions. The
// planner must preserve transaction order and use the first source snapshot.
const cutPasteSteps = [
  { edits: [{ from: 7, to: 18, insert: "" }] },
  { edits: [{ from: 7, to: 7, insert: "quoted text" }] },
];
let sourceReads = 0, fragmentReads = 0;
const cutPaste = planCommentAnchorFollowing(cutPasteSteps,
  () => { sourceReads++; return "before quoted text after"; },
  () => { fragmentReads++; return []; });
assert.deepEqual(cutPaste.edits, [
  { from: 7, to: 18, insert: "" },
  { from: 18, to: 18, insert: "quoted text" },
]);
assert.deepEqual(cutPaste.fragments, []);
assert.equal(sourceReads, 1, "cut/paste reads source once");
assert.equal(fragmentReads, 1, "cut/paste resolves fragments once");
assert.deepEqual(cutPaste, previousInlinePlanner(cutPasteSteps, "before quoted text after", []));
const moved = planOperation([{ fileId: "file", before: "before quoted text after", anchors: [anchor(7, 18, "quoted text")], edits: cutPaste.edits }], new MoveMemory());
assert.equal(moved.files[0].anchors[0].detached, false, "cut then paste preserves placement");

let insertSourceReads = 0, insertFragmentReads = 0;
const insertOnly = planCommentAnchorFollowing([{ edits: [{ from: 0, to: 0, insert: "new " }] }],
  () => { insertSourceReads++; return "text"; },
  () => { insertFragmentReads++; return []; });
assert.deepEqual(insertOnly, { edits: [{ from: 0, to: 0, insert: "new " }], fragments: [] });
assert.equal(insertSourceReads, 0, "insert-only following does not serialize source");
assert.equal(insertFragmentReads, 0, "insert-only following does not resolve fragments");

// A deletion that remains detached is composed in the coordinates that the
// anchor index consumes, and receives the fragment produced by tracking.
const detachSteps = [{ edits: [{ from: 6, to: 12, insert: "" }] }];
const detach = planCommentAnchorFollowing(detachSteps, () => "alpha quoted omega",
  () => [{ id: "fragment-1", text: "quoted", at: 6 }]);
assert.deepEqual(detach.edits, [{ from: 6, to: 12, insert: "" }]);
assert.deepEqual(detach.fragments, [{ id: "fragment-1", edit: 0, start: 0, end: 6 }]);
assert.deepEqual(detach, previousInlinePlanner(detachSteps, "alpha quoted omega", [{ id: "fragment-1", text: "quoted", at: 6 }]));
const detached = planOperation([{ fileId: "file", before: "alpha quoted omega", anchors: [anchor(6, 12, "quoted")], edits: detach.edits, fragments: detach.fragments }], new MoveMemory());
assert.equal(detached.files[0].anchors[0].detached, true, "tracked cut detaches placement");

// Remote/binding echoes and review decisions are excluded by the writer and
// therefore never call this module; an empty selected batch is a no-op.
assert.equal(planCommentAnchorFollowing([]), null);

// Multiple independent edits in one update are composed before persistence.
const multiple = planCommentAnchorFollowing([
  { before: "one two three", edits: [{ from: 0, to: 3, insert: "ONE" }] },
  { before: "ONE two three", edits: [{ from: 8, to: 13, insert: "THREE" }] },
], () => "one two three", () => []);
assert.deepEqual(multiple.edits, [
  { from: 0, to: 3, insert: "ONE" },
  { from: 8, to: 13, insert: "THREE" },
]);

console.log("comment-anchor-following: 4 cases ok");
