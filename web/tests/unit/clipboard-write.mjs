import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardSource } from "../../src/lib/clipboard-write.js";

const block = (kind, text, extra) => ({ kind, runs: [{ text }], ...extra });
const whole = { whole: true };

test("renders nested marks and safe links in each native format", () => {
  const blocks = [block("p", "", {
    runs: [
      { text: "one", marks: ["strong"], href: "https://example.com" },
      { text: " two", marks: ["strong", "em"], href: "https://example.com" },
    ],
  })];
  assert.equal(clipboardSource("markdown", blocks), "[**one _two_**](<https://example.com>)");
  assert.equal(clipboardSource("quarto", blocks), "[**one _two_**](<https://example.com>)");
  assert.equal(clipboardSource("typst", blocks), '#link("https://example.com")[#strong[one#emph[ two]]]');
  assert.equal(clipboardSource("latex", blocks), String.raw`\href{https://example.com}{\textbf{one\emph{ two}}}`);
  assert.equal(clipboardSource("html", blocks, whole), '<p><a href="https://example.com"><strong>one<em> two</em></strong></a></p>');
});

test("renders headings, consecutive list items and rectangular spreadsheet rows", () => {
  const cell = text => [{ text }];
  const blocks = [
    block("heading", "Title", { level: 2 }),
    block("bullet", "first"),
    block("bullet", "second"),
    block("row", "", { cells: [cell("A"), cell("B")] }),
    block("row", "", { cells: [cell("x|y")] }),
  ];
  assert.equal(clipboardSource("markdown", blocks, whole),
    "## Title\n\n- first\n- second\n\n| A | B |\n| --- | --- |\n| x\\|y |  |");
  assert.equal(clipboardSource("html", blocks, whole),
    "<h2>Title</h2>\n\n<ul>\n<li>first</li>\n<li>second</li>\n</ul>\n\n" +
    "<table>\n<tbody>\n<tr><td>A</td><td>B</td></tr>\n<tr><td>x|y</td><td></td></tr>\n</tbody>\n</table>");
  assert.equal(clipboardSource("markdown", blocks), null);
});

test("encodes pasted source as text and fences Quarto code without an engine", () => {
  const blocks = [block("p", "", {
    runs: [{ text: "<script>&", href: "javascript:alert(1)" }],
  })];
  assert.equal(clipboardSource("html", blocks, whole), "<p>&lt;script&gt;&amp;</p>");
  assert.equal(clipboardSource("typst", [block("p", '#include "other.typ"')]), '\\#include "other.typ"');
  assert.equal(clipboardSource("latex", [block("p", String.raw`\input{other}`)]),
    String.raw`\textbackslash{}input\{other\}`);
  assert.equal(clipboardSource("quarto", [block("code", "{python}\n```\nprint(1)")], whole),
    "````\n{python}\n```\nprint(1)\n````");
  assert.equal(clipboardSource("latex", [block("code", String.raw`\end{verbatim}`)], whole), null);
});

test("preserves mixed list types at each nested depth", () => {
  const blocks = [
    block("bullet", "outer", { level: 1 }),
    block("ordered", "inside", { level: 2 }),
    block("bullet", "next", { level: 2 }),
    block("bullet", "end", { level: 1 }),
  ];
  assert.equal(clipboardSource("markdown", blocks, whole), "- outer\n    1. inside\n    - next\n- end");
  assert.equal(clipboardSource("typst", blocks, whole), "- outer\n  + inside\n  - next\n- end");
  assert.equal(clipboardSource("html", blocks, whole), [
    "<ul>", "<li>outer", "<ol>", "<li>inside</li>", "</ol>",
    "<ul>", "<li>next</li>", "</ul></li>", "<li>end</li>", "</ul>",
  ].join("\n"));
  assert.equal(clipboardSource("latex", blocks, whole), [
    String.raw`\begin{itemize}`, String.raw`\item outer`,
    String.raw`\begin{enumerate}`, String.raw`\item inside`, String.raw`\end{enumerate}`,
    String.raw`\begin{itemize}`, String.raw`\item next`, String.raw`\end{itemize}`,
    String.raw`\item end`, String.raw`\end{itemize}`,
  ].join("\n"));
});

