import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { safeTextLang, safeTextStyle } from "../../web/src/lib/prosemirror/styles.js";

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

test("common LaTeX resets, scoped declarations, colors, and enquote retain native wrappers", () => {
  const source = String.raw`\begin{document}
\textnormal{default}, {\bfseries bold}, {\sffamily sans}, {\ttfamily mono}, {\scshape caps}, {\color{blue} blue}, \enquote{quoted}, \enquote*{also quoted}.
\end{document}`;
  const doc = parse(source, "latex");
  const paragraph = doc.content[0];
  assert.equal(serialize(doc, "latex"), source);
  for (const type of ["normal", "strong", "sans", "code", "smallcaps", "text_color", "enquote"]) {
    assert.ok(paragraph.content.some(node => node.marks?.some(mark => mark.type === type)), type);
  }
  const quoted = paragraph.content.find(node => node.text === "quoted");
  quoted.text = "revised";
  assert.equal(serialize(doc, "latex"), source.replace("quoted}", "revised}"));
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

test("Typst positional text size and fill and safe language render as native span attributes", () => {
  const source = String.raw`#text(14pt, red, lang: "fr-CA")[Bonjour]`;
  const doc = parse(source, "typst");
  assert.equal(serialize(doc, "typst"), source);
  const mark = doc.content[0].content[0].marks.find(item => item.type === "text_style");
  assert.deepEqual(safeTextStyle(mark.attrs.args), { fontSize: "14pt", color: "red" });
  assert.equal(safeTextLang(mark.attrs.args), "fr-CA");
  const dom = schema.marks.text_style.spec.toDOM(mark);
  assert.equal(dom[1].lang, "fr-CA");
  assert.equal(dom[1].style, "font-size:14pt;color:red");
  assert.equal(safeTextLang('lang: "fr\"><script>"'), "");
});

test("new marks are valid in the shared ProseMirror schema", () => {
  const doc = schema.nodeFromJSON(parse(String.raw`A \texttt{word} and #smallcaps[NASA].`, "latex"));
  doc.check();
});
