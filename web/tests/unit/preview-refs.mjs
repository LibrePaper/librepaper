import assert from "node:assert/strict";
import test from "node:test";
import { resolvedText } from "../../src/lib/prosemirror-v2/resolved.js";
import { emptyRefs, refsFromAux, refsFromLatexmlHtml, refsFromQuartoHtml, refsFromTypstHtml, tableEntries, tableFromEntries } from "../../src/lib/reader/preview-refs.js";

test("a crossref link gives the displayed text of its target", () => {
  const { refs } = refsFromQuartoHtml(
    '<p>See <a class="quarto-crossref crossref" href="#fig-a">Figure 1</a> and <a class="quarto-crossref crossref" href="#fig-a">Fig. 1</a>.</p>',
  );
  assert.equal(refs.get("fig-a"), "Figure 1");
});

test("a figure label without a link comes from the caption label, and the target beats a link", () => {
  const caption = '<figure id="fig-b"><img src="b.png"><figcaption><span class="caption-label">Figure 2.</span> Caption</figcaption></figure>';
  assert.equal(refsFromQuartoHtml(caption).refs.get("fig-b"), "Figure 2");
  const linked = `<a class="quarto-crossref crossref" href="#fig-b">Fig. 2</a> ${caption}`;
  assert.equal(refsFromQuartoHtml(linked).refs.get("fig-b"), "Figure 2");
});

test("an equation without a link reads Equation N; a link keeps its own text", () => {
  const equation = '<div class="equation" id="eq-e"><p>x</p><span class="equation-number">(1)</span></div>';
  assert.equal(refsFromQuartoHtml(equation).refs.get("eq-e"), "Equation 1");
  const linked = `<a class="quarto-crossref" href="#eq-e">1</a> ${equation}`;
  assert.equal(refsFromQuartoHtml(linked).refs.get("eq-e"), "1");
});

test("a section target reads Section N from its section number", () => {
  const html = '<span id="sec-intro"></span><span class="section-number" data-number="1">1</span> Intro';
  assert.equal(refsFromQuartoHtml(html).refs.get("sec-intro"), "Section 1");
});

test("unresolved crossrefs and ids that are not crossref ids are ignored", () => {
  const { refs, cites } = refsFromQuartoHtml(
    '<strong>?@fig-x</strong> <a class="quarto-crossref" href="#fig-x">?@fig-x</a> <div class="equation" id="intro-x"><span class="equation-number">(2)</span></div>',
  );
  assert.equal(refs.has("fig-x"), false);
  assert.equal(refs.has("intro-x"), false);
  assert.equal(cites.size, 0);
});

test("an unclosed anchor does not hide later links or scan quadratically", () => {
  const html = '<a class="broken">' + "x".repeat(120_000)
    + '<a class="quarto-crossref crossref" href="#fig-a">Figure 1</a>';
  assert.equal(refsFromQuartoHtml(html).refs.get("fig-a"), "Figure 1");
});

test("a single-key citation uses its bibliography anchor text without the locator", () => {
  const { cites } = refsFromQuartoHtml(
    '<span class="citation" data-cites="smith2020">(<a href="#ref-smith2020" role="doc-biblioref">Smith 2020, p. 3</a>)</span>',
  );
  assert.equal(cites.get("smith2020"), "Smith 2020");
});

test("a multi-key citation falls back to the reference list: numbered and author-year entries", () => {
  const { cites } = refsFromQuartoHtml([
    '<p><span class="citation" data-cites="smith2020 doe21">(<a href="#ref-smith2020" role="doc-biblioref">Smith 2020</a>; <a href="#ref-doe21" role="doc-biblioref">Doe 2021</a>)</span></p>',
    '<div id="ref-smith2020" class="csl-entry" role="doc-biblioentry">Smith, A. (2020). A title.</div>',
    '<div id="ref-doe21" class="csl-entry" role="doc-biblioentry">[2] Doe, J. (2021). Another.</div>',
  ].join("\n"));
  assert.equal(cites.get("smith2020"), "Smith 2020");
  assert.equal(cites.get("doe21"), "2");
});

