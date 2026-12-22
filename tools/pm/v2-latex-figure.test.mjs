import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { planHeading } from "../../web/src/lib/compiler-visual/source/headings.js";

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

const figureSource = (caption, eol = "\n", shortCaption = "") => String.raw`Before stays.

\begin{figure}[htbp]
  \centering
  \includegraphics[width=0.6\linewidth]{figure.png}
  \caption${shortCaption}{${caption}}
  \label{fig:beta}
\end{figure}

After stays.`.replaceAll("\n", eol);
const captionOf = snapshot => findFigures(snapshot)[0]?.children[0];
const fieldAt = (snapshot, at, length = 0) => snapshot.fields.find(field => field.from <= at && field.to >= at + length);
const editAt = (snapshot, at, length, text) => {
  const field = fieldAt(snapshot, at, length);
  return planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + length, text });
};
// Every source byte of the caption lies in a field, a protected object or a wrapper.
const uncoveredAt = block => {
  const spans = block.inline.flatMap(item => [item, ...(item.extents || [])]);
  for (let at = block.from; at < block.to; at++) if (!spans.some(span => span.from <= at && at < span.to)) return at;
  return -1;
};

for (const eol of ["\n", "\r\n"]) {
  test(`LaTeX figure captions with text marks, math and citations are editable ${JSON.stringify(eol)}`, () => {
    for (const caption of [
      String.raw`Effect of $\beta$ on \textbf{mean} loss, \emph{holding} the learning rate fixed.`,
      String.raw`Effect of \cite{smith2020} on \textbf{mean} loss.`,
      String.raw`\textbf{a \emph{b}} and \textsc{Ab}.`,
      String.raw`Costs \$5 and $a\$b$, 50\% of \{a\}.`,
      String.raw`A \label{fig:x} and \LaTeX{} rocks.`,
    ]) {
      const source = figureSource(caption, eol), snapshot = parseDocument(source, "latex");
      const figures = findFigures(snapshot);
      assert.equal(figures.length, 1, caption);
      assert.equal(figures[0].role, "figure");
      assert.equal(source.slice(captionOf(snapshot).from, captionOf(snapshot).to), caption);
      assert.equal(captionOf(snapshot).caption, true);
      assert.equal(uncoveredAt(captionOf(snapshot)), -1, caption);
      assert.equal(snapshot.source, source);
    }
  });
}

test("the fixture caption keeps math and citations protected and bold text editable", () => {
  const source = figureSource(String.raw`Effect of $\beta$ on \textbf{mean} loss, \cite{smith2020}.`);
  const block = captionOf(parseDocument(source, "latex"));
  assert.ok(block.inline.some(item => item.kind === "opaque" && source.slice(item.from, item.to) === "$\\beta$"));
  assert.ok(block.inline.some(item => item.kind === "opaque" && source.slice(item.from, item.to) === "\\cite{smith2020}"));
  assert.ok(block.inline.some(item => item.text === "mean" && item.marks.length === 1));
});

test("edits inside a formatted LaTeX figure caption change only the edited bytes", () => {
  const source = figureSource(String.raw`Effect of $\beta$ on \textbf{mean} loss.`);
  const snapshot = parseDocument(source, "latex"), at = source.indexOf("mean");
  const plan = editAt(snapshot, at, 4, "average");
  assert.deepEqual(plan.changes, [{ from: at, to: at + 4, expected: "mean", insert: "average" }]);
  assert.equal(plan.source, source.replace("\\textbf{mean}", "\\textbf{average}"));
  const plain = editAt(snapshot, source.indexOf(" loss.") + 1, 0, "$");
  assert.equal(plain.source.includes("\\textbf{mean} \\$loss."), true);
  assert.equal(editAt(snapshot, at + 4, 0, "%").source.includes("\\textbf{mean\\%}"), true);
  assert.equal(editAt(snapshot, source.indexOf(" loss.") + 1, 0, "{").source.includes("\\{loss."), true);
  assert.equal(editAt(snapshot, source.indexOf(" loss.") + 1, 0, "\\").source.includes("\\textbackslash{}loss."), true);
  assert.equal(editAt(snapshot, at, 4, "").source, source.replace("\\textbf{mean}", ""));
});

test("Enter in a formatted LaTeX figure caption is refused", () => {
  const source = figureSource(String.raw`Effect of \textbf{mean} loss.`), snapshot = parseDocument(source, "latex");
  const at = source.indexOf("mean"), field = fieldAt(snapshot, at, 4);
  assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 2 }), null);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 2, to: 2, text: "\n" }), null);
});

test("bolding a word in a formatted LaTeX figure caption wraps only that word", () => {
  const source = figureSource("Effect of rate.");
  const snapshot = parseDocument(source, "latex"), at = source.indexOf("rate");
  const field = fieldAt(snapshot, at, 4);
  const plan = planEdit(snapshot, { kind: "mark", id: field.id, from: at - field.from, to: at - field.from + 4, mark: "strong" });
  assert.equal(plan.source, source.replace("rate.", "\\textbf{rate}."));
});

