import assert from "node:assert/strict";
import { test } from "node:test";
import { latexFragment, latexRenderable } from "../../src/lib/prosemirror-v2/latex-blocks.js";

const latex = (source, extra = {}) => ({ source, format: "latex", inline: false, presentation: null, ...extra });
const table = (caption = "T") => String.raw`\begin{table}
\caption{${caption}}
\begin{tabular}{ll}
a & b \\
\end{tabular}
\end{table}`;

test("renderable: allow-listed environments only", () => {
  assert.equal(latexRenderable(latex(table())), true);
  assert.equal(latexRenderable(latex(String.raw`\begin{tabular}{l}x\end{tabular}`)), true);
  assert.equal(latexRenderable(latex(String.raw`\begin{itemize}\item a\end{itemize}`)), true);
  assert.equal(latexRenderable(latex(String.raw`\begin{center}x\end{center}`)), false);
  assert.equal(latexRenderable(latex("plain prose")), false);
});

test("renderable: trailing text and two environments are rejected", () => {
  assert.equal(latexRenderable(latex(`${table()}\n\\begin{table}\\end{table}`)), false);
  assert.equal(latexRenderable(latex(`${table()}\nsome prose`)), false);
  assert.equal(latexRenderable(latex(String.raw`\begin{tabular}{l}x\end{tabular} % note`)), true);
});

test("renderable: tcolorbox and includegraphics are rejected", () => {
  assert.equal(latexRenderable(latex(String.raw`\begin{tcolorbox}\begin{tabular}{l}x\end{tabular}\end{tcolorbox}`)), false);
  assert.equal(latexRenderable(latex(String.raw`\begin{table}\begin{tcbraster}x\end{tcbraster}\end{table}`)), false);
  assert.equal(latexRenderable(latex(String.raw`\begin{table}\includegraphics{a.png}\end{table}`)), false);
});

test("renderable: a commented-out image or box does not reject", () => {
  assert.equal(latexRenderable(latex(String.raw`\begin{tabular}{l}x % \includegraphics{a.png}
\end{tabular}`)), true);
});

test("renderable: inline, presentation and other formats are rejected", () => {
  assert.equal(latexRenderable(latex(String.raw`\begin{tabular}{l}x\end{tabular}`, { inline: true })), false);
  assert.equal(latexRenderable(latex(String.raw`\begin{tabular}{l}x\end{tabular}`, { presentation: "figure" })), false);
  assert.equal(latexRenderable(latex(String.raw`\begin{tabular}{l}x\end{tabular}`, { format: "markdown" })), false);
  assert.equal(latexRenderable(null), false);
});

test("fragment keeps the preamble verbatim", () => {
  const preamble = "\\documentclass[11pt]{article}\n\\usepackage{booktabs}\n";
  const doc = `${preamble}\\begin{document}\nIntro.\n\n${table("Only")}\n\\end{document}\n`;
  const fragment = latexFragment(doc, table("Only"));
  assert.equal(fragment.preamble, preamble);
  assert.ok(fragment.source.startsWith(`${preamble}\\begin{document}\n`));
  assert.ok(fragment.source.includes(table("Only")));
  assert.ok(fragment.source.trimEnd().endsWith("\\end{document}"));
});

test("fragment copies body definitions before the block and drops those after", () => {
  const doc = String.raw`\documentclass{article}
\begin{document}
\newcommand{\R}{\mathbb{R}}
\setlength{\parindent}{0pt}
${table("Mid")}
\newcommand{\Late}{x}
\end{document}
`;
  const fragment = latexFragment(doc, table("Mid"));
  assert.ok(fragment.source.includes("\\newcommand{\\R}{\\mathbb{R}}"));
  assert.ok(fragment.source.includes("\\setlength{\\parindent}{0pt}"));
  assert.ok(!fragment.source.includes("\\Late"));
  const defs = fragment.source.indexOf("\\newcommand{\\R}");
  const block = fragment.source.indexOf("\\begin{table}");
  assert.ok(defs > 0 && defs < block);
});

