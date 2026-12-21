import test from "node:test";
import assert from "node:assert/strict";
import { annotateLatexPreview } from "../../src/lib/compiler-visual/latex-preview.js";
import { patchLatexProse } from "../../src/lib/reader/latex-prose.js";

const source = text => `\\begin{document}\n${text}\n\\end{document}`;
const tree = (text, main = "paper.tex", included = {}) => ({
  main, texts: { [main]: text, ...included }, digests: {},
});
const raw = '<body><p class="ltx_p">Hello world.</p></body>';

function page({ text = "Hello world.", range = [17, 29], file = 0, sources = ["paper.tex"], html = raw, origin = "literal" } = {}) {
  return { html, sources, map: { files: sources, nodes: [{ root: "body", path: [0, 0], text, runs: [{ origin, output: [0, Buffer.byteLength(text)], source: { file, range } }] }] } };
}

test("annotates and patches one verified literal paragraph", () => {
  const before = tree(source("Hello world."));
  const current = page();
  const annotated = annotateLatexPreview(current, before.texts);
  assert.match(annotated, /data-sourcepos=/);
  const after = tree(source("Hello revised world."));
  assert.equal(patchLatexProse(before, after, annotated, current.sources), annotated.replace("Hello world.", "Hello revised world."));
});

test("annotates and patches Unicode prose", () => {
  const before = tree(source("café."));
  const current = page({ text: "café.", range: [17, 23], html: raw.replace("Hello world.", "café.") });
  const annotated = annotateLatexPreview(current, before.texts);
  assert.match(annotated, /data-sourcepos=/);
  const after = tree(source("naïve."));
  assert.equal(patchLatexProse(before, after, annotated, current.sources), annotated.replace("café.", "naïve."));
});

test("annotates and patches prose from an included file", () => {
  const before = tree("\\documentclass{book}", "book.tex", { "chapter.tex": "Chapter prose." });
  const after = tree("\\documentclass{book}", "book.tex", { "chapter.tex": "Chapter revised prose." });
  const current = page({ text: "Chapter prose.", range: [0, 14], file: 1, sources: ["book.tex", "chapter.tex"], html: raw.replace("Hello world.", "Chapter prose.") });
  current.sources = ["chapter.tex", "book.tex"];
  const annotated = annotateLatexPreview(current, before.texts);
  assert.match(annotated, /data-sourcepos=/);
  assert.equal(patchLatexProse(before, after, annotated, current.sources), annotated.replace("Chapter prose.", "Chapter revised prose."));
});

test("leaves generated, stale, wrong-range and wrong-text output raw", () => {
  const before = tree(source("Hello world."));
  for (const current of [
    page({ origin: "generated" }),
    page({ range: [999, 1004] }),
    page({ text: "Other text." }),
    page({ file: 1, sources: ["paper.tex", "other.tex"] }),
  ]) {
    assert.equal(annotateLatexPreview(current, before.texts), raw);
  }
});

test("leaves partial and transformed runs raw", () => {
  const before = tree(source("Hello world."));
  for (const current of [
    page({ range: [17, 22] }),
    page({ origin: "invocation" }),
  ]) {
    assert.equal(annotateLatexPreview(current, before.texts), raw);
  }
});
