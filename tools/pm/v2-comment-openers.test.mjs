import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";

function nodes(blocks) { return blocks.flatMap(block => [block, ...(block.inline || []), ...nodes(block.children || [])]); }
for (const format of ["latex", "typst", "markdown", "quarto"]) {
  test(`${format}: absent openers keep all literal prose editable`, () => {
    const source = "Alpha ordinary words.\n\nFollowing paragraph.";
    const snapshot = parseDocument(source, format), field = snapshot.fields.find(field => field.text === "Alpha ordinary words.");
    assert.equal(projectComments(source, format).spans.length, 0);
    assert.equal(Boolean(field), true);
    assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 6, to: 14, text: "simple" })?.source,
      "Alpha simple words.\n\nFollowing paragraph.");
  });
}
const cases = [
  ["latex", "Alpha % HIDDEN\nBeta.", "HIDDEN"],
  ["latex", "Before.\n\n\\iffalse\nHIDDEN\n\\fi\n\nAfter.", "HIDDEN"],
  ["typst", "Alpha // HIDDEN\nBeta.", "HIDDEN"],
  ["typst", "Alpha /* HIDDEN /* nested */ end */ Beta.", "HIDDEN"],
  ["markdown", "Alpha <!-- HIDDEN --> Beta.", "HIDDEN"],
  ["quarto", "Alpha <!-- HIDDEN --> Beta.", "HIDDEN"],
];
for (const [format, source, hidden] of cases) {
  test(`${format}: actual opener retains comment hiding ${JSON.stringify(source)}`, () => {
    assert.equal(projectComments(source, format).spans.length > 0, true);
    const snapshot = parseDocument(source, format);
    assert.equal(snapshot.fields.some(field => field.text.includes(hidden)), false);
    assert.equal(nodes(snapshot.blocks).some(node => node.kind === "opaque" && node.text.includes(hidden)), false);
    assert.equal(snapshot.source, source);
  });
}
for (const [format, source, kept] of [
  ["latex", "Before \\verb|% KEPT| after.", "% KEPT"],
  ["latex", "Before \\% after.", "\\%"],
  ["typst", '#text("/* KEPT */ // KEPT")\n\nAfter.', "/* KEPT */ // KEPT"],
  ["markdown", "Before `<!-- KEPT -->` after.", "<!-- KEPT -->"],
  ["quarto", '---\ntitle: "<!-- KEPT -->"\n---\n\nAfter.', "<!-- KEPT -->"],
]) {
  test(`${format}: quoted or escaped opener still follows the full scanner ${JSON.stringify(source)}`, () => {
    assert.equal(projectComments(source, format).spans.length, 0);
    const snapshot = parseDocument(source, format);
    assert.equal(nodes(snapshot.blocks).map(node => node.text ?? "").join("").includes(kept), true);
    assert.equal(snapshot.source, source);
  });
}
