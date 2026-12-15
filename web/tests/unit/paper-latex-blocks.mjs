import assert from "node:assert/strict";
import {
  latexBlockKey,
  latexCounters,
  latexFragment,
  latexJoins,
  latexPlainParagraph,
  latexMarkedDocument,
  latexPreamble,
  splitLatexBlocks,
  splitMarkedHtml,
} from "../../src/lib/paper/latex-blocks.js";

const slicesOf = (text, blocks) => blocks.map((block) => text.slice(block.from, block.to));

// A small article: a preamble with a definition, a title, a heading that runs
// straight into prose, paragraphs, a definition between paragraphs, a theorem
// with a blank line inside, a display equation, a comment, and the end.
const article = [
  "\\documentclass{article}",
  "\\newcommand{\\T}{\\mathrm{T}}",
  "\\begin{document}",
  "\\maketitle",
  "",
  "\\section{Intro}",
  "Intro prose line.",
  "",
  "First paragraph.",
  "",
  "\\newcommand{\\R}{\\mathbb{R}}",
  "",
  "Second paragraph uses $\\R$.",
  "",
  "\\begin{theorem}",
  "A statement.",
  "",
  "More of the statement.",
  "\\end{theorem}",
  "",
  "\\begin{equation}",
  "x = \\R",
  "\\end{equation}",
  "",
  "% A comment-only block.",
  "",
  "\\end{document}",
].join("\n");

// The kinds of a small document, in order: the preamble, the title, the heading
// split from its prose, the paragraphs, the definition, the environments, the
// comment, and the end.
{
  const blocks = splitLatexBlocks(article);
  assert.deepEqual(
    blocks.map((block) => block.kind),
    [
      "Preamble",
      "TitleBlock",
      "Heading",
      "Paragraph",
      "Paragraph",
      "Definitions",
      "Paragraph",
      "Environment",
      "Math",
      "Comment",
      "End",
    ],
  );
  for (let i = 1; i < blocks.length; i++) assert.ok(blocks[i].from >= blocks[i - 1].to);
  assert.equal(blocks.find((block) => block.kind === "Environment").name, "theorem");
}

// An environment with a blank line inside is one block, and so is a bibliography.
{
  const text = "\\begin{theorem}\nA statement.\n\nMore of the statement.\n\\end{theorem}\n\nAfter.";
  const blocks = splitLatexBlocks(text);
  assert.deepEqual(blocks.map((block) => block.kind), ["Environment", "Paragraph"]);
  assert.equal(blocks[0].name, "theorem");
  assert.deepEqual(slicesOf(text, blocks), [
    "\\begin{theorem}\nA statement.\n\nMore of the statement.\n\\end{theorem}",
    "After.",
  ]);
}

// Top-level environments keep their own rendered blocks when prose touches
// either edge, and nested environments remain part of the enclosing block.
{
  const text = [
    "Before paragraph.",
    "\\begin{quote}",
    "Quoted text.",
    "\\begin{itemize}",
    "\\item Nested item.",
    "\\end{itemize}",
    "\\end{quote}",
    "After paragraph.",
  ].join("\n");
  const blocks = splitLatexBlocks(text);
  assert.deepEqual(blocks.map((block) => [block.kind, block.name]), [
    ["Paragraph", undefined],
    ["Environment", "quote"],
    ["Paragraph", undefined],
  ]);
  assert.deepEqual(slicesOf(text, blocks), [
    "Before paragraph.",
    "\\begin{quote}\nQuoted text.\n\\begin{itemize}\n\\item Nested item.\n\\end{itemize}\n\\end{quote}",
    "After paragraph.",
  ]);
}

