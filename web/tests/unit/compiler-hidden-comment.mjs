import assert from "node:assert/strict";
import test from "node:test";
import { hiddenComment } from "../../src/lib/compiler-visual/hidden-comment.js";

for (const [format, gap, comment] of [
  ["markdown", "<!-- secret -->"],
  ["html", "<!-- secret -->"],
  ["typst", "/* secret */"],
  ["latex", "% secret\n", "% secret"],
]) {
  test(format + " recovery identifies only the hidden comment between the selected runs", () => {
    const prefix = format === "html" ? "<p>Alpha" : "Alpha";
    const source = prefix + gap + "Beta";
    const from = prefix.length, to = from + gap.length;
    const span = hiddenComment(source, format, from, to);
    assert.equal(source.slice(span.from, span.to).trim(), comment ?? gap);
    assert.equal(hiddenComment(source, format, 0, from), null);
    assert.equal(hiddenComment(source, format, to, source.length), null);
  });
}

test("comment-like code and HTML attributes remain literal", () => {
  for (const [format, source] of [["markdown", "`<!-- text -->`"], ["html", '<p title="<!-- text -->">']])
    assert.equal(hiddenComment(source, format, 0, source.length), null);
});
