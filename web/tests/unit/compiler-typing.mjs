import test from "node:test";
import assert from "node:assert/strict";
import { typedCall, typstCallRange } from "../../src/lib/compiler-visual/typst-edges.js";
import { compoundBefore } from "../../src/lib/prosemirror-shared/graphemes.js";

test("promote only complete contiguous Typst calls including dotted and nested calls", () => {
  for (const body of ["lorem(10)", "calc.sqrt(81)", "str(calc.sqrt(81))"]) {
    let state = typedCall(null, 3, "\\#");
    for (const ch of body) {
      assert.equal(state.complete, false);
      state = typedCall(state, state.next, ch);
    }
    assert.equal(state.complete, true);
    const project = { texts: { "main.typ": "Hi #" + body } };
    assert.equal(typstCallRange({ file: "main.typ", from: 4, to: body.length + 4 }, project).from, 3);
  }
  const start = typedCall(null, 0, "\\#");
  assert.equal(typedCall(start, 1, "x"), null);
  assert.equal(typedCall(start, 2, " "), null);
});

test("only override native backspace for compound graphemes", () => {
  const length = text => compoundBefore({ nodeBefore: { text } });
  assert.equal(length("plain"), 0);
  assert.equal(length("café"), 0);
  assert.equal(length("cafe\u0301"), 2);
  assert.equal(length("👨‍👧"), 5);
});
