import assert from "node:assert/strict";
import test from "node:test";
import { parser } from "../../src/lib/latex-language/parser.js";
import { latexProblems } from "../../src/lib/source-checks/latex.js";

/** Range of the first `needle` at or after `from`. */
function at(text, needle, from = 0) {
  const start = text.indexOf(needle, from);
  assert.notEqual(start, -1, `missing ${needle}`);
  return [start, start + needle.length];
}

/** The problems the checks report for `text`. */
function problemsOf(text) {
  return latexProblems(parser.parse(text), text);
}

test("a correct paper has no problems", () => {
  const text = [
    "\\documentclass{article}",
    "\\usepackage{amsmath}",
    "\\newcommand{\\R}{\\mathbb{R}}",
    "\\begin{document}",
    "\\title{Test}",
    "\\maketitle",
    "\\begin{abstract}",
    "  Short.",
    "\\end{abstract}",
    "\\section{Intro}",
    "Some text with \\textbf{bold}, a cost of \\$5 and 50\\% off.% comment with }{ braces",
    "\\begin{itemize}",
    "  \\item One $x^2$ term.",
    "  \\item Two \\verb|$|.",
    "\\end{itemize}",
    "\\begin{figure}[ht]",
    "  \\centering",
    "  \\caption{A figure with {braces}.}",
    "  \\label{fig:one}",
    "\\end{figure}",
    "\\begin{tabular}{|l|r|}",
    "  \\hline",
    "  a & 1 \\\\",
    "  \\hline",
    "\\end{tabular}",
    "\\begin{align}",
    "  x &= 1 \\\\",
    "  y &= \\frac{a}{b}",
    "\\end{align}",
    "\\[",
    "  f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}",
    "\\]",
    "\\begin{verbatim}",
    "\\end{itemize} $ {",
    "\\end{verbatim}",
    "\\end{document}",
    "",
  ].join("\n");
  assert.deepEqual(problemsOf(text), []);
});

test("a missing \\end{itemize} inside the document is reported, naming itemize", () => {
  const text = "\\begin{document}\n\\begin{itemize}\n  \\item One\n\\end{document}\n";
  const [from, to] = at(text, "\\begin{itemize}");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-environment", name: "itemize", from, to }]);
});

test("a missing \\end{align} is reported, naming align", () => {
  const text = "\\begin{document}\n\\begin{align}\n  x &= 1 \\\\\n\\end{document}\n";
  const [from, to] = at(text, "\\begin{align}");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-environment", name: "align", from, to }]);
});

test("a \\textbf that is never closed, before a blank line, is reported at its brace", () => {
  const text = "\\begin{document}\n\\textbf{never closed\n\nMore text here.\n\\end{document}\n";
  const [from] = at(text, "{never");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-brace", from, to: from + 1 }]);
});

test("a missing } inside a \\caption is reported at the caption's brace", () => {
  const text = "\\begin{document}\n\\begin{figure}\n\\caption{A figure\n\\label{fig:a}\n\\end{figure}\n\\end{document}\n";
  const [from] = at(text, "{A figure");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-brace", from, to: from + 1 }]);
});

test("a $ that is never closed in a paragraph is reported at the dollar", () => {
  const text = "\\begin{document}\nLet $x + y be a sum.\n\nNext paragraph.\n\\end{document}\n";
  const [from] = at(text, "$x + y");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-math", from, to: from + 1 }]);
});

test("a \\[ that is never closed is reported at the opening delimiter", () => {
  const text = "\\begin{document}\n\\[\n  x + y\n\nNext paragraph.\n\\end{document}\n";
  const [from, to] = at(text, "\\[");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-math", from, to }]);
});

test("a $ inside an unknown environment is not checked", () => {
  const text = "\\begin{document}\n\\begin{example}\ndata$x + 1\n\\end{example}\n\\end{document}\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a $ inside a command argument is not checked", () => {
  const text = "\\begin{document}\n\\code{data$x}\n\\end{document}\n";
  assert.deepEqual(problemsOf(text), []);
});

test("\\newenvironment definitions with nested environments give nothing, in the preamble and the body", () => {
  const preamble = "\\newenvironment{x}{\\begin{y}}{\\end{y}}\n\\begin{document}\nHi.\n\\end{document}\n";
  assert.deepEqual(problemsOf(preamble), []);
  const body = "\\begin{document}\n\\newenvironment{x}{\\begin{y}}{\\end{y}}\n\\end{document}\n";
  assert.deepEqual(problemsOf(body), []);
});

test("a \\newcolumntype with $ in its argument gives nothing", () => {
  const text = "\\begin{document}\n\\newcolumntype{L}{>{$}l<{$}}\n\\end{document}\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a chapter file with no \\begin{document} is checked whole", () => {
  const text = "\\chapter{Intro}\n\\section{Start}\nSome \\textbf{bold} text.\n\\begin{itemize}\n  \\item One\n";
  const [from, to] = at(text, "\\begin{itemize}");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-environment", name: "itemize", from, to }]);
});

test("a package-like file gives nothing", () => {
  const text = "\\ProvidesPackage{mypkg}[2026/01/01]\n\\makeatletter\n\\begin{itemize}\n\\item x\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a missing \\end{document} is reported, naming document", () => {
  const text = "\\begin{document}\nHello.\n";
  const [from, to] = at(text, "\\begin{document}");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-environment", name: "document", from, to }]);
});

test("empty input has no problems", () => {
  assert.deepEqual(problemsOf(""), []);
});
