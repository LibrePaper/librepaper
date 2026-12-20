import assert from "node:assert/strict";
import { test } from "node:test";
import { createKatexMacros, katexMacros } from "../../src/lib/prosemirror-v2/katex-macros.js";

test("newcommand with and without arity", () => {
  assert.deepEqual(katexMacros([String.raw`\newcommand{\R}{\mathbb{R}}`]), { "\\R": "\\mathbb{R}" });
  assert.deepEqual(katexMacros([String.raw`\newcommand\norm[1]{\left\lVert #1 \right\rVert}`]),
    { "\\norm": "\\left\\lVert #1 \\right\\rVert" });
});

test("braces inside the body, including escaped ones, stay in the body", () => {
  assert.deepEqual(katexMacros([String.raw`\newcommand{\set}[1]{\left\{ #1 \right\}}`]),
    { "\\set": "\\left\\{ #1 \\right\\}" });
  assert.deepEqual(katexMacros([String.raw`\renewcommand*{\vec}[1]{\mathbf{#1}}`]), { "\\vec": "\\mathbf{#1}" });
});

test("commented-out definitions are ignored", () => {
  const macros = katexMacros([String.raw`% \newcommand{\X}{x}
\newcommand{\Y}{y} % \newcommand{\Z}{z}`]);
  assert.deepEqual(macros, { "\\Y": "y" });
});

test("optional-default definitions are skipped", () => {
  assert.deepEqual(katexMacros([String.raw`\newcommand{\d}[2][x]{#1 #2}`]), {});
});

test("DeclareMathOperator, plain and starred", () => {
  assert.deepEqual(katexMacros([String.raw`\DeclareMathOperator{\Tr}{Tr}`]), { "\\Tr": "\\operatorname{Tr}" });
  assert.deepEqual(katexMacros([String.raw`\DeclareMathOperator*{\argmax}{arg\,max}`]),
    { "\\argmax": "\\operatorname*{arg\\,max}" });
});

test("def with simple parameters", () => {
  assert.deepEqual(katexMacros([String.raw`\def\pair#1#2{\langle #1, #2 \rangle}`]),
    { "\\pair": "\\langle #1, #2 \\rangle" });
  assert.deepEqual(katexMacros([String.raw`\def\one{1}`]), { "\\one": "1" });
});

test("NewDocumentCommand with only mandatory arguments", () => {
  assert.deepEqual(katexMacros([String.raw`\NewDocumentCommand{\pp}{m m}{(#1, #2)}`]), { "\\pp": "(#1, #2)" });
  assert.deepEqual(katexMacros([String.raw`\NewDocumentCommand{\opt}{o m}{#2}`]), {});
});

test("later definitions win", () => {
  assert.deepEqual(katexMacros([String.raw`\newcommand{\R}{a}`, String.raw`\renewcommand{\R}{b}`]), { "\\R": "b" });
  assert.deepEqual(katexMacros([String.raw`\newcommand{\R}{a}`, String.raw`\providecommand{\R}{b}`]), { "\\R": "a" });
});

test("project includes contribute macros, the edited source last", () => {
  const project = {
    main: "paper/main.tex",
    texts: {
      "paper/main.tex": String.raw`\input{defs}
\usepackage{local}
\newcommand{\R}{\mathbb{R}}`,
      "paper/defs.tex": String.raw`\newcommand{\E}{\mathbb{E}}`,
      "paper/local.sty": String.raw`\newcommand{\Q}{\mathbb{Q}}`,
    },
  };
  const macros = createKatexMacros().resolve(project.texts["paper/main.tex"], "latex", () => project);
  assert.deepEqual(macros.macros, { "\\E": "\\mathbb{E}", "\\Q": "\\mathbb{Q}", "\\R": "\\mathbb{R}" });
  const edited = createKatexMacros().resolve(String.raw`\newcommand{\R}{\mathrm{R}}`, "latex", () => project);
  assert.equal(edited.macros["\\R"], "\\mathrm{R}");
});

