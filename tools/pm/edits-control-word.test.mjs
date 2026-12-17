import assert from "node:assert/strict";
import test from "node:test";
import { runFixtures } from "./edits-lib.mjs";

const cases = [
  ["latex.macro.edef", "The report covers data up to \\reportyear.\n"],
  ["latex.macro.makeatletter", "\\makeatletter\nReport from the \\@deptname.\n\\makeatother\n"],
];

for (const [id, source] of cases) {
  test(id + " punctuation edit terminates the preceding command", () => {
    const at = source.indexOf(".");
    assert.ok(at > 0);
    const results = runFixtures([{
      id,
      format: "latex",
      source,
      example: source,
      offset: 0,
      type: [{ text: ".", at }],
      hidden: [],
      objects: [],
      beside: false,
    }]);
    const edits = results.filter(result => result.kind === "type" || result.kind === "typing");
    assert.equal(edits.length, 2);
    assert.ok(edits.every(result => result.ok), edits.map(result => result.message).join("\n"));
  });
}
