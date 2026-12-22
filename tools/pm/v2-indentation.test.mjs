import assert from "node:assert/strict";
import test from "node:test";
import { columns, indentation } from "../../web/src/lib/compiler-visual/source/indentation.js";

test("native tabs advance to the next four-column stop", () => {
  assert.equal(columns("\t"), 4);
  assert.equal(columns(" \t "), 5);
  assert.equal(columns("    \t"), 8);
});
test("leading indentation is independent of whether block.from owns the marker or line prefix", () => {
  const source = "Before.\r\n \t- Body";
  const line = source.indexOf(" \t"), marker = source.indexOf("-"), body = source.indexOf("Body");
  for (const from of [line, marker]) assert.equal(indentation(source, { from, to: source.length, inline: [{ from: body }] }), 4);
});