test("a multi-key citation whose entries are missing adds no keys", () => {
  const { cites } = refsFromQuartoHtml(
    '<span class="citation" data-cites="a b">(<a href="#ref-a" role="doc-biblioref">A 1</a>; <a href="#ref-b" role="doc-biblioref">B 2</a>)</span>',
  );
  assert.equal(cites.size, 0);
});

test("entities are decoded in citation text", () => {
  const { cites } = refsFromQuartoHtml([
    '<span class="citation" data-cites="doe21">(<a href="#ref-doe21" role="doc-biblioref">Doe &amp; Roe, 2021, p. 3</a>)</span>',
    '<span class="citation" data-cites="ob">(<a href="#ref-ob" role="doc-biblioref">O&#39;Brien &lt;3&gt;</a>)</span>',
  ].join(" "));
  assert.equal(cites.get("doe21"), "Doe & Roe, 2021");
  assert.equal(cites.get("ob"), "O'Brien <3>");
});

test("Typst anchors with source positions map to their @label", () => {
  const texts = { "paper.typ": "= Intro\nSee @tab-1 here.\nAlso @intro.\n" };
  const sources = ["paper.typ"];
  const html = [
    '<a href="#loc-1" data-sourcepos="0:2:5-0:2:10">Table 1</a>',
    '<a href="#loc-2" data-sourcepos="0:3:6-0:3:11">Section 1</a>',
    // Line 1 has no label between the columns, so nothing is mapped.
    '<a href="#loc-3" data-sourcepos="0:1:1-0:1:7">Intro</a>',
    // Citation anchors carry no source position.
    '<a href="#ref" role="doc-biblioref">Doe 2020</a>',
  ].join(" ");
  const { refs, cites } = refsFromTypstHtml(html, texts, sources);
  assert.equal(refs.get("tab-1"), "Table 1");
  assert.equal(refs.get("intro"), "Section 1");
  assert.equal(refs.size, 2);
  assert.equal(cites.size, 0);
});

test("aux files: plain and hyperref newlabel, \\relax, skipped keys, plain and natbib bibcite", () => {
  const aux = [
    "\\relax \n\\newlabel{fig:a}{{1}{3}}\n\\newlabel{fig:h}{{2}{4}{Figure 2}{figure.caption.2}{}}\n",
    "\\newlabel{sec:x}{{\\relax 2.1}{5}}\n\\newlabel{sub@fig:c}{{1a}{5}}\n\\newlabel{fig:a@cref}{{[figure][1][]1}{[1][][]}}\n",
    "\\bibcite{smith2020}{1}\n\\bibcite{doe21}{{1}{2020}{{Doe}}{{}}}\n",
  ];
  const { refs, cites } = refsFromAux(aux);
  assert.equal(refs.get("fig:a"), "1");
  assert.equal(refs.get("fig:h"), "2");
  assert.equal(refs.get("sec:x"), "2.1");
  assert.equal(refs.has("sub@fig:c"), false);
  assert.equal(refs.has("fig:a@cref"), false);
  assert.equal(cites.get("smith2020"), "1");
  assert.equal(cites.get("doe21"), "Doe 2020");
});

test("odd input never throws and yields an empty table", () => {
  assert.deepEqual(emptyRefs(), { refs: new Map(), cites: new Map(), commands: new Map() });
  assert.deepEqual(refsFromQuartoHtml(null), emptyRefs());
  assert.deepEqual(refsFromQuartoHtml("x".repeat(20 * 1024 * 1024 + 1)), emptyRefs());
  assert.deepEqual(refsFromTypstHtml("<a>", null, null), emptyRefs());
  assert.deepEqual(refsFromTypstHtml("<a>", {}, "paper.typ"), emptyRefs());
  assert.deepEqual(refsFromAux("\\newlabel{x}"), emptyRefs());
  assert.deepEqual(refsFromAux(null), emptyRefs());
});

test("real renderer output: narrative citations keep their parentheses", () => {
  const html = '<span class="citation" data-cites="smith2020"><a href="#ref-smith2020" role="doc-biblioref">Smith (2020)</a></span>';
  assert.equal(refsFromQuartoHtml(html).cites.get("smith2020"), "Smith (2020)");
});

