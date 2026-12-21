import test from "node:test";
import assert from "node:assert/strict";
import { objectPaste } from "../../src/lib/compiler-visual/object-clipboard.js";

test("pastes exact inline native syntax at the verified caret", () => {
  const text = "#rgb(255,  0, 0)";
  assert.deepEqual(objectPaste("a🌊b", 3, { text, block: false }, {}), {
    from: 3, to: 3, expected: "", insert: text,
  });
  assert.equal(objectPaste("ab", 1, { text: "#a(\nb)", block: false }, {}), null);
});

test("pastes block source only into a verified blank top-level paragraph", () => {
  const text = "$$\r\nx+y\r\n$$";
  const block = { text, block: true };
  assert.equal(objectPaste("abc", 1, block, { emptyParagraph: false }), null);
  assert.equal(objectPaste("abc", 1, block, { emptyParagraph: true }), null);
  assert.deepEqual(objectPaste("one\r\n\r\ntwo", 5, block, { emptyParagraph: true }), {
    from: 5, to: 5, expected: "", insert: text,
  });
  assert.deepEqual(objectPaste("<p></p>", 3, block, { html: true, emptyParagraph: true }), {
    from: 0, to: 7, expected: "<p></p>", insert: text,
  });
});