const mainWithR = String.raw`\newcommand{\R}{\mathbb{R}}
\begin{document}
\input{chapters/one}
\end{document}`;

test("a chapter gets the entry file's macros when the entry is declared", () => {
  const project = {
    main: "paper/chapters/one.tex",
    entry: "paper/main.tex",
    texts: {
      "paper/main.tex": mainWithR,
      "paper/chapters/one.tex": String.raw`Let $x \in \R$.`,
    },
  };
  const macros = createKatexMacros().resolve(project.texts["paper/chapters/one.tex"], "latex", () => project);
  assert.deepEqual(macros.macros, { "\\R": "\\mathbb{R}" });
});

test("a chapter finds the entry file that \\input's it when no entry is declared", () => {
  const project = {
    main: "paper/chapters/one.tex",
    texts: {
      "paper/main.tex": String.raw`\newcommand{\R}{\mathbb{R}}
\begin{document}
\input{chapters/one}
\end{document}`,
      "paper/chapters/one.tex": String.raw`Let $x \in \R$.`,
    },
  };
  const macros = createKatexMacros().resolve(project.texts["paper/chapters/one.tex"], "latex", () => project);
  assert.deepEqual(macros.macros, { "\\R": "\\mathbb{R}" });
});

test("the chapter's own definition overrides the entry's", () => {
  const project = {
    main: "paper/chapters/one.tex",
    entry: "paper/main.tex",
    texts: {
      "paper/main.tex": mainWithR,
      "paper/chapters/one.tex": String.raw`\renewcommand{\R}{\mathrm{R}}`,
    },
  };
  const macros = createKatexMacros().resolve(project.texts["paper/chapters/one.tex"], "latex", () => project);
  assert.equal(macros.macros["\\R"], "\\mathrm{R}");
});

test("the entry's usepackage .sty is read", () => {
  const project = {
    main: "paper/chapters/one.tex",
    entry: "paper/main.tex",
    texts: {
      "paper/main.tex": String.raw`\usepackage{mymacros}
\begin{document}
\input{chapters/one}
\end{document}`,
      "paper/mymacros.sty": String.raw`\newcommand{\Q}{\mathbb{Q}}`,
      "paper/chapters/one.tex": String.raw`$\Q$`,
    },
  };
  const macros = createKatexMacros().resolve(project.texts["paper/chapters/one.tex"], "latex", () => project);
  assert.deepEqual(macros.macros, { "\\Q": "\\mathbb{Q}" });
});

test("a declared entry that does not include the edited file is ignored", () => {
  const project = {
    main: "paper-b/chapters/one.tex",
    entry: "paper-a/main.tex",
    texts: {
      "paper-a/main.tex": mainWithR,
      "paper-b/main.tex": String.raw`\newcommand{\S}{\mathbb{S}}
\begin{document}
\input{chapters/one}
\end{document}`,
      "paper-b/chapters/one.tex": String.raw`$\S \R$`,
    },
  };
  const macros = createKatexMacros().resolve(project.texts["paper-b/chapters/one.tex"], "latex", () => project);
  assert.deepEqual(macros.macros, { "\\S": "\\mathbb{S}" });
});

test("a main that includes a chapter that includes the edited section counts, declared or discovered", () => {
  const texts = {
    "paper/main.tex": String.raw`\newcommand{\R}{\mathbb{R}}
\begin{document}
\input{chapters/one}
\end{document}`,
    "paper/chapters/one.tex": String.raw`\input{two}`,
    "paper/chapters/two.tex": String.raw`Let $x \in \R$.`,
  };
  const projects = [
    { main: "paper/chapters/two.tex", entry: "paper/main.tex", texts },
    { main: "paper/chapters/two.tex", texts },
  ];
  for (const project of projects) {
    const macros = createKatexMacros().resolve(texts["paper/chapters/two.tex"], "latex", () => project);
    assert.deepEqual(macros.macros, { "\\R": "\\mathbb{R}" });
  }
});