// LaTeXML's native abstract sits in the title header, outside its ltx_para
// marker. It supplies the abstract slice while paragraph markers remain intact.
{
  const text = "\\documentclass{article}\n\\begin{document}\n\\begin{abstract}\nSummary text.\n\\end{abstract}\n\\end{document}";
  const blocks = splitLatexBlocks(text);
  const abstract = blocks.find((block) => block.name === "abstract");
  assert.ok(abstract);
  assert.equal(text.slice(abstract.from, abstract.to), "\\begin{abstract}\nSummary text.\n\\end{abstract}");

  const following = { from: 0, to: 0, kind: "Paragraph", render: true };
  const html = [
    '<article class="ltx_document">',
    '<header><div class="ltx_abstract"><p>Summary text.</p></div></header>',
    '<div class="ltx_para"><p>LPBLOCK0002X</p></div>',
    '<div class="ltx_para"><p>Following paragraph.</p></div>',
    '</article>',
  ].join("\n");
  const slices = splitMarkedHtml(html, [
    { marker: "LPBLOCK0001X", block: abstract },
    { marker: "LPBLOCK0002X", block: following },
  ]);
  assert.equal(slices.get(abstract), '<div class="ltx_abstract"><p>Summary text.</p></div>');
  assert.doesNotMatch(slices.get(following), /ltx_abstract|Summary text/);

  const headerOnly = '<article class="ltx_document"><div class="ltx_abstract"><p>Only abstract.</p></div></article>';
  assert.equal(splitMarkedHtml(headerOnly, [{ marker: "missing", block: abstract }]).get(abstract), '<div class="ltx_abstract"><p>Only abstract.</p></div>');
  assert.equal(splitMarkedHtml("<article></article>", [{ marker: "missing", block: abstract }]).has(abstract), false);
}

// A standalone top-level \maketitle gets its own block even when adjacent to
// frontmatter, an abstract environment, or the table of contents.
{
  const book = "\\documentclass{book}\n\\begin{document}\n\\frontmatter\n\\maketitle\n\\tableofcontents\n\\end{document}";
  const bookBlocks = splitLatexBlocks(book);
  assert.deepEqual(bookBlocks.map((block) => block.kind), ["Preamble", "Paragraph", "TitleBlock", "Paragraph", "End"]);
  assert.equal(book.slice(bookBlocks[2].from, bookBlocks[2].to), "\\maketitle");

  const articleText = "\\documentclass{amsart}\n\\begin{document}\n\\begin{abstract}Summary.\\end{abstract}\n\\maketitle\nBody.\n\\end{document}";
  const articleBlocks = splitLatexBlocks(articleText);
  assert.deepEqual(articleBlocks.map((block) => block.kind), ["Preamble", "Environment", "TitleBlock", "Paragraph", "End"]);
  assert.equal(articleText.slice(articleBlocks[2].from, articleBlocks[2].to), "\\maketitle");

  const nested = "\\begin{quote}\n\\maketitle\n\\end{quote}";
  assert.deepEqual(splitLatexBlocks(nested).map((block) => block.kind), ["Environment"]);
}
{
  const text = "\\begin{thebibliography}{9}\n\\bibitem{a} A.\n\n\\bibitem{b} B.\n\\end{thebibliography}";
  const blocks = splitLatexBlocks(text);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].name, "thebibliography");
}

// An escaped percent is a literal, so the open brace after it keeps the paragraph open.
{
  const text = "Rate 5\\% { open here\n\nnext";
  const blocks = splitLatexBlocks(text);
  assert.equal(blocks.length, 1);
  assert.equal(text.slice(blocks[0].from, blocks[0].to), text);
}

// An unescaped percent comments out the rest of its line, braces included.
{
  const text = "x % a brace { is hidden\n\nnext";
  assert.deepEqual(slicesOf(text, splitLatexBlocks(text)), ["x % a brace { is hidden", "next"]);
}

// A comment cannot open an environment, so the blank line after it still separates.
{
  const blocks = splitLatexBlocks("% \\begin{itemize}\n\nnext");
  assert.deepEqual(blocks.map((block) => block.kind), ["Comment", "Paragraph"]);
}

// Braces inside \verb are text, and so is an unmatched \end inside verbatim.
{
  const text = "\\verb|{| text\n\nnext";
  assert.deepEqual(slicesOf(text, splitLatexBlocks(text)), ["\\verb|{| text", "next"]);
}
{
  const text = "\\begin{verbatim}\n{ \\end{x}\n\\end{verbatim}\n\nnext";
  const blocks = splitLatexBlocks(text);
  assert.deepEqual(blocks.map((block) => block.kind), ["Environment", "Paragraph"]);
  assert.equal(blocks[0].name, "verbatim");
  assert.equal(text.slice(blocks[0].from, blocks[0].to), "\\begin{verbatim}\n{ \\end{x}\n\\end{verbatim}");
}

// Display math written as \[...\] or $$...$$ is a Math block.
{
  const blocks = splitLatexBlocks("\\[\nx^2\n\\]\n\n$$y$$");
  assert.deepEqual(blocks.map((block) => block.kind), ["Math", "Math"]);
}