test("narrative and parenthetical citations of the same key keep their own form in either order", () => {
  const narrative = '<span class="citation" data-cites="smith"><a href="#ref-smith" role="doc-biblioref">Smith (2020)</a></span>';
  const bracket = '<span class="citation" data-cites="smith">(<a href="#ref-smith" role="doc-biblioref">Smith 2020</a>)</span>';
  for (const html of [narrative + bracket, bracket + narrative]) {
    const table = refsFromQuartoHtml(html);
    assert.equal(resolvedText("@smith", "quarto", table), "Smith (2020)");
    assert.equal(resolvedText("[@smith]", "quarto", table), "(Smith 2020)");
    assert.equal(resolvedText("[-@smith]", "quarto", table), null);
  }
  assert.equal(resolvedText("[@smith]", "markdown", refsFromQuartoHtml(narrative)), null);
  const numeric = refsFromQuartoHtml('<span class="citation" data-cites="smith">[<a role="doc-biblioref">1</a>]</span>');
  assert.equal(resolvedText("[@smith]", "markdown", numeric), "[1]");
});

test("real renderer output: a Typst reference ending a sentence drops the full stop", () => {
  const texts = { "main.typ": "See @eq.\n" };
  const html = '<a href="#eq" data-sourcepos="0:1:5-0:1:8">Equation 1</a>';
  assert.equal(refsFromTypstHtml(html, texts, ["main.typ"]).refs.get("eq"), "Equation 1");
});

