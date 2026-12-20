import assert from "node:assert/strict";
import { extractOutline } from "../../src/lib/outline.js";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";

await loadTypstSyntaxForTests();

const headings = (source, format) => extractOutline(source, format).map(({ title, level, from, line }) => ({ title, level, from, line }));

{
  const source = "---\ntitle: Draft\n---\r\n# First 😀 ##\r\ntext\r\nSetext\r\n------\r\n<!-- # hidden -->\r\n```md\r\n# fenced\r\n```\r\n    # indented\r\n## Second\r\n";
  assert.deepEqual(headings(source, "markdown"), [
    { title: "First 😀", level: 1, from: source.indexOf("# First"), line: 4 },
    { title: "Setext", level: 2, from: source.indexOf("Setext"), line: 6 },
    { title: "Second", level: 2, from: source.indexOf("## Second"), line: 13 },
  ]);
  assert.deepEqual(extractOutline("# x", "quarto"), [{ title: "x", level: 1, from: 0, line: 1 }]);
  assert.deepEqual(extractOutline("# x", "unknown"), []);
}

{
  const source = "text\r\n= Top\r\n#let raw = ```\r\n= ignored\r\n```\r\n/*\r\n= hidden\r\n*/\r\n#heading(level: 2)[Generated]\r\n= Bottom\r\n";
  assert.deepEqual(headings(source, "typst"), [
    { title: "Top", level: 1, from: 6, line: 2 },
    { title: "Generated", level: 2, from: source.indexOf("#heading"), line: 9 },
    { title: "Bottom", level: 1, from: source.indexOf("= Bottom"), line: 10 },
  ]);
  assert.deepEqual(headings("// ```\n= Visible\n`#heading[Fake]`\n#let x = \"#heading[Also fake]\"", "typst"), [
    { title: "Visible", level: 1, from: 7, line: 2 },
  ]);
}

{
  const source = '<!-- <h1>hidden</h1> -->\n<script>\n<h2>hidden</h2>\n</script>\n<pre>\n<h2>also hidden</h2>\n</pre>\n<h1 class="a>still attr">Hello <em>world</em> &amp; all</h1>\n<h3>Next</h3>';
  assert.deepEqual(headings(source, "html"), [
    { title: "Hello world & all", level: 1, from: source.lastIndexOf("<h1"), line: 8 },
    { title: "Next", level: 3, from: source.lastIndexOf("<h3"), line: 9 },
  ]);
  assert.deepEqual(headings('<h1>Bad &#99999999;</h1>', "html"), [{ title: "Bad &#99999999;", level: 1, from: 0, line: 1 }]);
}

{
  const source = String.raw`% \section{hidden}
\part{Part}
\chapter*{Chapter}
\section[Short title]{Long
  title}
\begin{verbatim}
\subsection{hidden}
\end{verbatim}
\subsection*{Methods}
\paragraph{Fine detail}`;
  assert.deepEqual(headings(source, "latex"), [
    { title: "Part", level: 1, from: source.indexOf("\\part"), line: 2 },
    { title: "Chapter", level: 2, from: source.indexOf("\\chapter"), line: 3 },
    { title: "Long title", level: 3, from: source.indexOf("\\section["), line: 4 },
    { title: "Methods", level: 4, from: source.indexOf("\\subsection*"), line: 9 },
    { title: "Fine detail", level: 6, from: source.indexOf("\\paragraph"), line: 10 },
  ]);
}

{
  const source = String.raw`\subsubsection{Detail}
\paragraph{Paragraph}
\subparagraph*{Small detail}
\addsec{Class-specific heading}
\addchap{Class-specific chapter}`;
  assert.deepEqual(extractOutline(source, "latex").map(({ title, level }) => [title, level]), [
    ["Detail", 5], ["Paragraph", 6], ["Small detail", 7],
  ]);
}

const unicode = "😀\r\n# Heading";
assert.equal(extractOutline(unicode, "markdown")[0].from, unicode.indexOf("#"));
assert.equal(extractOutline(unicode, "markdown")[0].line, 2);
const reviewCases = [
 ['html', '<h1>A<em title="x > y">B</em>C<br>D</h1>', ['ABC D']],
 ['html', '<h1 title="x > y">Good</h1>', ['Good']],
 ['html', '<div title="<h1>Fake</h1>"></div><h2>Real</h2>', ['Real']],
 ['html', '<textarea><h1>Fake</h1></textarea><h1>Real</h1>', ['Real']],
 ['markdown', '<!--\n```\n-->\n# Real', ['Real']],
 ['markdown', '```\n# Fake\n```suffix\n# Still fake\n```\n# Real', ['Real']],
 ['markdown', 'Title\n---\n---', ['Title']],
 ['markdown', '<script>\n# Fake\n</script>\n\n# Real', ['Real']],
 ['typst', '`#heading[Fake]`\n= Real', ['Real']],
 ['typst', '#let x = "#heading[Fake]"\n= Real', ['Real']],
 ['typst', '/* ``` */\n= Real', ['Real']],
 ['typst', '#heading(level: 2, numbering: none)[Real]', ['Real']],
 ['typst', '````\n= Fake\n```\n= Still\n````\n= Real', ['Real']],
 ['latex', String.raw`\section% hi
{Real}`, ['Real']],
 ['latex', String.raw`\begin{verbatim*}
\section{Fake}
\end{verbatim*}
\section{Real}`, ['Real']],
];
for (const [format, source, expected] of reviewCases) {
  const actual = extractOutline(source, format).map(heading => heading.title);
  assert.deepEqual(actual, expected, format + ': ' + source);
}
assert.doesNotThrow(() => extractOutline('<h1>&#9999999999; heading</h1>', 'html'));

console.log("outline: markdown/quarto, typst, html, and latex extraction passed");

// A comment nested in a group of a LaTeX title is dropped, as at the top level.
{
  const titles = extractOutline("\\section{A {b % note\nc} d}\n", "latex").map((h) => h.title);
  assert.deepEqual(titles, ["A {b c} d"]);
}

// A heading after an unclosed formula is still listed.
{
  const titles = extractOutline("See $$ here.\n\n\\section{Next}\n$x\n\\section{B}\n", "latex").map((h) => h.title);
  assert.deepEqual(titles, ["Next", "B"]);
}

// Only the document body counts; macro definitions are skipped; titles lose LaTeX markup.
{
  const source = [
    "\\documentclass{article}",
    "\\newcommand{\\module}[2]{\\subsection*{Module #1: #2}}",
    "\\section{Preamble heading}",
    "\\begin{document}",
    "\\section{Lab (15\\%)}",
    "\\section{``Mean Girls'' in IR --- \\emph{draft}}",
    "\\renewcommand{\\foo}{\\section{Hidden}}",
    "\\end{document}",
  ].join("\n");
  const titles = extractOutline(source, "latex").map((h) => h.title);
  assert.deepEqual(titles, ["Lab (15%)", "\u201cMean Girls\u201d in IR \u2014 draft"]);
}

// Without \begin{document} (a chapter file), definitions are still skipped.
{
  const titles = extractOutline("\\section{Intro}\n\\newcommand{\\x}{\\section{Nope}}\n\\subsection{More}", "latex").map((h) => h.title);
  assert.deepEqual(titles, ["Intro", "More"]);
}
