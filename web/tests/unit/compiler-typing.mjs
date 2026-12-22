import test from "node:test";
import assert from "node:assert/strict";
import { typedCall, typstCallRange } from "../../src/lib/compiler-visual/typst-edges.js";
import { compoundBefore } from "../../src/lib/prosemirror-shared/graphemes.js";
import { encode } from "../../src/lib/compiler-visual/encode.js";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";

await loadTypstSyntaxForTests();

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

test("Typst encoder preserves active calls without escaping the parenthesis after an escaped hash", () => {
  for (const [prefix, expected] of [["", "\\("], ["\\", "("], ["\\\\", "\\("]]) {
    const text = prefix + "#lorem";
    const local = { format: "typst", texts: { "main.typ": text } };
    assert.equal(encode(local, "main.typ", text.length, text.length, "(", { origin: "literal" }), expected);
  }
  let state = null, source = "Start ";
  for (const ch of "#lorem(3)") {
    const at = source.length;
    const insert = encode({ texts: { "main.typ": source } }, "main.typ", at, at, ch);
    state = typedCall(state, at, insert);
    source += insert;
  }
  assert.equal(state?.complete, true);
  assert.equal(state.body, "lorem(3)");
});
