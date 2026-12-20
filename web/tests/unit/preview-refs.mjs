import assert from "node:assert/strict";
import test from "node:test";
import { emptyRefs, refsFromAux, refsFromQuartoHtml, refsFromTypstHtml } from "../../src/lib/reader/preview-refs.js";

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
  assert.deepEqual(emptyRefs(), { refs: new Map(), cites: new Map() });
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

test("real renderer output: a Typst reference ending a sentence drops the full stop", () => {
  const texts = { "main.typ": "See @eq.\n" };
  const html = '<a href="#eq" data-sourcepos="0:1:5-0:1:8">Equation 1</a>';
  assert.equal(refsFromTypstHtml(html, texts, ["main.typ"]).refs.get("eq"), "Equation 1");
});