test("figure captions outside the formatted grammar stay protected", () => {
  for (const caption of [
    "one\n\ntwo", String.raw`a \\ b`, String.raw`a \begin{center}b\end{center}`, String.raw`a \verb|x| b`,
    "a % b", "a # b", "a & b", "x^2", "x_1", "a}b", "a{b", "$x", "$$x$$", String.raw`$x \text{$} y$`,
    String.raw`\def\x{y}`, String.raw`\let\x\y`, "\\catcode\\@=11", String.raw`\bfseries text`, String.raw`\small text`,
    String.raw`\includegraphics{b.pdf}`, String.raw`\footnote{x}`, String.raw`\unknown{computed}`,
    String.raw`\textbf x`, String.raw`\emph{$x}`,
  ]) {
    assert.equal(findFigures(parseDocument(figureSource(caption), "latex")).length, 0, caption);
  }
});

test("a formatted short caption in brackets stays refused", () => {
  const source = figureSource("Plain.", "\n", String.raw`[Short \textbf{x}]`);
  assert.equal(findFigures(parseDocument(source, "latex")).length, 0);
});

test("a document that redefines a text command keeps its figure caption opaque", () => {
  for (const definition of [String.raw`\renewcommand{\textbf}[1]{#1}`, String.raw`\def\emph#1{#1}`]) {
    const source = `${definition}\n\n${figureSource(String.raw`Effect of \textbf{mean} and \emph{x}.`)}`;
    assert.equal(findFigures(parseDocument(source, "latex")).length, 0, definition);
  }
});

test("figure captions keep citations, references and tildes protected", () => {
  for (const caption of [
    String.raw`Fig.~\ref{x} shows \cite[p. 3]{key}.`,
    "Dashes -- and --- with \x60\x60quotes''.",
  ]) {
    const source = figureSource(caption), snapshot = parseDocument(source, "latex");
    assert.equal(findFigures(snapshot).length, 1, caption);
    assert.equal(uncoveredAt(captionOf(snapshot)), -1, caption);
  }
});

test("a link in a figure caption keeps its label editable", () => {
  const source = figureSource(String.raw`See \href{https://example.org}{the site}.`), snapshot = parseDocument(source, "latex");
  assert.equal(findFigures(snapshot).length, 1);
  assert.equal(snapshot.fields.some(field => field.text === "the site"), true);
});

test("a refused caption does not drop fields of the text after it", () => {
  const source = `Before words.\n\n${figureSource(String.raw`Costs $a \text{$} b$.`)}\n\nAfter stays.`;
  const snapshot = parseDocument(source, "latex");
  assert.equal(findFigures(snapshot).length, 0);
  assert.equal(snapshot.fields.some(field => field.text.includes("Before words")), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("After stays")), true);
});

test("a caption with an underscore outside math stays protected", () => {
  assert.equal(findFigures(parseDocument(figureSource(String.raw`x_1 and \_ escaped`), "latex")).length, 0);
  assert.equal(findFigures(parseDocument(figureSource(String.raw`\_ escaped`), "latex")).length, 1);
});

test("a spaced or tabbed label in a figure caption stays editable", () => {
  for (const caption of [String.raw`\label {fig:x}`, "Title \\label\t{fig:x}", String.raw`Tom \& Jerry \label {fig:x}`]) {
    const snapshot = parseDocument(figureSource(caption), "latex");
    assert.equal(findFigures(snapshot).length, 1, caption);
    assert.equal(uncoveredAt(captionOf(snapshot)), -1, caption);
  }
});

test("unescaped & and # keep a figure caption protected, alone, in formatting, in a link or beside a spaced label", () => {
  for (const caption of [
    "Tom & Jerry", "Tom # Jerry", String.raw`\textbf{a & b}`, String.raw`\textbf{a # b}`,
    String.raw`\href{https://example.org}{a & b}`, String.raw`\href{https://example.org}{a # b}`,
    String.raw`Tom & Jerry \label {fig:x}`, String.raw`Tom # Jerry \label {fig:x}`,
  ]) {
    assert.equal(findFigures(parseDocument(figureSource(caption), "latex")).length, 0, caption);
  }
});

test("escaped & and # stay accepted in a figure caption", () => {
  for (const caption of [String.raw`Tom \& Jerry`, String.raw`Tom \# Jerry`, String.raw`\textbf{a \& b}`, String.raw`Tom \& Jerry \label {fig:x}`]) {
    assert.equal(findFigures(parseDocument(figureSource(caption), "latex")).length, 1, caption);
  }
});

test("typing & and # in an accepted figure caption writes escaped characters and stays editable", () => {
  const source = figureSource(String.raw`Tom \& Jerry \label {fig:x}`), snapshot = parseDocument(source, "latex");
  const plan = editAt(snapshot, source.indexOf("Jerry") + 5, 0, "&");
  assert.equal(plan.source.includes(String.raw`Jerry\&`), true);
  const after = parseDocument(plan.source, "latex");
  assert.equal(findFigures(after).length, 1);
  const again = editAt(after, plan.source.indexOf("Jerry"), 0, "#");
  assert.equal(again.source.includes(String.raw`\#Jerry\&`), true);
  assert.equal(findFigures(parseDocument(again.source, "latex")).length, 1);
});

test("a spaced label next to formatting stays protected", () => {
  assert.equal(findFigures(parseDocument(figureSource(String.raw`\textbf{a} \label {x}`), "latex")).length, 0);
});
