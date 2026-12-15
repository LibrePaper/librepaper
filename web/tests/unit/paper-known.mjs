import assert from "node:assert/strict";
import { mapKnown, recall } from "../../src/lib/paper/known.js";

// Each range moves with its own assoc: the start with -1, the end with 1.
{
  const known = [{ from: 2, to: 5, kind: "Paragraph", source: "a", html: "<p>a</p>" }];
  const moved = mapKnown(known, (pos, assoc) => pos * 10 + assoc);
  assert.deepEqual(moved, [{ from: 19, to: 51, kind: "Paragraph", source: "a", html: "<p>a</p>" }]);
  assert.equal(known[0].from, 2, "the input is not changed");
}

// The same source and kind recalls the entry, as current.
{
  const known = [{ from: 0, to: 10, kind: "Paragraph", source: "Some text.", html: "<p>Some text.</p>" }];
  const found = recall(known, { from: 0, to: 10, kind: "Paragraph" }, "Some text.");
  assert.equal(found.current, true);
  assert.equal(found.entry, known[0]);
}

// Among entries with the same source, the one whose start is nearest wins.
{
  const known = [
    { from: 0, to: 10, kind: "Paragraph", source: "Same", html: "<p>far</p>" },
    { from: 40, to: 50, kind: "Paragraph", source: "Same", html: "<p>near</p>" },
  ];
  const found = recall(known, { from: 35, to: 45, kind: "Paragraph" }, "Same");
  assert.equal(found.current, true);
  assert.equal(found.entry.html, "<p>near</p>");
}

// A kind mismatch never recalls, not even with the same source and range.
{
  const known = [{ from: 0, to: 10, kind: "Heading", source: "Same", html: "<h1>Same</h1>" }];
  assert.equal(recall(known, { from: 0, to: 10, kind: "Paragraph" }, "Same"), null);
}

// An edited block with no same-source entry recalls the overlapping entry, not current.
{
  const known = [{ from: 0, to: 10, kind: "Paragraph", source: "old text", html: "<p>old text</p>" }];
  const found = recall(known, { from: 0, to: 14, kind: "Paragraph" }, "new text here");
  assert.equal(found.current, false);
  assert.equal(found.entry.html, "<p>old text</p>");
}

// The overlap fallback picks the entry that overlaps the most.
{
  const known = [
    { from: 0, to: 10, kind: "Paragraph", source: "one", html: "<p>one</p>" },
    { from: 12, to: 30, kind: "Paragraph", source: "two", html: "<p>two</p>" },
  ];
  const found = recall(known, { from: 8, to: 25, kind: "Paragraph" }, "edited");
  assert.equal(found.current, false);
  assert.equal(found.entry.html, "<p>two</p>");
}

// A paragraph split in two: both halves recall the old entry, neither is current.
{
  const known = [{ from: 0, to: 20, kind: "Paragraph", source: "first half second half", html: "<p>whole</p>" }];
  const top = recall(known, { from: 0, to: 11, kind: "Paragraph" }, "first half");
  const bottom = recall(known, { from: 13, to: 20, kind: "Paragraph" }, "second half");
  assert.equal(top.current, false);
  assert.equal(top.entry, known[0]);
  assert.equal(bottom.current, false);
  assert.equal(bottom.entry, known[0]);
}

// A block with no entry at its place and no entry of its source recalls nothing.
{
  const known = [{ from: 0, to: 5, kind: "Paragraph", source: "a", html: "<p>a</p>" }];
  assert.equal(recall(known, { from: 10, to: 15, kind: "Paragraph" }, "b"), null);
  assert.equal(recall([], { from: 0, to: 5, kind: "Paragraph" }, "a"), null);
}

console.log("ok");

// An entry with a null source stands in for a block not compiled yet: it is never current.
{
  const known = [{ from: 0, to: 4, kind: "Paragraph", source: null, html: "<p></p>" }];
  const found = recall(known, { from: 0, to: 5, kind: "Paragraph" }, "Text.");
  assert.equal(found.current, false);
  assert.equal(found.entry, known[0]);
  assert.equal(recall(known, { from: 20, to: 25, kind: "Paragraph" }, "Text."), null);
}