// A file with no preamble, as an included chapter, gives only body blocks.
{
  const text = "First.\n\nSecond.";
  const blocks = splitLatexBlocks(text);
  assert.deepEqual(blocks.map((block) => block.kind), ["Paragraph", "Paragraph"]);
  assert.equal(latexPreamble(text, blocks), "");
  assert.equal(
    latexFragment(text, blocks[1], blocks),
    "\\documentclass{article}\n\n\\begin{document}\n\nSecond.\n\\end{document}\n",
  );
}

// The fragment for the paragraph after the body definition includes it, and the
// fragment for the paragraph before it does not.
{
  const blocks = splitLatexBlocks(article);
  const after = blocks.find(
    (block) => block.kind === "Paragraph" && article.slice(block.from, block.to).startsWith("Second paragraph"),
  );
  assert.equal(
    latexFragment(article, after, blocks),
    "\\documentclass{article}\n\\newcommand{\\T}{\\mathrm{T}}\n\n\\begin{document}\n\\setcounter{section}{1}\n\\newcommand{\\R}{\\mathbb{R}}\nSecond paragraph uses $\\R$.\n\\end{document}\n",
  );
  const before = blocks.find(
    (block) => block.kind === "Paragraph" && article.slice(block.from, block.to).startsWith("First paragraph"),
  );
  assert.ok(!latexFragment(article, before, blocks).includes("\\newcommand{\\R}"));
}

// The marked document puts a marker before each drawn block only, and keeps the definitions.
{
  const blocks = splitLatexBlocks(article);
  const { source, markers } = latexMarkedDocument(article, blocks);
  assert.deepEqual(markers.map((entry) => entry.marker), [
    "LPBLOCK0001X",
    "LPBLOCK0002X",
    "LPBLOCK0003X",
    "LPBLOCK0004X",
    "LPBLOCK0006X",
    "LPBLOCK0007X",
    "LPBLOCK0008X",
  ]);
  assert.deepEqual(markers.map((entry) => entry.block.kind), [
    "TitleBlock",
    "Heading",
    "Paragraph",
    "Paragraph",
    "Paragraph",
    "Environment",
    "Math",
  ]);
  assert.ok(source.startsWith("\\documentclass{article}\n\\newcommand{\\T}{\\mathrm{T}}\n\\begin{document}\n"));
  assert.ok(source.includes("\n\n\\par\\noindent LPBLOCK0001X\\par\n\n"));
  assert.ok(!source.includes("LPBLOCK0005X"));
  assert.ok(source.includes("\\newcommand{\\R}{\\mathbb{R}}"));
  assert.ok(source.endsWith("\\end{document}\n"));
}

// The HTML is cut at each marker element. The heading's section is opened in one
// block and closed in the next, which the browser balances.
{
  const lines = [
    "<article>",
    "<h1>Title</h1>",
    '<div class="ltx_para" id="p0"><p class="ltx_p">LPBLOCK0001X</p></div>',
    '<section class="ltx_section"><h2 class="ltx_title">Intro</h2>',
    '<div class="ltx_para" id="p1"><p class="ltx_p">Intro prose.</p></div>',
    '<div class="ltx_para" id="p2"><p class="ltx_p">LPBLOCK0003X</p></div>',
    '<p class="ltx_p">First paragraph.</p>',
    "</section>",
    '<div class="ltx_para" id="p3"><p class="ltx_p">LPBLOCK0004X</p></div>',
    '<div class="ltx_para" id="p4"><p class="ltx_p">Second.</p></div>',
    "</article>",
    "</body>",
    "</html>",
  ];
  const html = lines.join("\n");
  const heading = { from: 0, to: 0, kind: "Heading", render: true };
  const paragraph = { from: 0, to: 0, kind: "Paragraph", render: true };
  const second = { from: 0, to: 0, kind: "Paragraph", render: true };
  const missing = { from: 0, to: 0, kind: "Paragraph", render: true };
  const slices = splitMarkedHtml(html, [
    { marker: "LPBLOCK0001X", block: heading },
    { marker: "LPBLOCK0003X", block: paragraph },
    { marker: "LPBLOCK0004X", block: second },
    { marker: "LPBLOCK0009X", block: missing },
  ]);
  assert.equal(slices.size, 3);
  assert.equal(slices.get(heading), [lines[3], lines[4]].join("\n"));
  assert.equal(slices.get(paragraph), [lines[6], lines[7]].join("\n"));
  assert.equal(slices.get(second), lines[9]);
  assert.equal(slices.has(missing), false);
}