test("fragment counts captioned tables before the block", () => {
  const doc = `\\documentclass{article}\n\\begin{document}\n${table("One")}\n${table("Two")}\n${table("Three")}\n\\end{document}\n`;
  const fragment = latexFragment(doc, table("Three"));
  assert.ok(fragment.source.includes("\\setcounter{table}{2}"));
  assert.ok(!fragment.source.includes("\\setcounter{figure}"));
});

test("fragment does not count a commented-out table", () => {
  const doc = `\\begin{document}\n${table("Real")}\n% \\begin{table}\\caption{Ghost}\\end{table}\n${table("Block")}\n\\end{document}\n`;
  const fragment = latexFragment(doc, table("Block"));
  assert.ok(fragment.source.includes("\\setcounter{table}{1}"));
  assert.ok(!fragment.source.includes("\\setcounter{table}{2}"));
});

test("fragment writes section and subsection counters with section reset", () => {
  const doc = String.raw`\begin{document}
\section{One}
\subsection{A}
\subsection{B}
\section{Two}
\subsection{C}
\section*{Unnumbered}
${table("X")}
\end{document}
`;
  const fragment = latexFragment(doc, table("X"));
  assert.ok(fragment.source.includes("\\setcounter{section}{2}"));
  assert.ok(fragment.source.includes("\\setcounter{subsection}{1}"));
});

test("no begin document: standard article preamble and the whole text as body", () => {
  const block = String.raw`\begin{tabular}{l}1\end{tabular}`;
  const fragment = latexFragment(String.raw`\newcommand{\X}{x}
${block}`, block);
  assert.equal(fragment.preamble, "\\documentclass{article}\n");
  assert.ok(fragment.source.startsWith("\\documentclass{article}\n\\begin{document}\n\\newcommand{\\X}{x}\n"));
  assert.ok(fragment.source.includes(block));
});

test("identical tables have distinct counters at their own offsets", () => {
  const block = table("Same");
  const doc = block + "\n\n" + block;
  const first = latexFragment(doc, block, { blockFrom: 0 });
  const second = latexFragment(doc, block, { blockFrom: doc.lastIndexOf(block) });
  assert.notEqual(first.key, second.key);
  assert.ok(second.source.includes("\\setcounter{table}{1}"));
});

test("block offset is used when given, and a missing block returns null", () => {
  const doc = `\\begin{document}\n${table("A")}\n${table("B")}\n\\end{document}\n`;
  const offset = doc.indexOf(table("B"));
  assert.ok(latexFragment(doc, table("B"), { blockFrom: offset }).source.includes("\\setcounter{table}{1}"));
  assert.equal(latexFragment(doc, table("Missing")), null);
  assert.equal(latexFragment("x".repeat(2_000_001), table()), null);
});

test("key is stable for the same content and changes with content", () => {
  const doc = `\\begin{document}\n${table("K")}\n\\end{document}\n`;
  const first = latexFragment(doc, table("K")).key;
  assert.equal(first, latexFragment(doc, table("K")).key);
  assert.match(first, /^[0-9a-f]+$/);
  const changed = `\\begin{document}\n${table("K2")}\n\\end{document}\n`;
  assert.notEqual(first, latexFragment(changed, table("K2")).key);
});

test("a block with a comment is drawn from its original source", () => {
  const block = String.raw`\begin{tikzpicture}
% note: the axis
\draw (0,0) -- (1,1);
\end{tikzpicture}`;
  const doc = `\\begin{document}\n${block}\n\\end{document}\n`;
  const blockFrom = doc.indexOf(block);
  const fragment = latexFragment(doc, block, { blockFrom });
  assert.notEqual(fragment, null);
  assert.ok(fragment.source.includes("% note: the axis"));
  assert.ok(fragment.source.includes(String.raw`\draw (0,0) -- (1,1);`));
});
