import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { runFixtures } from "./edits-lib.mjs";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const fixtures = JSON.parse(readFileSync(fileURLToPath(new URL("../../tools/syntax-inventory/edits/fixtures.json", import.meta.url)), "utf8"));
const ids = [
  "latex.figure.float-basic", "latex.figure.caption-after-image", "latex.figure.centering",
  "latex.figure.includegraphics-width", "latex.figure.label-after-caption",
  "markdown.figure.implicit", "markdown.image.inline", "quarto.crossref.fig-markdown-image",
  "typst.figure.caption-plain", "typst.figure.image", "typst.graphics.image-figure", "typst.label.figure",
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
  const fallbackFigureDelete = results.find(result => result.id === "typst.figure.caption-plain" && result.kind === "object-delete");
  assert.ok(fallbackFigureDelete?.ok, fallbackFigureDelete?.message);
});

test("Typst rect figure caption edits preserve the complete native body", () => {
  const source = `Before stays.\n\n#figure(\n  rect(width: 3cm),\n  caption: [A rectangle with a caption.],\n)\n\nAfter stays.\n`;
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const figurePos = doc.content.content.findIndex(child => child.type.name === "figure");
  assert.notEqual(figurePos, -1);
  let caption = null;
  doc.descendants((node, pos) => {
    if (caption || !node.isText) return;
    const at = node.text.indexOf("A rectangle with a caption.");
    if (at >= 0) caption = { from: pos + at, to: pos + at + "A rectangle with a caption.".length };
  });
  assert.ok(caption);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("A rectangle with a clearer caption.", caption.from, caption.to);
  const after = state.apply(transaction);
  const result = planTransaction({
    before: state, after, source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [transaction],
  });
  assert.equal(result.source, source.replace("A rectangle with a caption.", "A rectangle with a clearer caption."));
  assert.match(result.source, /rect\(width: 3cm\)/);
});
