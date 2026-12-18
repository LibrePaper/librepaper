import assert from "node:assert/strict";
import test from "node:test";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { figureWidth } from "../../web/src/lib/prosemirror-shared/figure-width.js";

test("figure width reads only simple supported source dimensions", () => {
  assert.equal(figureWidth({ format: "latex", graphicsOptions: "width=.78\\linewidth" }), "78%");
  assert.equal(figureWidth({ format: "latex", graphicsOptions: "height=3cm, width = 0.5 \\textwidth" }), "50%");
  assert.equal(figureWidth({ format: "latex", raw: String.raw`\\includegraphics[width=12cm]{x.png}` }), "12cm");
  assert.equal(figureWidth({ format: "latex", graphicsOptions: "width=1.2\\columnwidth" }), "");
  assert.equal(figureWidth({ format: "latex", graphicsOptions: "width=\\dimexpr\\textwidth-2cm" }), "");
  assert.equal(figureWidth({ format: "typst", raw: '#figure(image("x.png", width: 78%), caption: [x])' }), "78%");
  assert.equal(figureWidth({ format: "typst", raw: '#figure(image("x.png", width: 12 cm), caption: [x])' }), "12cm");
  assert.equal(figureWidth({ format: "typst", raw: '#figure(image("x.png", width: 120%), caption: [x])' }), "");
  assert.equal(figureWidth({ format: "typst", raw: '#figure(image("x.png", width: calc(100%)), caption: [x])' }), "");
});

const latex = String.raw`\documentclass{article}
\usepackage{amsmath,amsthm,graphicx}
\title{Treatment effects}
\begin{document}
\maketitle

\section{Identification}

We estimate the \textbf{average treatment effect} using \cite{smith2020}.
\begin{assumption}[Independence]
Suppose outcomes are independent across units.
\begin{enumerate}
\item Covariates are measured before treatment.
\item Every unit has a positive probability.
\end{enumerate}
\end{assumption}

\begin{equation}
\tau = E[Y(1) - Y(0)]
\label{eq:ate}
\end{equation}

\begin{figure}[ht]
\centering
\includegraphics[width=.78\linewidth]{effects.svg}
\caption{Estimated treatment effects.}
\label{fig:effects}
\end{figure}
\end{document}`;

const typst = String.raw`#set document(title: "Treatment effects", author: "Alex Morgan")
#set heading(numbering: "1.")
#let assumption(title, body) = block[= Assumption: #title #body]

= Identification

We estimate the *average treatment effect* using @smith2020.

#assumption[Independence][
  Suppose outcomes are independent across units.
  + Covariates are measured before treatment.
  + Every unit has a positive probability.
]

#figure(image("effects.svg"), caption: [Estimated treatment effects.]) <fig-effects>

#figure(
  table(columns: 1, [$tau = E[Y(1) - Y(0)]$]),
  caption: [The estimand used in the analysis.],
) <eq-ate>
`;

test("schema specs include required PM attrs and DOM rules", () => {
  for (const name of ["doc", "paragraph", "heading", "container", "ordered_list", "list_item", "bullet_list", "figure", "math_inline", "math_display", "citation", "raw_inline", "raw_block", "text"]) assert.ok(nodeSpecs[name], name);
  assert.equal(nodeSpecs.figure.attrs.src.default, "");
  assert.equal(nodeSpecs.container.attrs.title.default, "");
  assert.ok(markSpecs.strong && markSpecs.em);
});

test("LaTeX sample source round trips exactly and maps structures", () => {
  const doc = parse(latex, "latex");
  assert.equal(serialize(doc, "latex"), latex);
  assert.ok(doc.content.some(n => n.type === "heading"));
  const assumption = doc.content.find(n => n.type === "container");
  assert.equal(assumption.attrs.title, "Independence");
  assert.ok(assumption.content.some(n => n.type === "ordered_list"));
  assert.ok(doc.content.some(n => n.type === "math_display" && n.attrs.label === "eq:ate"));
  assert.ok(doc.content.some(n => n.type === "figure" && n.attrs.src === "effects.svg"));
});

test("Typst sample round trips and recognizes nested structures", () => {
  const doc = parse(typst, "typst");
  assert.equal(serialize(doc, "typst"), typst);
  assert.ok(doc.attrs.prefix.includes("#let assumption"));
  assert.ok(doc.content.some(n => n.type === "heading"));
  const assumption = doc.content.find(n => n.type === "container");
  assert.equal(assumption.attrs.title, "Independence");
  assert.equal(assumption.content.find(n => n.type === "ordered_list")?.content.length, 2);
  assert.ok(doc.content.some(n => n.type === "figure" && n.attrs.src === "effects.svg"));
  const displayed = doc.content.find(n => n.type === "container" && n.attrs.environment === "figure");
  assert.equal(displayed.attrs.label, "eq-ate");
  const table = displayed.content[0];
  assert.equal(table.type, "table");
  assert.equal(table.content[0].content[0].content[0].content[0].type, "math_inline");
  assert.equal(displayed.content[1].content[0].text, "The estimand used in the analysis.");
});

test("editing one heading keeps untouched source blocks verbatim", () => {
  const doc = parse(latex, "latex");
  const index = doc.content.findIndex(n => n.type === "heading");
  doc.content[index].content = [{ type: "text", text: "Design" }];
  const output = serialize(doc, "latex");
  assert.match(output, /\\section\{Design\}/);
  assert.match(output, /\\begin\{assumption\}\[Independence\]/);
  assert.match(output, /\\includegraphics\[width=\.78\\linewidth\]\{effects\.svg\}/);
});

