import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { markdownCodeEnd } from "../../web/src/lib/compiler-visual/source/markdown-native.js";

for (const format of ["markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
  for (const [ticks, body] of [["`", "Example," + newline + "value!"], ["``", "a `literal`" + newline + "value"]]) {
    test(`${format}: ${ticks.length}-backtick wrapped code protects native bytes and releases following prose (${JSON.stringify(newline)})`, () => {
      const code = ticks + body + ticks;
      let source = `Before _filename_ prints ${code} to a terminal.${newline}${newline}Following prose.${newline}`;
      const codeAt = source.indexOf(code);
      assert.equal(markdownCodeEnd(source, codeAt, source.length, "prose"), codeAt + code.length);
      let snapshot = parseDocument(source, format);
      assert.equal(snapshot.fields.some(field => field.from < codeAt + code.length && field.to > codeAt), false);
      for (const [word, insertion] of [["terminal", "X"], ["Following", "Y"], ["terminal", "Z"]]) {
        const field = snapshot.fields.find(field => field.text.includes(word));
        assert.ok(field);
        const local = field.text.indexOf(word) + word.length;
        const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: local, to: local, text: insertion });
        source = source.slice(0, field.from + local) + insertion + source.slice(field.from + local);
        assert.equal(plan?.source, source);
        assert.equal(source.slice(codeAt, codeAt + code.length), code);
        snapshot = parseDocument(source, format);
        assert.equal(snapshot.fields.some(field => field.from < codeAt + code.length && field.to > codeAt), false);
      }
    });
  }
  test(`${format}: code cannot steal a closer across a blank paragraph (${JSON.stringify(newline)})`, () => {
    const source = `Before \`unclosed${newline}${newline}Following prose.${newline}`;
    const snapshot = parseDocument(source, format);
    assert.equal(markdownCodeEnd(source, source.indexOf("`"), source.length, "prose"), null);
    assert.equal(snapshot.fields.some(field => field.text.includes("Following prose.")), true);
  });
}
test("code uses an exact-length closing run, with literal backslashes inside", () => {
  const source = "``a```b\\`` after";
  assert.equal(markdownCodeEnd(source, 0, source.length, "prose"), source.indexOf(" after"));
});
