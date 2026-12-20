// A hand attachment suppresses the original quotation until it is released,
// including during a placement pass that reuses the rendered text.
import assert from "node:assert/strict";
import { flatten } from "../../src/lib/anchor.js";
import { createCommentPlacement } from "../../src/lib/reader/comment-placement.js";

const placeComments = createCommentPlacement();
const docText = "original passage, another passage, current passage";
const docView = flatten(docText);
const sourcePath = "a.md";
const session = { pathOf: (id) => id === "file-1" ? sourcePath : "" };
let source = "current passage";
const inputs = {
  docText,
  docView,
  mayEdit: true,
  session,
  treeNow: () => ({ texts: { [sourcePath]: source } }),
};

function handAttachedComment() {
  return {
    original_anchor: { kind: "source_text", target: { file_id: "file-1" } },
    presentation: { rendered_exact: "original passage" },
    attachment: {
      attached_by_hand: true,
      status: "exact",
      resolved_range_utf16: [0, source.length],
    },
  };
}

const comment = handAttachedComment();
const other = { presentation: { rendered_exact: "another passage" } };
placeComments([comment, other], { ...inputs, rendered: true });
assert.equal(docText.slice(comment.start, comment.end), source,
  "a hand attachment is placed by its source passage");
assert.equal(docText.slice(other.start, other.end), "another passage");

// A sentinel range makes any unexpected quotation search observable.
other.start = 1;
other.end = 2;
comment.attachment.attached_by_hand = false;
placeComments([comment, other], { ...inputs, rendered: false });
assert.equal(docText.slice(comment.start, comment.end), "original passage",
  "the released comment returns to its quotation");
assert.deepEqual([other.start, other.end], [1, 2],
  "the other comment keeps its cached placement");

comment.start = 2;
comment.end = 3;
placeComments([comment, other], { ...inputs, rendered: false });
assert.deepEqual([comment.start, comment.end], [2, 3],
  "a settled comment keeps its cached placement too");

source = "missing passage";
const unmatched = handAttachedComment();
placeComments([unmatched], { ...inputs, rendered: false });
assert.deepEqual([unmatched.start, unmatched.end], [null, null],
  "the fallback found nothing");
assert.equal(unmatched.inSourceOnly, true);
assert.equal(unmatched.orphaned, false);

unmatched.attachment.attached_by_hand = false;
placeComments([unmatched], { ...inputs, rendered: false });
assert.equal(docText.slice(unmatched.start, unmatched.end), "original passage",
  "the quotation returns even when the hand attachment had no rendered match");
assert.equal(unmatched.inSourceOnly, false);
