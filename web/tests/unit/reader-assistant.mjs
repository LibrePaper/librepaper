import assert from "node:assert/strict";
import { loadRunes } from "../helpers/runes.mjs";

const { createAnnotationDraft } = await loadRunes(new URL("../../src/lib/reader/annotation-draft.svelte.js", import.meta.url));

// Exercise the annotation draft's preview selection capture.
//
// What is worth pinning down here is what a selection does *not* carry. It
// used to carry a source path and a checkpoint digest, worked out in this
// browser while the person was still deciding whether to write anything --
// which is how a quotation could end up paired with a file the reader had
// since navigated away from. A selection is now what the page showed and
// nothing else; which passage of which file that is gets decided by the
// server, from the checkpoint it holds, at the moment the comment is made.
let mayEdit = true;
let renderedProjectDigest = "";
const draft = createAnnotationDraft({
  mayEdit: () => mayEdit,
  mayChat: () => true,
  renderedDigest: () => renderedProjectDigest,
  projectDigest: () => undefined,
  comment: () => {},
});

const captured = draft.selectPreview({
  exact: "same phrase", prefix: "before ", suffix: " after", position: 7,
  source: "stale", path: "other.md", revision: 2, file_id: "f", start: 1, end: 12,
});
assert.equal(captured.exact, "same phrase");
assert.equal(captured.prefix, "before ");
assert.equal(captured.suffix, " after");
assert.equal(captured.position, 7);
assert.equal(captured.render_digest, "");
for (const field of ["source", "path", "revision", "file_id", "start", "end"]) {
  assert.ok(!(field in captured), `a selection must not carry ${field}`);
}

// A selection with no words is not a passage, and so is not something to
// comment on. There is nothing else an annotation can be about.
draft.selectPreview({ exact: "", prefix: "", suffix: "", position: 3 });
assert.equal(draft.pending, null);
draft.selectPreview(null);
assert.equal(draft.pending, null);

// A reader annotating the current projection says which project digest was
// actually rendered, so a later source change cannot retarget the passage.
mayEdit = false;
renderedProjectDigest = "project-1";
draft.selectPreview({ exact: "same phrase", position: 0 });
assert.equal(draft.pending.render_digest, "project-1");

console.log("reader-assistant: a selection is what the page showed, and carries no source identity");