test("editing a figure caption retains its LaTeX options and label", () => {
  const doc = parse(latex, "latex");
  const figure = doc.content.find(n => n.type === "figure");
  figure.content[0].content = [{ type: "text", text: "Updated caption." }];
  const output = serialize(doc, "latex");
  assert.match(output, /\\begin\{figure\}\[ht\]/);
  assert.match(output, /\\includegraphics\[width=\.78\\linewidth\]\{effects\.svg\}/);
  assert.match(output, /\\caption\{Updated caption\.\}/);
  assert.match(output, /\\label\{fig:effects\}/);
});

test("unknown inline LaTeX macros stay atomic beside editable prose and known syntax", () => {
  const source = String.raw`\begin{document}
Before \mystery[opt]{outer {nested} and \{escaped\}} after \textbf{bold}, \citep[see][p.~4]{key}. % \ignored{comment}
\end{document}`;
  const doc = parse(source, "latex");
  const paragraph = doc.content.find(node => node.type === "paragraph");
  assert.ok(paragraph.content.some(node => node.type === "raw_inline" && node.attrs.value === String.raw`\mystery[opt]{outer {nested} and \{escaped\}}`));
  assert.ok(paragraph.content.some(node => node.type === "text" && node.marks?.some(mark => mark.type === "strong")));
  assert.ok(paragraph.content.some(node => node.type === "citation" && node.attrs.raw.startsWith("\\citep")));
  assert.equal(serialize(doc, "latex"), source);

  const text = paragraph.content.find(node => node.type === "text" && node.text.includes("Before"));
  text.text = text.text.replace("Before", "Earlier");
  assert.equal(serialize(doc, "latex"), source.replace("Before", "Earlier"));
});

test("unknown inline Typst functions preserve nested arguments, apostrophes, and comments", () => {
  const source = String.raw`Before #mystery(outer([nested]), "it's fine") after #strong[bold]. // #ignored(x)`;
  const doc = parse(source, "typst");
  const paragraph = doc.content.find(node => node.type === "paragraph");
  assert.ok(paragraph.content.some(node => node.type === "raw_inline" && node.attrs.value === String.raw`#mystery(outer([nested]), "it's fine")`));
  assert.ok(paragraph.content.some(node => node.type === "text" && node.marks?.some(mark => mark.type === "strong")));
  assert.equal(serialize(doc, "typst"), source);
});

test("standalone and multiline unknown constructs remain protected blocks", () => {
  const standalone = parse(String.raw`\unknown{only source}`, "latex");
  assert.equal(standalone.content[0].type, "raw_block");
  const multiline = parse(String.raw`Text before \unknown{first
second} after`, "latex");
  assert.equal(multiline.content[0].type, "raw_block");
});

test("nested figure caption arguments remain intact when edited", () => {
  const source = String.raw`\begin{figure}
\includegraphics{plot.pdf}
\caption{A {nested} value with \textbf{emphasis}.}
\end{figure}`;
  const doc = parse(source, "latex");
  const figure = doc.content.find(node => node.type === "figure");
  const caption = figure.content[0].content.find(node => node.type === "text" && node.text.includes("value"));
  caption.text = caption.text.replace("value", "result");
  assert.equal(serialize(doc, "latex"), source.replace("value", "result"));
});

import { Schema } from "prosemirror-model";
import { samples } from "./samples.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
test("LaTeX title and abstract preserve the original maketitle command", () => {
  const source = String.raw`\documentclass{article}
\title{Editable title}
\begin{document}
\maketitle

\begin{abstract}
Abstract prose stays editable.
\end{abstract}
\end{document}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(doc.firstChild.type.name, "metadata_title");
  const titleCall = doc.content.content.find(node => node.type.name === "raw_block" && node.attrs.value.trim() === "\\maketitle");
  assert.ok(titleCall, "the exact maketitle command remains in the document model");
  const abstract = doc.content.content.find(node => node.type.name === "container" && node.attrs.environment === "abstract");
  assert.ok(abstract);
  assert.equal(abstract.textContent, "Abstract prose stays editable.");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});
for (const [format, {source}] of Object.entries(samples)) {
  test(format + " editor transactions retain neighboring native text", () => {
    const doc = schema.nodeFromJSON(parse(source, format));
    doc.check();
    assert.equal(serialize(doc.toJSON(), format), source);
    for (const [type, oldText, replacement] of [
      ["heading", "Identification", "Design"],
      ["figure", "Estimated average", "Observed average"],
      ["math_display", "Y(0)", "Y(2)"],
      ["container", "receiving either", "getting either"],
    ]) {
      const json = structuredClone(doc.toJSON());
      const target = json.content.find(n => n.type === type && n.attrs.raw.includes(oldText));
      function change(n) {
        if (n.text) n.text = n.text.replace(oldText, replacement);
        if (n.attrs?.value) n.attrs.value = n.attrs.value.replace(oldText, replacement);
        n.content?.forEach(change);
      }
      change(target);
      const pos = source.indexOf(oldText, source.indexOf(target.attrs.raw));
      const expected = source.slice(0, pos) + replacement + source.slice(pos + oldText.length);
      assert.equal(serialize(json, format), expected);
    }
  });
}
