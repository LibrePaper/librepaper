import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { scanInlineCode } from "../../web/src/lib/prosemirror-shared/inline-scanner.js";

function inline(doc) { return doc.content.flatMap(block => block.content || []); }
function presentation(value, format) {
  const span = scanInlineCode(value, format).find(item => item.from === 0 && item.to === value.length);
  return [span?.visible ?? value, Boolean(span?.code)];
}

test("Typst escaped specials become visible source atoms and round-trip exactly", () => {
  const source = String.raw`Hash \# and dollar \$ and bracket \[, also \@name.`;
  const doc = parse(source, "typst");
  const atoms = inline(doc).filter(node => node.type === "raw_inline");
  assert.deepEqual(atoms.map(node => [node.attrs.value, ...presentation(node.attrs.value, "typst")]), [
    [String.raw`\#`, "#", false], [String.raw`\$`, "$", false], [String.raw`\[`, "[", false], [String.raw`\@`, "@", false],
  ]);
  assert.equal(serialize(doc, "typst"), source);
});

test("Typst raw spans display their content while retaining delimiters for source editing", () => {
  const source = "Text `#unknown(x)` and ``a ` tick``.";
  const doc = parse(source, "typst");
  const atoms = inline(doc).filter(node => node.type === "raw_inline");
  assert.deepEqual(atoms.map(node => [node.attrs.value, ...presentation(node.attrs.value, "typst")]), [
    ["`#unknown(x)`", "#unknown(x)", true], ["``a ` tick``", "a ` tick", true],
  ]);
  assert.equal(serialize(doc, "typst"), source);
});

test("escaped backticks and escaped LaTeX command slashes do not start code spans", () => {
  const typst = "Escaped \\`tick\\`, then `code`.";
  const typstAtoms = inline(parse(typst, "typst")).filter(node => node.type === "raw_inline" && presentation(node.attrs.value, "typst")[1]);
  assert.deepEqual(typstAtoms.map(node => presentation(node.attrs.value, "typst")[0]), ["code"]);

  const latex = String.raw`Text \\verb|not code|, then \verb|code|.`;
  const latexAtoms = inline(parse(latex, "latex")).filter(node => node.type === "raw_inline" && presentation(node.attrs.value, "latex")[1]);
  assert.deepEqual(latexAtoms.map(node => presentation(node.attrs.value, "latex")[0]), ["code"]);
});

test("LaTeX verbatim spans display literal payload and avoid longer command names", () => {
  const source = String.raw`Text \verb|\mystery{a_b}| and \verb*+a%$b+. \verbatim stays native.`;
  const doc = parse(source, "latex");
  const atoms = inline(doc).filter(node => node.type === "raw_inline" && presentation(node.attrs.value, "latex")[1]);
  assert.deepEqual(atoms.map(node => [node.attrs.value, ...presentation(node.attrs.value, "latex")]), [
    [String.raw`\verb|\mystery{a_b}|`, String.raw`\mystery{a_b}`, true],
    [String.raw`\verb*+a%$b+`, "a%$b", true],
  ]);
  assert.ok(inline(doc).some(node => node.type === "text" && node.text.includes(String.raw`\verbatim`)));
  assert.equal(serialize(doc, "latex"), source);
});

test("LaTeX lstinline options and delimiters form one visible code atom", () => {
  const source = String.raw`Call \lstinline[language=R]|mean(x)| to get the average.`;
  const doc = parse(source, "latex");
  const atoms = inline(doc).filter(node => node.type === "raw_inline" && presentation(node.attrs.value, "latex")[1]);
  assert.deepEqual(atoms.map(node => [node.attrs.value, ...presentation(node.attrs.value, "latex")]), [
    [String.raw`\lstinline[language=R]|mean(x)|`, "mean(x)", true],
  ]);
  assert.equal(serialize(doc, "latex"), source);
});

test("malformed lstinline without a closing delimiter stays ordinary source", () => {
  const source = String.raw`Call \lstinline[language=R]|mean(x) to get the average.`;
  assert.deepEqual(scanInlineCode(source, "latex").filter(span => span.value.includes(String.raw`\lstinline`)), []);
  const doc = parse(source, "latex");
  assert.equal(serialize(doc, "latex"), source);
  assert.ok(!inline(doc).some(node => node.type === "raw_inline" && node.attrs.value.includes(String.raw`\lstinline`)));
});

test("LaTeX strike and highlight wrappers render as editable native marks", () => {
  const source = String.raw`A \sout{removed} and \hl{marked}.`;
  const doc = parse(source, "latex");
  const text = inline(doc).filter(node => node.type === "text");
  assert.ok(text.some(node => node.text === "removed" && node.marks?.some(mark => mark.type === "strike")));
  assert.ok(text.some(node => node.text === "marked" && node.marks?.some(mark => mark.type === "highlight")));
  assert.equal(serialize(doc, "latex"), source);
});

test("Typst text kerning accepts only boolean values and preserves source args", () => {
  const source = "#text(kerning: true)[Letter spacing]";
  const doc = parse(source, "typst");
  const text = inline(doc).find(node => node.type === "text");
  assert.equal(text.text, "Letter spacing");
  assert.equal(text.marks[0].type, "text_style");
  assert.equal(text.marks[0].attrs.args, "kerning: true");
  assert.equal(serialize(doc, "typst"), source);
  const unsafe = parse('#text(kerning: "0.08em")[No style]', "typst");
  assert.equal(serialize(unsafe, "typst"), '#text(kerning: "0.08em")[No style]');
});
