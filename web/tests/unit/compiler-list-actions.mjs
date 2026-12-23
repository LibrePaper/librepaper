import assert from "node:assert/strict";
import test from "node:test";
import { listDepth, emptyList, listFormat } from "../../src/lib/compiler-visual/source/list-actions.js";
import { parseDocument } from "../../src/lib/compiler-visual/source/parse.js";
import { htmlFormat } from "../../src/lib/compiler-visual/html-format.js";
import { compileSourceEdits } from "../../src/lib/source-edits.js";

const caret = head => ({ anchor: head, head });
for (const format of ["typst", "markdown", "quarto", "latex", "html"]) {
  test(format + " nests and lifts a leaf without touching the previous text", () => {
    const tex = format === "latex", html = format === "html";
    const initial = html ? "<ul><li>Alpha</li><li>Beta</li></ul>"
      : tex ? "\\begin{itemize}\n\\item Alpha\n\\item Beta\n\\end{itemize}" : "- Alpha\n- Beta";
    const nested = html ? "<ul><li>Alpha<ul><li>Beta</li></ul></li></ul>"
      : tex ? "\\begin{itemize}\n\\item Alpha\n\\begin{itemize}\n\\item Beta\n\\end{itemize}\n\\end{itemize}" : "- Alpha\n  - Beta";
    for (const [source, expected, lift] of [[initial, nested, false], [nested, initial, true]]) {
      const at = caret(source.indexOf("Beta"));
      const plan = html ? htmlFormat(source, at, lift ? "outdent" : "indent") : listDepth(source, format, at, lift);
      assert.equal(compileSourceEdits(source, plan.changes).source, expected);
      assert.deepEqual(plan.caret, caret(expected.indexOf("Beta")));
    }
  });
  test(format + " empty list creates a writable point before the following paragraph", () => {
    const html = format === "html";
    const source = html ? "<p>A</p><p></p><p>B</p>" : "A\n\n\n\nB";
    const plan = emptyList(source, format, html ? 11 : 3, "bullet");
    const at = plan.caret.head;
    assert.equal(plan.source.slice(0, at) + "X" + plan.source.slice(at),
      html ? "<p>A</p><ul><li>X</li></ul><p>B</p>" :
      format === "latex" ? "A\n\n\\begin{itemize}\n\\item X\n\\end{itemize}\n\nB" : "A\n\n- X\n\nB");
  });
}
test("HTML empty list takes the paragraph's line and indentation", () => {
  const plan = emptyList("<div>\n  <p></p>\n</div>", "html", 11, "bullet");
  assert.equal(plan.source, "<div>\n  <ul>\n    <li></li>\n  </ul>\n</div>");
  assert.equal(plan.caret.head, plan.source.indexOf("</li>"));
});
test("Quarto list type switch preserves selection", () => {
  const plan = listFormat(parseDocument("- Alpha", "quarto"), caret(4), "ordered");
  assert.equal(plan.source, "1. Alpha");
  assert.deepEqual(plan.caret, caret(5));
});

test("Tab does not indent the first list item", () => {
  const source = "1. Alpha\n2. Beta";
  assert.equal(listDepth(source, "markdown", caret(source.indexOf("Alpha")), false), null);
});

test("numbered items and their continuation lines move together", () => {
  const source = "1. Alpha\n2. Beta\n  continuation\n3. Gamma";
  const range = caret(source.indexOf("Beta"));
  const nested = listDepth(source, "markdown", range, false);
  assert.equal(compileSourceEdits(source, nested.changes).source,
    "1. Alpha\n   1. Beta\n     continuation\n3. Gamma");
  const lifted = listDepth(compileSourceEdits(source, nested.changes).source, "markdown",
    caret(source.indexOf("Beta") + 3), true);
  assert.equal(compileSourceEdits(compileSourceEdits(source, nested.changes).source, lifted.changes).source, source);
});

test("normalizes multi-digit nested markers and leaves blank-line headings alone", () => {
  const source = "9. Parent\n12. Child\n\n# Heading";
  const nested = listDepth(source, "markdown", caret(source.indexOf("Child")), false);
  const indented = compileSourceEdits(source, nested.changes).source;
  assert.equal(indented, "9. Parent\n   1. Child\n\n# Heading");
  const lifted = listDepth(indented, "markdown", caret(indented.indexOf("Child")), true);
  assert.equal(compileSourceEdits(indented, lifted.changes).source, "9. Parent\n10. Child\n\n# Heading");
});