// Fixtures cut from real LaTeXML output (out.html, o2/out.html) and the sources that produced them.
const MAIN_TEX = String.raw`\documentclass{article}
\usepackage{amsmath,amsthm,graphicx,natbib,hyperref,cleveref}
\newtheorem{theorem}{Theorem}
\begin{document}
\section{Intro}\label{sec:intro}
See Section~\ref{sec:intro}, Figure~\ref{fig:a}, Table~\ref{tab:t}, and \eqref{eq:one}.
\autoref{fig:a} and \autoref{sec:second}; \cref{fig:a,tab:t}; \Cref{eq:two}; \cref{thm:main}.
Cited \cite{knuth84,lamport94}, \citep{knuth84}, \citet{lamport94}.
\begin{equation}\label{eq:one} a=b \end{equation}
\begin{align} x&=1 \label{eq:two}\\ y&=2 \label{eq:three}\end{align}
\begin{figure}\includegraphics[width=1cm]{pixel.png}\caption{A fig}\label{fig:a}\end{figure}
\begin{table}\begin{tabular}{c}1\end{tabular}\caption{A tab}\label{tab:t}\end{table}
\begin{theorem}\label{thm:main} Truth. \end{theorem}
\section{Second}\label{sec:second}
\input{chapter}
Back to \ref{sec:ch} and \ref{eq:ch}.
\begin{thebibliography}{9}
\bibitem[Knuth(1984)]{knuth84} D. Knuth. The TeXbook. 1984.
\bibitem[Lamport(1994)]{lamport94} L. Lamport. LaTeX. 1994.
\end{thebibliography}
\end{document}
`;
const CHAPTER_TEX = String.raw`\subsection{Chapter part}\label{sec:ch}
Inside chapter, see \ref{sec:intro}.
\begin{equation}\label{eq:ch} c=d \end{equation}
`;
const O2_MAIN_TEX = String.raw`\documentclass{article}
\usepackage{amsmath,natbib,hyperref,cleveref}
\newcommand{\fig}[1]{Figure~\ref{#1}}
\begin{document}
\section{Intro}\label{sec:intro}
Macro \fig{sec:intro}. Missing \ref{nope}. \nameref{sec:intro}. \hyperref[sec:intro]{click}. \ref*{sec:intro}.
\cite[p.~3]{knuth84}, \citeauthor{knuth84}, \citeyear{knuth84}, \citep[see][]{lamport94,knuth84}, \cite{ghost}.
\begin{equation}\label{e:1} a \end{equation}
\Cref{e:1,sec:intro} and \cref{e:1} and \crefrange{sec:intro}{e:1}; \eqref{e:1,e:1}.
\bibliographystyle{plainnat}
\bibliography{refs}
\end{document}
`;
const MAIN_HTML = `<p class="ltx_p" data-sourcepos="0:6:2-0:6:2">See Section <a href="#S1" title="1 Intro" class="ltx_ref" data-sourcepos="0:6:28-0:6:28"><span class="ltx_text ltx_ref_tag">1</span></a>, Figure <a href="#S1.F1" title="Figure 1 ‣ 1 Intro" class="ltx_ref" data-sourcepos="0:6:48-0:6:48"><span class="ltx_text ltx_ref_tag">1</span></a>, Table <a href="#S1.T1" title="Table 1 ‣ 1 Intro" class="ltx_ref" data-sourcepos="0:6:67-0:6:67"><span class="ltx_text ltx_ref_tag">1</span></a>, and (<a href="#S1.E1" title="Equation 1 ‣ 1 Intro" class="ltx_ref" data-sourcepos="0:6:87-0:6:87"><span class="ltx_text ltx_ref_tag">1</span></a>).
<a href="#S1.F1" title="Figure 1 ‣ 1 Intro" class="ltx_ref ltx_refmacro_autoref" data-sourcepos="0:7:16-0:7:16"><span class="ltx_text ltx_ref_tag">Figure 1</span></a> and <a href="#S2" title="2 Second" class="ltx_ref ltx_refmacro_autoref" data-sourcepos="0:7:41-0:7:41"><span class="ltx_text ltx_ref_tag">section 2</span></a>; <a href="#S1.F1" title="In 1 Intro" class="ltx_ref" data-sourcepos="0:7:61-0:7:61"><span class="ltx_text ltx_ref_tag">figs.</span> <span class="ltx_text ltx_ref_tag">1</span></a> and <a href="#S1.T1" title="Table 1 ‣ 1 Intro" class="ltx_ref" data-sourcepos="0:7:61-0:7:61"><span class="ltx_text ltx_ref_tag">1</span></a>; <a href="#S1.E2" title="In 1 Intro" class="ltx_ref" data-sourcepos="0:7:76-0:7:76"><span class="ltx_text ltx_ref_tag">Equation</span> <span class="ltx_text ltx_ref_tag">(2)</span></a>; <a href="#Thmtheorem1" title="Theorem 1. ‣ 1 Intro" class="ltx_ref" data-sourcepos="0:7:93-0:7:93"><span class="ltx_text ltx_ref_tag">theorem</span> <span class="ltx_text ltx_ref_tag">1</span></a>.
Cited <cite class="ltx_cite ltx_citemacro_cite" data-sourcepos="0:8:31-0:8:31">Knuth (<a href="#bib.bib1" title="" class="ltx_ref">1984</a>); Lamport (<a href="#bib.bib2" title="" class="ltx_ref">1994</a>)</cite>, <cite class="ltx_cite ltx_citemacro_citep" data-sourcepos="0:8:48-0:8:48">(Knuth, <a href="#bib.bib1" title="" class="ltx_ref">1984</a>)</cite>, <cite class="ltx_cite ltx_citemacro_citet" data-sourcepos="0:8:67-0:8:67">Lamport (<a href="#bib.bib2" title="" class="ltx_ref">1994</a>)</cite>.</p>`;
const CHAPTER_HTML = `<p class="ltx_p" data-sourcepos="1:2:2-1:2:2">Inside chapter, see <a href="#S1" title="1 Intro" class="ltx_ref" data-sourcepos="1:2:36-1:2:36"><span class="ltx_text ltx_ref_tag">1</span></a>.</p>`;
const O2_LINES_6_7_HTML = `<p class="ltx_p" data-sourcepos="0:6:2-0:6:2">Macro Figure <a href="#S1" title="1 Intro" class="ltx_ref" data-sourcepos="0:6:22-0:6:22"><span class="ltx_text ltx_ref_tag">1</span></a>. Missing <span class="ltx_ref ltx_missing_label ltx_ref_self" data-sourcepos="0:6:42-0:6:42"></span>. <a href="#S1" title="" class="ltx_ref ltx_refmacro_nameref" data-sourcepos="0:6:63-0:6:63"><span class="ltx_text ltx_ref_title">Intro</span></a>. <a href="#S1" title="1 Intro" class="ltx_ref" data-sourcepos="0:6:92-0:6:92">click</a>. <span class="ltx_ref ltx_nolink ltx_ref_self" data-sourcepos="0:6:110-0:6:110"><span class="ltx_text ltx_ref_tag">1</span></span>.
<cite class="ltx_cite ltx_citemacro_cite" data-sourcepos="0:7:21-0:7:21">(Knuth, <a href="#bib.bib1" title="The texbook" class="ltx_ref">1984</a>, p. 3)</cite>, <cite class="ltx_cite ltx_citemacro_citeauthor" data-sourcepos="0:7:43-0:7:43"><a href="#bib.bib1" title="The texbook" class="ltx_ref">Knuth</a></cite>, <cite class="ltx_cite ltx_citemacro_citeyear" data-sourcepos="0:7:63-0:7:63"><a href="#bib.bib1" title="The texbook" class="ltx_ref">1984</a></cite>, <cite class="ltx_cite ltx_citemacro_citep" data-sourcepos="0:7:97-0:7:97">(see Lamport, <a href="#bib.bib2" title="LaTeX" class="ltx_ref">1994</a>; Knuth, <a href="#bib.bib1" title="The texbook" class="ltx_ref">1984</a>)</cite>, <cite class="ltx_cite ltx_citemacro_cite" data-sourcepos="0:7:111-0:7:111"><span class="ltx_ref ltx_missing_citation ltx_ref_self">ghost</span></cite>.</p>`;
const O2_LINE_9_HTML = `<p class="ltx_p" data-sourcepos="0:9:21-0:9:21"><a href="#S1.E1" title="In 1 Intro" class="ltx_ref" data-sourcepos="0:9:21-0:9:21"><span class="ltx_text ltx_ref_tag">Equations</span> <span class="ltx_text ltx_ref_tag">(1)</span></a> and <a href="#S1" title="1 Intro" class="ltx_ref" data-sourcepos="0:9:21-0:9:21"><span class="ltx_text ltx_ref_tag">1</span></a> and <a href="#S1.E1" title="In 1 Intro" class="ltx_ref" data-sourcepos="0:9:36-0:9:36"><span class="ltx_text ltx_ref_tag">eq.</span> <span class="ltx_text ltx_ref_tag">(1)</span></a> and <a href="#S1" title="1 Intro" class="ltx_ref" data-sourcepos="0:9:67-0:9:67"><span class="ltx_text ltx_ref_tag">sections</span> <span class="ltx_text ltx_ref_tag">1</span></a> to <a href="#S1.E1" title="Equation 1 ‣ 1 Intro" class="ltx_ref" data-sourcepos="0:9:67-0:9:67"><span class="ltx_text ltx_ref_tag">(1)</span></a>; (<span class="ltx_ref ltx_missing_label ltx_ref_self" data-sourcepos="0:9:84-0:9:84"></span>).</p>`;
const BIB_HTML = `<li id="bib.bib1" class="ltx_bibitem ltx_bib_book"><span class="ltx_tag ltx_bib_author-year ltx_role_refnum ltx_tag_bibitem">Knuth (1984)</span>
<li id="bib.bib2" class="ltx_bibitem ltx_bib_book"><span class="ltx_tag ltx_bib_author-year ltx_role_refnum ltx_tag_bibitem">Lamport (1994)</span>
`;
const CITES_HTML = `<p>Cited <cite class="ltx_cite ltx_citemacro_citep" data-sourcepos="0:8:48-0:8:48">(Knuth, <a href="#bib.bib1" title="" class="ltx_ref">1984</a>)</cite>, <cite class="ltx_cite ltx_citemacro_citet" data-sourcepos="0:8:67-0:8:67">Lamport (<a href="#bib.bib2" title="" class="ltx_ref">1994</a>)</cite>.</p>`;

