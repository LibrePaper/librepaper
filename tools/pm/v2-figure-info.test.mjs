import assert from "node:assert/strict";
import test from "node:test";
import { latexFigureCaption } from "../../web/src/lib/compiler-visual/source/latex-figure.js";
import { typstTextBlockAt } from "../../web/src/lib/compiler-visual/source/typst.js";
import { latexEnvironment } from "../../web/src/lib/prosemirror-shared/advanced.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";

const commentMap = (source, format) => new Map(projectComments(source, format).spans.map(span => [span.from, span.to]));
const latex = source => latexFigureCaption(source, latexEnvironment(source, source.indexOf("\\begin{")), commentMap(source, "latex"));
const typst = source => typstTextBlockAt(source, source.indexOf("#figure("), source.length, commentMap(source, "typst"));
const figure = body => `\\begin{figure}[htbp]\n${body}\n\\end{figure}`;

// Real examples from tools/syntax-inventory/edits/fixtures.json, copied verbatim.
const LATEX_FLOAT = `Before stays.

\\begin{figure}[htbp]
  \\centering
  \\includegraphics[width=0.8\\linewidth]{figure.png}
  \\caption{Predicted turnout by district size, 2010 to 2020.}
  \\label{fig:turnout}
\\end{figure}

After stays.`;
const LATEX_STAR = `\\begin{figure*}[t]
  \\centering
  \\includegraphics[width=0.9\\textwidth]{figure.png}
  \\caption{Comparison across all four regions.}
  \\label{fig:regions}
\\end{figure*}`;
const LATEX_HEIGHT = figure("  \\centering\n  \\includegraphics[height=4cm]{figure.png}\n  \\caption{Image fixed at four centimetres tall.}");

test("latex: graphics options do not change the caption range", () => {
  const samples = [LATEX_FLOAT, LATEX_STAR, LATEX_HEIGHT,
    figure("\\caption{C}\n\\label{f}\n\\centering\n\\includegraphics[width=0.4\\linewidth]{a.png}"),
    figure("% \\includegraphics{old.png}\n\\includegraphics{new.png}\n\\caption{C}")];
  for (const option of ["", "[width=5cm]", "[width=.5\\columnwidth]", "[width=\\linewidth]",
    "[keepaspectratio, width=3cm]", "[scale=0.5]"]) {
    samples.push(figure(`\\includegraphics${option}{a.png}\n\\caption{C}`));
  }
  for (const source of samples) {
    const result = latex(source);
    assert.ok(result);
    assert.equal(source.slice(result.from, result.to), /\\caption\{([^}]+)\}/.exec(source)[1]);
  }
});

test("latex: refused figures stay refused", () => {
  assert.equal(latex(figure("\\includegraphics{a.png}\n\\includegraphics{b.png}\n\\caption{C}")), null);
  assert.equal(latex(figure("\\includegraphics{a.png}")), null, "no caption");
  assert.equal(latex(figure("\\includegraphics[angle=90]{a.png}\n\\caption{C}")), null);
  assert.equal(latex(figure("\\includegraphics{}\n\\caption{C}")), null);
  assert.equal(latex(figure("\\includegraphics{a\\b.png}\n\\caption{C}")), null);
  assert.equal(latex(figure("\\includegraphics{a.png}\n\\caption{See \\includegraphics{b.png}}")), null);
  assert.equal(latex("\\begin{table}\n\\includegraphics{a.png}\n\\caption{C}\n\\end{table}"), null);
});

test("Typst figure captions remain addressable without projecting image metadata", () => {
  for (const body of ['rect(width: 3cm)', 'image(name, width: 40%)', 'image("a.png"), image("b.png")']) {
    const source = `#figure(${body}, caption: [Caption])`;
    const { parts } = typst(source);
    assert.equal(source.slice(parts[0].from, parts[0].to), "Caption");
  }
});
