import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runFixtures } from "./edits-lib.mjs";

const fixtures = JSON.parse(readFileSync(fileURLToPath(new URL("../../tools/syntax-inventory/edits/fixtures.json", import.meta.url)), "utf8"));
const ids = [
  "latex.figure.float-basic", "latex.figure.caption-after-image", "latex.figure.centering",
  "latex.figure.includegraphics-width", "latex.figure.label-after-caption",
  "markdown.figure.implicit", "markdown.image.inline", "quarto.crossref.fig-markdown-image",
  "typst.figure.image", "typst.graphics.image-figure", "typst.label.figure",
];

test("figure source editors preserve source across native figure forms", () => {
  const selected = fixtures.filter(fixture => ids.includes(fixture.id));
  assert.equal(selected.length, ids.length);
  const results = runFixtures(selected);
  const sourceChecks = results.filter(result => result.kind === "object-source");
  assert.deepEqual(new Set(sourceChecks.map(check => check.id)), new Set(ids));
  assert.deepEqual(sourceChecks.filter(result => !result.ok).map(result => [result.id, result.reason, result.message]), []);

  const inlineImageDelete = results.find(result => result.id === "markdown.image.inline" && result.kind === "object-delete");
  assert.ok(inlineImageDelete?.ok, inlineImageDelete?.message);
});
