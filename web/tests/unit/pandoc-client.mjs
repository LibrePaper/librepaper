// The path rule for the files a conversion may read. The 13 MB module is not
// loaded here; see tests/integration/converter-wasm.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { resolveIn } from "../../src/lib/pandoc/files.js";

test("resolveIn names a file below the document's folder", () => {
  assert.equal(resolveIn("paper", "img/a.png"), "paper/img/a.png");
  assert.equal(resolveIn("paper", "./a.png"), "paper/a.png");
  assert.equal(resolveIn("paper/sub", "../img/a.png"), "paper/img/a.png");
});

test("resolveIn climbs out of a folder only as far as the project root", () => {
  assert.equal(resolveIn("paper", "../references.bib"), "references.bib");
  assert.equal(resolveIn("paper", "../../secret.png"), null);
  assert.equal(resolveIn(".", "../secret.png"), null);
  assert.equal(resolveIn(".", "img/../../secret.png"), null);
});

test("resolveIn reads the root folder as '.'", () => {
  assert.equal(resolveIn(".", "a.png"), "a.png");
  assert.equal(resolveIn(".", "img/a.png"), "img/a.png");
  assert.equal(resolveIn(".", "."), null);
});

test("resolveIn gives null for an absolute or empty name, and keeps spaces", () => {
  assert.equal(resolveIn("paper", "/etc/passwd"), null);
  assert.equal(resolveIn("paper", ""), null);
  assert.equal(resolveIn("paper", undefined), null);
  assert.equal(resolveIn("paper", "img/a b.png"), "paper/img/a b.png");
});