// A TitleBlock's HTML is the title header, which sits before the first marker,
// and the block after it keeps only its own text.
{
  const titleHtml = '<h1 class="ltx_title ltx_title_document">T</h1>\n<div class="ltx_authors">A</div>\n<div class="ltx_dates">D</div>';
  const html = [
    '<article class="ltx_document">',
    titleHtml,
    '<div class="ltx_para" id="p0"><p class="ltx_p">LPBLOCK0001X</p></div>',
    '<div class="ltx_para" id="p1"><p class="ltx_p">LPBLOCK0002X</p></div>',
    '<div class="ltx_para"><p class="ltx_p">Body.</p></div>',
    "</article>",
  ].join("\n");
  const title = { from: 0, to: 0, kind: "TitleBlock", render: true };
  const paragraph = { from: 0, to: 0, kind: "Paragraph", render: true };
  const slices = splitMarkedHtml(html, [
    { marker: "LPBLOCK0001X", block: title },
    { marker: "LPBLOCK0002X", block: paragraph },
  ]);
  assert.equal(slices.get(title), `<header class="title-block">${titleHtml}</header>`);
  assert.equal(slices.get(paragraph), '<div class="ltx_para"><p class="ltx_p">Body.</p></div>');
  assert.ok(!slices.get(paragraph).includes("ltx_authors"));
}

// latexBlockKey: the same for the same inputs, short, and it changes exactly when
// the block's fragment would change. The split is memoized by its text.
{
  const secondOf = (text) => {
    const blocks = splitLatexBlocks(text);
    return { blocks, block: blocks.find((block) => block.kind === "Paragraph" && text.slice(block.from, block.to).startsWith("Second paragraph")) };
  };
  const { blocks, block } = secondOf(article);
  assert.equal(splitLatexBlocks(article), blocks);
  const key = latexBlockKey(article, block, blocks);
  assert.equal(latexBlockKey(article, block, blocks), key);
  assert.equal(latexBlockKey(article, block, blocks, latexPreamble(article, blocks)), key);
  assert.ok(key.length < 200 + (block.to - block.from));

  // The preamble changes: the key changes.
  const preambleEdit = article.replace("\\newcommand{\\T}{\\mathrm{T}}", "\\newcommand{\\T}{\\mathrm{U}}");
  const withPreamble = secondOf(preambleEdit);
  assert.notEqual(latexBlockKey(preambleEdit, withPreamble.block, withPreamble.blocks), key);

  // A Definitions block before the block changes: the key changes.
  const definitionEdit = article.replace("\\newcommand{\\R}{\\mathbb{R}}", "\\newcommand{\\R}{\\mathbb{Q}}");
  const withDefinition = secondOf(definitionEdit);
  assert.notEqual(latexBlockKey(definitionEdit, withDefinition.block, withDefinition.blocks), key);

  // The block's own text changes: the key changes.
  const textEdit = article.replace("Second paragraph uses", "Second paragraph now uses");
  const withText = secondOf(textEdit);
  assert.notEqual(latexBlockKey(textEdit, withText.block, withText.blocks), key);

  // A later block changes: the key does not.
  const laterEdit = article.replace("A statement.", "A claim.");
  const withLater = secondOf(laterEdit);
  assert.equal(latexBlockKey(laterEdit, withLater.block, withLater.blocks), key);
}

