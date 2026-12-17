import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";

for (const formula of [String.raw`\begin{math}a_{ij}\end{math}`, String.raw`$\bigl(\begin{smallmatrix} 1 & 2 \\ 3 & 4 \end{smallmatrix}\bigr)$`]) {
  test(`Inline equation preserves prose and native delimiters: ${formula}`, () => {
    const source = `Before ${formula} after.\n`;
    const doc = parse(source, "latex");
    assert.equal(serialize(doc, "latex"), source);
    const paragraph = doc.content.find(node => node.type === "paragraph");
    assert.ok(paragraph);
    const math = paragraph.content.find(node => node.type === "math_inline");
    assert.equal(math.attrs.raw, formula);
    assert.ok(paragraph.content.some(node => node.text?.includes("Before")));
    assert.ok(paragraph.content.some(node => node.text?.includes("after.")));
    math.attrs.value = "z";
    const expected = formula.startsWith("$") ? "$z$" : String.raw`\begin{math}z\end{math}`;
    assert.equal(serialize(doc, "latex"), source.replace(formula, expected));
  });
}