test("LaTeXML \\ref and \\eqref read their numbers; whole \\autoref and \\cref commands keep their words", () => {
  const texts = { "main.tex": MAIN_TEX, "chapter.tex": CHAPTER_TEX };
  const { refs, commands } = refsFromLatexmlHtml(MAIN_HTML, texts, ["main.tex", "chapter.tex"]);
  assert.equal(refs.get("sec:intro"), "1");
  assert.equal(refs.get("fig:a"), "1");
  assert.equal(refs.get("tab:t"), "1");
  assert.equal(refs.get("eq:one"), "1");
  assert.equal(refs.get("sec:second"), "2");
  assert.equal(refs.get("eq:two"), "2");
  assert.equal(refs.get("thm:main"), "1");
  assert.equal(commands.get(String.raw`\autoref{fig:a}`), "Figure 1");
  assert.equal(commands.get(String.raw`\autoref{sec:second}`), "section 2");
  assert.equal(commands.get(String.raw`\cref{fig:a,tab:t}`), "figs. 1 and 1");
  assert.equal(commands.get(String.raw`\Cref{eq:two}`), "Equation (2)");
  assert.equal(commands.get(String.raw`\cref{thm:main}`), "theorem 1");
});

test("a LaTeXML \\input file is read through its sources index; null sources are skipped", () => {
  const texts = { "main.tex": MAIN_TEX, "chapter.tex": CHAPTER_TEX };
  assert.equal(refsFromLatexmlHtml(CHAPTER_HTML, texts, ["main.tex", "chapter.tex"]).refs.get("sec:intro"), "1");
  assert.equal(refsFromLatexmlHtml(MAIN_HTML, texts, [null, "chapter.tex"]).refs.size, 0);
});

