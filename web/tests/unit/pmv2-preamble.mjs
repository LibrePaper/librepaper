import assert from "node:assert/strict";
import { test } from "node:test";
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

test("a LaTeX setup line with trailing source stays visible", () => {
  const source = String.raw`\documentclass{article}\unknown{content}`;
  const [block] = parseDocument(source, "latex").blocks;
  assert.equal(block.kind, "opaque");
  assert.equal(block.text, source);
  assert.equal(block.presentation, undefined);
});

test("bibliography-only Markdown front matter keeps its exact source owner", () => {
  const settings = "---\r\nbibliography: references.bib\r\nbibliography-style: plain\r\n---";
  const [block] = parseDocument(settings + "\r\n\r\nText.", "markdown").blocks;
  assert.equal(block.presentation, "front-matter");
  assert.equal(block.count, 2);
  assert.equal(block.from, 0);
  assert.equal(block.to, settings.length);
});