test("preserves paragraph hard breaks while escaping the next line", () => {
  const blocks = [block("p", "one\r\n- two")];
  assert.equal(clipboardSource("markdown", blocks, whole), "one" + "\\" + "\n\\- two");
  assert.equal(clipboardSource("quarto", blocks, whole), "one" + "\\" + "\n\\- two");
  assert.equal(clipboardSource("typst", blocks, whole), "one " + "\\" + "\n\\- two");
  assert.equal(clipboardSource("latex", blocks, whole), "one" + "\\\\" + "\n- two");
  assert.equal(clipboardSource("html", blocks, whole), "<p>one<br>- two</p>");
  assert.equal(clipboardSource("html", blocks), "one<br>- two");
});

test("keeps adjacent tables separate and declines excessive padding", () => {
  const cells = text => [[{ text }]];
  const row = (table, text) => block("row", "", { cells: cells(text), table });
  assert.equal(clipboardSource("markdown", [row(1, "A"), row(2, "B")], whole),
    "| A |\n| --- |\n\n| B |\n| --- |");
  const wide = block("row", "", { cells: Array(501).fill([]) });
  assert.equal(clipboardSource("html", [wide, ...Array(21).fill(row(undefined, "x"))], whole), null);
});

test("escapes Typst label punctuation in literal clipboard prose", () => {
  const blocks = [block("p", "x <- 1; x < y; <tag>")];
  assert.equal(clipboardSource("typst", blocks, whole), String.raw`x \<- 1; x \< y; \<tag\>`);
});

test("keeps a Typst call from absorbing the text after it", () => {
  const styled = tail => [{ kind: "p", runs: [{ text: "f", marks: ["em"] }, { text: tail }] }];
  assert.equal(clipboardSource("typst", styled("(x)")), "#emph[f];(x)");
  assert.equal(clipboardSource("typst", styled("; and")), "#emph[f];; and");
  assert.equal(clipboardSource("typst", styled(".len")), "#emph[f];.len");
  assert.equal(clipboardSource("typst", styled(". Then")), "#emph[f]. Then");
  const last = [block("p", "", { runs: [{ text: "a", marks: ["strong"] }] })];
  assert.equal(clipboardSource("typst", last, { after: "[b]" }), "#strong[a];");
  assert.equal(clipboardSource("typst", last, { after: " b" }), "#strong[a]");
});

test("uses asterisks for Markdown emphasis inside a word", () => {
  const inside = [block("p", "", { runs: [{ text: "n", marks: ["em"] }, { text: "th" }] })];
  assert.equal(clipboardSource("markdown", inside), "*n*th");
  const alone = [block("p", "", { runs: [{ text: "n", marks: ["em"] }] })];
  assert.equal(clipboardSource("markdown", alone, { before: "a" }), "*n*");
  assert.equal(clipboardSource("markdown", alone, { before: "a " }), "_n_");
});

test("keeps LaTeX from reading a leading bracket as an option", () => {
  assert.equal(clipboardSource("latex", [block("p", "a\n[b]")], whole), "a\\\\\n{}[b]");
  assert.equal(clipboardSource("latex", [block("p", "[b]")], { before: "x\\\\\n" }), "{}[b]");
  assert.equal(clipboardSource("latex", [block("bullet", "[x]")], whole),
    "\\begin{itemize}\n\\item {}[x]\n\\end{itemize}");
  const row = text => block("row", "", { cells: [[{ text }]] });
  assert.equal(clipboardSource("latex", [row("[a]"), row("[b]")], whole),
    "\\begin{tabular}{l}\n[a] \\\\\n{}[b]\n\\end{tabular}");
});

test("does not turn a pasted handle into a citation", () => {
  const blocks = [block("p", "@jane, jane@example.com (-@k)")];
  for (const format of ["markdown", "quarto"])
    assert.equal(clipboardSource(format, blocks), "\\@jane, jane@example.com (-\\@k)");
});