// Numbers: a fragment sets the counters to their values before the block.
{
  const doc = (body, head = "\\documentclass{article}") => `${head}\n\\begin{document}\n${body}\n\\end{document}`;
  const fragmentOf = (text, start) => {
    const blocks = splitLatexBlocks(text);
    const block = blocks.find((b) => b.kind !== "Preamble" && text.slice(b.from, b.to).startsWith(start));
    return { blocks, block, fragment: latexFragment(text, block, blocks) };
  };

  // The third section is drawn as 3.
  const sections = doc("\\section{One}\n\n\\section{Two}\n\n\\section{Three}");
  assert.ok(fragmentOf(sections, "\\section{Three}").fragment.includes("\\setcounter{section}{2}\n"));
  assert.ok(!fragmentOf(sections, "\\section{One}").fragment.includes("\\setcounter"));

  // Equations, align rows without \nonumber, and starred forms.
  const equations = doc(
    [
      "\\begin{equation}a\\end{equation}",
      "\\begin{equation*}b\\end{equation*}",
      "\\begin{align}\nc &= 1 \\\\\nd &= 2 \\nonumber \\\\\ne &= 3\n\\end{align}",
      "\\begin{align*}\nf &= 1 \\\\\ng &= 2\n\\end{align*}",
      "\\begin{equation}h\\end{equation}",
      "\\begin{equation}i\\end{equation}",
      "\\begin{equation}j\\end{equation}",
    ].join("\n\n"),
  );
  {
    const blocks = splitLatexBlocks(equations);
    const scan = latexCounters(equations, blocks);
    assert.equal(latexCounters(equations, blocks), scan);
    const at = (start) => blocks.findIndex((b) => equations.slice(b.from, b.to).startsWith(start));
    assert.equal(scan.before[at("\\begin{align}")].equation, 1);
    assert.equal(scan.before[at("\\begin{align*}")].equation, 3);
    assert.equal(scan.before[at("\\begin{equation}h")].equation, 3);
    assert.equal(scan.before[at("\\begin{equation}j")].equation, 5);
  }
  assert.ok(fragmentOf(equations, "\\begin{equation}j").fragment.includes("\\setcounter{equation}{5}\n"));
  assert.ok(fragmentOf(equations, "\\begin{equation}h").fragment.includes("\\setcounter{equation}{3}\n"));
  assert.ok(!fragmentOf(equations, "\\begin{equation*}b").fragment.includes("\\setcounter{equation}{2}"));

  // A starred section does not count.
  const starred = doc("\\section{One}\n\n\\section*{Unnumbered}\n\n\\section{Two}");
  assert.ok(fragmentOf(starred, "\\section{Two}").fragment.includes("\\setcounter{section}{1}\n"));

  // Report chapters reset sections and equations.
  const report = doc(
    "\\chapter{A}\n\n\\section{S}\n\n\\begin{equation}x\\end{equation}\n\n\\chapter{B}\n\n\\section{T}",
    "\\documentclass{report}",
  );
  {
    const { fragment } = fragmentOf(report, "\\section{T}");
    assert.ok(fragment.includes("\\setcounter{chapter}{2}\n"));
    assert.ok(!fragment.includes("\\setcounter{section}"));
    assert.ok(!fragment.includes("\\setcounter{equation}"));
  }

  // An appendix section is drawn after \appendix.
  const appendix = doc("\\section{One}\n\n\\appendix\n\n\\section{Extra}\n\n\\section{More}");
  {
    const { fragment } = fragmentOf(appendix, "\\section{More}");
    assert.ok(fragment.includes("\\begin{document}\n\\appendix\n\\setcounter{section}{1}\n"));
    assert.ok(!fragmentOf(appendix, "\\section{One}").fragment.includes("\\appendix"));
  }

  // References to labels in other blocks are written out.
  const refs = doc(
    [
      "\\section{One}",
      "\\section{Two}\\label{sec:b}",
      "\\begin{equation}a\\end{equation}",
      "\\begin{equation}b\\end{equation}",
      "\\begin{equation}c\\end{equation}",
      "\\begin{equation}d\\end{equation}",
      "\\begin{equation}x\\label{eq:x}\\end{equation}",
      "See \\ref{sec:b}, \\eqref{eq:x}, \\cref{sec:b}, \\Cref{eq:x}, \\ref{nope} and \\cref{sec:b,eq:x}.",
      "\\begin{equation}y\\label{eq:y} \\ref{eq:y} \\ref{sec:b}\\end{equation}",
    ].join("\n\n"),
  );
  {
    const { fragment } = fragmentOf(refs, "See ");
    assert.ok(fragment.includes("See {2}, ({5}), Sec.~{2}, Equation~{5}, \\ref{nope} and \\cref{sec:b,eq:x}."));
    // A label inside the same block is left alone.
    const own = fragmentOf(refs, "\\begin{equation}y").fragment;
    assert.ok(own.includes("\\ref{eq:y} {2}"));
  }

  // The key follows the numbers: an inserted earlier section changes it, an edited later block does not.
  const keyOf = (text, start) => {
    const { blocks, block } = fragmentOf(text, start);
    return latexBlockKey(text, block, blocks);
  };
  const base = doc("\\section{One}\n\n\\section{Two}\n\n\\section{Three}");
  const inserted = doc("\\section{One}\n\n\\section{New}\n\n\\section{Two}\n\n\\section{Three}");
  assert.notEqual(keyOf(base, "\\section{Three}"), keyOf(inserted, "\\section{Three}"));
  const later = doc("\\section{One}\n\n\\section{Two}\n\n\\section{Three}\n\n\\section{Four}");
  assert.equal(keyOf(base, "\\section{Three}"), keyOf(later, "\\section{Three}"));
  const edited = base.replace("\\section{Three}", "\\section{Three}\n\nAfter.");
  assert.equal(keyOf(base, "\\section{Three}"), keyOf(edited, "\\section{Three}"));

  // The whole-document compile numbers itself.
  const marked = latexMarkedDocument(equations, splitLatexBlocks(equations)).source;
  assert.ok(!marked.includes("\\setcounter"));
  assert.ok(!latexMarkedDocument(appendix, splitLatexBlocks(appendix)).source.includes("\\setcounter"));
}

