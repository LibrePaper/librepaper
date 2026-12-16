import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { safeTextStyle } from "../../web/src/lib/prosemirror/styles.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("LaTeX text style commands are editable marks and round trip their native spelling", () => {
  const source = String.raw`\begin{document}
Small caps \textsc{NASA}, mono \texttt{code}, under \underline{words}, x\textsuperscript{2} and H\textsubscript{2}O, \textrm{roman}, \textsf{sans}.
\end{document}`;
  const doc = parse(source, "latex");
  const paragraph = doc.content[0];
  assert.equal(serialize(doc, "latex"), source);
  for (const type of ["smallcaps", "code", "underline", "superscript", "subscript", "roman", "sans"]) {
    assert.ok(paragraph.content.some(node => node.marks?.some(mark => mark.type === type)), type);
  }
  const mono = paragraph.content.find(node => node.text === "code");
  mono.text = "source";
  assert.equal(serialize(doc, "latex"), source.replace("code", "source"));
});

test("Typst text functions keep wrappers and support common safe text arguments", () => {
  const source = String.raw`Plain #underline[under], #strike[old], #smallcaps[NASA], #text(size: 14pt, fill: rgb("#1f4e79"), weight: "bold", style: "italic")[styled] and #text(1.5em)[large].`;
  const doc = parse(source, "typst");
  const paragraph = doc.content[0];
  assert.equal(serialize(doc, "typst"), source);
  for (const type of ["underline", "strike", "smallcaps", "text_style"]) {
    assert.ok(paragraph.content.some(node => node.marks?.some(mark => mark.type === type)), type);
  }
  const styled = paragraph.content.find(node => node.text === "styled");
  assert.deepEqual(safeTextStyle(styled.marks.find(mark => mark.type === "text_style").attrs.args), {
    fontSize: "14pt", color: "#1f4e79", fontWeight: "bold", fontStyle: "italic",
  });
  styled.text = "updated";
  assert.equal(serialize(doc, "typst"), source.replace("[styled]", "[updated]"));
});

test("text style rendering rejects unsafe CSS values", () => {
  assert.deepEqual(safeTextStyle('size: 14pt, fill: red, weight: "bold"'), { fontSize: "14pt", color: "red", fontWeight: "bold" });
  assert.deepEqual(safeTextStyle("fill: red; background:url(javascript:alert(1))"), {});
});

test("new marks are valid in the shared ProseMirror schema", () => {
  const doc = schema.nodeFromJSON(parse(String.raw`A \texttt{word} and #smallcaps[NASA].`, "latex"));
  doc.check();
});
