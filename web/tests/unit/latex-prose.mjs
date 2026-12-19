import test from 'node:test';
import assert from 'node:assert/strict';
import { patchLatexProse as patch } from '../../src/lib/reader/latex-prose.js';

const patchLatexProse = (before, after, html, sources = [before.main]) => patch(before, after, html, sources);
const tree = (text, asset = 'same', main = 'main.tex') => ({ main, texts: { [main]: text }, digests: { 'image.png': asset } });
const source = text => `\\begin{document}\n\n${text}\n\n\\end{document}`;

test('patches real LaTeXML paragraphs during typing with math elsewhere', () => {
  const html = '<p class="ltx_p" data-sourcepos="0:3:1-0:3:50">First <math>x</math></p><p id="p2" class="ltx_p" data-sourcepos="0:3:1-0:3:50">Second paragraph has several words.</p>';
  assert.equal(patchLatexProse(tree(source('Second paragraph has several words.')), tree(source('Second paragraph has several more words.')), html), html.replace('several words', 'several more words'));
});

test('patches included book chapter prose and preserves nested markup', () => {
  const make = text => ({ main: 'book.tex', texts: { 'book.tex': '\\documentclass{book}', 'chapter.tex': text }, digests: {} });
  const html = '<p class="ltx_p other" data-sourcepos="1:1:1-1:1:50">Chapter prose.<math>x</math></p>';
  assert.equal(patchLatexProse(make('Chapter prose.'), make('Chapter revised prose.'), html, ['book.tex', 'chapter.tex']), html.replace('Chapter prose.', 'Chapter revised prose.'));
});

test('declines unsafe, ambiguous, preamble, macro and asset edits', () => {
  const html = '<p class="ltx_p" data-sourcepos="0:3:1-0:3:50">Hello world.</p>';
  for (const next of ['Hello <script>.', 'Hello $x$.', 'Hello\nworld.']) {
    assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source(next)), html), null);
  }
  assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source('Hello new world.'), 'changed'), html), null);
  assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source('Hello new world.')), html + html), null);
  assert.equal(patchLatexProse(tree('Hello world.'), tree('Hello new world.'), html), null);
  assert.equal(patchLatexProse(tree(source('\\textbf{Hello world.}')), tree(source('\\textbf{Hello new world.}')), html), null);
  assert.equal(patchLatexProse(tree(source('Hello world.')), tree(source('Hello new world.')), '<p class="ltx_p" data-sourcepos="0:3:1-0:3:50"><span>Hello world.</span></p>'), null);
});

test('declines missing, unrelated and ambiguous source positions', () => {
  const before = tree(source('Hello world.'));
  const after = tree(source('Hello revised world.'));
  for (const pos of ['', ' data-sourcepos="0:4:1-0:4:20"', ' data-sourcepos="1:3:1-1:3:20"', ' data-sourcepos="0:4:1-0:2:20"']) {
    assert.equal(patch(before, after, `<p class="ltx_p"${pos}>Hello world.</p>`, ['main.tex']), null);
  }
  const html = '<p class="ltx_p" data-sourcepos="0:3:1-0:3:20">Hello world.</p>';
  assert.equal(patch(before, after, html, ['unused.tex']), null);
  assert.equal(patch(before, after, html), null);
  assert.equal(patch(before, after, html + html, ['main.tex']), null);
});

test('does not patch matching prose when the changed line is display math', () => {
  const before = tree(source('\\[\nx\n\\]\n\nExample x'));
  const after = tree(source('\\[\ny\n\\]\n\nExample x'));
  const html = '<p class="ltx_p" data-sourcepos="0:7:1-0:7:9">Example x</p>';
  assert.equal(patch(before, after, html, ['main.tex']), null);
});

test('declines a multiline paragraph containing math and matching plain prose', () => {
  const before = tree(source('Example x\n$\nx\n$'));
  const after = tree(source('Example x\n$\ny\n$'));
  const html = '<p class="ltx_p" data-sourcepos="0:3:1-0:6:2">Example x<math>x</math></p>';
  assert.equal(patch(before, after, html, ['main.tex']), null);
});