test("LaTeXML cites: multi-key cites read bibliography refnums; a single key takes its cite text", () => {
  const multi = refsFromLatexmlHtml(MAIN_HTML + "\n" + BIB_HTML, { "main.tex": MAIN_TEX }, ["main.tex"]);
  assert.equal(multi.cites.get("knuth84"), "Knuth (1984)");
  assert.equal(multi.cites.get("lamport94"), "Lamport (1994)");

  const single = refsFromLatexmlHtml(CITES_HTML, { "main.tex": MAIN_TEX }, ["main.tex"]);
  assert.equal(single.cites.get("knuth84"), "Knuth, 1984");
  assert.equal(single.commands.get(String.raw`\citet{lamport94}`), "Lamport (1994)");
  assert.equal(single.cites.has("lamport94"), false);
});

test("LaTeXML cites keep the preview's displayed text as the whole command, parentheses included", () => {
  const single = refsFromLatexmlHtml(CITES_HTML, { "main.tex": MAIN_TEX }, ["main.tex"]);
  assert.equal(single.commands.get(String.raw`\citep{knuth84}`), "(Knuth, 1984)");
  assert.equal(single.cites.get("knuth84"), "Knuth, 1984");

  const multi = refsFromLatexmlHtml(MAIN_HTML, { "main.tex": MAIN_TEX }, ["main.tex"]);
  assert.equal(multi.commands.get(String.raw`\cite{knuth84,lamport94}`), "Knuth (1984); Lamport (1994)");
  assert.equal(multi.commands.get(String.raw`\citep{knuth84}`), "(Knuth, 1984)");
  assert.equal(multi.commands.get(String.raw`\citet{lamport94}`), "Lamport (1994)");

  const notes = refsFromLatexmlHtml(O2_LINES_6_7_HTML + "\n" + BIB_HTML, { "main.tex": O2_MAIN_TEX }, ["main.tex"]);
  assert.equal(notes.commands.get(String.raw`\citep[see][]{lamport94,knuth84}`), "(see Lamport, 1994; Knuth, 1984)");
  assert.equal(notes.commands.get(String.raw`\cite[p.~3]{knuth84}`), "(Knuth, 1984, p. 3)");
});

test("a LaTeXML missing citation produces no command and no cites entry", () => {
  const { commands, cites } = refsFromLatexmlHtml(O2_LINES_6_7_HTML + "\n" + BIB_HTML, { "main.tex": O2_MAIN_TEX }, ["main.tex"]);
  assert.equal(commands.has(String.raw`\cite{ghost}`), false);
  assert.equal(cites.has("ghost"), false);
  const partial = '<p><cite class="ltx_cite ltx_citemacro_cite" data-sourcepos="0:8:31-0:8:31">Knuth (<a href="#bib.bib1" title="" class="ltx_ref">1984</a>); <span class="ltx_ref ltx_missing_citation ltx_ref_self">lamport94</span></cite></p>';
  const { commands: partialCommands } = refsFromLatexmlHtml(partial + "\n" + BIB_HTML, { "main.tex": MAIN_TEX }, ["main.tex"]);
  assert.equal(partialCommands.size, 0);
});

