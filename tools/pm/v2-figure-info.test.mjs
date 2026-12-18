import assert from "node:assert/strict";
import test from "node:test";
import { latexFigureCaption } from "../../web/src/lib/prosemirror-v2/latex-figure.js";
import { typstTextBlockAt } from "../../web/src/lib/prosemirror-v2/typst.js";
import { latexEnvironment } from "../../web/src/lib/prosemirror-shared/advanced.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";

const commentMap = (source, format) => new Map(projectComments(source, format).spans.map(span => [span.from, span.to]));
const latex = source => latexFigureCaption(source, latexEnvironment(source, source.indexOf("\\begin{")), commentMap(source, "latex"));
const typst = source => typstTextBlockAt(source, source.indexOf("#figure("), source.length, commentMap(source, "typst"));
const figure = body => `\\begin{figure}[htbp]\n${body}\n\\end{figure}`;
const image = (path, width) => ({ path, width });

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
const TYPST_PIPELINE = `Before stays.

#figure(
  image("figure.png", width: 80%),
  caption: [A step in the molecular testing pipeline.],
) <fig-pipeline>

See @fig-pipeline for the pipeline.`;
const TYPST_GAP = `#figure(
  image("figure.png", width: 60%),
  caption: [A sample plot.],
  gap: 0.3em,
)`;

test("latex: option forms and widths", () => {
  assert.deepEqual(latex(LATEX_FLOAT).image, image("figure.png", "80%"));
  assert.deepEqual(latex(LATEX_STAR).image, image("figure.png", "90%"));
  assert.deepEqual(latex(figure("\\includegraphics{a.png}\n\\caption{C}")).image, image("a.png", ""));
  assert.deepEqual(latex(figure("\\includegraphics[width=5cm]{a.png}\n\\caption{C}")).image, image("a.png", "5cm"));
  assert.deepEqual(latex(figure("\\includegraphics[width=.5\\columnwidth]{a.png}\n\\caption{C}")).image, image("a.png", "50%"));
  assert.deepEqual(latex(figure("\\includegraphics[width=\\linewidth]{a.png}\n\\caption{C}")).image, image("a.png", "100%"));
  assert.deepEqual(latex(figure("\\includegraphics[keepaspectratio, width=3cm]{a.png}\n\\caption{C}")).image, image("a.png", "3cm"));
});

test("latex: scale and height keep the path with no width", () => {
  assert.deepEqual(latex(figure("\\includegraphics[scale=0.5]{figure.png}\n\\caption{C}")).image, image("figure.png", ""));
  assert.deepEqual(latex(LATEX_HEIGHT).image, image("figure.png", ""));
});

test("latex: caption and image in either order, caption still returned", () => {
  const result = latex(figure("\\caption{C}\n\\label{f}\n\\centering\n\\includegraphics[width=0.4\\linewidth]{a.png}"));
  assert.deepEqual(result.image, image("a.png", "40%"));
  assert.equal(typeof result.from, "number");
  assert.equal(typeof result.to, "number");
});

test("latex: commented lines are ignored", () => {
  const source = figure("  % \\includegraphics[width=0.3\\linewidth]{old.png}\n  \\includegraphics[width=0.5\\linewidth]{new.png}\n  \\caption{C}");
  assert.deepEqual(latex(source).image, image("new.png", "50%"));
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

test("typst: body image with any argument order and widths", () => {
  assert.deepEqual(typst(TYPST_PIPELINE).image, image("figure.png", "80%"));
  assert.deepEqual(typst(TYPST_GAP).image, image("figure.png", "60%"));
  assert.deepEqual(typst(`#figure(caption: [A], image("a.png", width: 3cm))`).image, image("a.png", "3cm"));
  assert.deepEqual(typst(`#figure(image("a.png", alt: "x", width: 30%), caption: [A])`).image, image("a.png", "30%"));
  assert.deepEqual(typst(`#figure(image("a.png", width: 12pt), caption: [A])`).image, image("a.png", "12pt"));
});

test("typst: auto, computed, absent widths keep the path", () => {
  assert.deepEqual(typst(`#figure(image("a.png", width: auto), caption: [A])`).image, image("a.png", ""));
  assert.deepEqual(typst(`#figure(image("a.png", width: 50% + 1cm), caption: [A])`).image, image("a.png", ""));
  assert.deepEqual(typst(`#figure(image("a.png", width: w), caption: [A])`).image, image("a.png", ""));
  assert.deepEqual(typst(`#figure(image("a.png"), caption: [A])`).image, image("a.png", ""));
});

test("typst: path with parentheses and trailing label", () => {
  assert.deepEqual(typst(`#figure(image("a(b).png", width: 40%), caption: [A]) <f>`).image, image("a(b).png", "40%"));
  assert.deepEqual(typst(`#figure(image("a.png", width: 40%), caption: [A]) <fig-a>`).image, image("a.png", "40%"));
});

test("typst: an image inside the caption does not count", () => {
  assert.deepEqual(typst(`#figure(image("a.png", width: 40%), caption: [Plot (see image("b.png"))])`).image, image("a.png", "40%"));
  assert.deepEqual(typst(`#figure(image("a.png", width: 40%), caption: "a) (b image(c")`).image, image("a.png", "40%"));
});

test("typst: a non-image body, computed path, or several positional arguments give no image", () => {
  const rect = typst(`#figure(rect(width: 3cm), caption: [A])`);
  assert.equal(rect.image, undefined);
  assert.ok(rect.parts.length > 0, "caption still works");
  assert.equal(typst(`#figure(image(name, width: 40%), caption: [A])`).image, undefined);
  const several = typst(`#figure(image("a.png"), image("b.png"), caption: [A])`);
  assert.equal(several.image, undefined);
  assert.ok(several.parts.length > 0, "caption still works");
  assert.equal(typst(`#figure(image("a\\\\b.png"), caption: [A])`).image, undefined);
  assert.equal(typst(`#figure(image("a.png", width: 80%) + 1, caption: [A])`).image, undefined);
});

test("typst: fixture figures", () => {
  assert.deepEqual(typst(TYPST_PIPELINE).image, image("figure.png", "80%"));
  assert.deepEqual(typst(`#figure(\n  image("figure.png", width: 40%),\n  caption: [Unnumbered logo.],\n  numbering: none,\n)`).image, image("figure.png", "40%"));
});
