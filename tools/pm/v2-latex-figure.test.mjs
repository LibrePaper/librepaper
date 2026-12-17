import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { planHeading } from "../../web/src/lib/prosemirror-v2/headings.js";

const findFigures = snapshot => {
  const found = [];
  const visit = block => { if (block.role === "figure") found.push(block); for (const child of block.children || []) visit(child); };
  snapshot.blocks.forEach(visit);
  return found;
};
const nativeFigure = String.raw`\begin{figure}[htbp!]
  % Keep the placement and options exactly.
  \centering
  \includegraphics[width=0.65\textwidth,keepaspectratio]{images/chart.pdf}
  \caption[Short caption]{A clear caption with 50\% coverage.}
  \label{fig:kept}
\end{figure}`;
for (const eol of ["\n", "\r\n"]) {
  for (const environment of ["figure", "figure*"]) {
    test(`LaTeX ${environment} caption edits retain native envelope ${eol.length}`, () => {
      let source = `Before stays.\n\n${nativeFigure.replaceAll("{figure}", `{${environment}}`)}\n\nAfter stays.`.replaceAll("\n", eol);
      for (const [word, replacement] of [["clear", "precise"], ["precise", "updated"]]) {
        const snapshot = parseDocument(source, "latex"), figures = findFigures(snapshot);
        assert.equal(figures.length, 1);
        assert.equal(figures[0].children.length, 1);
        assert.equal(figures[0].children[0].caption, true);
        const at = source.indexOf(word), field = snapshot.fields.find(field => field.from <= at && field.to >= at + word.length);
        assert.equal(Boolean(field), true);
        const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + word.length, text: replacement });
        assert.equal(Boolean(plan), true);
        assert.equal(JSON.stringify(plan.changes), JSON.stringify([{ from: at, to: at + word.length, expected: word, insert: replacement }]));
        assert.equal(plan.source, source.slice(0, at) + replacement + source.slice(at + word.length));
        assert.equal(planHeading(snapshot, { anchor: at, head: at + word.length }, 1), null, "caption cannot become a section");
        source = plan.source;
      }
      assert.equal(source.includes("\\caption[Short caption]{A updated caption with 50\\% coverage.}"), true);
      assert.equal(source.includes("\\label{fig:kept}"), true);
    });
  }
}

test("complex and ambiguous LaTeX figures retain the complete opaque source", () => {
  for (const body of [
    String.raw`\includegraphics{a.pdf}\includegraphics{b.pdf}\caption{Caption}`,
    String.raw`\includegraphics{a.pdf}\caption{One}\caption{Two}`,
    String.raw`\includegraphics{\computed}\caption{Caption}`,
    String.raw`\includegraphics[trim=1pt 2pt 3pt 4pt,clip]{a.pdf}\caption{Caption}`,
    String.raw`\includegraphics{a.pdf}\caption{A \unknown{computed} caption}`,
    String.raw`\begin{subfigure}{.5\textwidth}\includegraphics{a.pdf}\caption{Caption}\end{subfigure}`,
  ]) {
    const figure = `\\begin{figure}\n${body}\n\\end{figure}`;
    const source = `Before.\n\n${figure}\n\nAfter.`;
    const snapshot = parseDocument(source, "latex");
    assert.equal(findFigures(snapshot).length, 0);
    const opaque = snapshot.blocks.find(block => block.kind === "opaque" && source.slice(block.from, block.to) === figure);
    assert.equal(Boolean(opaque), true);
    assert.equal(snapshot.fields.some(field => field.from > opaque.from && field.to < opaque.to), false);
    assert.equal(snapshot.source, source);
  }
});
test("a user-defined caption macro keeps its figure opaque", () => {
  const source = String.raw`\renewcommand{\caption}[1]{Custom #1}` + "\n\n" + nativeFigure;
  assert.equal(findFigures(parseDocument(source, "latex")).length, 0);
});
test("heading conversion is refused anywhere inside native figure caption subtrees", () => {
  for (const [format, source, target] of [
    ["markdown", "![A clear caption](chart.svg){width=50%}", "clear"],
    ["quarto", "![A clear caption](chart.svg){width=50%}", "clear"],
    ["typst", '#figure(image("chart.svg"), caption: [#align(center)[A clear caption]])', "clear"],
    ["typst", '#figure(image("chart.svg"), caption: "A clear caption")', "clear"],
    ["latex", nativeFigure, "clear"],
  ]) {
    const snapshot = parseDocument(source, format), at = source.indexOf(target);
    assert.equal(findFigures(snapshot).length, 1);
    assert.equal(snapshot.fields.some(field => field.from <= at && field.to >= at + target.length), true);
    for (const level of [0, 1, 2]) assert.equal(planHeading(snapshot, { anchor: at, head: at + target.length }, level), null);
  }
});
