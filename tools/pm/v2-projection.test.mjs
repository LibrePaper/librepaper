import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";

test("reuse equal top-level nodes while refreshing object positions", () => {
  const originalSource = "First.\n\n\\begin{figure}\nA\n\\end{figure}\n\nLast.";
  const editedSource = originalSource.replace("First.", "First longer.");
  const original = projection(parseDocument(originalSource, "latex"));
  const reused = projection(parseDocument(editedSource, "latex"), original.doc);
  const fresh = projection(parseDocument(editedSource, "latex"));
  assert.notStrictEqual(reused.doc.child(0), original.doc.child(0));
  assert.strictEqual(reused.doc.child(1), original.doc.child(1));
  assert.deepEqual(reused.objects, fresh.objects);
  const owner = reused.doc.child(1).attrs.owner;
  assert.equal(reused.objects.get(owner).from, original.objects.get(owner).from + 7);
  assert.equal(reused.objects.get(owner).to, original.objects.get(owner).to + 7);
});