// latexJoins: the breaks inside a paragraph that read as a space. Each range is
// checked by the text it covers; a kept break is not in the list at all.
{
  const breaksOf = (text) => latexJoins(text).map(({ from, to }) => text.slice(from, to));
  // Plain prose joins at every break.
  assert.deepEqual(breaksOf("A line of\nprose that\nwraps."), ["\n", "\n"]);
  // The next line's indentation is inside the range; trailing blanks are not, so a space typed at the line's end stays before the break.
  assert.deepEqual(breaksOf("One  \n   two"), ["\n   "]);
  assert.equal(latexJoins("One  \n   two")[0].from, 5);
  // A carriage return before the break is part of it.
  assert.deepEqual(breaksOf("One\r\ntwo"), ["\r\n"]);
  // A trailing comment, or a comment line, keeps its breaks.
  assert.deepEqual(breaksOf("Some words % a note\nmore words"), []);
  assert.deepEqual(breaksOf("Words here\n% a comment line\nmore words"), []);
  // An escaped percent, or one in \verb, is text, so the break joins.
  assert.deepEqual(breaksOf("Save 50\\%\nof the time"), ["\n"]);
  assert.deepEqual(breaksOf("Use \\verb|%| here\nnext"), ["\n"]);
  // A forced break keeps its line break, with or without an optional length.
  assert.deepEqual(breaksOf("First line\\\\\nsecond"), []);
  assert.deepEqual(breaksOf("First line\\\\[2pt]\nsecond"), []);
  // An environment in the text keeps the breaks around its lines.
  assert.deepEqual(breaksOf("A sentence with\n\\begin{center}\ninside\n\\end{center}\nafter it."), []);
  // Display math, \[ ... \] or $$ ... $$, keeps the breaks in and around it.
  assert.deepEqual(breaksOf("Before math\n\\[\nx = 1\n\\]\nafter"), []);
  assert.deepEqual(breaksOf("Before math\n$$\nx = 1\n$$\nafter"), []);
  // An item starts a new line of its own.
  assert.deepEqual(breaksOf("Lead in\n\\item first"), []);
  // A command that spans two lines is one paragraph line, so its break joins.
  assert.deepEqual(breaksOf("A \\emph{word\nspans} here"), ["\n"]);
}

// latexPlainParagraph: ordinary prose, which a paragraph just typed may be styled as before it compiles.
{
  assert.equal(latexPlainParagraph("Z"), true);
  assert.equal(latexPlainParagraph("Some \\emph{prose} with $x$ in it\nover two lines."), true);
  assert.equal(latexPlainParagraph("\\begin{center}\nx\n\\end{center}"), false);
  assert.equal(latexPlainParagraph("\\[ x \\]"), false);
  assert.equal(latexPlainParagraph("$$x$$"), false);
  assert.equal(latexPlainParagraph("\\item one"), false);
  assert.equal(latexPlainParagraph("\\includegraphics{a}"), false);
  assert.equal(latexPlainParagraph("\\input{a}"), false);
  assert.equal(latexPlainParagraph("\\include{a}"), false);
  assert.equal(latexPlainParagraph("\\newpage"), false);
  assert.equal(latexPlainParagraph("\\section{Intro}"), false);
}
