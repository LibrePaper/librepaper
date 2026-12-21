import assert from "node:assert/strict";
import test from "node:test";
import { formatPlan, toolbarState, headingEnvelope } from "../../src/lib/compiler-visual/format.js";

for (const [format, heading, ordered] of [
  ["markdown", "## Text", "1. Text"],
  ["typst", "== Text", "+ Text"],
  ["latex", "\\subsection{Text}", "\\begin{enumerate}\n\\item Text\n\\end{enumerate}"],
]) {
  const plain = { source: "Text", caret: { anchor: 3, head: 1 } };
  const apply = (state, name) => formatPlan(state.source, format, state.caret, null, name);

  test(format + " heading and paragraph preserve backward selection", () => {
    const result = apply(plain, "h2");
    assert.equal(result.source, heading);
    assert.equal(heading.slice(result.caret.head, result.caret.anchor), "ex");
    const restored = apply(result, "paragraph");
    assert.equal(restored.source, plain.source);
    assert.deepEqual(restored.caret, plain.caret);
  });

  test(format + " bullet to numbered list and back to prose", () => {
    const result = apply(apply(plain, "bullet"), "ordered");
    assert.equal(result.source, ordered);
    const restored = apply(result, "ordered");
    assert.equal(restored.source, plain.source);
    assert.deepEqual(restored.caret, plain.caret);
  });
}

test("toolbar uses the native Typst heading level even when HTML caps it at h6", () => {
  const selection = { empty: true, $from: { marks: () => [], parent: { type: { name: "h6" }, content: { size: 4 } } } };
  assert.equal(toolbarState({ selection }, "typst", "====== Text", 9).level, 6);
});

test("pending headings only wrap input at a verified blank block", () => {
  for (const [format, insert] of [["typst", "== X"], ["markdown", "## X"], ["latex", "\\subsection{X}"]]) {
    assert.equal(headingEnvelope(format, "A\n\n", 3, "X", 2).insert, insert);
    assert.equal(headingEnvelope(format, "ABC", 3, "X", 2), null);
  }
  assert.deepEqual(headingEnvelope("html", "<p></p>", 3, "X", 2),
    { start: 0, end: 7, insert: "<h2>X</h2>", prefix: 4 });
});
