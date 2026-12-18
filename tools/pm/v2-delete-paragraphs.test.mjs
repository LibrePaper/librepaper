import assert from "node:assert/strict";
import test from "node:test";
import { planDeleteParagraphs } from "../../web/src/lib/prosemirror-v2/model.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";

function rangeOf(block) {
  return { from: block.inline[0].from, to: block.inline.at(-1).to };
}

test("delete mixed inline prose through the start of the next paragraph", () => {
  const source = "Before.\n\n**Bold** and `code`, $x$, [@cite].\n\nAfter.";
  const snapshot = parseDocument(source, "markdown");
  const [, paragraph, following] = snapshot.blocks;
  const plan = planDeleteParagraphs(snapshot, { ...rangeOf(paragraph), next: rangeOf(following).from });
  assert.equal(plan?.source, "Before.\n\nAfter.");
  assert.equal(plan.caret, plan.source.indexOf("After."));
});

test("delete a fully selected paragraph starting and ending with inline objects", () => {
  const source = "$x$ and **text** with [@cite]\n\nAfter.";
  const snapshot = parseDocument(source, "markdown");
  const [paragraph, following] = snapshot.blocks;
  assert.equal(paragraph.inline[0].kind, "opaque");
  assert.equal(paragraph.inline.at(-1).kind, "opaque");
  const plan = planDeleteParagraphs(snapshot, { ...rangeOf(paragraph), next: rangeOf(following).from });
  assert.equal(plan?.source, "After.");
});

test("preserve a hidden inline comment and its line break while deleting prose", () => {
  const source = "Before.\n\n**Remove** <!-- keep this --> this.\n\nAfter.";
  const snapshot = parseDocument(source, "markdown");
  const [, paragraph, following] = snapshot.blocks;
  const plan = planDeleteParagraphs(snapshot, { ...rangeOf(paragraph), next: rangeOf(following).from });
  assert.equal(plan?.source, "Before.\n\n<!-- keep this -->\nAfter.");
  const [comment] = snapshot.commentSpans;
  assert.ok(plan.changes.every(change => change.to <= comment.from || change.from >= comment.to));
});

test("refuse partial ranges and ranges spanning a protected block", () => {
  const snapshot = parseDocument("Before.\n\n```js\nlet x = 1;\n```\n\nAfter.", "markdown");
  const [before, , after] = snapshot.blocks;
  assert.equal(planDeleteParagraphs(snapshot, { from: rangeOf(before).from + 1, to: rangeOf(before).to }), null);
  assert.equal(planDeleteParagraphs(snapshot, { from: rangeOf(before).from, to: rangeOf(after).to }), null);
});

test("delete a paragraph through the start of a heading while retaining its marker", () => {
  const source = "Before.\n\n**Remove** this.\n\n## Heading\n\nAfter.";
  const snapshot = parseDocument(source, "markdown");
  const [, paragraph, heading] = snapshot.blocks;
  const plan = planDeleteParagraphs(snapshot, { ...rangeOf(paragraph), next: rangeOf(heading).from });
  assert.equal(plan?.source, "Before.\n\n## Heading\n\nAfter.");
  assert.equal(plan.caret, plan.source.indexOf("Heading"));
});

test("keep the paragraph boundary when only its complete text is selected", () => {
  for (const newline of ["\n", "\r\n"]) {
    const separator = newline.repeat(2);
    const snapshot = parseDocument(`Alpha beta.${separator}Following paragraph.`, "markdown");
    const plan = planDeleteParagraphs(snapshot, rangeOf(snapshot.blocks[0]));
    assert.equal(plan?.source, `${separator}Following paragraph.`);
    assert.equal(plan.caret, 0);
  }
});
