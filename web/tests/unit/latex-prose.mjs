import test from 'node:test';
import assert from 'node:assert/strict';
import { patchLatexProse } from '../../src/lib/reader/latex-prose.js';

const tree = (text, asset = 'same', main = 'main.tex') => ({ main, texts: { [main]: text }, digests: { 'image.png': asset } });
const source = text => `\\begin{document}\n\n${text}\n\n\\end{document}`;

test('patches real LaTeXML paragraphs during typing with math elsewhere', () => {
  const html = '<p class="ltx_p">First <math>x</math></p><p id="p2" class="ltx_p">Second paragraph has several words.</p>';
  assert.equal(patchLatexProse(tree(source('Second paragraph has several words.')), tree(source('Second paragraph has several more words.')), html), html.replace('several words', 'several more words'));
});

test('patches included book chapter prose and preserves nested markup', () => {
  const make = text => ({ main: 'book.tex', texts: { 'book.tex': '\\documentclass{book}', 'chapter.tex': text }, digests: {} });
  const html = '<p class="ltx_p other">Chapter prose.<math>x</math></p>';
  assert.equal(patchLatexProse(make('Chapter prose.'), make('Chapter revised prose.'), html), html.replace('Chapter prose.', 'Chapter revised prose.'));
});

test('declines unsafe, ambiguous, preamble, macro and asset edits', () => {
  const html = '<p class="ltx_p">Hello world.</p>';
  for (const next of ['Hello <script>.', 'Hello $x$.', 'Hello\nworld.']) {
    assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source(next)), html), null);
  }
  assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source('Hello new world.'), 'changed'), html), null);
  assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source('Hello new world.')), html + html), null);
  assert.equal(patchLatexProse(tree('Hello world.'), tree('Hello new world.'), html), null);
  assert.equal(patchLatexProse(tree(source('\\textbf{Hello world.}')), tree(source('\\textbf{Hello new world.}')), html), null);
  assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source('Hello new world.')), '<p class="ltx_p"><span>Hello world.</span></p>'), null);
});
