import assert from "node:assert/strict";
import { test } from "node:test";
import { projection } from "../../src/lib/prosemirror-v2/projection.js";
import { parseDocument } from "../../src/lib/prosemirror-v2/parse.js";

test("adjacent standalone LaTeX setup commands share an exact owner before the title", () => {
  const setup = String.raw`\documentclass[11pt]{article}
\usepackage{
  amsmath} % keep this comment
`;
  const source = setup + String.raw`\title{Paper}
\author{Author}
\usepackage{late}
\begin{document}
\maketitle
\usepackage{inside}
Body.
\end{document}`;
  const { blocks, fields } = parseDocument(source, "latex");
  assert.equal(blocks[0].presentation, "preamble");
  assert.equal(source.slice(blocks[0].from, blocks[0].to), setup);
  assert.equal(blocks.filter(block => block.presentation === "preamble").length, 1);
  assert.ok(fields.some(field => source.slice(field.from, field.to) === "Paper"));
  assert.ok(fields.some(field => source.slice(field.from, field.to) === "Author"));
  assert.ok(blocks.some(block => block.kind === "opaque" && block.text.trim() === "\\usepackage{late}" && !block.presentation));
  const body = blocks.find(block => block.documentBody);
  assert.ok(body.children.some(block => block.presentation === "make-title"));
  assert.ok(body.children.some(block => block.kind === "opaque" && block.text.trim() === "\\usepackage{inside}" && !block.presentation));
});

test("comments and blank lines keep LaTeX setup in one exact preamble", () => {
  const setup = String.raw`\documentclass[11pt]{article}


% Mathematics
\usepackage{amsmath,amsthm}

% Theorem declarations
\newtheorem{theorem}{Theorem}
\usepackage[colorlinks]{hyperref}
`;
  const source = setup + String.raw`\title{Paper}
\author{Author}
\begin{document}
Body.
\end{document}`;
  const { blocks, fields } = parseDocument(source, "latex");
  const preambles = blocks.filter(block => block.presentation === "preamble");
  assert.equal(preambles.length, 1);
  assert.equal(source.slice(preambles[0].from, preambles[0].to), setup);
  assert.ok(!fields.some(field => field.from < preambles[0].to && field.to > preambles[0].from));
  assert.ok(fields.some(field => source.slice(field.from, field.to) === "Paper"));
  assert.ok(fields.some(field => source.slice(field.from, field.to) === "Author"));
  assert.ok(blocks.some(block => block.documentBody));
});

test("preamble grouping preserves unrelated prose and unknown commands", () => {
  const source = String.raw`\documentclass{article}

Visible prose.
\unknown{visible}
\usepackage{amsmath}
\title{Paper}`;
  const { blocks } = parseDocument(source, "latex");
  const preamble = blocks.find(block => block.presentation === "preamble");
  assert.ok(preamble);
  assert.doesNotMatch(source.slice(preamble.from, preamble.to), /Visible prose|unknown/);
  assert.ok(blocks.some(block => block.kind === "opaque" && block.text.includes("\\unknown{visible}") && !block.presentation));
});

test("a LaTeX setup line with trailing source stays visible", () => {
  const source = String.raw`\documentclass{article}\unknown{content}`;
  const [block] = parseDocument(source, "latex").blocks;
  assert.equal(block.kind, "opaque");
  assert.equal(block.text, source);
  assert.equal(block.presentation, undefined);
});

test("LaTeX ordinary and front-block headings keep their own levels", () => {
  const source = String.raw`\section{Section}
\subsection*{Subsection}
\subsubsection{Detail}
\paragraph{Paragraph}
\addsec[Short]{Class-specific section}
\addchap{Class-specific chapter}`;
  const { blocks } = parseDocument(source, "latex");
  assert.deepEqual(blocks.map(block => block.kind === "container"
    ? [block.kind, block.children[0].kind, block.children[0].level]
    : [block.kind, block.level]), [
    ["heading", 1],
    ["heading", 2],
    ["heading", 3],
    ["container", "heading", 1],
    ["container", "heading", 1],
    ["container", "heading", 1],
  ]);
});

test("bibliography-only Markdown front matter keeps its exact source owner", () => {
  const settings = "---\r\nbibliography: references.bib\r\nbibliography-style: plain\r\n---";
  const [block] = parseDocument(settings + "\r\n\r\nText.", "markdown").blocks;
  assert.equal(block.presentation, "front-matter");
  assert.equal(block.count, 2);
  assert.equal(block.from, 0);
  assert.equal(block.to, settings.length);
});

function projectedMetadata(source, format) {
  const { doc } = projection(parseDocument(source, format));
  const metadata = [];
  doc.descendants(node => {
    if (!node.isTextblock || !node.attrs.role && node.attrs.kind !== "metadata") return;
    metadata.push([node.textContent, node.attrs.role, node.type.spec.toDOM(node)[1].class]);
  });
  return metadata;
}

test("LaTeX title-block fields carry their distinct projection classes", () => {
  const source = String.raw`\title{Paper}
\subtitle{Subtitle}
\author{A. Writer}
\affiliation{Department}
\affil{College}
\institute{University}
\date{December}
\keywords{Statistics}`;
  assert.deepEqual(projectedMetadata(source, "latex"), [
    ["Paper", "title", "pm-document-title pmv2-document-title"],
    ["Subtitle", "subtitle", "pmv2-document-subtitle"],
    ["A. Writer", "author", "pmv2-document-author"],
    ["Department", "affiliation", "pmv2-document-affiliation"],
    ["College", "affiliation", "pmv2-document-affiliation"],
    ["University", "affiliation", "pmv2-document-affiliation"],
    ["December", "date", "pmv2-document-date"],
    ["Statistics", null, undefined],
  ]);
});

test("Quarto roles distinguish names from other author and affiliation details", () => {
  const source = `---
author: A. Writer
authors:
  - name:
      given: Beatrice
      family: Smith
    affiliation: College
affiliations:
  - name: University
    city: Toronto
---
`;
  assert.deepEqual(projectedMetadata(source, "quarto"), [
    ["A. Writer", "author", "pmv2-document-author"],
    ["Beatrice", "author", "pmv2-document-author"],
    ["Smith", "author", "pmv2-document-author"],
    ["College", "affiliation", "pmv2-document-affiliation"],
    ["University", "affiliation", "pmv2-document-affiliation"],
    ["Toronto", null, undefined],
  ]);
});

test("Typst literal template authors carry the author role", () => {
  const source = '#show: paper.with(author: ("A. Writer", [B. Smith]))';
  assert.deepEqual(projectedMetadata(source, "typst"), [
    ["A. Writer", "author", "pmv2-document-author"],
    ["B. Smith", "author", "pmv2-document-author"],
  ]);
});
