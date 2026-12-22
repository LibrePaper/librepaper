import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const objects = snapshot => {
  const found = [];
  const visit = nodes => { for (const node of nodes) { if (node.kind === "opaque") found.push(node); if (node.inline) visit(node.inline); if (node.children) visit(node.children); } };
  visit(snapshot.blocks); return found;
};
const document = body => `\\begin{document}\nBefore stays.\n\n${body}\n\nAfter stays.\n\\end{document}\n`;
for (const object of [String.raw`\only<2>{shown}`, String.raw`\Verb|value()|`,
  String.raw`\lstinline[language=R]|sum(x)|`, String.raw`\cref*{fig:kept}`, String.raw`\ref*{sec:kept}`,
  String.raw`\csname station-name\endcsname`, String.raw`\tikz \draw[->] (0,0) -- (1,0);`,
  String.raw`\begin{math}a_{ij}\end{math}`, String.raw`$p \ge \$7$`, String.raw`$\{a\}\cup\{b\}$`]) {
  test(`LaTeX exact inline source ownership: ${object}`, () => {
    const source = document(`The native ${object} stays here.`), snapshot = parseDocument(source, "latex");
    const at = source.indexOf(object);
    assert.equal(objects(snapshot).some(node => node.from === at && node.to === at + object.length), true);
    assert.equal(snapshot.fields.some(field => field.from < at + object.length && field.to > at), false);
    const after = snapshot.fields.find(field => field.text.includes("After stays."));
    const offset = after.text.indexOf("After") + 5;
    assert.equal(planEdit(snapshot, { kind: "replace", id: after.id, from: offset, to: offset, text: "X" })?.source, source.replace("After stays", "AfterX stays"));
    assert.equal(snapshot.fields.some(field => field.text.includes("stays here.")), true);
  });
}
test("LaTeX verb keeps its delimiters around editable code", () => {
  const object = String.raw`\verb|a_b()|`;
  const source = document(`The native ${object} stays here.`);
  const snapshot = parseDocument(source, "latex");
  const at = source.indexOf(object);
  const field = snapshot.fields.find(field => field.text === "a_b()");
  assert.ok(field);
  assert.equal(field.codec, "inline-code");
  assert.deepEqual(field.marks, ["code"]);
  assert.equal(source.slice(field.from, field.to), "a_b()");
  assert.deepEqual(field.extents.find(extent => extent.code === "verb"), {
    from: at, to: at + object.length, bodyFrom: field.from, bodyTo: field.to, code: "verb",
  });
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "x" })?.source, source.replace("a_b()", "x_b()"));
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "|" }), null);
});

for (const declaration of [String.raw`\newenvironment{finding}[1][Default]
  {\par\textbf{#1}\itshape}
  {\par}`, String.raw`\renewenvironment{abstract}
  {\section*{Summary}}
  {\par}`, String.raw`\NewDocumentEnvironment{warning}{O{Warning}}
  {\textbf{#1:}}
  {\par}`, String.raw`\newcommand\tag[1]{\emph{#1}}`]) {
  test("LaTeX multiline declarations keep executable bodies opaque and later prose editable", () => {
    const source = document(declaration + "\nOrdinary later prose."), snapshot = parseDocument(source, "latex"), at = source.indexOf(declaration);
    assert.equal(objects(snapshot).some(node => node.from === at && node.to === at + declaration.length), true);
    assert.equal(snapshot.fields.some(field => field.text.includes("#1") || field.text.includes("Summary")), false);
    assert.equal(snapshot.fields.some(field => field.text.includes("Ordinary later prose.")), true);
  });
}
test("literal declared arguments and optional stars remain one native object", () => {
  const body = String.raw`\newcommand\tag[1]{\emph{#1}}
\NewDocumentCommand{\choice}{s m}{\IfBooleanTF{#1}{#2}{#2}}
Text \tag n and \choice*{strong} stays.`;
  const source = document(body), snapshot = parseDocument(source, "latex");
  for (const value of [String.raw`\tag n`, String.raw`\choice*{strong}`]) assert.equal(objects(snapshot).some(node => source.slice(node.from, node.to) === value), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("and")), true);
});
test("commented declarations cannot claim an unbraced following argument", () => {
  const snapshot = parseDocument(document(String.raw`% \newcommand\tag[1]{#1}
Text \tag n stays.`), "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("n stays.")), true);
});
test("catcode groups are exact native objects while adjacent prose remains literal", () => {
  const code = "\\begingroup\n\\catcode`\\~=12\nUse ~ literally.\n\\endgroup", source = document(code), snapshot = parseDocument(source, "latex");
  assert.equal(objects(snapshot).some(node => source.slice(node.from, node.to) === code), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("literally")), false);
});
test("display math within an item does not leak its closing token", () => {
  const math = "\\[\nE = \\frac{1}{2} m v^2\n\\]", source = document(`\\begin{itemize}\n\\item Energy is ${math} and mass follows.\n\\end{itemize}`);
  const snapshot = parseDocument(source, "latex");
  assert.equal(objects(snapshot).some(node => source.slice(node.from, node.to) === math), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("and mass follows.")), true);
});
test("TeX dash and quotation ligatures are protected locally", () => {
  const source = document("``Climate'' rose---unlike rainfall---in years 10--20; `yield' remained."), snapshot = parseDocument(source, "latex");
  for (const token of ["``", "''", "---", "--"]) assert.equal(objects(snapshot).some(node => source.slice(node.from, node.to) === token), true);
  for (const text of ["Climate", "rainfall", "remained"]) assert.equal(snapshot.fields.some(field => field.text.includes(text)), true);
});
test("document end protects ignored text but does not manufacture a final newline object", () => {
  const source = document("Final prose."), clean = parseDocument(source, "latex");
  assert.equal(objects(clean).some(node => !source.slice(node.from, node.to).trim()), false);
  const extended = source + "Ignored trailing notes.\n", snapshot = parseDocument(extended, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("Ignored")), false);
  assert.equal(objects(snapshot).some(node => extended.slice(node.from, node.to).includes("Ignored trailing notes.")), true);
});
