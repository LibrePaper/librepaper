import assert from "node:assert/strict";
import test from "node:test";
import { planMarkRange } from "../../web/src/lib/compiler-visual/source/mark-range.js";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";

for (const [command, mark] of [["super", "superscript"], ["sub", "subscript"], ["strong", "strong"], ["emph", "em"]]) {
  test(`Typst #${command} preserves prose ownership on a whole line`, () => {
    const marked = parseDocument(`#${command}[one]`, "typst");
    const [field] = marked.fields;
    assert.equal(marked.blocks[0].kind, "prose");
    assert.deepEqual(field.marks, [mark]);
    assert.equal(planMarkRange(marked, [{ id: field.id, from: 0, to: 3 }], mark)?.source, "one");
  });
}

test("Typst whole-line script application survives a native round trip", () => {
  const source = "one\n\nOther prose.";
  const snapshot = parseDocument(source, "typst");
  const selection = [{ id: snapshot.fields[0].id, from: 0, to: 3 }];
  const marked = planMarkRange(snapshot, selection, "superscript");
  assert.equal(marked?.source, "#super[one]\n\nOther prose.");
  const fresh = parseDocument(marked.source, "typst");
  assert.equal(planMarkRange(fresh, selection, "superscript")?.source, source);
});

test("Typst empty and structural style calls retain their container", () => {
  for (const source of ["#strong[]", "#strong[one\n\ntwo]", "#strong[= Heading]", "#sub[#block[content]]"]) {
    assert.equal(parseDocument(source, "typst").blocks[0].kind, "container", source);
  }
});
