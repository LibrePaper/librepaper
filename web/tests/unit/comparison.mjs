// The comparison the editor area shows in place of its source, checked without
// a browser. The rule under test is that starting one saves the editor area as
// it was, and that ending one hands that view back, once.

import assert from "node:assert/strict";
import { loadRunes } from "../helpers/runes.mjs";

const { createComparison, createGitWorkspace } = await loadRunes(new URL("../../src/lib/reader/comparison.svelte.js", import.meta.url));

{
  let openFile = "main.typ";
  let reads = 0;
  const comparison = createComparison(() => {
    reads += 1;
    return { openFile };
  });

  assert.equal(comparison.active, false);
  assert.equal(comparison.end(), null);

  comparison.begin();
  assert.equal(comparison.active, true);
  openFile = "chapter.typ";
  comparison.begin();
  assert.equal(reads, 1, "switching versions preserves the original view");
  assert.deepEqual(comparison.end(), { openFile: "main.typ" });
  assert.equal(comparison.active, false);
  assert.equal(comparison.end(), null, "a saved view is handed back once");

  comparison.begin();
  assert.deepEqual(comparison.end(), { openFile: "chapter.typ" });
  assert.equal(reads, 2, "a new comparison saves the current view");
}


{
  const workspace = createGitWorkspace();
  const arrangement = { layout: "document" };
  const file = { kind: "file", path: "main.typ", side: "incoming" };
  const conflict = { kind: "conflict", path: "main.typ" };
  const closeComparison = () => {};

  assert.equal(workspace.open(file, arrangement, false, closeComparison), true);
  assert.equal(workspace.current, file);
  assert.equal(arrangement.layout, "split");
  assert.equal(workspace.open(conflict, arrangement, false, () => assert.equal(arrangement.layout, "document")), true);
  assert.equal(workspace.current, conflict);
  assert.equal(arrangement.layout, "split");
  assert.equal(workspace.open(file, arrangement, false, () => assert.fail("the conflict owns the pane")), false);
  assert.equal(workspace.close("file", arrangement, false), false);
  assert.equal(workspace.close("conflict", arrangement, false), true);
  assert.equal(arrangement.layout, "document");
}

{
  const workspace = createGitWorkspace();
  const arrangement = { layout: "document" };
  const file = { kind: "file", path: "main.typ", side: "outgoing" };
  const closeComparison = () => {};

  workspace.open(file, arrangement, false, closeComparison);
  workspace.open({ ...file, path: "chapter.typ" }, arrangement, false, closeComparison);
  assert.equal(workspace.close("file", arrangement, false), true);
  assert.equal(arrangement.layout, "document", "another file retains the layout to restore");

  workspace.open(file, arrangement, false, closeComparison);
  arrangement.layout = "source";
  workspace.close("file", arrangement, false);
  assert.equal(arrangement.layout, "source", "closing respects the user's newer layout");

  arrangement.layout = "document";
  workspace.open(file, arrangement, true, closeComparison);
  assert.equal(arrangement.layout, "document", "a phone switches faces without borrowing a desktop pane");
}
console.log("comparison: ok");