test("LaTeXML macro-wrapped, missing and nameref references are skipped; crefs and cites with notes read", () => {
  const html = `${O2_LINES_6_7_HTML}\n${O2_LINE_9_HTML}\n${BIB_HTML}`;
  const { refs, cites, commands } = refsFromLatexmlHtml(html, { "main.tex": O2_MAIN_TEX }, ["main.tex"]);
  // \ref* is a nolink span with a number; the macro and \nameref have no command to read; \ref{nope} is missing.
  assert.equal(refs.get("sec:intro"), "1");
  assert.equal(refs.has("nope"), false);
  assert.equal([...commands.keys()].some(key => key.includes("fig")), false);
  assert.equal(refs.get("e:1"), "1");
  assert.equal(commands.get(String.raw`\Cref{e:1,sec:intro}`), "Equations (1) and 1");
  assert.equal(commands.get(String.raw`\cref{e:1}`), "eq. (1)");
  assert.equal(commands.get(String.raw`\cite[p.~3]{knuth84}`), "(Knuth, 1984, p. 3)");
  assert.equal(commands.get(String.raw`\citeauthor{knuth84}`), "Knuth");
  assert.equal(commands.get(String.raw`\citeyear{knuth84}`), "1984");
  assert.equal(cites.get("lamport94"), "Lamport (1994)");
  assert.equal(cites.get("knuth84"), "Knuth (1984)");
  assert.equal(cites.has("ghost"), false);
});

test("a LaTeXML position that does not end a known command is skipped", () => {
  // Column 40 of line 8 ends inside \citep{knuth84}, not after a closing brace.
  const html = '<p>Cited <a href="#S1" class="ltx_ref" data-sourcepos="0:8:40-0:8:40"><span class="ltx_text ltx_ref_tag">9</span></a>.</p>';
  const { refs, commands } = refsFromLatexmlHtml(html, { "main.tex": MAIN_TEX }, ["main.tex"]);
  assert.equal(refs.size, 0);
  assert.equal(commands.size, 0);
});

test("odd LaTeXML input yields an empty table", () => {
  assert.deepEqual(refsFromLatexmlHtml(null, {}, []), emptyRefs());
  assert.deepEqual(refsFromLatexmlHtml(MAIN_HTML, null, ["main.tex"]), emptyRefs());
  assert.deepEqual(refsFromLatexmlHtml(MAIN_HTML, { "main.tex": MAIN_TEX }, null), emptyRefs());
  assert.deepEqual(refsFromLatexmlHtml("x".repeat(20 * 1024 * 1024 + 1), {}, []), emptyRefs());
});

test("a table survives a round trip through plain entry pairs", () => {
  const table = { refs: new Map([["fig-a", "Figure 1"]]), cites: new Map([["smith", "Smith 2020"]]), commands: new Map([["@smith", "Smith 2020"]]) };
  const entries = JSON.parse(JSON.stringify(tableEntries(table)));
  const back = tableFromEntries(entries);
  assert.deepEqual([...back.refs], [["fig-a", "Figure 1"]]);
  assert.deepEqual([...back.cites], [["smith", "Smith 2020"]]);
  assert.deepEqual([...back.commands], [["@smith", "Smith 2020"]]);
});

test("null means the page had no table; malformed entries are dropped, not thrown on", () => {
  assert.equal(tableEntries(null), null);
  assert.equal(tableFromEntries(null), null);
  const back = tableFromEntries({ refs: [["ok", "1"], ["bad"], [1, 2], "x"], cites: "nope" });
  assert.deepEqual([...back.refs], [["ok", "1"]]);
  assert.equal(back.cites.size, 0);
  assert.equal(back.commands.size, 0);
});
