import assert from "node:assert/strict";
import test from "node:test";
import { paragraphSplice } from "../../src/lib/compiler-visual/paragraph-splice.js";

function edit(file, source, rows, from, to, text) {
  const plan = paragraphSplice({ main: file, texts: { [file]: source } },
    rows.map(([from, to]) => ({ from, to })), from, to, text);
  if (!plan) return null;
  const next = source.slice(0, from) + plan.insert + source.slice(to);
  return next.slice(0, plan.caret) + "|" + next.slice(plan.caret);
}

for (const file of ["a.md", "a.tex", "a.typ"]) {
  test(file + " preserves paragraph edges and CRLF", () => {
    assert.equal(edit(file, "Early spring winds.\r\n", [[0, 19]], 6, 12, "autumn\n\nSoft"),
      "Early autumn\r\n\r\nSoft| winds.\r\n");
    assert.equal(edit(file, "Quiet sea.\n\nStrong wind.", [[0, 10], [12, 24]], 6, 19, ""), "Quiet |wind.");
    assert.equal(edit(file, "one\n\n%hi\n\ntwo", [[0, 3], [10, 13]], 2, 11, ""), null);
  });
}

test("HTML escapes pasted text and never deletes hidden elements", () => {
  assert.equal(edit("a.html", "<p>word</p>", [[3, 7]], 4, 6, "<a>\n\n&"),
    "<p>w&lt;a&gt;</p><p>&amp;|d</p>");
  assert.equal(edit("a.html", "<p>one</p><p>two</p>", [[3, 6], [13, 16]], 4, 14, ""), "<p>o|wo</p>");
  assert.equal(edit("a.html", "<p>one</p><hr><p>two</p>", [[3, 6], [17, 20]], 4, 18, ""), null);
});
