// The status filter's rule, shared by the comment list and the marks in the text.
import assert from "node:assert/strict";
import { shownByStatus } from "../../src/lib/comment-status.js";

const open = { id: "c1", resolved: false };
const settled = { id: "c2", resolved: true };

{
  // "all" lists both settled and unsettled comments.
  assert.equal(shownByStatus(open, "all", ""), true);
  assert.equal(shownByStatus(settled, "all", ""), true);
}

{
  // "open" lists only the unresolved ones.
  assert.equal(shownByStatus(open, "open", ""), true);
  assert.equal(shownByStatus(settled, "open", ""), false);
}

{
  // "resolved" lists only the resolved ones.
  assert.equal(shownByStatus(open, "resolved", ""), false);
  assert.equal(shownByStatus(settled, "resolved", ""), true);
}

{
  // The singled-out annotation is shown whatever the status, and a numeric id
  // matches a string selection.
  assert.equal(shownByStatus(settled, "open", "c2"), true);
  assert.equal(shownByStatus({ id: 7, resolved: true }, "open", "7"), true);
  assert.equal(shownByStatus({ id: 7, resolved: true }, "open", 7), true);
  assert.equal(shownByStatus({ id: 7, resolved: true }, "open", "8"), false);
}
